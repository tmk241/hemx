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

use crate::ledger::{Claim, Ledger, Recorded, Token, HEMX_LEDGER_HEADER, HEMX_TOKEN_HEADER};
use crate::{
    runtime_js, runtime_js_path, DispatchRejection, HandlerFailure, HandlerRegistry,
    InteractionForm, InteractionRequest, PageResponse, HEMX_CONTENT_TYPE,
};

type Feedback = dyn Fn(&InteractionForm, &str) -> Html + Send + Sync;

/// What a native submission of an action receives.
///
/// Success redirects (303) to the last [`Visit`](hemx_core::Effect::Visit) the
/// handler's effects declare, such as `push(format!("/items/{id}"))` for a
/// created item, else to a fixed same-origin path; never to a location taken
/// from the request. Invalid input, and a handler failure, render `feedback`
/// from the submitted text fields and a message, with status 422 (a failure
/// that declares a response keeps its status and message).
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
        feedback: impl Fn(&InteractionForm, &str) -> Html + Send + Sync + 'static,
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

fn last_visit(batch: &hemx_core::EffectBatch) -> Option<&str> {
    batch.ops.iter().rev().find_map(|effect| match effect {
        hemx_core::Effect::Visit { url, .. } => Some(url.as_str()),
        _ => None,
    })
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
            let Some(token) = headers.get(HEMX_TOKEN_HEADER).filter(|_| enhanced) else {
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
            let handle = request.form().handle_id;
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
                .insert(HEMX_LEDGER_HEADER, HeaderValue::from_static("1"));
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
///
/// Effects must be named explicitly with a nonzero quality, at least as high
/// as any range covering HTML (`text/html`, `text/*`, `*/*`). Wildcards alone
/// never select effects, and `q=0` excludes a type.
fn wants_effects(headers: &HeaderMap) -> bool {
    let mut effects = 0u16;
    let mut html = 0u16;
    for range in headers
        .get_all(header::ACCEPT)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
    {
        let mut parts = range.split(';');
        let media = parts.next().unwrap_or_default().trim();
        let quality = parts
            .filter_map(|parameter| parameter.split_once('='))
            .find(|(name, _)| name.trim().eq_ignore_ascii_case("q"))
            .map_or(Some(1000), |(_, value)| quality(value.trim()))
            .unwrap_or(0);
        if media.eq_ignore_ascii_case(HEMX_CONTENT_TYPE) {
            effects = effects.max(quality);
        } else if ["text/html", "text/*", "*/*"]
            .iter()
            .any(|html_range| media.eq_ignore_ascii_case(html_range))
        {
            html = html.max(quality);
        }
    }
    effects > 0 && effects >= html
}

/// An RFC 9110 quality value in thousandths; `None` when malformed.
fn quality(value: &str) -> Option<u16> {
    let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
    if fraction.len() > 3 || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let thousandths = format!("{fraction:0<3}").parse::<u16>().ok()?;
    match whole {
        "0" => Some(thousandths),
        "1" if thousandths == 0 => Some(1000),
        _ => None,
    }
}

async fn answer(
    registry: &HandlerRegistry,
    native: &Native,
    enhanced: bool,
    request: InteractionRequest,
) -> Response {
    // Feedback may need the submitted text, never re-uploaded files.
    let input = (!enhanced)
        .then(|| InteractionForm::new(request.form().handle_id, request.form().fields().to_vec()));
    let result = registry.dispatch_async(request.form).await;
    let Some(input) = input else {
        return result.into_response();
    };
    match result {
        // The handler may name where its result lives (a created item's page)
        // with a Visit; a document follows the last one, as the runtime would.
        Ok(response) => match last_visit(&response.batch) {
            None => Redirect::to(native.location).into_response(),
            // The codec's rule: what the runtime would navigate to, a document can.
            Some(url) if hemx_core::is_visit_url(url) => Redirect::to(url).into_response(),
            Some(url) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!(
                    "the action's Visit `{url}` is neither a same-origin path nor an HTTP(S) URL"
                ),
            )
                .into_response(),
        },
        Err(DispatchRejection::InvalidForm { message, .. }) => feedback(native, &input, &message),
        // A handler failure is feedback for a document too, never a success.
        // Its effects are for the browser runtime, which a document cannot run;
        // a declared response keeps its status and message.
        Err(DispatchRejection::HandlerError(HandlerFailure::Effects(_))) => {
            feedback(native, &input, "the action could not be completed")
        }
        Err(DispatchRejection::HandlerError(HandlerFailure::Response { status, message })) => {
            feedback_with_status(native, &input, status, &message)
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

fn feedback(native: &Native, input: &InteractionForm, message: &str) -> Response {
    feedback_with_status(native, input, StatusCode::UNPROCESSABLE_ENTITY, message)
}

fn feedback_with_status(
    native: &Native,
    input: &InteractionForm,
    status: StatusCode,
    message: &str,
) -> Response {
    (
        status,
        PageResponse::full((native.feedback)(input, message)),
    )
        .into_response()
}
