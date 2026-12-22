//! How a handler says that it did not do what was asked.
//!
//! Three things are easily mixed up and are kept apart by type: words for the
//! person who asked ([`RefusalText`]), a note for whoever runs the application
//! ([`Diagnostic`]), and a status that must not claim success
//! ([`FailureStatus`]).

use std::fmt;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use hemx_core::{BuildFingerprint, EffectBatch, IntoEffect};

use crate::{fingerprint_header, EffectResponse, FINGERPRINT_HEADER};

/// Words for the person who asked, in their language: why it was not done.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RefusalText(String);

/// A note for whoever runs the application. No page shows it by itself.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Diagnostic(String);

macro_rules! text {
    ($name:ident) => {
        impl $name {
            pub fn new(text: impl Into<String>) -> Self {
                Self(text.into())
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }
    };
}
text!(RefusalText);
text!(Diagnostic);

/// The status of an answer that is no success: 4xx or 5xx.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FailureStatus(StatusCode);

/// The status given for a failure is not one of a failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct NotAFailure(pub StatusCode);

impl fmt::Display for NotAFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "HTTP status {} does not say that a request failed",
            self.0
        )
    }
}

impl std::error::Error for NotAFailure {}

impl FailureStatus {
    /// A status known when the application is written. In a `const` a status
    /// that is no failure does not compile.
    ///
    /// ```
    /// use axum::http::StatusCode;
    /// use hemx_axum::FailureStatus;
    /// const TAKEN: FailureStatus = FailureStatus::new(StatusCode::CONFLICT);
    /// assert_eq!(TAKEN.get(), StatusCode::CONFLICT);
    /// ```
    ///
    /// ```compile_fail
    ///
    /// const DONE: hemx_axum::FailureStatus = hemx_axum::FailureStatus::new(axum::http::StatusCode::OK);
    /// ```
    ///
    /// # Panics
    ///
    /// If `status` is neither 4xx nor 5xx. Use `TryFrom` for a computed one.
    pub const fn new(status: StatusCode) -> Self {
        assert!(
            status.as_u16() >= 400 && status.as_u16() < 600,
            "a failure needs a 4xx or 5xx status"
        );
        Self(status)
    }

    pub const fn get(self) -> StatusCode {
        self.0
    }
}

impl TryFrom<StatusCode> for FailureStatus {
    type Error = NotAFailure;

    fn try_from(status: StatusCode) -> Result<Self, NotAFailure> {
        if status.is_client_error() || status.is_server_error() {
            Ok(Self(status))
        } else {
            Err(NotAFailure(status))
        }
    }
}

/// What a handler answers instead of a result.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum HandlerFailure {
    /// Refused in words. The browser runtime shows `text` in the page's error
    /// outlet and reports it as `HEMX_REFUSED`; a document gets it through its
    /// feedback page.
    Refused {
        status: FailureStatus,
        text: RefusalText,
    },
    /// Refused where it happened: `batch` draws the refusal into the page for
    /// the browser runtime. A document cannot run effects and gets `text`.
    RefusedOnPage {
        text: RefusalText,
        batch: EffectBatch,
    },
    /// The application itself failed (500). The person learns only that it
    /// did; the diagnostic is in the response body, for the log and the
    /// developer tools.
    Internal(Diagnostic),
}

impl HandlerFailure {
    pub fn refused(status: FailureStatus, text: impl Into<String>) -> Self {
        Self::Refused {
            status,
            text: RefusalText::new(text),
        }
    }

    pub fn refused_on_page(
        text: impl Into<String>,
        effects: impl IntoEffect,
        context: HandlerErrorContext,
    ) -> Self {
        Self::RefusedOnPage {
            text: RefusalText::new(text),
            batch: effects.into_batch(context.fingerprint),
        }
    }

    pub fn internal(diagnostic: impl Into<String>) -> Self {
        Self::Internal(Diagnostic::new(diagnostic))
    }

    /// The answer for the browser runtime. Only a refusal names `build`: that
    /// is how the runtime knows words for a person from any other error body,
    /// such as a proxy's.
    pub(crate) fn into_enhanced(self, build: BuildFingerprint) -> Response {
        match self {
            Self::Refused { status, text } => {
                let mut response = (status.get(), text.0).into_response();
                response
                    .headers_mut()
                    .insert(FINGERPRINT_HEADER, fingerprint_header(build));
                response
            }
            Self::RefusedOnPage { batch, .. } => EffectResponse { batch }.into_response(),
            Self::Internal(diagnostic) => {
                (StatusCode::INTERNAL_SERVER_ERROR, diagnostic.0).into_response()
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct HandlerErrorContext {
    pub handle_id: u32,
    pub fingerprint: BuildFingerprint,
}

pub trait IntoHandlerFailure {
    fn into_handler_failure(self, context: HandlerErrorContext) -> HandlerFailure;
}

/// Why a native submission gets its feedback page. Each case can be worded in
/// the person's language; as text, only a refusal speaks for itself.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Problem<'a> {
    /// The submitted fields do not decode into the handler's input. `reason`
    /// is a form value's own parse error, or English from Hemx.
    InvalidInput { reason: &'a str },
    /// The handler refused, in words for the person.
    Refused(&'a RefusalText),
    /// The application failed. The diagnostic is not for the person.
    Failed(&'a Diagnostic),
}

/// English where the application words nothing itself; a diagnostic is never
/// part of it.
impl fmt::Display for Problem<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput { reason } => f.write_str(reason),
            Self::Refused(text) => f.write_str(text.as_str()),
            Self::Failed(_) => f.write_str("the action could not be completed"),
        }
    }
}
