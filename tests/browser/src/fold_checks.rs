use std::collections::BTreeSet;

use serde_json::{json, Value};

use crate::checks::case;

pub fn assert_folds(report: &Value, checked: &mut BTreeSet<String>) {
    let observed = case(report, checked, "fold-person");
    assert_eq!(
        observed,
        &json!({
            "states": [
                [true, false, false], // Opened, closed and never touched: as the person left them.
                [true, false, false],
                [true, false, true], // The markup of each changed: `b` closes, `a` and `c` open.
                [false, false, true], // Now only that of `a` changed.
            ],
            "quiet": 0,
            "text": "five",
        }),
        "a fold is the person's until the server's markup for it changes"
    );
    let observed = case(report, checked, "fold-brought");
    assert_eq!(
        observed,
        &json!([true, false]),
        "also one that an update brought"
    );

    let observed = case(report, checked, "fold-page");
    assert_eq!(
        observed["filtered"],
        json!({"open": true, "top": 40, "focus": ""}),
        "a form at work goes on where it is, also without the focus"
    );
    assert_eq!(
        (&observed["menu"], &observed["filter"]),
        (&json!(false), &json!(false)),
        "another page arrives as the server renders it"
    );
    assert_eq!(observed["asked"], json!(["GET /found", "GET /two"]));

    let observed = case(report, checked, "fold-press");
    assert_eq!(
        observed,
        &json!({"typing": [true, true], "pressed": [true, false]}),
        "a press is over with its answer, for the fold around it alone"
    );

    let observed = case(report, checked, "fold-search");
    assert_eq!(
        observed,
        &json!({"menu": false, "focus": "q"}),
        "a search sent with Enter keeps its field, not the menu beside it"
    );
    let observed = case(report, checked, "fold-no-press");
    assert_eq!(observed, &json!([true, true]));
    let observed = case(report, checked, "fold-lazy");
    assert_eq!(observed, &json!(true));
    let observed = case(report, checked, "fold-items");
    assert_eq!(
        observed,
        &json!({"same": "a", "came": "", "swapped": "", "sorted": "", "beside": "a", "grown": "a",
            "fewer": "season", "none": "season"}),
        "an open question must not become one about another item"
    );
    let observed = case(report, checked, "fold-rows");
    assert_eq!(
        observed,
        &json!({"closed": true, "opened": false, "text": "two"})
    );
    let observed = case(report, checked, "fold-template");
    assert_eq!(observed, &json!(false));
    for name in ["stream", "visit", "drift"] {
        let observed = case(report, checked, &format!("dialog-answer-{name}"));
        assert_eq!(
            observed,
            &json!([true, false]),
            "{name}: the answer to a press closes its dialog, however it arrives"
        );
    }

    for (name, text) in [("press", "updated"), ("page", "updated")] {
        let observed = case(report, checked, &format!("dialog-{name}"));
        assert_eq!(
            observed["updated"],
            json!({"open": true, "modal": true, "usable": false, "text": text}),
            "{name}: an update leaves a dialog open and modal"
        );
        assert_eq!(
            observed["after"],
            json!({"open": false, "modal": false, "usable": true}),
            "{name}: a closed dialog gives the page back"
        );
        assert_eq!(observed["diagnostics"], json!([]));
    }
}
