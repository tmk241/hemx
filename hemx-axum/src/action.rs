//! One route answers both representations of a form action.
//!
//! The browser runtime asks for `application/hemx` effects; a plain form (no
//! JavaScript, or an unsupported browser) asks for a document. The same
//! registry dispatch runs either way, after the same extraction guards, so an
//! application declares only what a native submission should see.

use std::sync::Arc;

use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post, MethodRouter};
use axum::Router;
use hemx_core::Html;

use crate::ledger::{Claim, Ledger, Recorded, Token};
use crate::{
    runtime_js, runtime_js_path, DispatchRejection, HandlerFailure, HandlerRegistry,
    InteractionForm, InteractionRequest, PageResponse, Problem,
};
use hemx_core::interaction::{accepts_effects, native_location, LEDGER_HEADER, TOKEN_HEADER};

type Feedback = dyn Fn(&InteractionForm, Problem<'_>) -> Html + Send + Sync;

/// What a native submission of an action receives.
///
/// Success redirects (303) to the last [`Visit`](hemx_core::Effect::Visit) the
/// handler's effects declare, such as `push(format!("/items/{id}"))` for a
/// created item, else to a fixed same-origin path; never to a location taken
/// from the request. Invalid input, and a handler failure, render `feedback`
/// from the submitted text fields and the [`Problem`]: with status 422, a
/// refusal's own status, or 500 where the application failed.
#[derive(Clone)]
pub struct Native {
    location: &'static str,
    feedback: Arc<Feedback>,
}

impl Native {
    /// Redirect successful native submissions to `location`, an absolute path
    /// on this origin such as `"/"`, and answer invalid ones with `feedback`.
    ///
    /// # Panics
    ///
    /// If `location` is not an absolute same-origin path.
    pub fn new(
        location: &'static str,
        feedback: impl Fn(&InteractionForm, Problem<'_>) -> Html + Send + Sync + 'static,
    ) -> Self {
        assert!(
            same_origin_path(location),
            "native redirect location `{location}` must be an absolute path on this origin"
        );
        Self {
            location,
            feedback: Arc::new(feedback),
        }
    }
}

/// An absolute path on this origin, which no browser resolves elsewhere.
fn same_origin_path(location: &str) -> bool {
    location.starts_with('/')
        && !location.starts_with("//")
        && !location.chars().any(|c| c.is_control() || c == '\\')
}

/// A POST route that dispatches `registry` for enhanced and native submissions.
///
/// Enhanced requests receive the handler's effects; native ones receive the
/// declared [`Native`] answer. Cross-site, stale-build and oversized requests
/// are rejected before any handler runs, exactly as for manual dispatch.
pub fn action<S>(registry: HandlerRegistry, native: Native) -> MethodRouter<S>
where
    S: Clone + Send + Sync + 'static,
{
    let registry = Arc::new(registry);
    post(move |headers: HeaderMap, request: InteractionRequest| {
        let registry = Arc::clone(&registry);
        let native = native.clone();
        async move { answer(&registry, &native, wants_effects(&headers), request).await }
    })
}

/// [`action`], deduplicating enhanced submissions by token in `ledger`.
///
/// An enhanced request's first arrival runs the handler as a detached task, so
/// a dropped connection cannot cancel it half-way, and records its complete
/// response. A resend with the same token receives that response (or 425 while
/// it still runs) and never runs the handler again. Responses declare the
/// ledger, which allows the browser runtime one automatic resend. Native
/// submissions and requests without a token are answered exactly like
/// [`action`].
pub fn action_with_ledger<S, L>(
    registry: HandlerRegistry,
    native: Native,
    ledger: L,
) -> MethodRouter<S>
where
    S: Clone + Send + Sync + 'static,
    L: Ledger,
{
    let registry = Arc::new(registry);
    let ledger = Arc::new(ledger);
    post(move |headers: HeaderMap, request: InteractionRequest| {
        let registry = Arc::clone(&registry);
        let ledger = Arc::clone(&ledger);
        let native = native.clone();
        async move {
            let enhanced = wants_effects(&headers);
            let Some(token) = headers.get(TOKEN_HEADER).filter(|_| enhanced) else {
                return answer(&registry, &native, enhanced, request).await;
            };
            // Extraction already enforced media type, body limits and Fetch Metadata.
            // Check registry admission before looking up even an existing token.
            if let Err(rejection) = registry.validate_dispatch(request.form()) {
                return rejection.into_response();
            }
            let Some(token) = token.to_str().ok().and_then(Token::parse) else {
                return (StatusCode::BAD_REQUEST, "malformed submission token").into_response();
            };
            // Claiming, dispatch and recording run detached from this request:
            // once a ledger may have claimed the token, a dropped connection
            // must not leave it claimed without a run or a recorded result.
            let handle = request.form().handle_id();
            let task = tokio::spawn(async move {
                match ledger.claim(&token, handle).await {
                    Claim::New => record_action(&*ledger, &token, async move {
                        answer(&registry, &native, true, request).await
                    })
                    .await
                    .into_response(),
                    Claim::Done(recorded) => recorded.into_response(),
                    Claim::Running => refused(
                        StatusCode::TOO_EARLY,
                        "this submission is still being processed",
                    ),
                    Claim::OtherAction => refused(
                        StatusCode::BAD_REQUEST,
                        "this submission token belongs to another action",
                    ),
                    Claim::Unavailable => refused(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "too many submissions are in progress; try again",
                    ),
                }
            });
            // Only a panicking ledger can fail the task; record_action already
            // turns a panicking handler into a recorded failure.
            let mut response = task.await.unwrap_or_else(|_| {
                refused(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "the submission ledger failed",
                )
            });
            response
                .headers_mut()
                .insert(LEDGER_HEADER, HeaderValue::from_static("1"));
            response
        }
    })
}

/// A router serving the bundled browser runtime at its versioned path.
pub fn runtime_route<S>() -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    Router::new().route(runtime_js_path(), get(|| async { runtime_js() }))
}

fn refused(status: StatusCode, message: &'static str) -> Response {
    (status, message).into_response()
}

/// Whether the request prefers effects to a document.
fn wants_effects(headers: &HeaderMap) -> bool {
    accepts_effects(
        headers
            .get_all(header::ACCEPT)
            .iter()
            .filter_map(|value| value.to_str().ok()),
    )
}

async fn answer(
    registry: &HandlerRegistry,
    native: &Native,
    enhanced: bool,
    request: InteractionRequest,
) -> Response {
    // Feedback may need the submitted text, never re-uploaded files.
    let input = (!enhanced).then(|| {
        InteractionForm::new(request.form().handle_id(), request.form().fields().to_vec())
    });
    let result = registry.dispatch_async(request.form).await;
    let Some(input) = input else {
        return result.into_response();
    };
    match result {
        // The handler may name where its result lives (a created item's page)
        // with a Visit; a document follows the last one, as the runtime would.
        Ok(response) => match native_location(&response.batch, native.location) {
            Ok(location) => Redirect::to(location).into_response(),
            Err(invalid) => {
                (StatusCode::INTERNAL_SERVER_ERROR, invalid.to_string()).into_response()
            }
        },
        Err(DispatchRejection::InvalidForm { message, .. }) => feedback(
            native,
            &input,
            StatusCode::UNPROCESSABLE_ENTITY,
            Problem::InvalidInput { reason: &message },
        ),
        // A handler failure is feedback for a document too, never a success.
        // Effects are for the browser runtime, which a document cannot run, so
        // such a refusal says in words what a document shows instead.
        Err(DispatchRejection::HandlerError { failure, .. }) => {
            let (status, problem) = match &failure {
                HandlerFailure::Refused { status, text } => (status.get(), Problem::Refused(text)),
                HandlerFailure::RefusedOnPage { text, .. } => {
                    (StatusCode::UNPROCESSABLE_ENTITY, Problem::Refused(text))
                }
                HandlerFailure::Internal(diagnostic) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Problem::Failed(diagnostic),
                ),
            };
            feedback(native, &input, status, problem)
        }
        Err(rejection) => rejection.into_response(),
    }
}

pub(super) async fn record_action(
    ledger: &impl Ledger,
    token: &Token,
    response: impl std::future::Future<Output = Response> + Send + 'static,
) -> Recorded {
    // The detached task supervises dispatch and body collection in a child task,
    // so a panic becomes a terminal record even if the client has disconnected.
    let result = tokio::spawn(async move { Recorded::read(response.await).await }).await;
    let recorded = match result {
        Ok(Ok(recorded)) => recorded,
        Ok(Err(_)) | Err(_) => Recorded {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            headers: vec![(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/plain; charset=utf-8"),
            )],
            body: axum::body::Bytes::from_static(b"the action failed"),
        },
    };
    ledger.record(token, recorded).await
}

fn feedback(
    native: &Native,
    input: &InteractionForm,
    status: StatusCode,
    problem: Problem<'_>,
) -> Response {
    (
        status,
        PageResponse::full((native.feedback)(input, problem)),
    )
        .into_response()
}
