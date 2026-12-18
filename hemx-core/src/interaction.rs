//! The interaction protocol, independent of any transport.
//!
//! An adapter (Axum, a Worker, a service worker) only moves bytes: it reads
//! the request's headers and form fields, asks this module what they mean, and
//! writes the answer. Every rule that both ends must agree on lives here once.
//!
//! The steps of answering one submission:
//!
//! 1. [`admits`]: refuse a request that comes, or may come, from another site.
//!    What a request shows of its sender differs between an HTTP server and a
//!    service worker; [`RequestSite`] names both.
//! 2. [`Submission::from_fields`] or [`Submission::parse_urlencoded`]: read the
//!    reserved fields.
//! 3. [`Submission::require_build`]: refuse a form another build rendered (409,
//!    with [`FINGERPRINT_HEADER`] naming the current build).
//! 4. Run the handler for [`Submission::handle_id`], decoding its input with
//!    [`Submission::decode`].
//! 5. Answer: if [`accepts_effects`], the batch's wire bytes as
//!    [`CONTENT_TYPE`] with [`FINGERPRINT_HEADER`]; otherwise a 303 to
//!    [`native_location`].

use alloc::borrow::ToOwned;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use crate::{is_visit_url, BuildFingerprint, Effect, EffectBatch, FormError, FromForm, Handle};

/// Reserved field naming the generated handle a submission is for.
pub const HANDLE_FIELD: &str = "__h";
/// Reserved field carrying the build fingerprint of the page that rendered a form.
pub const BUILD_FIELD: &str = "__b";
/// Request header (`1`) asking for a partial page; echoed on partial responses.
pub const PARTIAL_HEADER: &str = "x-hemx-partial";
/// Response header naming the build that produced a page or batch.
pub const FINGERPRINT_HEADER: &str = "x-hemx-fingerprint";
/// Response header carrying the document title of a partial page.
pub const TITLE_HEADER: &str = "x-hemx-title";
/// Request header carrying an enhanced POST's submission token.
pub const TOKEN_HEADER: &str = "x-hemx-token";
/// Response header (`1`) declaring that the action deduplicates tokens.
pub const LEDGER_HEADER: &str = "x-hemx-ledger";
/// Media type of a canonical effect batch.
pub const CONTENT_TYPE: &str = "application/hemx";
/// SSE event name of a base64url-encoded effect batch.
pub const SSE_EVENT: &str = "hemx";
/// SSE event name that ends a finished stream: the runtime closes it for good.
pub const SSE_END_EVENT: &str = "hemx-end";

/// Why a request body is not a Hemx submission.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SubmissionError {
    /// The body is not valid `application/x-www-form-urlencoded` UTF-8.
    InvalidBody,
    /// No [`HANDLE_FIELD`] was submitted.
    MissingHandle,
    /// [`HANDLE_FIELD`] is not a generated handle ID.
    InvalidHandle,
}

impl core::fmt::Display for SubmissionError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(match self {
            Self::InvalidBody => "invalid hemx form body",
            Self::MissingHandle => "missing __h hemx handle field",
            Self::InvalidHandle => "invalid __h hemx handle field",
        })
    }
}

impl core::error::Error for SubmissionError {}

/// The submitted form was rendered by another build than `expected`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StaleBuild {
    /// The build that answers; send it as [`FINGERPRINT_HEADER`] with the 409.
    pub expected: BuildFingerprint,
}

/// The text fields of one submission and the handle they are for.
///
/// Files are the adapter's: how uploaded bytes are held (memory, a stream, a
/// `Blob`) differs by transport and is not part of the protocol.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Submission {
    handle_id: u32,
    fields: Vec<(String, String)>,
}

impl Submission {
    /// Read the reserved handle field from already decoded form fields.
    pub fn from_fields(
        fields: impl IntoIterator<Item = (String, String)>,
    ) -> Result<Self, SubmissionError> {
        let fields: Vec<(String, String)> = fields.into_iter().collect();
        let handle = fields
            .iter()
            .find_map(|(name, value)| (name == HANDLE_FIELD).then_some(value))
            .ok_or(SubmissionError::MissingHandle)?;
        let handle_id = handle
            .parse::<u32>()
            .map_err(|_| SubmissionError::InvalidHandle)?;
        Ok(Self { handle_id, fields })
    }

    /// Decode an `application/x-www-form-urlencoded` body.
    pub fn parse_urlencoded(body: &[u8]) -> Result<Self, SubmissionError> {
        Self::from_fields(urlencoded_pairs(body)?)
    }

    /// A submission as `handle`'s generated form would send it, without a
    /// build; for tests and adapters that construct requests.
    pub fn for_handle<I>(
        handle: Handle<I>,
        fields: impl IntoIterator<Item = (String, String)>,
    ) -> Self {
        Self::for_handle_id(handle.id().id, fields)
    }

    /// [`Self::for_handle`] for a raw generated handle ID.
    pub fn for_handle_id(
        handle_id: u32,
        fields: impl IntoIterator<Item = (String, String)>,
    ) -> Self {
        Self {
            handle_id,
            fields: fields.into_iter().collect(),
        }
    }

    /// The generated handle ID this submission names.
    pub fn handle_id(&self) -> u32 {
        self.handle_id
    }

    /// Whether this submission comes from `handle`'s generated form or trigger.
    pub fn is<I>(&self, handle: Handle<I>) -> bool {
        self.handle_id == handle.id().id
    }

    /// The submitted build fingerprint, if present and well formed.
    pub fn build(&self) -> Option<BuildFingerprint> {
        self.value(BUILD_FIELD)?.parse().ok().map(BuildFingerprint)
    }

    /// Set the submitted build fingerprint, as a generated form renders it.
    pub fn with_build(mut self, fingerprint: BuildFingerprint) -> Self {
        self.fields.retain(|(name, _)| name != BUILD_FIELD);
        self.fields
            .push((BUILD_FIELD.to_owned(), fingerprint.0.to_string()));
        self
    }

    /// Refuse a form rendered by a different build than `current`, or by none.
    ///
    /// Call it before any handler runs: the page that sent this form may
    /// address resources and fields this build no longer has.
    pub fn require_build(&self, current: BuildFingerprint) -> Result<(), StaleBuild> {
        if self.build() == Some(current) {
            Ok(())
        } else {
            Err(StaleBuild { expected: current })
        }
    }

    /// Every submitted text field in order, reserved fields included.
    pub fn fields(&self) -> &[(String, String)] {
        &self.fields
    }

    /// The first value submitted as `name`.
    pub fn value(&self, name: &str) -> Option<&str> {
        self.fields
            .iter()
            .find_map(|(field, value)| (field == name).then_some(value.as_str()))
    }

    /// Every value submitted as `name`, in order.
    pub fn values<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a str> + 'a {
        self.fields
            .iter()
            .filter_map(move |(field, value)| (field == name).then_some(value.as_str()))
    }

    /// Decode the fields into a generated form model.
    pub fn decode<T: FromForm>(&self) -> Result<T, FormError> {
        T::from_form_fields(&self.fields)
    }
}

fn urlencoded_pairs(body: &[u8]) -> Result<Vec<(String, String)>, SubmissionError> {
    if body.is_empty() {
        return Ok(Vec::new());
    }
    body.split(|byte| *byte == b'&')
        .map(|pair| {
            let equals = pair.iter().position(|byte| *byte == b'=');
            let (name, value) = match equals {
                Some(index) => (&pair[..index], &pair[index + 1..]),
                None => (pair, &[][..]),
            };
            Ok((percent_decode(name)?, percent_decode(value)?))
        })
        .collect()
}

fn percent_decode(input: &[u8]) -> Result<String, SubmissionError> {
    let mut out = Vec::with_capacity(input.len());
    let mut bytes = input.iter().copied();
    while let Some(byte) = bytes.next() {
        match byte {
            b'+' => out.push(b' '),
            b'%' => {
                let high = bytes
                    .next()
                    .and_then(hex)
                    .ok_or(SubmissionError::InvalidBody)?;
                let low = bytes
                    .next()
                    .and_then(hex)
                    .ok_or(SubmissionError::InvalidBody)?;
                out.push(high * 16 + low);
            }
            byte => out.push(byte),
        }
    }
    String::from_utf8(out).map_err(|_| SubmissionError::InvalidBody)
}

fn hex(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Whether a request prefers effects to a document.
///
/// `accept` yields the request's `Accept` header values. Effects must be named
/// explicitly with a nonzero quality, at least as high as any range covering
/// HTML (`text/html`, `text/*`, `*/*`). Wildcards alone never select effects,
/// and `q=0` excludes a type.
pub fn accepts_effects<'a>(accept: impl IntoIterator<Item = &'a str>) -> bool {
    let mut effects = 0u16;
    let mut html = 0u16;
    for range in accept.into_iter().flat_map(|value| value.split(',')) {
        let mut parts = range.split(';');
        let media = parts.next().unwrap_or_default().trim();
        let quality = parts
            .filter_map(|parameter| parameter.split_once('='))
            .find(|(name, _)| name.trim().eq_ignore_ascii_case("q"))
            .map_or(Some(1000), |(_, value)| quality(value.trim()))
            .unwrap_or(0);
        if media.eq_ignore_ascii_case(CONTENT_TYPE) {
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

/// What a request says about the site that sent it, which depends on where
/// the request is answered.
#[derive(Clone, Copy, Debug)]
pub enum RequestSite<'a> {
    /// A request as an HTTP server receives it, with the headers the browser
    /// adds on the way to the network.
    Http {
        /// The `Sec-Fetch-Site` header, if the browser sent one.
        sec_fetch_site: Option<&'a str>,
        /// Every `Origin` header value of the request, in order.
        origins: &'a [&'a str],
        /// The host (with port) the request was sent to: `Host`, or the
        /// authority of an HTTP/2 request.
        host: Option<&'a str>,
    },
    /// A request as a service worker's `fetch` event shows it. The browser
    /// adds `Sec-Fetch-Site` and `Origin` only after the worker, so no header
    /// there says where a request comes from. What the worker does know: a
    /// request that is no navigation was made by a page it controls, which is
    /// a page of its own origin; a navigation (a link followed or a form
    /// submitted to a URL in its scope) may come from any site.
    ServiceWorker {
        /// Whether the request's `mode` is `navigate`.
        navigation: bool,
    },
}

/// Whether an interaction may run for a request from `site`.
///
/// Over HTTP, a request the browser marks `cross-site` never may; `same-site`
/// (a sibling subdomain) only when `allow_same_site`. Browsers without
/// `Sec-Fetch-Site` still send `Origin` on a POST: there a request is admitted
/// only when its single `Origin` names the host it was sent to. A request with
/// neither header does not come from a browser page (a script or server-side
/// client), which this check is not about.
///
/// In a service worker only a request that is no navigation may: it comes from
/// the application's own page. A form that navigates to the worker cannot be
/// told from another site's, so it must change nothing; an application served
/// by a service worker sends its actions enhanced, as requests of its page.
/// `allow_same_site` has no meaning there.
///
/// This is not an authorization or session check.
pub fn admits(site: &RequestSite<'_>, allow_same_site: bool) -> bool {
    match *site {
        RequestSite::ServiceWorker { navigation } => !navigation,
        RequestSite::Http {
            sec_fetch_site: Some("cross-site"),
            ..
        } => false,
        RequestSite::Http {
            sec_fetch_site: Some("same-site"),
            ..
        } => allow_same_site,
        RequestSite::Http {
            sec_fetch_site: Some(_),
            ..
        } => true,
        RequestSite::Http {
            sec_fetch_site: None,
            origins,
            host,
        } => match origins {
            [] => true,
            [origin] => host.is_some_and(|host| same_authority(origin, host)),
            _ => false,
        },
    }
}

/// Whether a serialized `Origin` (`scheme://host[:port]`) names `authority`:
/// the same host, ASCII case-insensitively, and the same port, where an omitted
/// port is the default of the origin's scheme. `null` and other schemes never do.
fn same_authority(origin: &str, authority: &str) -> bool {
    let Some((scheme, origin_authority)) = origin.split_once("://") else {
        return false;
    };
    let default_port = if scheme.eq_ignore_ascii_case("https") {
        443
    } else if scheme.eq_ignore_ascii_case("http") {
        80
    } else {
        return false;
    };
    match (
        host_and_port(origin_authority, default_port),
        host_and_port(authority, default_port),
    ) {
        (Some(origin), Some(requested)) => origin == requested,
        _ => false,
    }
}

/// An authority split into its lowercased host (IPv6 kept in brackets) and
/// port; `None` when it is not a plain `host[:port]`.
fn host_and_port(authority: &str, default_port: u16) -> Option<(String, u16)> {
    if authority.is_empty() || authority.contains(['/', '?', '#', '@', ' ']) {
        return None;
    }
    let (host, port) = match authority.strip_prefix('[') {
        Some(bracketed) => {
            let (address, rest) = bracketed.split_once(']')?;
            (format!("[{address}]"), rest)
        }
        None => match authority.split_once(':') {
            Some((host, _)) => (host.to_owned(), &authority[host.len()..]),
            None => (authority.to_owned(), ""),
        },
    };
    let port = match port.strip_prefix(':') {
        None if port.is_empty() => default_port,
        Some(digits) if !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()) => {
            digits.parse().ok()?
        }
        _ => return None,
    };
    (!host.is_empty() && host != "[]").then(|| (host.to_ascii_lowercase(), port))
}

/// A batch's last Visit is not something a document can be redirected to.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvalidVisit {
    /// The offending Visit URL.
    pub url: String,
}

impl core::fmt::Display for InvalidVisit {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(
            f,
            "the action's Visit `{}` is neither a same-origin path nor an HTTP(S) URL",
            self.url
        )
    }
}

impl core::error::Error for InvalidVisit {}

/// Where a successful native submission is redirected (303).
///
/// A document follows the last [`Effect::Visit`] the handler's effects declare
/// (where its result lives, such as a created item's page), exactly as the
/// browser runtime would, else `fallback`. The location is never taken from
/// the request.
pub fn native_location<'a>(
    batch: &'a EffectBatch,
    fallback: &'a str,
) -> Result<&'a str, InvalidVisit> {
    let visit = batch.ops.iter().rev().find_map(|effect| match effect {
        Effect::Visit { url, .. } => Some(url.as_str()),
        _ => None,
    });
    match visit {
        None => Ok(fallback),
        // The codec's rule: what the runtime would navigate to, a document can.
        Some(url) if is_visit_url(url) => Ok(url),
        Some(url) => Err(InvalidVisit {
            url: url.to_owned(),
        }),
    }
}
