use super::*;
use crate::artifact::{event_tokens, static_attr, unkeyed_generated_target_diagnostic_for_scope};

pub(super) fn reject_selector_target_attrs(
    path: &Path,
    attrs: &[SurfaceAttribute],
) -> io::Result<()> {
    for attr in attrs {
        let name = attr.name.as_str();
        if matches!(name, "data-hemx-target" | "data-hemx-select") {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "{}: `{name}` is selector-style targeting; hemx uses generated resources instead. Add data-hemx-slot to the local element and return an effect for that generated slot.",
                    path.display()
                ),
            ));
        }
    }
    Ok(())
}

pub(super) fn reject_unknown_hemx_attrs(path: &Path, attrs: &[SurfaceAttribute]) -> io::Result<()> {
    for attr in attrs {
        let name = attr.name.as_str();
        if name == "data-hemx-ws" {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "{}: `data-hemx-ws` was removed; Hemx streams server updates with `data-hemx-sse`. An application that needs a WebSocket owns it and passes canonical batches to `window.hemx.applyBatch`",
                    path.display()
                ),
            ));
        }
        if name.starts_with("data-hemx-")
            && !known_hemx_attr(name)
            && !name.starts_with(crate::artifact::HANDLE_PARAM_PREFIX)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "{}: unknown hemx attribute `{name}`; check the spelling or use a non-hemx data-* attribute for app-specific metadata",
                    path.display()
                ),
            ));
        }
    }
    Ok(())
}

/// Resource names are resolved while templates compile, so they must be literal.
pub(super) fn reject_dynamic_resource_attrs(
    path: &Path,
    attrs: &[SurfaceAttribute],
) -> io::Result<()> {
    for attr in attrs
        .iter()
        .filter(|attr| attr.origin == AttributeOrigin::Dynamic)
    {
        let name = attr.name.as_str();
        // A root must be static too: the build stamps it with its fingerprint.
        if matches!(
            name,
            "data-hemx-slot"
                | "data-hemx-collection"
                | "data-hemx-handle"
                | "data-hemx-form"
                | "data-hemx-root"
        ) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "{}: `+{name}` must be a static name; Hemx resolves generated resources when the template compiles, so write `{name}=\"name\"`",
                    path.display()
                ),
            ));
        }
    }
    Ok(())
}

pub(super) fn known_hemx_attr(name: &str) -> bool {
    matches!(
        name,
        "data-hemx-root"
            | "data-hemx-sse"
            | "data-hemx-handle"
            | "data-hemx-slot"
            | "data-hemx-collection"
            | "data-hemx-form"
            | "data-hemx-key"
            | "data-hemx-on"
            | "data-hemx-pending-class"
            | "data-hemx-indicator"
            | "data-hemx-confirm"
            | "data-hemx-timeout"
            | "data-hemx-debounce"
            | "data-hemx-throttle"
            | "data-hemx-every"
            | "data-hemx-revealed"
            | "data-hemx-revealed-ahead"
            | "data-hemx-disable-while-pending"
            | "data-hemx-policy"
            | "data-hemx-history"
            | "data-hemx-boost"
            | "data-hemx-error-for"
            | "data-hemx-error"
            | "data-hemx-island"
    )
}

pub(super) fn reject_invalid_hemx_attr_values(
    path: &Path,
    attrs: &[SurfaceAttribute],
) -> io::Result<()> {
    for attr in attrs
        .iter()
        .filter(|attr| attr.origin == AttributeOrigin::Static)
    {
        let value = attr.value.as_deref().unwrap_or("");
        match attr.name.as_str() {
            "data-hemx-policy" if !valid_policy(value) => {
                return Err(invalid_hemx_value(
                    path,
                    &attr.name,
                    value,
                    "expected one of `latest`, `queue`, `drop`, or `parallel`",
                ));
            }
            "data-hemx-history" if !matches!(value.trim(), "" | "push" | "replace") => {
                return Err(invalid_hemx_value(
                    path,
                    &attr.name,
                    value,
                    "expected `push`, `replace`, or empty for the default push behavior",
                ));
            }
            "data-hemx-on" if !valid_event_list(value) => {
                return Err(invalid_hemx_value(
                    path,
                    &attr.name,
                    value,
                    "expected runtime-supported events: `click`, `submit`, `input`, `change`, `keydown`, `dragstart`, `dragover`, or `drop`",
                ));
            }
            "data-hemx-confirm" if value.trim().is_empty() => {
                return Err(invalid_hemx_value(
                    path,
                    &attr.name,
                    value,
                    "expected a non-empty confirmation message",
                ));
            }
            "data-hemx-sse" if value.trim().is_empty() => {
                return Err(invalid_hemx_value(
                    path,
                    &attr.name,
                    value,
                    "expected a non-empty same-origin SSE URL",
                ));
            }
            "data-hemx-revealed-ahead"
                if !value
                    .trim()
                    .parse::<f64>()
                    .ok()
                    .is_some_and(|value| value.is_finite() && value >= 0.0) =>
            {
                return Err(invalid_hemx_value(
                    path,
                    &attr.name,
                    value,
                    "expected a non-negative number of viewports",
                ));
            }
            "data-hemx-timeout" if !valid_timeout(value) => {
                return Err(invalid_hemx_value(
                    path,
                    &attr.name,
                    value,
                    "expected positive whole milliseconds like `250`/`250ms` or seconds like `120s`, within 1..2147483647ms",
                ));
            }
            "data-hemx-debounce" | "data-hemx-throttle" | "data-hemx-every"
                if !valid_duration(value) =>
            {
                return Err(invalid_hemx_value(
                    path,
                    &attr.name,
                    value,
                    "expected milliseconds like `250`/`250ms` or seconds like `1s`",
                ));
            }
            _ => {}
        }
    }
    Ok(())
}

pub(super) fn reject_invalid_hemx_attr_placement(
    path: &Path,
    tag: &str,
    attrs: &[SurfaceAttribute],
) -> io::Result<()> {
    // These declarations all lower to the single data-hemx-resource marker.
    // Handles lower to data-hemx-action, so action + form remains valid.
    for (first, second) in [
        ("data-hemx-slot", "data-hemx-collection"),
        ("data-hemx-slot", "data-hemx-form"),
        ("data-hemx-collection", "data-hemx-form"),
    ] {
        if has_attr(attrs, first) && has_attr(attrs, second) {
            return Err(invalid_hemx_placement(
                path,
                second,
                &format!(
                    "an element cannot declare both `{first}` and `{second}`; both lower to the single `data-hemx-resource` marker; use separate elements"
                ),
            ));
        }
    }
    if has_attr(attrs, "data-hemx-collection")
        && matches!(
            tag,
            "area"
                | "base"
                | "br"
                | "col"
                | "embed"
                | "hr"
                | "img"
                | "input"
                | "link"
                | "meta"
                | "param"
                | "source"
                | "track"
                | "wbr"
        )
    {
        return Err(invalid_hemx_placement(
            path,
            "data-hemx-collection",
            "expected a non-void element that can contain rows",
        ));
    }
    // Boost enhances links and GET forms that work without JavaScript; a POST
    // form is enhanced only as a generated action.
    if has_attr(attrs, "data-hemx-boost") {
        let real_link = tag == "a"
            && has_attr(attrs, "href")
            && !static_attr(attrs, "href").is_some_and(|href| href.trim().is_empty());
        let post_form = tag == "form"
            && static_attr(attrs, "method")
                .is_some_and(|method| !method.trim().eq_ignore_ascii_case("get"));
        if (tag == "a" && !real_link) || post_form {
            return Err(invalid_hemx_placement(
                path,
                "data-hemx-boost",
                "expected a real `<a href=...>` link, a GET form, or an element containing them; enhance a POST form with `data-hemx-handle`",
            ));
        }
    }
    if has_attr(attrs, "data-hemx-sse") && !has_attr(attrs, "data-hemx-root") {
        return Err(invalid_hemx_placement(
            path,
            "data-hemx-sse",
            "expected placement on the same element as `data-hemx-root`",
        ));
    }
    Ok(())
}

/// Hemx inserts a handled form's `__h` and `__b` fields as its first content,
/// which a self-closing `<form .../>` does not have.
pub(super) fn reject_self_closing_action_form(
    path: &Path,
    tag: &str,
    attrs: &[SurfaceAttribute],
    content_start: Option<usize>,
) -> io::Result<()> {
    if tag == "form" && has_attr(attrs, "data-hemx-handle") && content_start.is_none() {
        return Err(invalid_hemx_placement(
            path,
            "data-hemx-handle",
            "a self-closing `<form .../>` cannot hold the generated `__h` and `__b` fields; write `<form ...></form>`",
        ));
    }
    Ok(())
}

fn has_attr(attrs: &[SurfaceAttribute], name: &str) -> bool {
    attrs.iter().any(|attr| attr.name == name)
}

fn invalid_hemx_placement(path: &Path, attr: &str, expectation: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!(
            "{}: invalid {attr} placement; {expectation}",
            path.display()
        ),
    )
}

fn valid_policy(value: &str) -> bool {
    matches!(value.trim(), "latest" | "queue" | "drop" | "parallel")
}

fn valid_event_list(value: &str) -> bool {
    let mut events = event_tokens(value).peekable();
    events.peek().is_some() && events.all(valid_runtime_event)
}

fn valid_runtime_event(value: &str) -> bool {
    matches!(
        value,
        "click" | "submit" | "input" | "change" | "keydown" | "dragstart" | "dragover" | "drop"
    )
}

/// A duration as the browser runtime reads it: integer milliseconds (bare or
/// `ms`) or seconds (`s`) within 0..=2147483647 ms, trimmed like JavaScript's
/// `String.trim` (which, unlike Rust, includes U+FEFF and excludes U+0085).
fn duration_ms(value: &str) -> Option<u32> {
    let value =
        value.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{0085}'));
    let (digits, multiplier) = if let Some(digits) = value.strip_suffix("ms") {
        (digits, 1)
    } else if let Some(digits) = value.strip_suffix('s') {
        (digits, 1000)
    } else {
        (value, 1)
    };
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    digits
        .parse::<u32>()
        .ok()
        .and_then(|duration| duration.checked_mul(multiplier))
        .filter(|milliseconds| *milliseconds <= i32::MAX as u32)
}

fn valid_duration(value: &str) -> bool {
    duration_ms(value).is_some()
}

fn valid_timeout(value: &str) -> bool {
    duration_ms(value).is_some_and(|milliseconds| milliseconds > 0)
}

fn invalid_hemx_value(path: &Path, attr: &str, value: &str, expectation: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!(
            "{}: invalid {attr} value `{value}`; {expectation}",
            path.display()
        ),
    )
}

pub(super) fn reject_unkeyed_loop(
    surface: &SurfaceDocument,
    scope: ScopeId,
    path: &Path,
    kind: &str,
    name: &str,
) -> io::Result<()> {
    if let Some(diagnostic) =
        unkeyed_generated_target_diagnostic_for_scope(surface, scope, path, kind, name)
    {
        Err(diagnostic.to_io_error())
    } else {
        Ok(())
    }
}

/// Byte locations work for supplied surfaces too; no source reread is needed.
pub(super) fn attribute_error(
    path: &Path,
    attr: &SurfaceAttribute,
    message: impl std::fmt::Display,
) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!(
            "{}: bytes {}..{}: {message}",
            path.display(),
            attr.span.start,
            attr.span.end
        ),
    )
}

pub(super) fn reject_reserved_form_controls(
    path: &Path,
    node: &hemplate_core::surface::SurfaceNode,
    form: Option<&hemplate_core::surface::SurfaceForm>,
) -> io::Result<()> {
    if let Some(control) = form
        .into_iter()
        .flat_map(|form| &form.controls)
        .find(|control| matches!(control.name.as_str(), "__h" | "__b"))
    {
        let attr = node
            .attrs
            .iter()
            .find(|attr| attr.name == "data-hemx-handle")
            .expect("handled form");
        return Err(attribute_error(path, attr, format!("handled form contains reserved control `{}`; remove it, Hemx generates __h and __b", control.name)));
    }
    Ok(())
}

pub(super) fn reject_invalid_resource_names(
    path: &Path,
    attrs: &[SurfaceAttribute],
) -> io::Result<()> {
    for attr in attrs
        .iter()
        .filter(|attr| attr.origin == AttributeOrigin::Static)
    {
        let Some(kind) = attr.name.strip_prefix("data-hemx-") else {
            continue;
        };
        if !matches!(kind, "slot" | "collection" | "handle" | "form") {
            continue;
        }
        let name = attr.value.as_deref().unwrap_or("");
        if crate::names::RustIdent::parse(name).is_none() {
            return Err(attribute_error(path, attr, format!("invalid hemx {kind} name `{name}`; expected a Rust identifier (not a keyword or `_`)")));
        }
        // Constants and functions share the value namespace. Generated modules
        // and braced target types are in the type namespace and may coexist
        // with resource constants of the same name.
        let reserved = matches!(name, "COMPONENT" | "put" | "render")
            || (kind == "handle" && name == "ALL_IDS");
        if reserved {
            return Err(attribute_error(
                path,
                attr,
                format!(
                    "hemx {kind} name `{name}` collides with a generated item; choose another name"
                ),
            ));
        }
    }
    Ok(())
}

pub(super) fn reject_key_without_loop(path: &Path, attrs: &[SurfaceAttribute]) -> io::Result<()> {
    if let Some(key) = attrs.iter().find(|attr| attr.name == "h-key") {
        if !attrs.iter().any(|attr| attr.name == "h-for") {
            return Err(attribute_error(path, key, "h-key requires h-for on the same element; use data-hemx-key or +data-hemx-key for a rendered row key"));
        }
    }
    Ok(())
}

/// The surface records lexical scopes, not DOM ancestry. Walk the parsed tree
/// with those same attribute facts to check the runtime's nearest-key boundary.
pub(super) fn validate_rendered_row_keys(
    path: &Path,
    document: &hemplate_core::ast::RangeNode<String, hemplate_core::ast::Document<String>>,
    surface: &SurfaceDocument,
) -> io::Result<()> {
    use hemplate_core::ast::{Element, HemplateNode, RangeNode};
    use hemplate_core::surface::SurfaceNode;

    fn visit<'a>(
        path: &Path,
        nodes: &[RangeNode<String, HemplateNode<String>>],
        facts: &BTreeMap<usize, &'a SurfaceNode>,
        loop_key: Option<&'a str>,
        inherited_key: bool,
    ) -> io::Result<()> {
        for node in nodes {
            let HemplateNode::Element(element) = node.hemplate() else {
                continue;
            };
            let (attrs, children) = match element {
                Element::RegularElement(element) => {
                    (element.0.hemplate().1.as_ref(), &element.1[..])
                }
                Element::VoidElement(element) => (element.0.hemplate().1.as_ref(), &[][..]),
                Element::SelfClosingElement(element) => (element.1.as_ref(), &[][..]),
                Element::ScriptElement(element) => (element.0.hemplate().1.as_ref(), &[][..]),
                Element::StyleElement(element) => (element.0.hemplate().1.as_ref(), &[][..]),
            };
            let fact = attrs
                .and_then(|attrs| attrs.hemplate().0.first())
                .and_then(|attr| facts.get(&attr.range().start_byte));
            let mut loop_key = loop_key;
            let mut has_key = inherited_key;
            if let Some(fact) = fact {
                reject_key_without_loop(path, &fact.attrs)?;
                if fact.attrs.iter().any(|attr| attr.name == "h-for") {
                    loop_key = crate::artifact::keyed_loop_expr(&fact.attrs);
                    has_key = false; // An outer iteration's key cannot identify this row.
                }
                let rendered =
                    !matches!(&fact.kind, SurfaceNodeKind::Element { tag } if tag == "template");
                if rendered {
                    if fact.attrs.iter().any(|attr| {
                        matches!(attr.name.as_str(), "data-hemx-root" | "data-hemx-island")
                    }) {
                        has_key = false;
                    }
                    has_key |= fact.attrs.iter().any(|attr| attr.name == "data-hemx-key");
                }
                if let Some(key) = loop_key {
                    if let Some(slot) = fact.attrs.iter().find(|attr| attr.name == "data-hemx-slot")
                    {
                        if !has_key {
                            return Err(attribute_error(path, slot, format!(
                                "keyed row slot `{}` has no rendered key in this loop iteration; add +data-hemx-key=\"{key}\" to this element or an ancestor inside the same loop and root",
                                slot.value.as_deref().unwrap_or("")
                            )));
                        }
                    }
                }
            }
            visit(path, children, facts, loop_key, has_key)?;
        }
        Ok(())
    }

    let facts = surface
        .nodes
        .iter()
        .filter_map(|node| node.attrs.first().map(|attr| (attr.span.start, node)))
        .collect();
    visit(path, document.hemplate().children(), &facts, None, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn static_attribute_value_validators_cover_every_boundary() {
        for valid in ["latest", " queue ", "drop", "parallel"] {
            assert!(valid_policy(valid), "rejected policy {valid:?}");
        }
        for invalid in ["", "newest", "latest queue", "LATEST"] {
            assert!(!valid_policy(invalid), "accepted policy {invalid:?}");
        }

        for valid in [
            "click",
            "submit input change keydown dragstart dragover drop",
            " click change ",
        ] {
            assert!(valid_event_list(valid), "rejected event list {valid:?}");
        }
        for invalid in ["", " ", "blur", "click blur"] {
            assert!(
                !valid_event_list(invalid),
                "accepted event list {invalid:?}"
            );
        }
        for valid in [
            "click",
            "submit",
            "input",
            "change",
            "keydown",
            "dragstart",
            "dragover",
            "drop",
        ] {
            assert!(valid_runtime_event(valid), "rejected event {valid:?}");
        }
        for invalid in ["", "blur", "Click"] {
            assert!(!valid_runtime_event(invalid), "accepted event {invalid:?}");
        }

        for valid in ["0", "250", "250ms", "1s", " 5s "] {
            assert!(valid_duration(valid), "rejected duration {valid:?}");
        }
        for invalid in ["", " ", "ms", "s", "-1", "1sec", "1.5s", "1 ms"] {
            assert!(!valid_duration(invalid), "accepted duration {invalid:?}");
        }
    }
}
