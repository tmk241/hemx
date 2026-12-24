use std::collections::BTreeSet;

use serde_json::{json, Value};

use crate::checks::case;

pub fn assert_arrival(report: &Value, checked: &mut BTreeSet<String>) {
    let observed = case(report, checked, "arrival-scroll");
    assert_eq!(
        observed["samePage"], 2500,
        "the page already shown stays where it stands"
    );
    assert_eq!(
        observed["byLink"], 0,
        "another page shows from its top, as a loaded page does"
    );
    assert_eq!(
        (&observed["back"], &observed["forward"]),
        (&json!(2500), &json!(400)),
        "a page reached through history stands where it was left"
    );
    assert_eq!(
        observed["backAgain"], 2500,
        "a place is kept each time its entry is left"
    );
    assert_eq!(
        observed["noSuchPlace"], 0,
        "a place the page does not have leaves it at its top"
    );
    assert_eq!(observed["placeIsNearTop"], true, "precondition: {observed}");
    assert_eq!(
        observed["backFromPlace"], 2500,
        "a place on the page is the browser's entry; its window place is not the page's"
    );
    assert_eq!(observed["diagnostics"], json!([]));

    let observed = case(report, checked, "arrival-revealed");
    assert_eq!(
        observed,
        &json!({"stays": true, "focused": "body", "marked": true, "search": "?page=2", "entries": 0,
            "diagnostics": []}),
        "a page nobody asked for by hand leaves the window and the focus where they are"
    );

    let observed = case(report, checked, "arrival-autofocus");
    assert_eq!(
        observed,
        &json!({"byLink": "first", "throughHistory": "shell", "placeTakesNoAutofocus": true,
            "ownForm": "q", "ownFormStays": true, "diagnostics": []}),
        "only a page that arrives by navigation, at no place, is given its autofocus element"
    );

    let observed = case(report, checked, "island-in-link");
    assert_eq!(
        observed,
        &json!({"prevented": {"glyph": false, "own": true, "control": false, "inner": true},
            "kept": {"posts": ["7"], "pages": [], "dragged": ""},
            "posts": ["7"], "pages": ["/two"], "path": "/two", "diagnostics": []}),
        "only a press that activates nothing in an island counts for the link or trigger around it"
    );

    for name in ["leave-with-focus-native", "leave-with-focus-unavailable"] {
        let observed = case(report, checked, name);
        if name.ends_with("unavailable") {
            assert_eq!(observed["capability"], "undefined", "{name}");
        }
        assert_eq!(
            (
                &observed["path"],
                &observed["order"],
                &observed["text"],
                &observed["diagnostics"]
            ),
            (
                &json!("/two"),
                &json!(["b", "a", "text"]),
                &json!("B2"),
                &json!([])
            ),
            "{name}: the next page arrives whatever the page being left holds"
        );
        assert_eq!(observed["same"], true, "{name}");
        // Moved natively the button keeps its focus; put in again it has none.
        assert_eq!(
            observed["focused"],
            observed["capability"] == "function",
            "{name}"
        );
    }
}
