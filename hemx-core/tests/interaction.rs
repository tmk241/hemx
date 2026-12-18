//! The transport-neutral interaction protocol, through its public API.

use hemx_core::interaction::{
    accepts_effects, admits, native_location, InvalidVisit, RequestSite, StaleBuild, Submission,
    SubmissionError,
};
use hemx_core::{
    push, replace, BuildFingerprint, Effect, EffectBatch, Handle, HistoryMode, IntoEffect, Slot,
};

fn field(name: &str, value: &str) -> (String, String) {
    (name.to_owned(), value.to_owned())
}

#[test]
fn a_submission_names_its_handle_and_build_through_reserved_fields() {
    let submission =
        Submission::parse_urlencoded(b"title=a+b%2Fc&__h=7&__b=42&tag=x&tag=y").unwrap();
    assert_eq!(submission.handle_id(), 7);
    assert!(submission.is(Handle::<()>::new(7)));
    assert!(!submission.is(Handle::<()>::new(8)));
    assert_eq!(submission.build(), Some(BuildFingerprint(42)));
    assert_eq!(submission.value("title"), Some("a b/c"));
    assert_eq!(submission.values("tag").collect::<Vec<_>>(), ["x", "y"]);
    assert_eq!(submission.require_build(BuildFingerprint(42)), Ok(()));
    assert_eq!(
        submission.require_build(BuildFingerprint(43)),
        Err(StaleBuild {
            expected: BuildFingerprint(43)
        })
    );

    // A form without a build was not rendered by this build either.
    let unbuilt = Submission::from_fields([field("__h", "7")]).unwrap();
    assert!(unbuilt.require_build(BuildFingerprint(42)).is_err());
    assert_eq!(
        unbuilt
            .with_build(BuildFingerprint(42))
            .require_build(BuildFingerprint(42)),
        Ok(())
    );

    assert_eq!(
        Submission::from_fields([field("title", "x")]),
        Err(SubmissionError::MissingHandle)
    );
    for handle in ["", "-1", "x", "4294967296"] {
        assert_eq!(
            Submission::from_fields([field("__h", handle)]),
            Err(SubmissionError::InvalidHandle),
            "{handle}"
        );
    }
}

#[test]
fn urlencoded_bodies_decode_standard_escapes_and_reject_malformed_input() {
    let decoded = Submission::parse_urlencoded(
        b"__h=1&empty=&space=+&slash=%2f&digit=%39&upper=%4A&lower=%4a&repeat=1&repeat=2&bare&utf=%E2%9C%93&a+b%2Fc=x",
    )
    .unwrap();
    assert_eq!(
        decoded.fields(),
        [
            field("__h", "1"),
            field("empty", ""),
            field("space", " "),
            field("slash", "/"),
            field("digit", "9"),
            field("upper", "J"),
            field("lower", "J"),
            field("repeat", "1"),
            field("repeat", "2"),
            field("bare", ""),
            field("utf", "\u{2713}"),
            field("a b/c", "x"),
        ]
    );
    assert_eq!(
        Submission::parse_urlencoded(b""),
        Err(SubmissionError::MissingHandle)
    );
    for malformed in [
        &b"__h=1&bad=%"[..],
        b"__h=1&bad=%0",
        b"__h=1&bad=%gg",
        b"__h=1&bad=%0g",
        b"__h=1&%gg=value",
        b"__h=1&bad=%FF",
    ] {
        assert_eq!(
            Submission::parse_urlencoded(malformed),
            Err(SubmissionError::InvalidBody)
        );
    }
}

#[test]
fn effects_are_chosen_only_when_named_at_least_as_strongly_as_html() {
    for (accept, effects) in [
        (&["application/hemx, text/html"][..], true),
        (&["application/hemx"], true),
        (&["APPLICATION/HEMX;q=0.5, text/html;q=0.5"], true),
        (&["text/html", "application/hemx"], true),
        (&["application/hemx;q=0.9, text/html"], false),
        (&["application/hemx;q=0"], false),
        (&["application/hemx;q=0.5, */*"], false),
        (&["application/hemx;q=2"], false),
        (&["application/hemx;q=0.1234"], false),
        (&["text/html"], false),
        (&["*/*"], false),
        (&[], false),
    ] {
        assert_eq!(
            accepts_effects(accept.iter().copied()),
            effects,
            "{accept:?}"
        );
    }
}

#[test]
fn only_requests_from_the_requested_site_are_admitted() {
    let site = |sec_fetch_site, origins, host| RequestSite::Http {
        sec_fetch_site,
        origins,
        host,
    };
    for (fetch_site, allow_same_site, admitted) in [
        ("cross-site", false, false),
        ("cross-site", true, false),
        ("same-site", false, false),
        ("same-site", true, true),
        ("same-origin", false, true),
        ("none", false, true),
    ] {
        assert_eq!(
            admits(&site(Some(fetch_site), &[], None), allow_same_site),
            admitted,
            "{fetch_site}"
        );
    }
    // Fetch Metadata decides alone when present.
    assert!(admits(
        &site(
            Some("same-origin"),
            &["https://evil.example"],
            Some("app.example")
        ),
        false
    ));

    for (origins, host, admitted) in [
        (&[][..], Some("app.example"), true),
        (&["https://app.example"], Some("app.example"), true),
        (&["https://APP.example:443"], Some("app.example"), true),
        (&["http://app.example"], Some("app.example:80"), true),
        (&["http://app.example:8080"], Some("app.example:8080"), true),
        (&["http://[::1]:3000"], Some("[::1]:3000"), true),
        (&["https://app.example"], Some("app.example:8443"), false),
        (&["https://evil.example"], Some("app.example"), false),
        (
            &["https://app.example.evil.example"],
            Some("app.example"),
            false,
        ),
        (&["null"], Some("app.example"), false),
        (&["file://app.example"], Some("app.example"), false),
        (&["https://app.example"], None, false),
        (
            &["https://app.example", "https://app.example"],
            Some("app.example"),
            false,
        ),
    ] {
        assert_eq!(
            admits(&site(None, origins, host), true),
            admitted,
            "{origins:?} -> {host:?}"
        );
    }
}

/// A service worker sees neither `Sec-Fetch-Site` nor `Origin`; as an HTTP
/// request without them, any site's form would be admitted.
#[test]
fn a_service_worker_admits_only_requests_of_its_own_pages() {
    for allow_same_site in [false, true] {
        assert!(admits(
            &RequestSite::ServiceWorker { navigation: false },
            allow_same_site
        ));
        assert!(!admits(
            &RequestSite::ServiceWorker { navigation: true },
            allow_same_site
        ));
    }
    // The mistake the worker's own kind of site rules out: its header-less
    // navigation read as an HTTP request passes.
    assert!(admits(
        &RequestSite::Http {
            sec_fetch_site: None,
            origins: &[],
            host: Some("app.example"),
        },
        false
    ));
}

#[test]
fn a_native_answer_follows_the_last_valid_visit_or_the_fallback() {
    let fingerprint = BuildFingerprint(1);
    let none = Slot::<()>::new(1).text("saved").into_batch(fingerprint);
    assert_eq!(native_location(&none, "/"), Ok("/"));

    let visits = (push("/first"), replace("/items/7")).into_batch(fingerprint);
    assert_eq!(native_location(&visits, "/"), Ok("/items/7"));

    // A batch built by hand may carry a URL the codec would reject.
    let invalid = EffectBatch {
        ops: vec![Effect::Visit {
            url: "javascript:alert(1)".to_owned(),
            history: HistoryMode::Push,
        }],
        ..none
    };
    assert_eq!(
        native_location(&invalid, "/"),
        Err(InvalidVisit {
            url: "javascript:alert(1)".to_owned()
        })
    );
}
