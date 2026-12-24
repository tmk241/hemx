# hemx-js

Browser runtime assets embedded by Hemx integrations.

## Native forms

The browser validates a submission and runs every `submit` listener first. Hemx
decides last: if no listener canceled the event, it takes the submission over by
canceling that submit event and sending it itself. It never starts, cancels or
intercepts a navigation, so automation such as Playwright sees an ordinary
submit and is never left waiting for a navigation. Unsupported methods,
encodings, targets, or origins leave the native form submission alone.

Use `event.preventDefault()` in a submit listener to veto the action. A listener
that only stops propagation keeps the native submission. Register vetoes before
the submission starts: a listener added to `window` while the submit event
dispatches runs after Hemx has taken the submission over.

Hemx serializes the submission exactly once with `new FormData(form,
submitter)`: successful controls, submitter overrides, image coordinates, and
`formdata` additions are included, and `formdata` fires once.
GET enhancement performs page navigation and updates URL/history after applying
the response. Ordinary POST effects do not rewrite URL/history unless an effect
explicitly requests navigation.

Native HTTP remains the baseline: endpoints must return useful HTML or redirects
without enhancement, sharing validation and mutation logic with their effect
responses. See `hemx-axum` for transport integration. A failed enhanced POST is
reported, never automatically replayed as a native submission.

## Navigation and content a root accepts



`data-hemx-boost` on a link, on a GET form, or on any element around them in
the root opts them into partial navigation: the runtime fetches the page and
updates the root instead of loading a new document. `data-hemx-history="replace"`
on the link or form, its submitter, or an element around it replaces the current
history entry instead of pushing one; it never enhances anything by itself.
POST forms are enhanced only as generated actions (`data-hemx-handle`), never by
boost, and the build rejects `data-hemx-boost` on a link without a real `href`
or on a POST form.

Partial navigation, from enhanced anchors, GET forms and `Visit` effects, only
fetches HTTP(S) pages of this origin. A `Visit` to another origin is an
ordinary navigation. A `Visit` URL must be a path on this origin or an absolute
HTTP(S) URL (`hemx_core::is_visit_url`); the decoder rejects a batch with any
other, such as `javascript:`. Anchors keep their effective target: an own `target` or the
document's `<base target>` other than `_self` stays native.

Every root is rendered by a Hemx build and carries `data-hemx-build`; an
element with only the root marker is reported once and never bound. A root
that loses its build stops its streams, timers and requests until a build
returns. A root
applies HTML or effects only from responses whose `x-hemx-fingerprint` names
its build; a response from another build is reported stale, and a response
without a build is not a Hemx answer, so navigation falls back to the browser
and an action reports it.

### What a page answer changes


**The root is the page.** A page answer updates the whole root by morphing it:
its content, in a slot or not, and its own attributes, such as `class` and
`data-hemx-sse`. Nothing in the root goes on saying what the page before said.
What stands outside the root (`<head>`, a header or footer around it) is never
touched except for the document title. Pages that differ there give their roots
different names (`data-hemx-root="reader"`) or `id`s: a root shows only a page
that has the same root, by element, name and `id`, and the browser loads any
other. It also loads a page whose elements the morph cannot match, such as one
that uses an `id` twice; `hemx:error` says what is wrong with it.

An answer without a root of its own is a part. It updates just the slots, rows
and forms it holds, each found by its own marker. A root inside one of them is
content of that part.

**The status does not decide.** A page that answers 404 or 503 is shown like any
other, as the browser would show it: by the root if its build rendered it, by
the browser if not. Only what nobody asked for (row recovery, a poll, a
list that goes on as it comes into view) keeps the page, and reports a failed
status or an answer the root cannot show.

`window.hemx.applyHtml(html, root)` and `applyBatch(bytes, root)` require a
connected `data-hemx-root` element and check batches against its build; there
is no document-wide fallback.

### Places on a page


A fragment names a place, not a page. A boosted link whose URL differs from
the page already shown only by its fragment (`<a href="#m5">` on that page)
is left to the browser: nothing is fetched, and scrolling, `:target`,
`hashchange` and the history entry are the browser's own.

A partial navigation to another page with a fragment (`/rooms/7#m5`, from a
link, a GET form or a `Visit`) fetches the page, makes its history entry, and
then lets the browser navigate to the fragment as it does after a page load,
so `:target`, `scroll-margin` and the focus starting point work. The entry
stays the root's: Back and Forward refetch it like any other.

After every partial navigation and history refetch it applied, the root emits
a bubbling `hemx:navigated` event whose `detail.url` is the URL now shown, once
the history entry is in place. Browser code that holds state for a page (a
fetch it started, a socket subscription) uses it to drop what belonged to the
page before; an element that survives the morph does not say which page it now
belongs to.

### How a page arrives


A partial navigation keeps the document, so the runtime does what loading a
document would have done for the window and the focus:

- **Another page shows from its top.** After a push or replace navigation to
  another page (another path or query) the window is scrolled to its top, and
  from there the browser goes to the place the URL names, if it names one the
  page has. The page already shown (a link to itself, a recovery refetch)
  stays where it stands.
- **A page reached through history stands where it was left.** The runtime
  remembers where the window stood when each of its history entries was left
  and returns there once that entry's page is applied. The browser restores
  its own record earlier, while the page being left is still shown, which
  cuts the place short when that page is the shorter one. An entry the
  browser makes for a place on the page (`#m5`) is the browser's to restore.
- **`autofocus` is honoured.** After a push or replace navigation to another
  page the first `autofocus` element of the root that takes the focus gets
  it and is scrolled into view, as on a loaded page: not when the URL names a place, not when the page
  is reached through history. A `focus()` effect in the answer that navigates
  applies to the page being left; `autofocus` is how the page that arrives
  says where the focus belongs.
- **A form at work is no arrival.** A form that navigates for what was just
  entered or chosen in it, or while it holds the focus (a search that follows
  typing, a filter being set), carries on with its own page: the window stays where it stands and the focus where it is.
  Name a place in its `action` (`/list#results`) to move the window there.
- **A page that goes on by itself is left by nobody.** A navigation nobody did
  anything for, from a form that came into view (`data-hemx-revealed`) or that
  polls (`data-hemx-every`), leaves the window, the focus and other requests
  alone. An endless list names the pages it shows in its URL this way:

  ```html
  <form id="more-3" action="/films" data-hemx-boost
        data-hemx-history="replace" data-hemx-revealed>
    <input type="hidden" name="page" value="3">
    <a href="/films?page=3">More</a>
  </form>
  ```

  The answer renders the longer list with the next form in it; its new `id`
  makes it a new trigger. Such a navigation never cancels one on its way: when
  someone presses a link just as the list goes on, the link is followed, and
  the list goes on only if that page does not arrive. An answer that failed is
  reported and leaves the page as it is; a redirect is followed.
- **A page being left owes its nodes no state.** Where the browser has no
  `moveBefore` (Safari), an update of the page shown refuses to move a node
  that holds the focus, a selection or playing media. A navigation to another
  page never fails for that: the node is put in again without that state, as
  loading the next page would not have kept it either.

Only the window is scrolled. A scrolling element that both pages have keeps
its own position like any other state of a kept element; a page that wants it
elsewhere says so on `hemx:navigated`.

### Requests belong to their page


A partial navigation to another page ends every action request, queued
request, and debounced or throttled send that was started inside a slot, row
or form, or by an element the next page does not have. Their answers were made
for content that is going away, and a morph may keep the asking element for the
next page (a poll form with the same `id`), so nothing else could tell a late
answer from a current one. The rest of the root is the shell around them, and
a nested root is its own page: requests of their triggers continue, and so does the form that navigates, since
the next send of a search that follows typing continues its navigation. A
refetch of the page already shown (Back to the same page, row recovery) cancels
nothing. The server may still complete a cancelled request; only its answer is
dropped.

A trigger that belongs to one page, such as a button refreshing the open room,
therefore sits in a slot, a row or a generated form. Outside of them it counts as
shell, and its late answer is applied to whatever page is shown then.

An answer may also come back to a page whose asking element has gone for another
reason, such as an application batch that put another view in its place. Its
effects still apply where they find their target. Where they do not, nobody is
waiting for them, and the answer ends without an error.

## Request deadlines


Enhanced action requests have a **ten-second default**. A form or standalone
interaction trigger can set a longer or shorter client deadline:

```html
<form action="/export" method="post"
      data-hemx-form="export" data-hemx-handle="export"
      data-hemx-timeout="120s">
  <button>Export</button>
</form>
```

Use whole milliseconds (`250` or `250ms`) or whole seconds (`120s`). Values must
be positive and at most 2,147,483,647 milliseconds; surrounding whitespace follows
JavaScript's `String.trim`, consistently in the builder and browser. Zero, empty values, fractions, unknown units and overflow are errors,
not an unlimited-wait mode. Invalid literal template values fail the build;
invalid dynamic/DOM values report an error before sending or replacing a request.

For a form interaction the setting belongs to the **form**, not its submitter.
For a non-form interaction it belongs to the triggering element. There is no
inheritance from a root or ancestor and no global configuration. Hemx captures
the value when it admits the interaction, alongside its submitted data. Queued
requests keep that value even if the attribute later changes.

The timer starts when the request executes, excluding queue wait, and remains
active through upload and reading the complete response body. Expiry aborts
client waiting, clears pending indicators/disabled controls and, unless the one
token resend described below follows, reports one `HEMX_REQUEST_FAILED` event
through the normal localizable error path. Inputs remain intact.

## One resend with a submission token


Every enhanced POST carries a fresh random token in `X-Hemx-Token`. When an
action's responses declare a server ledger (`x-hemx-ledger`, sent by
`hemx_axum::action_with_ledger`), a submission whose response was lost or
arrived after its deadline is **sent once more with the same token**. The server returns the first result of that token instead of
running the action again; if the first request still runs, the resend fails
with `HEMX_SUBMISSION_PENDING`. The page is told what came of the resend, not of
the attempt it replaces: a recovered result applies normally. HTTP errors, stale builds and effect failures are final and
never resent. Without a declared ledger nothing is resent, exactly as before.
The page learns the declaration from that action's earlier responses, so the
first submission after loading cannot be resent.

This is not a server execution deadline or a rollback guarantee. A proxy/server
may impose a shorter limit; a server operation may still finish after the client
stops waiting. Applications own recovery and idempotency. Work that must survive
navigation or expose resumable progress belongs in application-owned jobs, with
SSE or another existing read path for progress. This attribute does not change
SSE connections or ordinary link navigation.

Hiding the page (`pagehide`) cancels its requests, and requests queued behind
them never start, also when the page returns from the back/forward cache.

## Error messages

Hemx writes its default English message into the owning root's
`[data-hemx-error]` outlets **before** emitting `hemx:error` on that root.
A synchronous listener can replace that text; the request's outer error handler
will not overwrite it or emit the failure again. The next request may clear it.
Use `textContent`, not `innerHTML`, for translated messages:

```js
const root = document.querySelector("[data-hemx-root]");
const messages = {
  HEMX_REQUEST_FAILED: "Die Anfrage ist fehlgeschlagen. Bitte den Stand prüfen.",
  HEMX_STALE_BUILD: "Diese Seite ist veraltet. Bitte neu laden.",
  HEMX_BATCH_FAILED: "Die Anzeige konnte nicht aktualisiert werden. Bitte den Stand prüfen.",
  HEMX_ROWS_DRIFT: "Die Anzeige ist nicht mehr aktuell. Bitte neu laden.",
  HEMX_UNSUPPORTED_ABI: "Diese Version wird nicht unterstützt. Bitte neu laden.",
  HEMX_RUNTIME_FAILED: "Die Anzeige konnte nicht verarbeitet werden.",
  HEMX_SUBMISSION_PENDING: "Die Anfrage wird noch verarbeitet. Das Ergebnis steht noch nicht fest.",
  HEMX_MISSING_TARGET: "Die Anzeige konnte nicht aktualisiert werden. Bitte neu laden.",
  // Not HEMX_REFUSED: the outlet already says it in the application's words.
};
root.addEventListener("hemx:error", event => {
  // A nested root's events bubble; do not translate another root's outlets.
  if (event.target !== root) return;
  // Leave Hemx's default message intact for codes this application does not know.
  if (!Object.hasOwn(messages, event.detail.code)) return;
  const message = messages[event.detail.code];
  for (const outlet of root.querySelectorAll("[data-hemx-error]")) {
    if (window.hemx.rootOf(outlet) === root) {
      outlet.textContent = message;
    }
  }
});
```

The event's `detail` contains a stable `code`, diagnostic `message`, HTTP
`status` when available (`null` otherwise), `source`, and `target`. Do not parse the
English diagnostic for application decisions. `HemxErrorCode` and
`HemxErrorDetail` are exported in `hemx.d.ts`; no translation registry or extra
markup is needed.

`detail.source` is the form, standalone trigger or link whose request failed
or whose answer could not be applied, and `null` for everything no element
asked for: a stream's batch, `window.hemx.applyBatch`, a `Visit`, a history
refetch. Code that must react to one submission failing, such as restoring a
sent line, compares it with its own form instead of guessing from the code:

```js
root.addEventListener("hemx:error", (event) => {
  if (event.detail.source === composer && event.detail.code === "HEMX_REQUEST_FAILED") restore();
});
```

- `HEMX_REFUSED`: the application refused the action and says why.
  `detail.message` and the outlet carry its own text, already in the person's
  language. Only plain text that names the root's build counts, as
  `hemx_axum::HandlerFailure::refused` sends it; the body of any other failed
  response, such as a proxy's, is never quoted.
- `HEMX_REQUEST_FAILED`: HTTP, network, timeout, or response-handling failure.
- `HEMX_STALE_BUILD`: the response or batch belongs to a different build. Reload
  to continue; Hemx never replays the rejected interaction.
- `HEMX_BATCH_FAILED`: a batch could not be decoded or applied. Earlier effects
  may already have applied; later effects in that batch stop.
- `HEMX_MISSING_TARGET`: the page has no place for an effect of the batch;
  `detail.target` is the resource reference. Also HTML given to `applyHtml` that
  has no place in the root, with `target` being `null`.
- `HEMX_ROWS_DRIFT`: rows still disagree after the page was fetched again.
- `HEMX_UNSUPPORTED_ABI`: the batch uses an unsupported wire ABI version.
- `HEMX_RUNTIME_FAILED`: another runtime operation, such as HTML reconciliation,
  failed.
- `HEMX_SUBMISSION_PENDING`: a token resend arrived while the server still ran
  that submission's first request (HTTP 425); its result is not yet known.

These codes describe the client failure, **not whether a write committed**.
A failed request can have an unknown server outcome; a failed batch can follow a
successful server mutation. Do not add application retries of writes; only a
ledger-backed action makes the runtime's single resend safe. Public
`window.hemx.applyBatch` still returns `false` on failure, and an SSE batch failure
still stops only that batch, not the next independently received one.

Every failure the runtime shows in an outlet is a `hemx:error`: there is no
second event for some of them. A mistake in a root's own attributes, such as an
invalid `data-hemx-every`, is one too (`HEMX_RUNTIME_FAILED`).

## When an answer is in place


`hemx:applied` is the counterpart of `hemx:error`: the root emits it, bubbling,
once an answer is in place. `detail.source` is the form, trigger or link that
asked, and `null` for what no element asked for: a stream's batch, a `Visit`,
`window.hemx.applyBatch`. An action that was answered ends in exactly one of the
two events, also one whose answer changes nothing (204). An answer whose rows had
drifted is in place once the page fetched for them is. After a navigation the
event follows `hemx:navigated`. A listener may submit the same form again.

```js
// Send files one after another through one form.
const answered = (form) => new Promise((resolve) => {
  const done = ({ type, detail }) => {
    if (detail.source !== form) return;
    root.removeEventListener("hemx:applied", done);
    root.removeEventListener("hemx:error", done);
    resolve(type === "hemx:applied");
  };
  root.addEventListener("hemx:applied", done);
  root.addEventListener("hemx:error", done);
});
```

A request that was dropped or replaced by its policy, or that ended with the
page it belonged to, has no answer and emits neither.

Code that follows what the page shows (which room is open, whether a list is on
screen) looks at it on `hemx:applied` instead of observing the document. Code
that belongs to one element is better a custom element; see below.

## Live connections

Hemx has one live channel: `data-hemx-sse` on a root, using the browser's
`EventSource`, which reconnects by itself. Interactions go to the server as HTTP
requests, so the live channel only carries server updates. There is no
WebSocket adapter; `data-hemx-ws` fails the build. An application that needs a
bidirectional socket owns it and passes each canonical batch to
`window.hemx.applyBatch(bytes, root)`. SSE does not replay updates missed while
disconnected; an application that needs continuity sends the current state when
a connection (re)opens; `hemx_axum::Live` provides cursor replay and snapshot
recovery for this. SSE batches arriving within one animation frame are drained
in order (within 100 ms when the document is or becomes hidden). Every intermediate effect
is applied: final HTML alone cannot describe changes to unsent values or nested
resources. A failed batch does not swallow the next received batch.

A stream for work that finishes, such as one job's progress, ends with a
`hemx-end` event (`hemx_axum::sse_until_done` sends it). The runtime then
closes the `EventSource` instead of letting it reconnect, and does not reopen
that URL, also after a script removes and restores the attribute or the root;
another URL starts a new stream. A page answer starts over, as loading the page
would: if it renders `data-hemx-sse` again, even with the same URL, the stream
opens again. An end that arrives only after the page was drawn again belongs to
the drawing before, and the stream opens once more. A page that has nothing left to follow omits the attribute; one that
always renders it and whose stream ends with a `Visit` to that page would go
round in circles.
Removing the attribute or the root also closes the stream.

## Islands and application events

`data-hemx-island="NAME"` marks a leaf that browser code owns, such as a WebGL
canvas. A morph keeps the island with the same name in the same root and never
touches its attributes or children. It removes an island the new HTML no longer
contains, and a full navigation replaces it.

Nothing inside an island is a Hemx link or trigger, and what happens in one
(typing, a change, a key, a drag) is the island's alone. One thing leaves it,
as it does for the browser: a press that activates nothing in the island
activates the link or button around it. A press on a `<video
data-hemx-island>` inside a boosted link therefore follows that link
partially, and one inside a generated trigger sends its action. A press on
interactive content of the island (a button, a field, a link, media controls)
stays the island's, and a listener on or inside the island keeps any other
press with `event.preventDefault()`.

**The browser tells an element what a morph did to it.** Make the element a
custom element and it needs no hook, no `MutationObserver` and no scan of the
document: `connectedCallback` runs when a batch, a row or a navigation brings
it in, `disconnectedCallback` when one removes it, and
`attributeChangedCallback` when the server renders it again with another
attribute value. An element retained in place is not connected again; one that
moves with its row is disconnected and connected like any moved element
(define `connectedMoveCallback` to be told of a native move instead).

```js
customElements.define("app-toast", class extends HTMLElement {
  static observedAttributes = ["data-until"];
  connectedCallback() { this.arm(); }
  attributeChangedCallback() { this.arm(); }   // put again: a new deadline
  disconnectedCallback() { clearTimeout(this.timer); }
  arm() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.hidden = true; }, Number(this.dataset.until) - Date.now());
  }
});
```

An element the server keeps rendering (`<app-toast data-until="…">`) is an
ordinary element, not an island: its attributes are the server's. Mark it
`data-hemx-island` only when browser code owns its attributes and children
(`<app-tile data-hemx-island="tile-7"><video></video></app-tile>`); the
lifecycle callbacks work for both.

**The server tells browser code what changed** with an application event.

```rust,ignore
const VIEWPORT: hemx::EventName = hemx::EventName::new("app:viewport");
VIEWPORT.emit(serde_json::to_string(&viewport)?)
```

The runtime dispatches a bubbling `CustomEvent` with that name on the root that
applies the batch, in batch order. Its `detail` is a `Uint8Array` holding the
payload bytes exactly as sent; `emit` sends the string's UTF-8. Decode strictly
and validate before touching the island:

```ts
root.addEventListener("app:viewport", (event) => {
  const bytes = (event as CustomEvent<Uint8Array>).detail;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const viewport = parseViewport(JSON.parse(text)); // reject unknown shapes
  const canvas = root.querySelector('[data-hemx-island="viewport"]');
  if (canvas) render(canvas, viewport);
});
```

Listen on the root, not on elements a morph may replace, and look the island up
again for each event. Give payloads a revision and drop asynchronous work (asset
loads) that finishes for an older one. Release GPU resources and listeners when
the island leaves the document; a `MutationObserver` on the root that checks
`island.isConnected` notices both removal and navigation.

## Rows

A `Rows` declaration names a collection's complete key order and supplies new
or changed rows. Before changing anything, the runtime checks that every child
of the collection is a keyed row, every ordered key has a live or supplied row,
that each supplied row can be reconciled with the live one, and that moving is
possible both before and after the supplied HTML is applied. Then it reconciles supplied rows
in place, removes rows absent from the order, and moves only rows outside the
longest already-ordered run, so focus, selection, and unsent edits survive. A
nested root or island among the rows belongs elsewhere and fails the check.
New rows, like `Replace` markup, may not join a native radio group that has a
member in another root or island. A failed check changes nothing and reports
one diagnostic.

A `RowsDelta` names the order it starts from and the order it produces. The
runtime hashes a collection's row keys once (the same FNV-1a 64 as
`hemx_core::order_hash`) and carries the hash forward with each applied delta;
a Patch around the collection, reconciliation of an enclosing row, a `Rows`
declaration or a page swap makes it
hash the rows again. A delta at its result is a duplicate and is skipped. A
delta from any other order changes nothing: the client missed an update, so it
fetches its page again (`hemx:resync`) and continues from the rows the server
renders. If another delta drifts while that page is on its way, its change may
not be on it, so one more fetch follows. If the next delta still finds another
order before any delta applied, Hemx stops fetching and reports that one. While
a navigation is on its way nothing is fetched, since its page brings its own
rows; only if it does not arrive does the refetch follow. Every step is checked against the live rows and the
supplied HTML before the first change.

Rows move with `moveBefore`, which keeps all of their browser state. Safari
does not provide it yet (WebKit bug 281223). There a row is removed and
inserted again instead: it stays the same node with its control values, but
would lose focus, a text selection, frame documents, playing media, open
dialogs and popovers, and fullscreen. A row holding any of those is never
reinserted. For a `Rows` declaration and a `RowsDelta` it stays where it is,
and the rows around it are reinserted instead, which reaches the same order: a
member list whose focused row moves to the top reorders in Safari too. Only
when two rows that both hold such state would have to pass each other (two
playing videos swapping places) the whole change fails visibly and changes
nothing. A morph that reorders the children of a slot is more conservative: it
refuses when the node it would move holds such state, so reorder keyed lists
with collection effects. Only a navigation to another page never refuses (see
"How a page arrives"). A missing `moveBefore` is not drift and never
refetches.
Collections are server-owned: scripts that reorder their rows make every
later delta fail.

Live connections resume where they left off: `hemx_axum::Live` sends each
batch with an SSE `id`, and `EventSource` returns the last one as
`Last-Event-ID` when it reconnects. A page renders the cursor it shows into its
`data-hemx-sse` URL (`?after=`) for the first connection.

## Triggers and request policy

A generated action (`data-hemx-handle` on a form, a button, a link or any
other element) is sent on its native event: `submit` for a form, `click` for
everything else. These attributes on the form or standalone trigger change
when and how; all are checked at build time.

| Attribute | Meaning |
| --- | --- |
| `data-hemx-on="EVENTS"` | Space-separated events that send instead: `click`, `submit`, `input`, `change`, `keydown`, `drop`. |
| `data-hemx-debounce="300ms"` | Send once the events have paused for this long. |
| `data-hemx-throttle="1s"` | Send at most once per interval. |
| `data-hemx-every="15s"` | Send repeatedly while the element is in its root. |
| `data-hemx-revealed` | Send once per page when the element scrolls into view; `data-hemx-revealed-ahead="2"` starts that many viewport heights early. |
| `data-hemx-confirm="Delete?"` | Ask with the browser's `confirm` first. |
| `data-hemx-policy` | What a new request does while one is out: `drop` it (default for forms), `queue` behind it, replace it as the `latest` (default for `input` and debounced triggers), or run in `parallel` (default otherwise). |
| `data-hemx-timeout` | The client deadline; see below. |

While a request is out, its form or trigger has `aria-busy="true"` and the
class named by `data-hemx-pending-class`; every `[data-hemx-indicator]` of the
root is shown; `data-hemx-disable-while-pending` disables the form's controls.
All are restored when the request ends, also through a morph in between.

**Polling does not look at the tab.** `data-hemx-every` keeps sending while
the document is hidden, as far as the browser lets timers run there (browsers
slow them down and may suspend the page), and sends nothing extra when the tab
is shown again. A title badge, a notification or a lease may depend on that.
Whether a page should ask only while someone looks at it is the application's
decision; its script then sends the generated form itself, and everything else
stays Hemx's (the build check, the deadline, cancellation when the page is
left, and with `latest` only the newest answer):

```html
<form id="inbox" method="post" action="/inbox" hidden
      data-hemx-form="inbox" data-hemx-handle="refresh" data-hemx-policy="latest"></form>
```

```js
const inbox = document.getElementById("inbox");
const ask = () => { if (document.visibilityState === "visible") inbox.requestSubmit(); };
document.addEventListener("visibilitychange", ask);
setInterval(ask, 15_000);
```

For updates the server decides to send, use `data-hemx-sse` instead of a poll.

**A form is one request unit.** A form sent on `submit` goes through the
browser's submission: constraint validation, `submit` listeners, one
`FormData`. A form with `data-hemx-on="change"` (or `input`) is sent on that
event with its current successful controls and *without* validation or a
`submit` event, as `form.submit()` would; this is how a radio group or a file
input saves on choice without a button:

```html
<form method="post" action="/notify" data-hemx-form="bell" data-hemx-handle="set_bell"
      data-hemx-on="change submit">
  <label><input type="radio" name="level" value="all"> All</label>
  <label><input type="radio" name="level" value="none"> None</label>
  <noscript><button>Save</button></noscript>
</form>
```

List `submit` as well to keep the form's native submission enhanced. Call
`form.requestSubmit()` from your own listener instead when the choice must
pass validation first.

A control *inside* a form that carries its own `data-hemx-handle` (live
validation on `input`, say) sends that form's controls to the form's `action`
under its own handle, and shares the form's policy, deadline and pending
state: its request queues behind, or is dropped by, the form's own. An
interaction that must not wait for the form, or needs data the form does not
hold (a caret position), is a separate form, or browser code that fetches and
passes the answer to `window.hemx.applyBatch`.

## Controls and what a response may change


A morph leaves a control's live value, checkedness or selection alone while
the server's default for it is unchanged: that is an unsent edit. When the
default changes, the server's state wins, with one exception that makes
requests sent while typing safe. If the response renders exactly the state its
own request submitted, it brings nothing new for that control, and whatever
was entered since is newer:

```html
<form action="/search" data-hemx-boost data-hemx-history="replace"
      data-hemx-on="input submit" data-hemx-debounce="250ms">
  <input name="q" value="{+ self.query +}">
</form>
```

Typing `ab`, pausing, and typing `c` while the page for `?q=ab` is on its way
keeps `abc` and the caret; the default becomes `ab`, and the next request
sends `abc`. A response that renders something else than was sent (a
normalised or rejected value) is the server's word and replaces the field,
together with what was typed since; the browser then puts the caret at the end.
So let the server normalise a value when it is finished (`change`, `submit`), not
while it is typed. A value that must change with every key is browser code.
This holds for text inputs, textareas, checkboxes, radio groups and selects,
and for HTML and effect answers alike.

`clear_field` empties a control's live state and keeps its default; it raises
no `input` or `change` event (which would start input-triggered actions). To
fill a field from the server, render it: put the field's slot with the value
as its default, and with none to empty it again.

## What a person opened


Whether a `<details>` or `<dialog>` is open belongs to the person, as what a field
holds does. An update of the content around it, such as a stream or a longer list,
leaves it as they left it. The server's markup decides again when

- **it changes**: `open` appears or goes compared with what the server rendered last;
- **another page arrives**: a menu does not stay open over the page it led to. Only
  a form that navigates for what was just entered or chosen in it, such as a filter
  in a fold, goes on with the folds as they are;
- **the person pressed something in it** and the answer renders it: a question is
  settled, a form is sent. Only the nearest fold or dialog around the press is
  meant, and its own `<summary>` is no such press. Render `open` to keep it, for example beside a problem:

```html
<details +open="self.problem.is_some()">
  <summary>Rename</summary>
  <form method="post" action="/rename" data-hemx-form="rename" data-hemx-handle="rename">…</form>
</details>
```

A dialog is closed with its own `close()`, so a modal one gives the page back and
the focus returns to where it was.

A fold without an `id` corresponds by position. It is closed when everything its
forms and triggers would send becomes something else (another `action`, other hidden
fields), so an open question about one item does not become the question about
another. Give items that come, go or change places a `data-hemx-key` or an `id`:
only then does what a person opened go along with its item.

## Working on the runtime


The runtime is written as ES modules in `runtime/`, with their types in JSDoc
comments. esbuild joins and minifies them into `dist/hemx.js`, the one script
this crate embeds and names after its content. That file is checked in, so
building an application needs no JavaScript tools. In the repository:

```console
npm ci          # Biome, TypeScript and esbuild, at the pinned versions
npm run fix     # format and apply safe lint fixes
npm run build   # write dist/hemx.js
npm run check   # what CI requires: format, lint, strict types, dist up to date
```

## Browser support

The native browser suite passes in current Firefox, Chromium and WebKit
(Playwright's build of the Safari 27.2 engine). Enhancement is decided by
feature, not by browser name:

- **Form enhancement** needs `new FormData(form, submitter)`: Chromium 112,
  Firefox 111, Safari 16.4 and later. Without it every form submits natively,
  which is the baseline, not an error. The Navigation API is not used for forms.
- **Request deadlines** work the same everywhere. WebKit rejects any aborted
  `fetch` with a plain `AbortError`; Hemx reads its own abort reason, so an
  expired deadline is still reported (or, with a ledger, resent once).
- **Row movement** uses `moveBefore` where it exists. Safari does not have it
  yet; see "Rows" for what is reinserted and what is refused there.

The suite tests the WebKit engine on Linux, not Safari on macOS or iOS.

## Request fields and history

A request carries the native successful form controls, the hidden `__h` and
`__b` fields, and explicit `data-hemx-param-NAME` attributes on the handled
element (sent as `NAME`, dashes become underscores). Other `data-*` attributes
are DOM metadata and are never sent. A drop sends the dragged row's key as the
reserved `__drag` field.

Back and forward navigation refetch the page from the server into the root that
made the history entry (found again by its `id`, else its unique root name;
otherwise the page reloads). The runtime stores no page HTML in
`history.state`, so a returning user sees current server state. Entries the
runtime did not create, such as fragment links, stay native. A newer
navigation of a root cancels an older one still in flight.

The runtime marks its entries with one key, `hemx`, beside any plain-object
state of the application, which it keeps. The key names the entry: an
application that pushes entries of its own does not copy it into them.

Each applied batch resolves generated targets with native attribute queries
scoped to the owning root, so update cost stays small for large pages. Pages
containing radio inputs additionally reconcile radio groups on each Morph.

## License

MIT
