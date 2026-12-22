use std::collections::BTreeSet;

use serde_json::{json, Value};

use crate::checks::case;

/// One `hemx:error` as the probe records it.
fn failure(code: &str, message: &str, status: Value, target: Value, source: Value) -> Value {
    json!({"code": code, "message": message, "status": status, "target": target, "source": source})
}

pub fn assert_answers(report: &Value, checked: &mut BTreeSet<String>) {
    let observed = case(report, checked, "answer-whole-root");
    assert_eq!(
        observed,
        &json!({"seen": ["navigated"], "sameRoot": true, "sameForm": true, "root": "detail",
            "count": "2 unread", "titles": ["b", "b"], "fields": ["b1", "b2"], "title": "Answer"}),
        "no part of the root keeps saying what the page before said"
    );
    let observed = case(report, checked, "answer-fragment");
    assert_eq!(
        observed,
        &json!({"seen": ["navigated"], "around": "stays", "part": "two"})
    );

    let observed = case(report, checked, "answer-part-with-root");
    assert_eq!(
        observed,
        &json!({"seen": ["navigated"], "around": "stays", "part": "two chat"}),
        "a root inside a part is not the page"
    );
    let observed = case(report, checked, "answer-root-in-slot");
    assert_eq!(observed, &json!({"seen": ["navigated"], "text": "two"}));
    let observed = case(report, checked, "answer-nested-request");
    assert_eq!(
        observed,
        &json!({"aborted": false, "kept": true}),
        "a nested root is not replaced, so its requests go on"
    );

    let observed = case(report, checked, "answer-status-own");
    assert_eq!(
        observed,
        &json!({"seen": ["navigated"], "path": "/next", "text": "no such page"}),
        "a page that says 404 is still the page"
    );
    for name in ["foreign", "other-root", "other-element", "unmatched"] {
        let observed = case(report, checked, &format!("answer-native-{name}"));
        // Only the last is a mistake in the page, which its author must hear of.
        let seen = match name {
            "unmatched" => json!([{"code": "HEMX_REQUEST_FAILED", "source": "go"}]),
            _ => json!([]),
        };
        assert_eq!(
            observed,
            &json!({"seen": seen, "landed": "/not-hemx"}),
            "{name}: what this root cannot show, the browser loads"
        );
    }
    let observed = case(report, checked, "answer-refresh-fails");
    assert_eq!(
        observed,
        &json!({"seen": [failure("HEMX_REQUEST_FAILED", "Error: HTTP 502", json!(502), Value::Null, Value::Null)],
            "unloading": false, "keys": ["Z"]}),
        "a refetch nobody asked for keeps the page when it fails"
    );
    let observed = case(report, checked, "answer-refresh-foreign");
    assert_eq!(
        observed,
        &json!({"seen": [failure("HEMX_REQUEST_FAILED",
            "Error: hemx refetch brought no page this root can show", Value::Null, Value::Null, Value::Null)],
            "unloading": false, "keys": ["Z"]}),
        "nor does it reload what it cannot show"
    );

    let general = json!({"text": "Request failed", "hidden": false});
    let observed = case(report, checked, "answer-missing-waiting");
    assert_eq!(
        observed,
        &json!({"seen": [failure("HEMX_MISSING_TARGET",
            "Error: hemx effect target slot 4242 is not on this page",
            Value::Null, json!("slot 4242"), json!("ask"))], "told": general, "text": "one"}),
        "a missing target is reported like every other failure"
    );
    let observed = case(report, checked, "answer-missing-gone");
    assert_eq!(
        observed,
        &json!({"seen": [], "told": {"text": "", "hidden": true}, "text": "told"}),
        "an effect nobody waits for ends quietly, and the others still apply"
    );

    let observed = case(report, checked, "answer-words-refused");
    assert_eq!(
        observed,
        &json!({"seen": [failure("HEMX_REFUSED", "Diese Quelle gibt es schon.", json!(422), Value::Null, json!("ask"))],
            "told": {"text": "Diese Quelle gibt es schon.", "hidden": false}, "requests": 1})
    );
    for (name, status) in [("proxy", 422), ("page", 418)] {
        let observed = case(report, checked, &format!("answer-words-{name}"));
        assert_eq!(
            observed,
            &json!({"seen": [failure("HEMX_REQUEST_FAILED", &format!("Error: HTTP {status}"), json!(status), Value::Null, json!("ask"))],
                "told": {"text": format!("Request failed ({status})"), "hidden": false}, "requests": 1}),
            "{name}: a body that is not the application's words is not quoted"
        );
    }

    let observed = case(report, checked, "answer-words-lost");
    assert_eq!(
        observed,
        &json!({"seen": [failure("HEMX_REQUEST_FAILED", "Error: HTTP 422", json!(422), Value::Null, json!("ask"))],
            "told": {"text": "Request failed (422)", "hidden": false}, "requests": 1}),
        "an answer whose words are lost is still the answer"
    );

    for (status, outcome, rows) in [(200, "applied", "healed"), (502, "error", "Z")] {
        let observed = case(report, checked, &format!("answer-healed-{status}"));
        assert_eq!(
            observed,
            &json!({"before": [], "seen": [[outcome, null, rows], [outcome, "ask", rows]]}),
            "{status}: an answer that needs a refetch ends with it"
        );
    }
    let observed = case(report, checked, "answer-healed-meanwhile");
    assert_eq!(
        observed,
        &json!({"between": 0, "seen": [["applied", "ask", "late"], ["applied", "ask", "late"]], "fetched": 2}),
        "a change the first refetch may have missed gets one more"
    );
    let observed = case(report, checked, "answer-drift-leaving");
    assert_eq!(
        observed,
        &json!({"seen": ["navigated"], "asked": ["/next"], "text": "two"}),
        "a refetch must not cancel the navigation somebody asked for"
    );
    let observed = case(report, checked, "answer-drift-failed-leaving");
    assert_eq!(
        observed,
        &json!({"early": [], "seen": [["error", "go", "Z"], ["applied", null, "healed"], ["applied", "ask", "healed"]]}),
        "rows wait for a page that arrives, not for one that was tried"
    );
    let observed = case(report, checked, "answer-drift-navigation");
    assert_eq!(
        observed,
        &json!({"seen": [["applied", null, "healed"]], "asked": 2})
    );
    let observed = case(report, checked, "answer-drift-place");
    assert_eq!(observed, &json!([["applied", null, "healed"]]));
    let observed = case(report, checked, "answer-lost-gone");
    assert_eq!(
        observed,
        &json!({"codes": ["HEMX_REQUEST_FAILED"], "requests": 2}),
        "a loss that cannot be made good is told"
    );
    let observed = case(report, checked, "answer-missing-rows");
    assert_eq!(
        observed,
        &json!([failure(
            "HEMX_MISSING_TARGET",
            "Error: hemx effect target slot 1 is not on this page",
            Value::Null,
            json!("slot 1"),
            json!("ask")
        )])
    );
    let observed = case(report, checked, "answer-unmatched-here");
    assert_eq!(
        observed,
        &json!({"codes": ["HEMX_REQUEST_FAILED"], "unloading": false, "unsent": "typed"}),
        "the page shown keeps what was not sent"
    );

    let observed = case(report, checked, "answer-applied-again");
    assert_eq!(observed, &json!({"asked": 2}));

    let observed = case(report, checked, "answer-applied");
    assert_eq!(
        observed,
        &json!([
            ["applied", "ask", "first", "/frame"],
            ["applied", "ask", "first", "/frame"],
            ["error", "ask", "first", "/frame"],
            ["applied", null, "second", "/frame"],
            ["applied", null, "third", "/frame"],
            ["navigated", null, "page", "/next"],
            ["applied", "go", "page", "/next"],
        ]),
        "each answer ends in exactly one of applied and error, once everything is in place"
    );

    let observed = case(report, checked, "answer-stream-switch");
    assert_eq!(
        observed,
        &json!({"switched": "one"}),
        "a batch of the stream that was left is not shown"
    );

    let observed = case(report, checked, "answer-stream-late-end");
    assert_eq!(
        observed,
        &json!({"kept": 1, "afterLateEnd": 2, "afterOwnEnd": 2}),
        "an end said for the drawing before is not this one's"
    );
    let observed = case(report, checked, "answer-stream-again");
    assert_eq!(
        observed,
        &json!({"afterEnd": 1, "afterPage": 2, "closed": [true, false], "text": "two"}),
        "only a page drawn anew follows an ended stream's address again"
    );
}
