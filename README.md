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
exactly, so generated code, browser runtime and adapter always agree. Hemx 0.9
uses Hemplate 0.6. There is no compatibility across releases: update all of
them, rebuild templates, server and runtime together.

```toml
[dependencies]
hemplate = { version = "0.6.0", default-features = false, features = ["derive"] }
hemx = "0.9.1"
hemx-axum = "0.9.1"

[build-dependencies]
hemx-build = "0.9.1"
```

## Changes in 0.9

Since 0.8.0:

- **Other transports.** `hemx::interaction` (`hemx_core::interaction`) holds
  the interaction protocol without any transport or `std`: `Submission` (the
  reserved `__h`/`__b` fields, `require_build`, typed `decode`),
  `accepts_effects`, the cross-site rule `admits`, `native_location`, and the
  header, field and media-type names. A Worker or service-worker adapter wraps
  it in a few lines; `hemx-axum` uses the same functions. `RuntimeScript`, the
  typed `<script src>` value, moved to `hemx-js` (still re-exported by
  `hemx-axum`).
- **Places.** A boosted link to a place on the page already shown
  (`href="#m5"`) is the browser's own fragment navigation. A partial navigation
  to another page with a fragment ends in the browser's fragment navigation, so
  it scrolls and `:target` matches.
- **`hemx:navigated`.** A root emits it, with `detail.url`, after every
  partial navigation and history refetch it applied.
- **Requests belong to their page.** A partial navigation to another page
  cancels the requests, queued requests and debounced sends started inside the
  content it replaces; a late answer never lands on the next page.
- **`hemx:error` names its source.** `detail.source` is the form, trigger or
  link whose request or answer failed, `null` for streams and `applyBatch`.
- **Typing while a request is out.** A response that renders exactly what its
  own request submitted no longer takes back what was entered since; a GET
  form sent on `input` can follow typing.
- **Rows without `moveBefore` (Safari).** For `Rows` and `RowsDelta`, a row
  holding focus, a selection, media or an open dialog stays in place and the
  rows around it move; only two such rows that must pass each other fail the
  change. A morph that reorders a slot's children still refuses to move such
  a node.
- **Repeated resources.** A form or slot rendered more than once in one scope
  no longer fails a morph of the slot or row around it, including boosted
  navigation. Addressing it stays ambiguous: by an effect, or as the outermost
  resource of a page update.
- **Renamed, without aliases:** the `hemx_axum::HEMX_*` protocol constants are
  `PARTIAL_HEADER`, `FINGERPRINT_HEADER`, `TITLE_HEADER`, `TOKEN_HEADER`,
  `LEDGER_HEADER`, `CONTENT_TYPE`, `HANDLE_FIELD`, `BUILD_FIELD`, `SSE_EVENT`
  and `SSE_END_EVENT` (defined in `hemx::interaction`, re-exported by
  `hemx-axum`; `HEMX_RUNTIME_CONTENT_TYPE` keeps its name).
  `InteractionForm::handle_id` is a method, and `InteractionForm::submission()`
  gives the protocol view.
- **Documented:** triggers and request policy (`data-hemx-on`, debounce,
  polling, pending state), forms that save on `change`, custom elements as the
  lifecycle of browser-owned elements, and components shared between crates.

0.9.1 changes no behavior. It documents that `data-hemx-every` does not
depend on the tab being visible, shows how an application polls only while
its page is looked at, and covers that with a browser check.

Hemx and Hemplate crates must come from the same release; there is no
compatibility across releases.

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
