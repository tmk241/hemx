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
exactly, so generated code, browser runtime and adapter always agree. Hemx 0.11
uses Hemplate 0.7. There is no compatibility across releases: update all of
them, rebuild templates, server and runtime together.

```toml
[dependencies]
hemplate = "0.7.0"
hemx = "0.11.4"
hemx-axum = "0.11.4"

[build-dependencies]
hemx-build = "0.11.4"
```

## Changes in 0.11

0.11.4 leaves open what a person opened:

- an update no longer closes a `<details>` or `<dialog>` that a person opened, nor
  opens one they closed. The server's markup decides when it changes, when another
  page arrives, and in the answer to something pressed inside;
- a modal `<dialog>` that an update closes gives the page back. Before, it went out
  of sight and the page could no longer be used;
- a form that navigates for a value just chosen keeps the window where it stands also
  in Safari, which gives a pressed checkbox no focus.

0.11.3 repairs lists that go on by themselves, a boosted GET form with
`data-hemx-revealed` and `data-hemx-history="replace"`:

- the window and the focus stay where they are instead of jumping to the top;
- a link pressed just as the list goes on is followed, not cancelled;
- other requests on the page, such as marking a row, go on;
- after another search or page, the new list goes on as well when it reuses the
  form's `id`;
- a failed answer is reported and keeps the page, instead of loading the failure.

0.11.2 keeps a page's stream when the end of the one before it arrives late: after
a page was drawn again with the same `data-hemx-sse`, it could stay without one.

0.11.1 changes no behaviour and no interface. The browser runtime is written as
typed ES modules and ships minified: 22 KB instead of 39 KB compressed.

Since 0.10.0:

- **A page answer updates the whole root**, attributes included. Before, a
  partial navigation replaced only slots and forms, so text beside them went on
  saying what the previous page said, and repeated forms without a slot around
  them made it fail. A slot around the whole page is no longer needed.
- **Pages are shown whatever their status.** A boosted link to a page that
  answers 404 shows that page: in the root if its build rendered it, else by
  the browser.
- **Refusals reach the person.** The runtime shows the text of
  `HandlerFailure::refused` in the error outlet and reports `HEMX_REFUSED`.
- **One error event.** A missing effect target and a mistake in a root's
  attributes are `hemx:error` like every other failure, so every text in an
  outlet can be translated. An answer whose asking element has left the page
  ends without an error.
- **`hemx:applied`** tells when an answer is in place, and who asked for it. An
  action ends in exactly one of it and `hemx:error`: a lost attempt that its
  ledger resend recovers is no longer reported as a failure.
- **A finished stream** opens again when a page answer renders its address again.
- **Slot names** need to be unique only within their template.

**Breaking:**

- `HandlerFailure` has the variants `Refused`, `RefusedOnPage` and `Internal`.
  `HandlerFailure::response(status, text)` is `refused(FailureStatus, text)`,
  and `effects(effects, context)` is `refused_on_page(text, effects, context)`,
  whose `text` a document shows. `DispatchRejection::HandlerError` has the fields
  `failure` and `build`.
- `Native::new` passes its feedback a `Problem` instead of a `&str`.
- The events `hemx:missing-target`, `hemx:missing-content-slot`,
  `hemx:events-error`, `hemx:polling-error` and `hemx:revealed-error` are
  `hemx:error`. `hemx:sse-error` tells only of a lost connection.
- A root is recognized by its element, its name and its `id` together. Pages that
  differ outside the root need different roots.
- In `hemx-test`, `form`, `handle_form_body` and `unknown_handle_form_body` take the
  build fingerprint, without which an action refuses the submission as stale. `enhanced()` submits as the
  browser runtime does and `refusal()` reads what it would show.
- HTML given to `applyHtml` that contains the root must carry its
  `data-hemx-build`, as `heml::render` writes it.
- Elements of a root that only a script added are gone after a navigation, as
  those in a slot always were. Keep them in an island.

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
