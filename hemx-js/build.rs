//! Names the runtime script after its content. The script itself is built from
//! `runtime/` by `npm run build` and checked in, so Cargo needs no JavaScript
//! tools; `npm run check` fails when the two differ.

use sha2::{Digest, Sha256};
use std::path::Path;
use std::{env, fs};

const RUNTIME: &str = "dist/hemx.js";

fn main() {
    println!("cargo:rerun-if-changed={RUNTIME}");
    let runtime = fs::read(RUNTIME).unwrap_or_else(|error| panic!("{RUNTIME}: {error}"));
    let hash = format!("{:x}", Sha256::digest(runtime));
    let out_dir = env::var("OUT_DIR").expect("OUT_DIR");
    fs::write(
        Path::new(&out_dir).join("runtime_asset.rs"),
        format!(
            "pub const RUNTIME_JS_HASH: &str = \"{hash}\";\n\
             pub const RUNTIME_JS_PATH: &str = \"/hemx.{hash}.js\";\n"
        ),
    )
    .expect("write runtime asset constants");
}
