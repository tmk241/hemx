use super::*;
use hemx_core::interaction::{admits, RequestSite, Submission, SubmissionError};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InteractionFile {
    pub name: String,
    pub file_name: Option<String>,
    pub content_type: Option<String>,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InteractionForm {
    submission: Submission,
    files: Vec<InteractionFile>,
}

/// Optional cumulative payload limits for multipart interaction extraction.
///
/// Install with `axum::Extension(MultipartLimits { text_bytes, file_bytes })`.
/// `text_bytes` counts UTF-8 bytes of **all field names** plus text values;
/// `file_bytes` counts file contents across all parts. Parts without a name are
/// counted too, although they are not stored. Filenames, content types, other
/// headers and multipart framing are excluded: keep Axum's `DefaultBodyLimit`
/// for the whole request. A part with a filename (even an empty one) is a file.
///
/// Equality is allowed; excess returns `InteractionFormRejection::BodyTooLarge`
/// (HTTP 413). Zero forbids bytes in that category. Accepted files still reside
/// in memory: these are payload budgets, not streaming storage, a part-count
/// limit or a hard process-memory ceiling. Without this extension extraction
/// retains only the host's whole-body limit. URL-encoded requests are unaffected.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MultipartLimits {
    pub text_bytes: usize,
    pub file_bytes: usize,
}

/// A validated hemx mutation request.
///
/// Only `application/x-www-form-urlencoded` and `multipart/form-data` are
/// accepted. Body size is intentionally host policy: apply Axum's
/// [`axum::extract::DefaultBodyLimit`] (or a compatible request-body limit)
/// to the mutation route; limit rejections become HTTP 413 before dispatch.
/// Add [`MultipartLimits`] as a request extension for independent cumulative
/// multipart text/name and file-content budgets while reading the body.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InteractionRequest {
    pub(super) form: InteractionForm,
}

pub trait FromInteractionForm: Sized {
    fn from_interaction_form(form: &InteractionForm) -> Result<Self, FormDecodeError>;
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Form<T>(pub T);

impl<T> Form<T> {
    pub fn into_inner(self) -> T {
        self.0
    }
}

impl<T> std::ops::Deref for Form<T> {
    type Target = T;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl<T> FromInteractionForm for T
where
    T: FromForm,
{
    fn from_interaction_form(form: &InteractionForm) -> Result<Self, FormDecodeError> {
        T::from_form_fields(form.fields())
            .map_err(|error| FormDecodeError::new(error.message().to_owned()))
    }
}

impl<T> FromInteractionForm for Form<T>
where
    T: FromForm,
{
    fn from_interaction_form(form: &InteractionForm) -> Result<Self, FormDecodeError> {
        T::from_form_fields(form.fields())
            .map(Self)
            .map_err(|error| FormDecodeError::new(error.message().to_owned()))
    }
}

impl FormDecodeError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

impl InteractionForm {
    pub fn new(handle_id: u32, fields: impl IntoIterator<Item = (String, String)>) -> Self {
        Self::from(Submission::for_handle_id(handle_id, fields))
    }

    pub fn for_handle<I>(
        handle: Handle<I>,
        fields: impl IntoIterator<Item = (String, String)>,
    ) -> Self {
        Self::from(Submission::for_handle(handle, fields))
    }

    /// The protocol view of this form: its handle, build and text fields.
    pub fn submission(&self) -> &Submission {
        &self.submission
    }

    /// The generated handle ID this form was submitted for.
    pub fn handle_id(&self) -> u32 {
        self.submission.handle_id()
    }

    /// The build fingerprint submitted with this form, if present and well formed.
    pub fn build_fingerprint(&self) -> Option<BuildFingerprint> {
        self.submission.build()
    }

    /// Set the submitted build fingerprint, as a generated form would render it.
    pub fn with_build(mut self, fingerprint: BuildFingerprint) -> Self {
        self.submission = self.submission.with_build(fingerprint);
        self
    }

    /// Reject a form rendered by a different build than `current`.
    ///
    /// Registry dispatch calls this before any handler. Applications that read
    /// the form directly must call it themselves; skipping it bypasses the guard.
    pub fn require_build(&self, current: BuildFingerprint) -> Result<(), DispatchRejection> {
        self.submission
            .require_build(current)
            .map_err(|stale| DispatchRejection::StaleBuild {
                expected: stale.expected,
            })
    }

    pub fn parse_urlencoded(body: &[u8]) -> Result<Self, InteractionFormRejection> {
        Ok(Self::from(Submission::parse_urlencoded(body)?))
    }

    /// Parse an already-extracted body with its host whole-body limit.
    ///
    /// For route-configured [`MultipartLimits`] and Fetch Metadata checks, use
    /// `InteractionForm` or `InteractionRequest` as the request extractor instead.
    pub async fn parse_multipart(multipart: Multipart) -> Result<Self, InteractionFormRejection> {
        Self::parse_multipart_with_limits(multipart, None).await
    }

    async fn parse_multipart_with_limits(
        mut multipart: Multipart,
        mut remaining: Option<MultipartLimits>,
    ) -> Result<Self, InteractionFormRejection> {
        let mut fields = Vec::new();
        let mut files = Vec::new();

        while let Some(mut field) = multipart.next_field().await.map_err(extractor_rejection)? {
            if let Some(budget) = &mut remaining {
                consume_budget(&mut budget.text_bytes, field.name().map_or(0, str::len))?;
            }
            let name = field.name().map(str::to_owned);
            let is_file = field.file_name().is_some();
            let mut bytes = Vec::new();
            while let Some(chunk) = field.chunk().await.map_err(extractor_rejection)? {
                // Check before copying or asking the parser for another chunk.
                // The transport/parser may already have buffered incoming data.
                if let Some(budget) = &mut remaining {
                    let available = if is_file {
                        &mut budget.file_bytes
                    } else {
                        &mut budget.text_bytes
                    };
                    consume_budget(available, chunk.len())?;
                }
                if name.is_some() {
                    bytes.extend_from_slice(&chunk);
                }
            }
            let Some(name) = name else {
                continue;
            };
            if is_file {
                files.push(InteractionFile {
                    name,
                    file_name: field.file_name().map(str::to_owned),
                    content_type: field.content_type().map(str::to_owned),
                    bytes,
                });
            } else {
                let value =
                    String::from_utf8(bytes).map_err(|_| InteractionFormRejection::InvalidBody)?;
                fields.push((name, value));
            }
        }

        Ok(Self {
            submission: Submission::from_fields(fields)?,
            files,
        })
    }

    pub fn value(&self, name: &str) -> Option<&str> {
        self.submission.value(name)
    }

    pub fn parse<T>(&self, name: &str) -> Option<T>
    where
        T: std::str::FromStr,
    {
        self.value(name).and_then(|value| value.parse().ok())
    }

    pub fn values<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a str> + 'a {
        self.submission.values(name)
    }

    pub fn fields(&self) -> &[(String, String)] {
        self.submission.fields()
    }

    pub fn files(&self) -> &[InteractionFile] {
        &self.files
    }

    pub fn file(&self, name: &str) -> Option<&InteractionFile> {
        self.files.iter().find(|file| file.name == name)
    }

    pub fn required(&self, name: &str) -> Result<&str, FormDecodeError> {
        self.value(name)
            .ok_or_else(|| FormDecodeError::new(format!("missing form field `{name}`")))
    }

    pub fn parse_required<T>(&self, name: &str) -> Result<T, FormDecodeError>
    where
        T: std::str::FromStr,
    {
        self.required(name)?
            .parse()
            .map_err(|_| FormDecodeError::new(format!("invalid form field `{name}`")))
    }
}

impl IntoResponse for InteractionFormRejection {
    fn into_response(self) -> axum::response::Response {
        let (status, message) = match self {
            Self::CrossSite => (
                StatusCode::FORBIDDEN,
                "hemx interactions are not accepted from another site",
            ),
            Self::UnsupportedMediaType => (
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "hemx interactions require application/x-www-form-urlencoded or multipart/form-data",
            ),
            Self::BodyTooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "hemx interaction body exceeds the host limit"),
            Self::InvalidBody => (StatusCode::BAD_REQUEST, "invalid hemx form body"),
            Self::MissingHandle => (StatusCode::BAD_REQUEST, "missing __h hemx handle field"),
            Self::InvalidHandle => (StatusCode::BAD_REQUEST, "invalid __h hemx handle field"),
        };
        (status, message).into_response()
    }
}

impl<S> FromRequest<S> for InteractionRequest
where
    S: Send + Sync,
{
    type Rejection = InteractionFormRejection;

    async fn from_request(request: Request<Body>, state: &S) -> Result<Self, Self::Rejection> {
        InteractionForm::from_request(request, state)
            .await
            .map(|form| Self { form })
    }
}

impl<S> FromRequest<S> for InteractionForm
where
    S: Send + Sync,
{
    type Rejection = InteractionFormRejection;

    async fn from_request(request: Request<Body>, state: &S) -> Result<Self, Self::Rejection> {
        // Decide on the browser-supplied request context before reading any body.
        check_fetch_site(&request)?;
        match interaction_media_type(request.headers())? {
            InteractionMediaType::Multipart => {
                let limits = request.extensions().get::<MultipartLimits>().copied();
                let multipart = Multipart::from_request(request, state)
                    .await
                    .map_err(extractor_rejection)?;
                Self::parse_multipart_with_limits(multipart, limits).await
            }
            InteractionMediaType::UrlEncoded => {
                let bytes = Bytes::from_request(request, state)
                    .await
                    .map_err(extractor_rejection)?;
                Self::parse_urlencoded(&bytes)
            }
        }
    }
}

/// Reject requests the browser itself marks as cross-site.
///
/// Browsers without `Sec-Fetch-Site` still send `Origin` on a POST: there a
/// request is accepted only when its `Origin` names the host it was sent to.
/// A request with neither header does not come from a browser page (a script
/// or server-side client), which this check is not about.
fn check_fetch_site(request: &Request<Body>) -> Result<(), InteractionFormRejection> {
    // An `Origin` that is not text names no host: it stays in the list, empty,
    // so the rule refuses it.
    let origins: Vec<&str> = request
        .headers()
        .get_all(header::ORIGIN)
        .iter()
        .map(|value| value.to_str().unwrap_or_default())
        .collect();
    let host = request_host(request);
    let site = RequestSite::Http {
        sec_fetch_site: request
            .headers()
            .get("sec-fetch-site")
            .and_then(|value| value.to_str().ok()),
        origins: &origins,
        host: host.as_deref(),
    };
    if admits(&site, request.extensions().get::<AllowSameSite>().is_some()) {
        Ok(())
    } else {
        Err(InteractionFormRejection::CrossSite)
    }
}

impl From<Submission> for InteractionForm {
    fn from(submission: Submission) -> Self {
        Self {
            submission,
            files: Vec::new(),
        }
    }
}

impl From<SubmissionError> for InteractionFormRejection {
    fn from(error: SubmissionError) -> Self {
        match error {
            SubmissionError::InvalidBody => Self::InvalidBody,
            SubmissionError::MissingHandle => Self::MissingHandle,
            SubmissionError::InvalidHandle => Self::InvalidHandle,
        }
    }
}

/// The host (with port) the request was sent to: `Host`, or the authority of
/// an HTTP/2 request.
fn request_host(request: &Request<Body>) -> Option<String> {
    request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .or_else(|| {
            request
                .uri()
                .authority()
                .map(|authority| authority.as_str())
        })
        .map(str::to_owned)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum InteractionMediaType {
    Multipart,
    UrlEncoded,
}

fn interaction_media_type(
    headers: &HeaderMap,
) -> Result<InteractionMediaType, InteractionFormRejection> {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .ok_or(InteractionFormRejection::UnsupportedMediaType)?;
    match content_type
        .split(';')
        .next()
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("multipart/form-data") => Ok(InteractionMediaType::Multipart),
        Some("application/x-www-form-urlencoded") => Ok(InteractionMediaType::UrlEncoded),
        _ => Err(InteractionFormRejection::UnsupportedMediaType),
    }
}

fn consume_budget(remaining: &mut usize, bytes: usize) -> Result<(), InteractionFormRejection> {
    *remaining = remaining
        .checked_sub(bytes)
        .ok_or(InteractionFormRejection::BodyTooLarge)?;
    Ok(())
}

fn extractor_rejection(rejection: impl IntoResponse) -> InteractionFormRejection {
    if rejection.into_response().status() == StatusCode::PAYLOAD_TOO_LARGE {
        InteractionFormRejection::BodyTooLarge
    } else {
        InteractionFormRejection::InvalidBody
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn budgets_cannot_wrap_or_underflow() {
        let mut remaining = usize::MAX;
        consume_budget(&mut remaining, usize::MAX).unwrap();
        assert_eq!(remaining, 0);
        consume_budget(&mut remaining, 0).unwrap();
        assert_eq!(
            consume_budget(&mut remaining, 1),
            Err(InteractionFormRejection::BodyTooLarge)
        );
        assert_eq!(remaining, 0);
    }
}
