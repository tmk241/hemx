use axum::body::to_bytes;
use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use hemx_axum::{
    action, interactions, HandlerErrorContext, HandlerFailure, IntoHandlerFailure, Native,
    HEMX_CONTENT_TYPE,
};
use hemx_core::{push, BuildFingerprint, EffectBatch, Handle, Html, Slot};
use tower::ServiceExt;

const BUILD: BuildFingerprint = BuildFingerprint(9);
const SAVE: Handle<()> = Handle::new(7);

fn feedback(_: &hemx_axum::InteractionForm, problem: &str) -> Html {
    Html::__rendered(format!("<p>{problem}</p>"), BUILD)
}

fn app() -> Router {
    Router::new().route(
        "/save",
        action(
            interactions(BUILD).on(SAVE, |_| ()),
            Native::new("/saved", feedback),
        ),
    )
}

fn post(accept: &str) -> Request<Body> {
    Request::post("/save")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::ACCEPT, accept)
        .body(Body::from("__h=7&__b=9"))
        .unwrap()
}

#[tokio::test]
async fn the_requested_representation_selects_effects_or_a_redirect() {
    for accept in [
        "application/hemx, text/html",
        "text/html;q=0.9, APPLICATION/HEMX;q=1",
    ] {
        let response = app().oneshot(post(accept)).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{accept}");
        let content_type = &response.headers()[header::CONTENT_TYPE];
        assert_eq!(content_type, HEMX_CONTENT_TYPE);
    }
    for accept in [
        "text/html",
        "*/*",
        "application/hemxml",
        "text/html, application/hemx;q=0",
        "application/hemx;q=0.5, text/html",
        "application/hemx;q=2",
    ] {
        let response = app().oneshot(post(accept)).await.unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER, "{accept}");
        assert_eq!(response.headers()[header::LOCATION], "/saved");
    }
}

#[test]
fn native_locations_must_stay_on_this_origin() {
    for location in [
        "//elsewhere.example/",
        "https://elsewhere.example/",
        "saved",
        "/\\elsewhere",
        "/a\nb",
    ] {
        let result = std::panic::catch_unwind(|| Native::new(location, feedback));
        assert!(result.is_err(), "{location:?} accepted");
    }
    let _ = Native::new("/saved?done=1", feedback);
}

struct Refused;

impl IntoHandlerFailure for Refused {
    fn into_handler_failure(self, context: HandlerErrorContext) -> HandlerFailure {
        HandlerFailure::effects(Slot::<String>::new(3).text("try again"), context)
    }
}

#[tokio::test]
async fn a_failure_with_effects_is_feedback_for_a_document_never_success() {
    let app = Router::new().route(
        "/save",
        action(
            interactions(BUILD).on_state_result(SAVE, (), |(): ()| Err::<(), _>(Refused)),
            Native::new("/saved", feedback),
        ),
    );
    let response = app.clone().oneshot(post("text/html")).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response.headers().get(header::LOCATION).is_none());
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    assert_eq!(body, "<p>the action could not be completed</p>");

    let response = app.oneshot(post(HEMX_CONTENT_TYPE)).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    let batch = EffectBatch::from_wire(&body).unwrap();
    assert_eq!(batch.ops, vec![Slot::<String>::new(3).text("try again")]);
}

struct Taken;

impl IntoHandlerFailure for Taken {
    fn into_handler_failure(self, _: HandlerErrorContext) -> HandlerFailure {
        HandlerFailure::response(StatusCode::CONFLICT, "that name is taken")
    }
}

#[tokio::test]
async fn a_declared_failure_response_is_feedback_with_its_status_for_a_document() {
    let app = Router::new().route(
        "/save",
        action(
            interactions(BUILD).on_state_result(SAVE, (), |(): ()| Err::<(), _>(Taken)),
            Native::new("/saved", feedback),
        ),
    );
    let response = app.clone().oneshot(post("text/html")).await.unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert!(response.headers().get(header::LOCATION).is_none());
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    assert_eq!(body, "<p>that name is taken</p>");

    // The runtime receives the declared response itself.
    let response = app.oneshot(post(HEMX_CONTENT_TYPE)).await.unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    assert_eq!(body, "that name is taken");
}

#[tokio::test]
async fn a_native_success_follows_the_last_visit_its_effects_declare() {
    let app = |visit: &'static str| {
        Router::new().route(
            "/save",
            action(
                interactions(BUILD).on(SAVE, move |_| (push("/first"), push(visit))),
                Native::new("/saved", feedback),
            ),
        )
    };
    for location in ["/items/7", "https://elsewhere.example/done"] {
        let response = app(location).oneshot(post("text/html")).await.unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        assert_eq!(response.headers()[header::LOCATION], location);
    }
    for location in ["javascript:alert(1)", "items/7", "//elsewhere.example/"] {
        let response = app(location).oneshot(post("text/html")).await.unwrap();
        assert_eq!(
            response.status(),
            StatusCode::INTERNAL_SERVER_ERROR,
            "{location}"
        );
        assert!(response.headers().get(header::LOCATION).is_none());
    }
}
