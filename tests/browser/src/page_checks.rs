use std::collections::BTreeSet;

use serde_json::{json, Value};

use crate::checks::case;

pub fn assert_pages(report: &Value, checked: &mut BTreeSet<String>) {
    let observed = case(report, checked, "page-fragment-same");
    assert_eq!(
        observed,
        &json!({"prevented": [true, false], "target": "place", "path": "/frame",
            "requests": ["/other"], "superseded": true, "text": "one", "navigated": 0,
            "diagnostics": []}),
        "a place on the shown page is the browser's own navigation, and the latest one"
    );

    let observed = case(report, checked, "page-fragment-other");
    assert_eq!(
        observed["arrived"],
        json!({"target": "place", "text": "two", "historyDelta": 1, "marked": true}),
        "the fragment is navigated to natively and the entry stays the root's"
    );
    assert_eq!(
        observed["navigated"],
        json!([
            {"owner": true, "to": "/page-two#place"},
            {"owner": true, "to": "/frame"},
            {"owner": true, "to": "/page-two#place"},
        ])
    );
    assert_eq!(
        observed["requests"],
        json!(["/page-two", "/frame", "/page-two"]),
        "each way back and forth refetches the page once"
    );
    assert_eq!(observed["diagnostics"], json!([]));

    let observed = case(report, checked, "page-leave-cancels");
    assert_eq!(
        observed["kept"], true,
        "precondition: the morph keeps the asking form for the next page"
    );
    assert_eq!(
        observed["aborted"],
        json!({"poll": true, "shell": false, "removed": true}),
        "only requests from inside the replaced content, or of elements that went, end"
    );
    assert_eq!(
        observed["text"], "two",
        "a cancelled request's late answer must not reach the next page"
    );
    assert_eq!(
        observed["posts"],
        json!(["/poll", "/shell", "/frame"]),
        "the scheduled send of the page that was left never starts"
    );
    assert_eq!(observed["busy"], 0);
    assert_eq!(observed["diagnostics"], json!([]));

    let observed = case(report, checked, "reveal-keeps-requests");
    assert_eq!(
        observed,
        &json!({"aborted": false, "kept": "yes", "diagnostics": []}),
        "a list that goes on by itself leaves no page, so no request ends"
    );
    let meanwhile = json!({"asked": ["/film"], "aborted": false});
    let observed = case(report, checked, "reveal-waits-arrived");
    assert_eq!(
        observed,
        &json!({"meanwhile": meanwhile, "asked": ["/film"], "path": "/film", "film": true}),
        "the link a person pressed is followed, and the list left behind asks for nothing"
    );
    let observed = case(report, checked, "reveal-waits-failed");
    assert_eq!(
        observed,
        &json!({"meanwhile": meanwhile, "asked": ["/film", "/list?page=2"], "path": "/frame", "film": false}),
        "a page that did not come leaves the list, which then goes on"
    );

    let observed = case(report, checked, "reveal-same-form");
    assert_eq!(
        observed,
        &json!({"asked": ["/film", "/film/cast?page=2"], "path": "/film"}),
        "what waited on the page left is not sent for the page that came"
    );
    let observed = case(report, checked, "reveal-two-waiting");
    assert_eq!(
        observed,
        &json!({"first": {"count": 2, "aborted": false}, "asked": ["/film", "/a?page=2", "/b?page=2"],
            "aborted": [false, false, false]}),
        "two lists that waited do not cancel each other"
    );
    let observed = case(report, checked, "reveal-given-up");
    assert_eq!(
        observed,
        &json!({"meanwhile": ["/list?page=2", "/film"], "asked": ["/list?page=2", "/film", "/list?page=2"],
            "path": "/frame"}),
        "a list given up for a page that did not come goes on after all"
    );
    let observed = case(report, checked, "reveal-given-up-button");
    assert_eq!(observed, &json!(["/list?page=2", "/film", "/list?page=2"]));
    let observed = case(report, checked, "reveal-place");
    assert_eq!(observed, &json!(false));
    let observed = case(report, checked, "reveal-visit");
    assert_eq!(
        observed,
        &json!(["/list?page=2", "/effects-visit"]),
        "what the server does starts no circle"
    );
    let observed = case(report, checked, "reveal-hidden");
    assert_eq!(
        observed,
        &json!({"asked": ["/film"], "aborted": true}),
        "what waited does not start from a page that is hidden"
    );
    let observed = case(report, checked, "reveal-fails");
    assert_eq!(
        observed,
        &json!({"unloading": false, "text": "list", "asked": ["/list?page=2"],
            "diagnostics": ["Error: HTTP 502"]}),
        "a part that failed throws nobody off the page"
    );
    let observed = case(report, checked, "poll-waits");
    assert_eq!(
        observed,
        &json!({"asked": ["/poll?page=2", "/film"], "aborted": false}),
        "a poll does not take back where a person is going"
    );

    let observed = case(report, checked, "reveal-again");
    assert_eq!(
        observed,
        &json!({"kept": true, "superseded": true, "asked": ["/list?q=a", "/search?q=ab", "/list?q=ab"], "diagnostics": []}),
        "a page sends for what it shows, whatever its elements did before"
    );

    let observed = case(report, checked, "error-source");
    assert_eq!(
        observed,
        &json!([
            {"code": "HEMX_REQUEST_FAILED", "source": "f"},
            {"code": "HEMX_BATCH_FAILED", "source": "g"},
            {"code": "HEMX_BATCH_FAILED", "source": null},
            {"code": "HEMX_BATCH_FAILED", "source": null},
            {"code": "HEMX_REQUEST_FAILED", "source": "go"},
        ])
    );

    let observed = case(report, checked, "control-echo");
    assert_eq!(observed["sent"], "?q=ab&note=n1&flag=on&pick=b&r=y");
    assert_eq!(
        observed,
        &json!({"sent": "?q=ab&note=n1&flag=on&pick=b&r=y", "same": true, "q": "abc", "caret": 1,
            "note": "n12", "flag": false, "pick": "a", "radio": "x",
            "defaults": {"q": "ab", "note": "n1", "flag": true}, "diagnostics": []}),
        "what was entered after the request left is kept; defaults follow the server"
    );
    let observed = case(report, checked, "control-server");
    assert_eq!(
        (&observed["q"], &observed["note"], &observed["caret"]),
        (&json!("AB"), &json!("N1"), &json!(2)),
        "a value the server renders differently from what was sent is the server's, caret at its end"
    );
    assert_eq!(observed["diagnostics"], json!([]));

    let observed = case(report, checked, "search-follows-typing");
    assert_eq!(
        observed,
        &json!({"between": "abc", "queries": ["?q=ab", "?q=abc"], "q": "abc",
            "url": "/search?q=abc", "historyDelta": 0, "diagnostics": []}),
        "the navigating form's next send continues its navigation"
    );

    let observed = case(report, checked, "polling-while-hidden");
    assert_eq!(
        observed,
        &json!({"whileHidden": true, "sentOnReturn": 0, "diagnostics": []}),
        "polling neither pauses for a hidden document nor sends for its return"
    );

    let observed = case(report, checked, "form-on-change");
    assert_eq!(
        observed,
        &json!({"submits": 0, "requests": 1, "method": "POST", "path": "/notify",
            "entries": [["level", "none"], ["note", ""], ["__h", "7"]], "diagnostics": []}),
        "a choice sends the form once, as form.submit() would"
    );

    let observed = case(report, checked, "morph-repeated-resource");
    assert_eq!(
        observed,
        &json!({"accepted": true, "same": true, "values": ["1", "2x"], "refused": false,
            "forms": 2, "diagnostics": 1}),
        "a repeated resource pairs by position; a repeated id is refused unchanged"
    );

    let observed = case(report, checked, "morph-custom-element");
    assert_eq!(
        observed,
        &json!({"accepted": [true, true, true],
            "log": ["until:1", "connected", "until:2", "disconnected"], "diagnostics": 0}),
        "the browser tells a custom element what a morph did to it"
    );
}
