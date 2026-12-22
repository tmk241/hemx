#![cfg(feature = "axum")]

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, Method, Response, StatusCode};
use axum::response::{Html, IntoResponse, Redirect};
use axum::routing::{get, post};
use axum::Router;
use hemx_axum::{
    action, interactions, EffectResponse, FailureStatus, HandlerErrorContext, HandlerFailure,
    InteractionForm, IntoHandlerFailure, Native, CONTENT_TYPE,
};
use hemx_core::{BuildFingerprint, Handle, Html as Page, Slot};

async fn effects() -> EffectResponse {
    EffectResponse::new(
        Slot::<()>::new(1).text("ready"),
        BuildFingerprint::from_parts(&[7]),
    )
}

async fn document() -> Html<&'static str> {
    Html("<!doctype html><html><body><main id=app>Ready</main></body></html>")
}

async fn fragment() -> Html<&'static str> {
    Html("<li data-state=open>Write tests</li>")
}

async fn redirect() -> Redirect {
    Redirect::to("/next")
}

async fn rejected() -> impl IntoResponse {
    (StatusCode::UNPROCESSABLE_ENTITY, "invalid title")
}

async fn request_header(headers: HeaderMap) -> String {
    headers
        .get("x-test")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("missing")
        .to_owned()
}

async fn malformed_wire() -> Response<Body> {
    Response::builder()
        .header(header::CONTENT_TYPE, CONTENT_TYPE)
        .body(Body::from(vec![0xff, 0x00, 0x01]))
        .unwrap()
}

async fn form(form: InteractionForm) -> String {
    format!("{}:{}", form.handle_id(), form.value("title").unwrap_or(""))
}

fn router() -> Router {
    Router::new()
        .route("/effects", get(effects))
        .route("/document", get(document))
        .route("/fragment", get(fragment))
        .route("/redirect", get(redirect))
        .route("/rejected", get(rejected))
        .route("/request-header", get(request_header))
        .route("/malformed", get(malformed_wire))
        .route("/form", post(form))
}

#[tokio::test]
async fn inspects_effect_response_from_real_router() {
    let response = hemx_test::axum::get("/effects")
        .send(router())
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.content_type(), Some(CONTENT_TYPE));
    assert!(!response.body().is_empty());
    assert!(response
        .effects()
        .unwrap()
        .updates_text_containing(GeneratedSlot, "ready"));
}

#[tokio::test]
async fn preserves_status_headers_redirects_and_text_errors() {
    let request_header = hemx_test::axum::request(Method::GET, "/request-header")
        .header(
            "x-test".parse().unwrap(),
            HeaderValue::from_static("request"),
        )
        .send(router())
        .await
        .unwrap();
    assert_eq!(request_header.text().unwrap(), "request");

    let redirect = hemx_test::axum::get("/redirect")
        .send(router())
        .await
        .unwrap();
    assert_eq!(redirect.status(), StatusCode::SEE_OTHER);
    assert_eq!(redirect.headers()[header::LOCATION], "/next");
    assert!(redirect.body().is_empty());

    let rejected = hemx_test::axum::get("/rejected")
        .send(router())
        .await
        .unwrap();
    assert_eq!(rejected.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(rejected.text().unwrap(), "invalid title");
}

#[tokio::test]
async fn structurally_inspects_document_and_fragment_responses() {
    let document = hemx_test::axum::get("/document")
        .send(router())
        .await
        .unwrap()
        .html_document()
        .unwrap();
    document.assert_text("main#app", "Ready");

    let fragment = hemx_test::axum::get("/fragment")
        .send(router())
        .await
        .unwrap()
        .html_fragment()
        .unwrap();
    fragment.assert_attribute("li", "data-state", "open");
    fragment.assert_text("li", "Write tests");
}

#[tokio::test]
async fn builds_urlencoded_interaction_forms_from_typed_handles() {
    let response = hemx_test::axum::post("/form")
        .form(
            Handle::<()>::new(17),
            BuildFingerprint(9),
            &[("title", "one & two")],
        )
        .send(router())
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.text().unwrap(), "17:one & two");
}

#[tokio::test]
async fn rejects_unexpected_content_types_and_malformed_wire() {
    let html = hemx_test::axum::get("/document")
        .send(router())
        .await
        .unwrap();
    let wrong_type = html.effects().unwrap_err().to_string();
    assert!(wrong_type.contains("application/hemx"), "{wrong_type}");
    assert!(wrong_type.contains("text/html"), "{wrong_type}");

    let malformed = hemx_test::axum::get("/malformed")
        .send(router())
        .await
        .unwrap()
        .effects()
        .unwrap_err()
        .to_string();
    assert!(
        malformed.contains("invalid Hemx effect response"),
        "{malformed}"
    );
}

#[tokio::test]
async fn enforces_explicit_response_body_limit() {
    let error = hemx_test::axum::get("/document")
        .body_limit(8)
        .send(router())
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("within 8 bytes"), "{error}");
}

#[derive(Clone, Copy)]
struct GeneratedSlot;

impl hemx_core::GeneratedTarget for GeneratedSlot {
    fn __hemx_resource_id(self) -> hemx_core::ResourceId {
        Slot::<()>::new(1).id()
    }
}

const BUILD: BuildFingerprint = BuildFingerprint(9);
const SAVE: Handle<()> = Handle::new(7);
const TAKE: Handle<()> = Handle::new(8);
const BREAK: Handle<()> = Handle::new(9);

enum Failed {
    Taken,
    Broken,
}

impl IntoHandlerFailure for Failed {
    fn into_handler_failure(self, _: HandlerErrorContext) -> HandlerFailure {
        match self {
            Self::Taken => HandlerFailure::refused(
                FailureStatus::new(StatusCode::CONFLICT),
                "This name is taken.",
            ),
            Self::Broken => HandlerFailure::internal("disk 3 is full"),
        }
    }
}

fn actions() -> Router {
    let registry = interactions(BUILD)
        .on(SAVE, |_| Slot::<()>::new(1).text("saved"))
        .on_state_result(TAKE, (), |(): ()| Err::<(), _>(Failed::Taken))
        .on_state_result(BREAK, (), |(): ()| Err::<(), _>(Failed::Broken));
    let native = Native::new("/saved", |_, problem| {
        Page::__rendered(format!("<p role=\"alert\">{problem}</p>"), BUILD)
    });
    Router::new().route("/", action(registry, native))
}

#[tokio::test]
async fn submits_a_generated_form_as_a_document_and_as_the_runtime() {
    let submit = |handle, build| hemx_test::axum::post("/").form(handle, build, &[]);

    let document = submit(SAVE, BUILD).send(actions()).await.unwrap();
    assert_eq!(document.status(), StatusCode::SEE_OTHER);
    assert_eq!(document.headers()[header::LOCATION], "/saved");
    let enhanced = submit(SAVE, BUILD)
        .enhanced()
        .send(actions())
        .await
        .unwrap();
    assert_eq!(enhanced.effects().unwrap().op_count(), 1);
    assert_eq!(enhanced.refusal(), None);

    let refused = submit(TAKE, BUILD)
        .enhanced()
        .send(actions())
        .await
        .unwrap();
    assert_eq!(refused.status(), StatusCode::CONFLICT);
    assert_eq!(refused.refusal(), Some("This name is taken."));
    let broken = submit(BREAK, BUILD)
        .enhanced()
        .send(actions())
        .await
        .unwrap();
    assert_eq!(broken.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(broken.refusal(), None, "a diagnostic is for nobody to read");

    let stale = submit(SAVE, BuildFingerprint(8))
        .enhanced()
        .send(actions())
        .await
        .unwrap();
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    assert_eq!(
        stale.refusal(),
        None,
        "the runtime words a stale page itself"
    );
}
