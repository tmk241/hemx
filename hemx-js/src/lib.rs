pub const RUNTIME_ABI_VERSION: u32 = 3;
/// Complete, self-contained runtime; its content hash covers all source modules.
pub const RUNTIME_JS: &str = include_str!(concat!(env!("OUT_DIR"), "/hemx.js"));
pub const RUNTIME_D_TS: &str = include_str!("../runtime/hemx.d.ts");

include!(concat!(env!("OUT_DIR"), "/runtime_asset.rs"));

/// The runtime script's URL as a value that Hemplate accepts in `<script src>`.
///
/// Hemplate refuses a plain string there, because even an `https:` URL there
/// would load code. This path is a constant of the build: same-origin and
/// content-addressed. Use it as a template field and no unchecked constructor
/// is needed in application code:
/// `<script src="{+ self.runtime +}" defer></script>`.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RuntimeScript;

impl core::fmt::Display for RuntimeScript {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(RUNTIME_JS_PATH)
    }
}

impl hemplate_runtime::ResourceValue for RuntimeScript {}
