# Working on Hemx

## Where things belong

- `hemx-core`: effects, typed resources, wire encoding and the transport-neutral
  interaction protocol (`hemx_core::interaction`).
- `hemx-build` / `hemx-derive`: template inspection, generated resources and macros.
- `hemx-js`: browser runtime and its typed script path; `hemx-axum`: HTTP and SSE
  integration for Axum, which takes every protocol rule from the core.
- `hemx`: application facade; `hemx-test`: public testing helpers.

Keep application state, routing, authentication, persistence and styling outside
core. Use generated resource types rather than copied IDs or selectors. Effects
must stay within their owning root and reject incompatible builds. Custom
browser widgets belong in explicit islands. There is no compatibility across
releases: remove what a change replaces instead of keeping aliases.

## Checks

Add a focused regression test for changed behavior. Templates must stay in the
canonical layout (`hemplate-fmt --check templates`); the build enforces it.
Before finishing, run:

```console
npm run check
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace --all-targets --all-features
RUSTDOCFLAGS='-D warnings' cargo doc --workspace --no-deps --all-features
cargo deny check licenses sources
cargo check -p hemx-server-wasm-test --target wasm32-unknown-unknown
sh tests/browser/run.sh firefox
sh tests/browser/run.sh chromium
sh tests/browser/run.sh webkit
```

`npm run check` needs `npm ci` once. It formats, lints and type-checks every
JavaScript module strictly and compares `hemx-js/dist/hemx.js`, the script that
ships, with what the modules in `hemx-js/runtime/` build. After a change run
`npm run fix` and `npm run build`.

`cargo test` only compiles the browser suite; `tests/browser/run.sh` runs it in a
fresh profile (`webkit` uses Playwright's image through podman or docker). The
server-side Wasm build must not pull in `tree-sitter` or `hemplate-parser`
(`cargo tree -p hemx-server-wasm-test --target wasm32-unknown-unknown`).

## Versions

Every package shares the `[workspace.package]` version and pins its siblings
exactly (`=x.y.z`); a release bumps that one version and publishes all
packages. Verify them with `cargo package`, including its archive build.
Update READMEs and Rustdoc when APIs or behavior change.

Keep credentials, machine-local files, temporary plans and build/test output out
of Git. Preserve license and attribution files in both sources and packages.
