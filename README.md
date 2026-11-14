# Hemx

Hemx is checked hypermedia for Rust. Applications render Hemplate views, handle
events in typed Rust functions, and return generated UI effects. The browser runs
a small effect interpreter instead of a virtual DOM, hydration framework, or
client-side expression language. The same core compiles for native servers and
server-side Wasm isolates; platform storage, sockets, and lifecycle remain
application concerns.

## How it works

1. `.heml` templates declare page roots, slots, collections, forms, handles, and keyed rows.
2. `hemx-build` generates typed Rust helpers from that surface.
3. `#[hemx::handler]` functions accept ordinary Rust inputs and return typed effects.
4. `hemx-axum` serves pages, assets, handler routes, and effect responses.
5. The browser runtime validates the build fingerprint and applies effects within the current root.

```rust,ignore
#[hemx::handler]
async fn add_todo(app: App, form: hemx_axum::Form<NewTodo>) -> impl hemx::IntoEffect {
    let todos: Vec<TodoRow> = app.add(form.0).await;
    ui::todos::rows.set(&todos)
}
```

```html
<form action="/todos" method="post" data-hemx-form="new_todo" data-hemx-handle="add_todo">
  <input name="title" required>
  <button type="submit">Add</button>
</form>
<ul data-hemx-collection="rows"></ul>
```


This excerpt uses a `todos.heml` template, application state `App`, and an
application-defined `TodoRow` implementing `Hemplate` and `hemx::KeyedPartial`.
Effects declare state rather than issue commands. A collection either receives
its complete content (`set`) or a transition from one key order to the next
(`transition(&before, &after, &changed)`): only the steps between the two
orders and the changed rows travel, and the browser applies them only when its
rows are in the `before` order. A delta already at its resulting order is
skipped. Merging preserves every intermediate operation in order: an intervening
update can affect unsent form values even when the final defaults look the same.
Never discard an unsent declaration in favor of a newer one. Keyed row targets
replace one existing row; ordinary slots remain HTML/text update hosts. Templates
are lowered when they compile, so every render already carries the final
markers of nested components.

Wire ABI and runtime ABI are version 3; the surface schema is version 2.
Encoding is fallible: `batch.to_wire()?` rejects incompatible or oversized
batches before emitting bytes. Earlier wire ABIs are rejected, not translated.

## Build-time formatting

`hemx_build::app().run()` requires canonical Hemplate layout by default. A build
error names every noncanonical template and the fix: `hemplate-fmt templates`.
Use `hemplate-fmt --check templates` to check without rewriting. Formatting
preserves rendered output, attribute order, expressions, and raw/preformatted
content.

An application may explicitly opt out in `build.rs`:

```rust,ignore
hemx_build::app().check_format(false).run()?;
```

Custom template directories and precomputed surfaces do not disable the check.
See [hemx-build](hemx-build/README.md) for the build contract.

## Run a complete example


The [Axum + Hemplate counter](examples/counter/README.md) has a page with a nested component,
generated typed form/resource/handle APIs, the actual browser runtime, and one
mutation path for enhanced effects and native form redirects:

```console
cargo run -p hemx-counter-example -j4
# Open http://127.0.0.1:3000; Ctrl-C to stop.
cargo test -p hemx-counter-example -j4
```

Run from this repository root. The example binds loopback
only and uses shared process-local state, not production authentication or
storage. Disable JavaScript to try the native fallback.


There is one render path. `hemx-build` hands Hemplate the generated resource IDs
while templates compile, so rendering a view already produces the final
`data-hemx-resource` / `data-hemx-action` markers and the hidden `__h` / `__b`
fields of handled forms. Nothing rewrites HTML after rendering: interpolated
text and trusted raw HTML reach the page unchanged. Resource names must be
literal (`data-hemx-slot="count"`, never `+data-hemx-slot`).

Render any view with the generated `heml::render(&view)` and pass its `Html`
to `hemx_axum::PageResponse::full(..)`. No template name is needed: every
template was lowered when it compiled, and every `data-hemx-root` already
carries the build that rendered it. That `Html` knows its build; the response
names it in a header and never rewrites the HTML. `PageResponse` does not accept plain strings. Inside the template,
compose children with `{+ Child::new(...) +}`: Hemplate renders a component
directly into the parent's buffer, while ordinary text values are escaped.
Raw `{+= ... =+}` is for already-produced, explicitly trusted HTML, not
component composition; it accepts Hemx's `SafeHtml` and rendered `Html` (or
Hemplate's `TrustedHtml`), never a plain string. `heml` is the generated Rust module, not another
template operator.

`hemx_axum::action` answers both representations of a form action from one
handler: effects for the runtime; for a plain form, a 303 to the last `Visit`
the handler returns (else a declared same-origin page), or a 422 feedback page
for invalid input and handler failures. `hemx_axum::runtime_route()` serves the
browser runtime; the template includes it through the typed `RuntimeScript`.

## Versions

Every Hemx package (`hemx`, `hemx-core`, `hemx-derive`, `hemx-build`, `hemx-js`,
`hemx-axum`, `hemx-test`) is released under one version and pins the others
exactly, so generated code, browser runtime and adapter always agree. Hemx 0.8
uses Hemplate 0.6. There is no compatibility across releases: update all of
them, rebuild templates, server and runtime together.

```toml
[dependencies]
hemplate = { version = "0.6.0", default-features = false, features = ["derive"] }
hemx = "0.8.0"
hemx-axum = "0.8.0"

[build-dependencies]
hemx-build = "0.8.0"
```

## Changes in 0.8

Since 0.6.1 (0.7.0 of `hemx-test`):

- **Templates.** A control named `__h` or `__b` inside a handled form, an
  `h-key` outside an `h-for` element, `+data-hemx-root`, resource names that
  are Rust keywords or collide with generated items, and two resources whose
  generated IDs collide now fail the build at the template. A slot inside a
  keyed `h-for` must render its key (`+data-hemx-key="row.id"`) on itself or
  an ancestor in the same iteration. A `<form data-hemx-form>` without a
  handle now gets its resource marker.
- **Fingerprints** cover each form control's kind and multiplicity and each
  handle's form binding, so changing them reports open pages as stale.
- **Roots** carry `data-hemx-build` from rendering; `PageResponse` no longer
  rewrites HTML.
- **Handler failures** that carry effects stay failures: `dispatch` returns
  `Err(DispatchRejection::HandlerError(HandlerFailure::Effects(..)))`, whose
  response is still those effects, and a native submission gets the feedback
  page (422, or a declared failure response's status) instead of a success
  redirect.
- **Visit URLs** must be a path on this origin or an absolute HTTP(S) URL
  (`hemx_core::is_visit_url`); encoding and decoding reject anything else.
- **SSE folding** splits a run at the wire budget instead of leaving an
  oversized run unfolded.
- **Native redirects** follow the last `Visit` a successful handler returns,
  such as `push(format!("/items/{id}"))`.
- **Negotiation** honors quality values: `application/hemx;q=0`, or a lower
  quality than `text/html`, selects the document answer.
- **Generated slots** offer `.focus()` (keyed rows `.focus(key)`).
- **Browser runtime.** `Visit` partially navigates only within this origin;
  other HTTP(S) URLs navigate natively and other schemes are refused. A built
  root applies only responses that name its build: a page without one is
  opened natively, an action answer without one is reported, never resent.
  A newer navigation of a root cancels an older one. Back/forward
  refetches into the root that made the history entry. `window.hemx.applyHtml`
  and `applyBatch` require a connected root element.
- **Cross-site check.** Without `Sec-Fetch-Site`, a request whose `Origin`
  does not name the requested host is rejected (403); proxies must forward
  `Host`.
- **SSE** folds at most one run ahead of a slow client, and an unreadable
  `Last-Event-ID` starts from a snapshot.
- **Removed, without replacement shims:** `navigate` (use `push`), `redirect`
  (use `replace`), `hemx_axum::handlers` (use `interactions`), the `Registry`
  and `InteractionHandlers` aliases, `runtime_js_route_path` and
  `runtime_js_script_src` (use `runtime_js_path`), the raw-ID
  `HandlerRegistry::register*` methods (use `on*` with generated handles),
  `TestProcess::start` (use `TestProcess::builder`), `data-hemx-interval`
  (use `data-hemx-every`), the `data-slot` spelling (use `data-hemx-slot`),
  `x-hemx-partial: true` (the header is `1`), `data-hemx-nav` (use
  `data-hemx-boost` on the link itself), and `hemx_test::axum::RouterTestError::Router`,
  which an Axum router can never produce. Boost now also applies to the marked
  link or GET form itself; `data-hemx-history` no longer enhances a GET form on
  its own, and boost never enhances a POST form. `SafeHtml` and `Effect` no longer
  implement `Deserialize`. Hemx and Hemplate crates must come from the same
  release; there is no compatibility across releases.

## Design boundary

Hemx owns checked UI effects and their browser runtime. It does not own routing,
databases, authentication, CSS, or application state. Those remain ordinary
Rust and web concerns. Browser-specific behavior belongs in explicit leaf islands
rather than a second application model.

The normal application path is:

- `hemx` for handler and effect APIs;
- `hemx-build` for generated resources;
- `hemx-axum` for Axum integration;
- `hemx-js` for the browser effect runtime.

Server-side Wasm uses the same core crates and canonical effect batches; it does
not require a separate Hemx Wasm runtime package.

## Workspace

| Package | Purpose |
| --- | --- |
| `hemx` | Application-facing facade and handler macro export |
| `hemx-core` | Effect types, protocol values, validation, and runtime primitives |
| `hemx-derive` | Procedural macros |
| `hemx-build` | Build-time template analysis and generated resources |
| `hemx-axum` | Axum routes, responses, assets, and server push |
| `hemx-js` | Browser runtime source |
| `hemx-test` | Test support for applications |

## Agent skill

The optional [`idiomatic-hemx`](https://github.com/tmk241/hemx-skills) skill
helps coding agents apply Hemx's generated-resource and server-owned effect
model:

```console
npx skills@latest add tmk241/hemx-skills --skill idiomatic-hemx
```

## Development

```console
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace --all-targets --all-features
cargo deny check licenses sources
```

## Related projects and acknowledgements

[htmx](https://htmx.org/) helped popularize the HTML-over-the-wire,
hypermedia-driven approach that inspired Hemx. Hemx is an independent
implementation and does not bundle htmx.

Hemx builds on [Hemplate](https://github.com/tmk241/hemplate),
[Tokio](https://github.com/tokio-rs/tokio),
[Axum](https://github.com/tokio-rs/axum), and the Rust procedural-macro
ecosystem. Thank you to their maintainers and contributors.

## License

MIT
