// These contract fixtures test semantics independently of canonical layout.
// Each builder explicitly disables formatting; lib.rs owns format enforcement tests.
use super::*;
use crate::artifact::{Resources, SlotRole};
use crate::names::slot_path;
use std::process::{Command, Output};

fn inspect(source: &str) -> io::Result<Resources> {
    let path = Path::new("templates/roles.heml");
    let surface = surface_for_heml_source(path, source.to_owned())?;
    let mut resources = Resources::default();
    resources.add_surface(Path::new("templates"), path, &surface)?;
    Ok(resources)
}

#[test]
fn templates_outside_derive_root_fail_before_emitting_artifacts() {
    let base = std::env::temp_dir().join(format!("hemx-build-custom-root-{}", std::process::id()));
    let templates = base.join("views");
    std::fs::create_dir_all(&templates).unwrap();
    let path = templates.join("panel.heml");
    let source = r#"<section data-hemx-slot="panel"></section>"#;
    std::fs::write(&path, source).unwrap();
    let surface = surface_for_heml_source(&path, source.to_owned()).unwrap();
    for supplied in [false, true] {
        let out = base.join(if supplied { "supplied" } else { "scanned" });
        let mut builder = app()
            .check_format(false)
            .template_dir(&templates)
            .manifest_dir(&base)
            .out_dir(&out);
        if supplied {
            builder = builder.surface(&path, surface.clone());
        }
        let error = builder.run().unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
        let message = error.to_string();
        assert!(message.contains(&path.display().to_string()), "{message}");
        assert!(
            message.contains("Hemplate") && message.contains("templates/"),
            "{message}"
        );
        assert!(message.contains("move"), "{message}");
        assert!(!out.join("hemx.generated.rs").exists());
    }
    // Selecting a subdirectory is supported: derive still finds its transform
    // relative to templates/, not relative to template_dir.
    let nested = base.join("templates/nested");
    std::fs::create_dir_all(&nested).unwrap();
    std::fs::write(nested.join("panel.heml"), source).unwrap();
    let out = base.join("nested-out");
    app()
        .check_format(false)
        .template_dir(&nested)
        .manifest_dir(&base)
        .out_dir(&out)
        .run()
        .unwrap();
    assert!(hemplate_core::transform::path_for(
        &out.join("hemplate-transform"),
        Path::new("nested/panel.heml")
    )
    .is_file());
    std::fs::remove_dir_all(base).unwrap();
}

#[test]
fn timeout_static_values_fail_build_with_source_diagnostics() {
    let base =
        std::env::temp_dir().join(format!("hemx-build-timeout-invalid-{}", std::process::id()));
    let templates = base.join("templates");
    let out = base.join("out");
    std::fs::create_dir_all(&templates).unwrap();
    let path = templates.join("timeout.heml");
    for value in [
        None,
        Some(""),
        Some(" "),
        Some("0"),
        Some("0ms"),
        Some("0s"),
        Some("1.5s"),
        Some("1.0ms"),
        Some("1sec"),
        Some("1MS"),
        Some("ms"),
        Some("-1"),
        Some("+1"),
        Some("1 ms"),
        Some("\u{0085}1000ms"),
        Some("1000ms\u{0085}"),
        Some("١"),
        Some("2147483648"),
        Some("2147483648ms"),
        Some("2147484s"),
        Some("18446744073709551616ms"),
        Some("18446744073709551615s"),
    ] {
        let attr = value.map_or_else(
            || "data-hemx-timeout".to_owned(),
            |value| format!(r#"data-hemx-timeout="{value}""#),
        );
        std::fs::write(
            &path,
            format!(r#"<form data-hemx-handle="save" {attr}></form>"#),
        )
        .unwrap();
        let error = app()
            .check_format(false)
            .template_dir(&templates)
            .manifest_dir(&base)
            .out_dir(&out)
            .run()
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert_eq!(
            error.to_string(),
            format!(
                "{}: invalid data-hemx-timeout value `{}`; expected positive whole milliseconds like `250`/`250ms` or seconds like `120s`, within 1..2147483647ms",
                path.display(),
                value.unwrap_or("")
            )
        );
    }
    std::fs::remove_dir_all(base).unwrap();
}

#[test]
fn timeout_static_boundaries_and_dynamic_values_are_allowed() {
    for attr in [
        "",
        r#"data-hemx-timeout="1""#,
        r#"data-hemx-timeout="1ms""#,
        r#"data-hemx-timeout="1s""#,
        r#"data-hemx-timeout="120s""#,
        r#"data-hemx-timeout=" 120s ""#,
        "data-hemx-timeout=\"\u{feff}1000ms\u{feff}\"",
        r#"data-hemx-timeout="0001ms""#,
        r#"data-hemx-timeout="2147483647""#,
        r#"data-hemx-timeout="2147483647ms""#,
        r#"data-hemx-timeout="2147483s""#,
        r#"+data-hemx-timeout="self.timeout""#,
    ] {
        for tag in ["form", "button"] {
            let source = format!(r#"<{tag} data-hemx-handle="save" {attr}></{tag}>"#);
            assert!(inspect(&source).is_ok(), "rejected {source}");
        }
    }
    // Other durations follow the same browser rule, where zero means "off".
    for attr in ["debounce", "throttle", "every"] {
        let source = |value: &str| {
            format!(r#"<button data-hemx-handle="save" data-hemx-{attr}="{value}"></button>"#)
        };
        for value in ["0", "2147483647ms", "2147483s"] {
            assert!(
                inspect(&source(value)).is_ok(),
                "rejected {}",
                source(value)
            );
        }
        for value in ["2147483648ms", "2147484s", "18446744073709551616s"] {
            assert!(
                inspect(&source(value)).is_err(),
                "accepted {}",
                source(value)
            );
        }
    }
}

#[test]
fn slot_roles_are_explicit_and_conflicts_fail_closed() {
    for (source, role) in [
        (
            r#"<ul data-hemx-slot="rows"><template h-for="row in &self.rows" h-key="row.id"><li></li></template></ul>"#,
            SlotRole::Slot,
        ),
        (
            r#"<section data-hemx-slot="rows"></section><aside><template h-for="row in &self.rows" h-key="row.id"><li></li></template></aside>"#,
            SlotRole::Slot,
        ),
        (
            r#"<section data-hemx-slot="rows" data-hemx-key="7"></section>"#,
            SlotRole::Row,
        ),
        (
            r#"<section data-hemx-slot="rows" +data-hemx-key="self.id"></section>"#,
            SlotRole::Row,
        ),
        (
            r#"<template h-for="row in &self.rows" h-key="row.id"><section data-hemx-slot="rows" +data-hemx-key="row.id"></section></template>"#,
            SlotRole::Row,
        ),
        (
            r#"<section data-hemx-collection="rows"></section>"#,
            SlotRole::Collection,
        ),
        (
            r#"<template h-for="root in &self.roots"><main data-hemx-root><section data-hemx-collection="rows"></section></main></template>"#,
            SlotRole::Collection,
        ),
        (
            r#"<main data-hemx-root><div data-hemx-collection="rows"></div></main><main data-hemx-root><div data-hemx-collection="rows"></div></main>"#,
            SlotRole::Collection,
        ),
    ] {
        let resources = inspect(source).unwrap();
        assert_eq!(
            resources.slots[&slot_path("roles", "rows")].role,
            role,
            "{source}"
        );
    }

    for source in [
        r#"<section data-hemx-slot="rows"></section><li data-hemx-slot="rows" data-hemx-key="7"></li>"#,
        r#"<li data-hemx-slot="rows" data-hemx-key="7"></li><section data-hemx-slot="rows"></section>"#,
        r#"<section data-hemx-collection="rows"></section><li data-hemx-slot="rows" data-hemx-key="7"></li>"#,
        r#"<section data-hemx-slot="rows"></section><div data-hemx-collection="rows"></div>"#,
    ] {
        let error = inspect(source).err().expect("conflicting roles must fail");
        assert!(error.to_string().contains("conflicting slot roles"));
    }
    for (source, reason) in [
        (
            r#"<section data-hemx-slot="row" data-hemx-collection="rows"></section>"#,
            "cannot declare both",
        ),
        (r#"<input data-hemx-collection="rows">"#, "non-void element"),
        (r#"<img data-hemx-collection="rows">"#, "non-void element"),
        (
            r#"<div data-hemx-collection=""></div>"#,
            "expected a Rust identifier",
        ),
    ] {
        let error = inspect(source).err().expect("invalid collection must fail");
        assert!(error.to_string().contains(reason), "{error}");
    }

    let repeated_roots = r#"<template h-for="root in &self.roots"><main data-hemx-root><div data-hemx-collection="rows"></div></main></template>"#;
    assert!(diagnostics_for_heml_source("roots.heml", repeated_roots)
        .unwrap()
        .is_empty());
    assert_eq!(
        generated_targets_for_heml_source("roots.heml", repeated_roots).unwrap(),
        vec![GeneratedTarget {
            kind: "collection".into(),
            name: "rows".into()
        }]
    );

    // Two templates may name a slot alike: each has its own module and ID.
    let mut collisions = inspect(r#"<section data-hemx-slot="shared"></section>"#).unwrap();
    let other = Path::new("templates/other.heml");
    let surface = surface_for_heml_source(
        other,
        r#"<section data-hemx-slot="shared"></section>"#.into(),
    )
    .unwrap();
    collisions
        .add_surface(Path::new("templates"), other, &surface)
        .unwrap();
    let shared = |module: &str| collisions.slots[&slot_path(module, "shared")].id;
    assert_ne!(shared("roles"), shared("other"));
    let generated = collisions.generated_rs();
    for module in ["roles", "other"] {
        assert!(generated.contains(&format!("pub mod {module} {{")));
    }
    assert_eq!(
        generated
            .matches("pub const shared: SlotTarget<::std::string::String>")
            .count(),
        2
    );

    // Templates of one name in two directories share a module, where the name
    // would stand for two slots.
    let nested = Path::new("templates/admin/other.heml");
    let error = collisions
        .add_surface(Path::new("templates"), nested, &surface)
        .unwrap_err();
    assert!(
        error.to_string().contains(
            "duplicate slot `shared` in template module `other`, from `other.heml::shared` and `admin/other.heml::shared`"
        ),
        "{error}"
    );

    let ordinary = inspect(r#"<section data-hemx-slot="rows"></section>"#).unwrap();
    let row = inspect(r#"<section data-hemx-slot="rows" data-hemx-key="7"></section>"#).unwrap();
    let collection = inspect(r#"<section data-hemx-collection="rows"></section>"#).unwrap();
    assert_eq!(
        ordinary.slots[&slot_path("roles", "rows")].id,
        row.slots[&slot_path("roles", "rows")].id
    );
    assert_eq!(
        row.slots[&slot_path("roles", "rows")].id,
        collection.slots[&slot_path("roles", "rows")].id
    );
    assert_ne!(ordinary.fingerprint_parts(), row.fingerprint_parts());
    assert_ne!(row.fingerprint_parts(), collection.fingerprint_parts());
    assert_ne!(ordinary.fingerprint_parts(), collection.fingerprint_parts());
}

#[test]
fn resource_marker_conflicts_report_the_source_and_both_declarations() {
    for (first, second) in [
        ("data-hemx-slot", "data-hemx-collection"),
        ("data-hemx-slot", "data-hemx-form"),
        ("data-hemx-collection", "data-hemx-form"),
    ] {
        for declarations in [
            format!(r#"{first}="one" {second}="two""#),
            format!(r#"{second}="two" {first}="one""#),
        ] {
            let source = format!(r#"<form data-hemx-handle="save" {declarations}></form>"#);
            let error = inspect(&source)
                .err()
                .expect("conflicting markers must fail");
            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
            assert_eq!(
                error.to_string(),
                format!("templates/roles.heml: invalid {second} placement; an element cannot declare both `{first}` and `{second}`; both lower to the single `data-hemx-resource` marker; use separate elements")
            );
        }
    }

    // Names resolved at compile time cannot come from runtime values.
    for name in ["slot", "collection", "handle", "form"] {
        let error = inspect(&format!(r#"<div +data-hemx-{name}="self.name"></div>"#))
            .err()
            .expect("dynamic resource name must fail");
        assert!(
            error.to_string().starts_with(&format!(
                "templates/roles.heml: `+data-hemx-{name}` must be a static name"
            )),
            "{error}"
        );
    }

    // A slot's host tag alone does not establish a conflicting declaration.
    for source in [
        r#"<input data-hemx-slot="value">"#,
        r#"<form data-hemx-slot="body"></form>"#,
        r#"<form data-hemx-slot="body" data-hemx-handle="save"></form>"#,
        r#"<form data-hemx-form="editor" data-hemx-handle="save"></form>"#,
    ] {
        assert!(inspect(source).is_ok(), "valid host rejected: {source}");
    }
}

/// The real `hemx` and `hemplate` libraries, built with the workspace lock, and
/// every directory holding one of their dependencies, all as Cargo reports
/// them. Where Cargo places artifacts is not stable across versions, so neither
/// the test executable's path nor a fixed `deps` directory says where they are.
///
/// `hemx-server-wasm-test` depends on exactly what generated application code
/// needs, `hemx` and `hemplate` with `derive`, so building it builds both
/// libraries the way an application gets them.
struct ContractLibraries {
    hemx: PathBuf,
    hemplate: PathBuf,
    dependency_dirs: Vec<PathBuf>,
}

fn build_contract_libraries() -> ContractLibraries {
    let output = Command::new("cargo")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
        .args([
            "build",
            "--locked",
            "--offline",
            "--message-format=json",
            "-p",
            "hemx-server-wasm-test",
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "build real contract dependencies failed:\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let (mut hemx, mut hemplate, mut dependency_dirs) = (None, None, Vec::new());
    for line in String::from_utf8(output.stdout).unwrap().lines() {
        let message: serde_json::Value = serde_json::from_str(line).unwrap();
        if message["reason"] != "compiler-artifact" {
            continue;
        }
        for filename in message["filenames"].as_array().unwrap() {
            let path = PathBuf::from(filename.as_str().unwrap());
            if path
                .extension()
                .is_some_and(|extension| extension == "rlib")
            {
                match message["target"]["name"].as_str() {
                    Some("hemx") => hemx = Some(path.clone()),
                    Some("hemplate") => hemplate = Some(path.clone()),
                    _ => {}
                }
            }
            let dir = path.parent().unwrap().to_owned();
            if !dependency_dirs.contains(&dir) {
                dependency_dirs.push(dir);
            }
        }
    }
    ContractLibraries {
        hemx: hemx.expect("cargo reports the hemx library"),
        hemplate: hemplate.expect("cargo reports the hemplate library"),
        dependency_dirs,
    }
}

fn assert_success(output: Output, operation: &str) {
    assert!(
        output.status.success(),
        "{operation} failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr),
    );
}

#[test]
fn generated_composition_and_collection_capabilities_execute_against_real_crates() {
    let base =
        std::env::temp_dir().join(format!("hemx-build-real-contract-{}", std::process::id()));
    let templates = base.join("templates");
    let out = base.join("out");
    std::fs::create_dir_all(&templates).unwrap();
    for (name, source) in [
        (
            "parent",
            r#"<main data-hemx-root><section data-hemx-slot="outlet">{+ Child +}</section><form data-hemx-form="native_profile"><input name="name"></form><li data-hemx-slot="static_row" data-hemx-key="7"></li><li h-for="row in &self.rows" h-key="row" +data-hemx-key="row" data-hemx-slot="element_row"></li><ul data-hemx-collection="rows"></ul><template h-for="row in &self.rows" h-key="row"><li data-hemx-slot="repeated" +data-hemx-key="row"></li></template></main>"#,
        ),
        (
            "child",
            r#"<article><span data-hemx-slot="child_text">child</span>{+ Grandchild +}</article>"#,
        ),
        (
            "grandchild",
            r#"<section data-hemx-slot='grandchild_text'><form data-hemx-form='editor' data-hemx-handle='save' data-hemx-timeout='120s'><button>Save</button></form></section>"#,
        ),
        ("trusted", r#"<p>{+ self.text +}{+= self.raw =+}</p>"#),
        // Rust's type and value namespaces may legitimately share names.
        (
            "render",
            r#"<div data-hemx-slot="SlotTarget"></div><button data-hemx-handle="handles"></button><form data-hemx-form="forms"></form>"#,
        ),
    ] {
        std::fs::write(templates.join(format!("{name}.heml")), source).unwrap();
    }
    app()
        .check_format(false)
        .template_dir(&templates)
        .manifest_dir(&base)
        .out_dir(&out)
        .run()
        .unwrap();
    let generated = std::fs::read_to_string(out.join("hemx.generated.rs")).unwrap();
    assert!(!generated.contains("pub struct Component;"));
    assert!(!generated.contains("__HEMX_LOWERING_TABLE"));

    // Build the actual facade and renderer with the workspace lock; no fixture lockfile,
    // installed dependency, guessed rlib hash, or fake effect model is needed.
    let libraries = build_contract_libraries();
    let compile = |path: &Path, bin: &Path| {
        Command::new("rustc")
            .env("CARGO_MANIFEST_DIR", &base)
            .env("OUT_DIR", &out)
            .env(
                hemplate_core::transform::DIR_ENV,
                out.join("hemplate-transform"),
            )
            .args([
                "--edition=2021",
                "--crate-name",
                "generated_contract",
                "--extern",
            ])
            .arg(format!("hemx={}", libraries.hemx.display()))
            .arg("--extern")
            .arg(format!("hemplate={}", libraries.hemplate.display()))
            .args(
                libraries
                    .dependency_dirs
                    .iter()
                    .flat_map(|dir| ["-L".to_owned(), format!("dependency={}", dir.display())]),
            )
            .arg(path)
            .arg("-o")
            .arg(bin)
            .output()
            .unwrap()
    };
    let common = format!(
        r###"
#![allow(dead_code)]
mod ui {{ mod __hemx_surface {{ pub const INCLUDE_THROUGH_HEMX_SURFACE: () = (); }} {generated} }}
use hemplate::Hemplate;
use hemx::GeneratedTarget;
use hemx::advanced::{{Effect, PatchMode, ResourceRef, ScopeKey}};
// Real derived templates: only the transform written by the build step lowers them.
#[derive(Hemplate)] struct Parent {{ rows: Vec<String> }}
#[hemx::form("native_profile")] struct Profile {{ name: String }}
#[derive(Hemplate)] struct Child;
#[derive(Hemplate)] struct Grandchild;
#[derive(Hemplate)] struct Trusted {{ text: String, raw: ::hemx::advanced::SafeHtml }}
fn parent() -> Parent {{ Parent {{ rows: Vec::new() }} }}
impl hemx::KeyedPartial for Child {{ fn hemx_key(&self) -> String {{ "new-row".into() }} }}
fn assert_lowered(html: &str) {{
    assert!(html.contains(&format!("data-hemx-resource=\"{{}}\"", ui::child::child_text.__hemx_resource_id().id)));
    assert!(html.contains(&format!("data-hemx-resource='{{}}'", ui::grandchild::grandchild_text.__hemx_resource_id().id)));
    assert!(html.contains(&format!("data-hemx-action='{{}}'", ui::grandchild::save.id().id)));
    assert!(html.contains("data-hemx-timeout='120s'"));
    assert!(!html.contains("data-hemx-slot="));
    assert!(!html.contains("data-hemx-handle="));
    assert!(!html.contains("data-hemx-form="));
    let form = html.split("<form ").nth(1).unwrap().split('>').next().unwrap();
    assert_eq!(form.matches("data-hemx-resource=").count(), 1);
    assert!(form.contains(&format!("data-hemx-resource='{{}}'", ui::grandchild::forms::editor.id().id)));
    assert!(form.contains(&format!("data-hemx-action='{{}}'", ui::grandchild::save.id().id)));
    assert_eq!(html.matches("name=\"__h\"").count(), 1);
}}
"###
    );
    let source = format!(
        r###"{common}
fn main() {{
    let profile = <Profile as hemx::FromForm>::from_form_fields(&[("name".into(), "Ada".into())]).unwrap();
    assert_eq!(profile.name, "Ada");
    assert_eq!(Profile::FORM.id(), ui::parent::native_profile.id());
    assert_eq!(ui::parent::outlet.focus(), Effect::Focus {{ target: ResourceRef::unscoped(ui::parent::outlet.__hemx_resource_id()), prevent_scroll: false }});
    assert_eq!(ui::parent::repeated.focus("row-7"), Effect::Focus {{ target: ResourceRef::scoped(ui::parent::repeated.__hemx_resource_id(), ScopeKey::KeyValue("row-7".into())), prevent_scroll: false }});
    assert_eq!(ui::parent::static_row.focus(7), Effect::Focus {{ target: ResourceRef::scoped(ui::parent::static_row.__hemx_resource_id(), ScopeKey::KeyValue("7".into())), prevent_scroll: false }});
    let _ = ui::render::SlotTarget.focus();
    let _ = ui::render::handles.id();
    let _ = ui::render::forms.id();
    let keyed = Parent {{ rows: vec!["dynamic-key".into()] }}.render().unwrap();
    assert!(keyed.contains(&format!("<li data-hemx-key=\"dynamic-key\" data-hemx-resource=\"{{}}\"></li>", ui::parent::element_row.__hemx_resource_id().id)), "{{keyed}}");
    assert!(!keyed.contains("h-key="));
    assert_eq!(ui::parent::element_row.focus("dynamic-key"), Effect::Focus {{ target: ResourceRef::scoped(ui::parent::element_row.__hemx_resource_id(), ScopeKey::KeyValue("dynamic-key".into())), prevent_scroll: false }});
    let page = ui::render(&parent());
    assert_lowered(page.as_str());
    assert!(page.as_str().contains(&format!("<form data-hemx-resource=\"{{}}\"><input name=\"name\"></form>", ui::parent::native_profile.id().id)));
    assert!(page.as_str().contains(&format!("<li data-hemx-resource=\"{{}}\" data-hemx-key=\"7\"></li>", ui::parent::static_row.__hemx_resource_id().id)));
    assert!(page.as_str().contains(&format!("data-hemx-resource=\"{{}}\" data-hemx-collection=\"\"", ui::parent::rows.__hemx_resource_id().id)));
    // Plain Hemplate rendering already yields the final markup and action fields.
    let plain = parent().render().unwrap();
    assert_eq!(plain, page.as_str());
    assert!(plain.contains(&format!("<input type=\"hidden\" name=\"__h\" value=\"{{}}\"><input type=\"hidden\" name=\"__b\" value=\"{{}}\">", ui::grandchild::save.id().id, ui::BUILD_FINGERPRINT.0)));
    // Interpolated text and trusted raw HTML are never rewritten.
    let marker = "<i data-hemx-slot=\"outlet\" data-hemx-handle=\"save\" h-key=\"k\"></i>";
    let trusted = Trusted {{ text: marker.into(), raw: ::hemx::advanced::SafeHtml::trusted(marker) }}.render().unwrap();
    assert!(trusted.ends_with(&format!("{{marker}}</p>")));
    assert!(trusted.contains("&lt;i data-hemx-slot=&quot;outlet&quot;"));
    let Effect::Patch {{ target, mode: PatchMode::Morph, html }} = ui::parent::outlet.put(&Child) else {{ panic!("slot must patch") }};
    assert_eq!(target, ResourceRef::unscoped(ui::parent::outlet.__hemx_resource_id()));
    assert_lowered(html.as_str());
    let Effect::Rows {{ target, order, rows }} = ui::parent::rows.set([&Child]) else {{ panic!("collection must declare rows") }};
    assert_eq!(target, ResourceRef::unscoped(ui::parent::rows.__hemx_resource_id()));
    assert_eq!(order, vec!["new-row".to_string()]);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, "new-row");
    assert_lowered(rows[0].1.as_str());
    let Effect::RowsDelta {{ target, from, to, steps, rows }} = ui::parent::rows.transition(["old-row"], ["old-row", "new-row"], [&Child]) else {{ panic!("transition must declare a delta") }};
    assert_eq!(target, ResourceRef::unscoped(ui::parent::rows.__hemx_resource_id()));
    assert_eq!((from, to), (hemx::advanced::order_hash(["old-row"]), hemx::advanced::order_hash(["old-row", "new-row"])));
    assert_eq!(steps, vec![hemx::advanced::RowStep::Place {{ key: "new-row".into(), before: None }}]);
    assert_eq!(rows.iter().map(|(key, _)| key.as_str()).collect::<Vec<_>>(), ["new-row"]);
    assert_lowered(rows[0].1.as_str());
    for effect in [ui::parent::rows.replace(Child), ui::parent::rows.replace_keyed("new-row", &Child)] {{
        let Effect::Patch {{ target, html, .. }} = effect else {{ panic!("row must patch") }};
        assert_eq!(target, ResourceRef::scoped(ui::parent::rows.__hemx_resource_id(), ScopeKey::KeyValue("new-row".into())));
        assert_lowered(html.as_str());
    }}
    let Effect::Patch {{ target, html, .. }} = ui::parent::repeated.replace_keyed("old-row", &Child) else {{ panic!("row must patch") }};
    assert_eq!(target, ResourceRef::scoped(ui::parent::repeated.__hemx_resource_id(), ScopeKey::KeyValue("old-row".into())));
    assert_lowered(html.as_str());
    let batch = hemx::IntoEffect::into_batch(
        (ui::parent::rows.set([&Child]), ui::parent::outlet.put(&Child)),
        ui::BUILD_FINGERPRINT,
    );
    let wire = batch.to_wire().unwrap();
    assert_eq!(hemx::advanced::EffectBatch::from_wire(&wire).unwrap(), batch);
    assert_eq!(batch.to_wire().unwrap(), wire);
    assert_lowered(ui::render(&parent()).as_str());
    assert_lowered(ui::render(&Child).as_str());
}}
"###
    );
    let source_path = base.join("contract.rs");
    let bin = base.join("contract");
    std::fs::write(&source_path, source).unwrap();
    assert_success(
        compile(&source_path, &bin),
        "compile generated composition and capabilities",
    );
    assert_success(
        Command::new(&bin).output().unwrap(),
        "execute generated composition and capabilities",
    );

    for expression in [
        // Rows and ordinary slots cannot declare collections, and the
        // commanding operators no longer exist on collections either.
        "ui::parent::repeated.set([&Child])",
        "ui::parent::repeated.transition([\"a\"], [\"b\"], [&Child])",
        "ui::parent::outlet.transition([\"a\"], [\"b\"], [&Child])",
        "ui::parent::rows.sync([\"key\"], [&Child])",
        "ui::parent::rows.order([\"key\"])",
        "ui::parent::rows.append(Child)",
        "ui::parent::rows.remove(\"key\")",
    ] {
        std::fs::write(
            &source_path,
            format!("{common}\nfn main() {{ let _ = {expression}; }}"),
        )
        .unwrap();
        let result = compile(&source_path, &bin);
        assert!(
            !result.status.success(),
            "forbidden capability compiled: {expression}"
        );
        let stderr = String::from_utf8_lossy(&result.stderr);
        assert!(
            stderr.contains("no method named"),
            "unexpected compile failure: {stderr}"
        );
    }
    std::fs::remove_dir_all(base).unwrap();
}

#[test]
fn reserved_action_controls_fail_with_template_location() {
    for name in ["__h", "__b"] {
        let source = format!(
            r#"<form data-hemx-handle="save"><input type="hidden" name="{name}" value="1"></form>"#
        );
        let error = inspect(&source)
            .err()
            .expect("reserved authored control must fail");
        assert!(
            error
                .to_string()
                .contains("templates/roles.heml: bytes 6..29:"),
            "{error}"
        );
        assert!(error
            .to_string()
            .contains(&format!("reserved control `{name}`")));
    }
}

#[test]
fn request_contract_changes_change_the_fingerprint() {
    let fingerprint = |resources: &Resources| {
        hemx_core::BuildFingerprint::from_parts(&resources.fingerprint_parts())
    };
    let base = inspect(
        r#"<form data-hemx-handle="save" data-hemx-form="profile"><input name="value"></form>"#,
    )
    .unwrap();
    for control in [
        r#"<input name="other">"#,
        r#"<input name="value" required>"#,
        r#"<input name="value" type="checkbox">"#,
    ] {
        let changed = inspect(&format!(
            r#"<form data-hemx-handle="save" data-hemx-form="profile">{control}</form>"#
        ))
        .unwrap();
        assert_ne!(fingerprint(&base), fingerprint(&changed));
    }
    let select =
        inspect(r#"<form data-hemx-handle="save"><select name="value"></select></form>"#).unwrap();
    let multiple =
        inspect(r#"<form data-hemx-handle="save"><select name="value" multiple></select></form>"#)
            .unwrap();
    assert_ne!(fingerprint(&select), fingerprint(&multiple));
    let files = |attrs| {
        inspect(&format!(
            r#"<form data-hemx-handle="save" enctype="multipart/form-data"><input type="file" name="upload"{attrs}></form>"#
        ))
        .unwrap()
    };
    assert_ne!(fingerprint(&files("")), fingerprint(&files(" multiple")));

    // HTML input types are case-insensitive, and so is the contract.
    let upper = |attrs| {
        inspect(&format!(
            r#"<form data-hemx-handle="save" enctype="multipart/form-data"><input type="FILE" name="upload"{attrs}></form>"#
        ))
        .unwrap()
    };
    assert_eq!(fingerprint(&upper("")), fingerprint(&files("")));
    assert_ne!(fingerprint(&upper("")), fingerprint(&upper(" multiple")));

    let bindings = |first, second| {
        inspect(&format!(r#"<form data-hemx-form="one" data-hemx-handle="{first}"></form><form data-hemx-form="two" data-hemx-handle="{second}"></form>"#)).unwrap()
    };
    assert_ne!(
        fingerprint(&bindings("save", "delete")),
        fingerprint(&bindings("delete", "save"))
    );
    let params = |attrs| {
        inspect(&format!(
            r#"<button data-hemx-handle="save" {attrs}></button>"#
        ))
        .unwrap()
    };
    assert_ne!(
        fingerprint(&params("")),
        fingerprint(&params(r#"data-hemx-param-id="1""#))
    );
    assert_ne!(
        fingerprint(&params(r#"data-hemx-param-ab="1" data-hemx-param-c="1""#)),
        fingerprint(&params(r#"data-hemx-param-a="1" data-hemx-param-bc="1""#))
    );
    let number = |attrs| {
        inspect(&format!(
            r#"<form data-hemx-handle="save"><input name="n" type="number" {attrs}></form>"#
        ))
        .unwrap()
    };
    for attr in [r#"min="1""#, r#"max="9""#, r#"step="2""#] {
        assert_ne!(fingerprint(&number("")), fingerprint(&number(attr)));
    }
}

#[test]
fn numeric_id_collisions_name_both_symbols_for_every_resource_kind() {
    for (kind, first, second) in [
        ("slot", "r2b6bedfd301e6783", "r95bd33d0c45d9582"),
        ("handle", "r5d7ed1b9840bdacb", "r97fabe7b94959989"),
        ("form", "r80a9a5ea7ab68804", "rea2c65972e4876c3"),
    ] {
        let first_symbol = format!("collision.heml::{first}");
        let second_symbol = format!("collision.heml::{second}");
        assert_eq!(
            artifact::stable_id(kind, &first_symbol),
            artifact::stable_id(kind, &second_symbol)
        );
        let path = Path::new("templates/collision.heml");
        let source = format!(
            r#"<form data-hemx-{kind}="{first}"></form><form data-hemx-{kind}="{second}"></form>"#
        );
        let surface = surface_for_heml_source(path, source).unwrap();
        let error = Resources::default()
            .add_surface(Path::new("templates"), path, &surface)
            .unwrap_err();
        assert!(error
            .to_string()
            .contains(&format!("duplicate generated {kind} ID")));
        assert!(
            error.to_string().contains(&first_symbol) && error.to_string().contains(&second_symbol)
        );
    }
}

#[test]
fn invalid_generated_names_fail_at_the_template() {
    for (kind, name) in [
        ("slot", "type"),
        ("slot", "self"),
        ("form", "_"),
        ("handle", "ALL_IDS"),
        ("slot", "COMPONENT"),
        ("slot", "render"),
        ("handle", "gen"),
    ] {
        let error = inspect(&format!(r#"<form data-hemx-{kind}="{name}"></form>"#))
            .err()
            .expect("invalid name");
        assert!(
            error.to_string().contains("templates/roles.heml: bytes "),
            "{error}"
        );
        assert!(error.to_string().contains(name));
    }
    for (first, second) in [
        ("profile", "PROFILE"),
        ("profile", "PROFILE_FIELDS"),
        ("profile", "PROFILE_CONTRACT"),
    ] {
        let error = inspect(&format!(
            r#"<form data-hemx-form="{first}"></form><form data-hemx-form="{second}"></form>"#
        ))
        .err()
        .expect("generated form constant collision");
        assert!(
            error.to_string().contains("templates/roles.heml: bytes ")
                && error.to_string().contains("collides"),
            "{error}"
        );
    }
}

#[test]
fn template_read_errors_keep_paths_causes_and_kinds_for_all_builder_inputs() {
    let base = std::env::temp_dir().join(format!("hemx-build-read-errors-{}", std::process::id()));
    let templates = base.join("templates");
    std::fs::create_dir_all(&templates).unwrap();
    let path = templates.join("broken.heml");
    let surface = surface_for_heml_source(&path, "<div></div>".into()).unwrap();
    std::fs::write(&path, [0xff]).unwrap();
    for supplied in [false, true] {
        for check_format in [false, true] {
            let mut builder = app()
                .check_format(check_format)
                .manifest_dir(&base)
                .template_dir(&templates)
                .out_dir(base.join("out"));
            if supplied {
                builder = builder.surface(&path, surface.clone());
            }
            let error = builder.run().unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
            assert!(error.to_string().contains(&path.display().to_string()));
            let cause = error.get_ref().unwrap().source().unwrap();
            assert!(cause.is::<io::Error>());
        }
    }
    std::fs::remove_file(&path).unwrap();
    let error = app()
        .check_format(false)
        .manifest_dir(&base)
        .template_dir(&templates)
        .out_dir(base.join("out"))
        .surface(&path, surface)
        .run()
        .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::NotFound);
    assert!(error.to_string().contains(&path.display().to_string()));
    std::fs::remove_dir_all(base).unwrap();
}

#[test]
fn supplied_and_discovered_paths_share_a_checkout_independent_identity() {
    let base = std::env::temp_dir().join(format!("hemx-build-relative-{}", std::process::id()));
    let mut artifacts = Vec::new();
    for checkout in ["one", "two"] {
        let root = base.join(checkout);
        let templates = root.join("templates");
        std::fs::create_dir_all(&templates).unwrap();
        let path = templates.join("page.heml");
        let source = r#"<div data-hemx-slot="body"></div>"#;
        std::fs::write(&path, source).unwrap();
        let surface = surface_for_heml_source(&path, source.into()).unwrap();
        for supplied in [false, true] {
            let out = root.join(if supplied { "supplied" } else { "discovered" });
            let mut builder = app()
                .check_format(false)
                .manifest_dir(&root)
                .template_dir("templates")
                .out_dir(&out);
            if supplied {
                builder = builder.surface(&path, surface.clone());
            }
            builder.run().unwrap();
            artifacts.push((
                std::fs::read(out.join("hemx.syms")).unwrap(),
                std::fs::read(out.join("hemx.generated.rs")).unwrap(),
            ));
        }
    }
    for pair in artifacts.windows(2) {
        assert_eq!(pair[0], pair[1]);
    }
    assert!(!String::from_utf8_lossy(&artifacts[0].0).contains(&base.display().to_string()));
    assert!(names::Symbol::of(Path::new("templates"), Path::new("outside.heml"), "body").is_err());
    std::fs::remove_dir_all(base).unwrap();
}

#[test]
fn ambiguous_rust_struct_names_report_both_sources_in_sorted_order() {
    let base = std::env::temp_dir().join(format!("hemx-build-ambiguous-{}", std::process::id()));
    std::fs::create_dir_all(base.join("src")).unwrap();
    for file in ["z.rs", "a.rs"] {
        std::fs::write(
            base.join("src").join(file),
            "struct Profile { name: String }",
        )
        .unwrap();
    }
    let error = rust_struct_facts_in(&base).unwrap_err().to_string();
    assert!(error.contains("ambiguous Rust struct `Profile`"));
    assert!(error.contains(&format!(
        "{} and {}",
        base.join("src/a.rs").display(),
        base.join("src/z.rs").display()
    )));
    std::fs::remove_dir_all(base).unwrap();
}

#[test]
fn h_key_requires_a_loop_and_is_only_inference_metadata() {
    for source in [
        r#"<li data-hemx-slot="row" h-key="7"></li>"#,
        r#"<template h-key="row.id"><li></li></template>"#,
    ] {
        let error = inspect(source)
            .err()
            .expect("h-key without h-for must fail");
        assert!(error.to_string().contains("templates/roles.heml: bytes"));
        assert!(error
            .to_string()
            .contains("h-key requires h-for on the same element"));
    }
    for source in [
        r#"<template h-for="row in &self.rows" h-key="row.id"><li data-hemx-slot="row" +data-hemx-key="row.id"></li></template>"#,
        r#"<li h-for="row in &self.rows" h-key="row.id" data-hemx-slot="row" +data-hemx-key="row.id"></li>"#,
    ] {
        let resources = inspect(source).unwrap();
        assert_eq!(
            resources.slots[&slot_path("roles", "row")].role,
            SlotRole::Row
        );
        let surface =
            surface_for_heml_source(Path::new("templates/roles.heml"), source.into()).unwrap();
        let transform =
            transform::template_transform(&resources, &"roles".into(), 1, source, &surface);
        assert!(transform
            .edits
            .iter()
            .all(|edit| !source[edit.range.clone()].starts_with("h-key")));
    }
}

#[test]
fn keyed_row_slots_require_a_rendered_key_in_the_same_iteration_and_root() {
    for source in [
        r#"<template h-for="row in &self.rows" h-key="row.id"><li data-hemx-slot="row"></li></template>"#,
        r#"<li h-for="row in &self.rows" h-key="row.id" data-hemx-slot="row"></li>"#,
        r#"<ul data-hemx-key="outer"><template h-for="row in &self.rows" h-key="row.id"><li data-hemx-slot="row"></li></template></ul>"#,
        r#"<template h-for="row in &self.rows" h-key="row.id" +data-hemx-key="row.id"><li data-hemx-slot="row"></li></template>"#,
        r#"<template h-for="row in &self.rows" h-key="row.id"><li +data-hemx-key="row.id"></li><li data-hemx-slot="row"></li></template>"#,
        r#"<template h-for="row in &self.rows" h-key="row.id"><li +data-hemx-key="row.id"><section data-hemx-root><span data-hemx-slot="row"></span></section></li></template>"#,
        r#"<template h-for="row in &self.rows" h-key="row.id"><li +data-hemx-key="row.id"><section data-hemx-island><span data-hemx-slot="row"></span></section></li></template>"#,
        r#"<template h-for="outer in &self.rows" h-key="outer.id"><li +data-hemx-key="outer.id"><template h-for="row in &outer.rows" h-key="row.id"><span data-hemx-slot="row"></span></template></li></template>"#,
    ] {
        let error = inspect(source)
            .err()
            .expect("missing rendered key must fail");
        let message = error.to_string();
        assert!(message.contains("templates/roles.heml: bytes"), "{message}");
        assert!(message.contains("keyed row slot `row`"), "{message}");
        assert!(message.contains("+data-hemx-key=\"row.id\""), "{message}");
    }
    for source in [
        r#"<template h-for="row in &self.rows" h-key="row.id"><li +data-hemx-key="row.id"><span data-hemx-slot="row"></span></li></template>"#,
        r#"<template h-for="row in &self.rows" h-key="row.id"><li data-hemx-root +data-hemx-key="row.id"><span data-hemx-slot="row"></span></li></template>"#,
        r#"<li h-for="row in &self.rows" h-key="row.id" +data-hemx-key="row.id"><span data-hemx-slot="row"></span></li>"#,
        r#"<template h-for="outer in &self.rows" h-key="outer.id"><li +data-hemx-key="outer.id"><template h-for="row in &outer.rows" h-key="row.id"><span data-hemx-slot="row" +data-hemx-key="row.id"></span></template></li></template>"#,
    ] {
        assert!(inspect(source).is_ok(), "{source}");
    }
}

#[test]
fn a_repeated_form_must_keep_one_contract() {
    let twice = |second: &str| {
        inspect(&format!(
            r#"<form data-hemx-form="profile"><input name="name"></form><form data-hemx-form="profile">{second}</form>"#
        ))
    };
    twice(r#"<input name="name">"#).unwrap();
    for second in [
        r#"<input name="email">"#,
        r#"<input name="name" required>"#,
        "",
    ] {
        let error = twice(second).map(|_| ()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("profile"), "{error}");
    }
}
