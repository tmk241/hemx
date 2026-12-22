(() => {
  const ROOT = "data-hemx-root";
  const ACTION = "data-hemx-action";
  const RESOURCE = "data-hemx-resource";
  const COLLECTION = "data-hemx-collection";
  const KEY = "data-hemx-key";
  const runtimeAbiVersion = 3;
  const EFFECT_BATCH_ABI_VERSION = 3;
  const BUILD = "data-hemx-build";
  const ISLAND = "data-hemx-island";
  const dom = nativeDOM();
  const { rootOf, pressPlace, forEachElement, forEachOwned, select, firstElement, attrEquals, elements, unique,
    targetFor, collectionTarget, nearestKey, fieldTargets } =
    createResources(dom, { ROOT, ISLAND, RESOURCE, COLLECTION, KEY, ACTION });
  // The answer being applied right now: the form or trigger that asked
  // (`source`), the control states its request submitted (`sent`), its request
  // record, and whether it is a navigation to another page. Null between answers.
  let answering = null;
  function withAnswer(context, apply) {
    const outer = answering;
    answering = context || null;
    try { return apply(); } finally { answering = outer; }
  }
  const morphing = createMorpher(dom, { ROOT, ISLAND, RESOURCE, KEY }, rootOf, updatePendingAttributes,
    (control) => answering?.sent?.get(control), () => Boolean(answering?.navigation));
  const pending = new WeakMap();
  const queues = new WeakMap();
  // Admitted requests until they end, and elements with a scheduled send: a
  // navigation to another page must find those started inside what it replaces.
  const actions = new Set();
  const timers = new Map();
  const everyTimers = new WeakMap();
  const revealObservers = new WeakMap();
  const revealed = new WeakMap();
  const revealBindings = new WeakMap();
  const pendingClassStates = new WeakMap();
  const indicatorStates = new WeakMap();
  const busyStates = new WeakMap();
  const disabledStates = new WeakMap();
  const sseSources = new WeakMap();
  const endedStreams = new WeakMap();
  const boundRoots = new WeakSet();
  const dragKeys = new WeakMap();
  const activeRequests = new Set();
  // Action URLs whose responses declared a submission ledger (x-hemx-ledger):
  // only those may receive one automatic resend of a token.
  const ledgerActions = new Set();
  const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
  const forms = createForms(dom, rootOf,
    (form, source) => dom.attr(rootOf(form), BUILD) !== null && handlesEvent(form, "submit") && Boolean(
      formHandleId(form) || (ownsSubmitter(form, source) && handleId(source)) ||
      (forms.submission(form, source).method === "GET" && boosted(form))),
    (form, source, capture) => schedule(form, "submit", source, capture), controlStates);
  const isSubmitter = forms.isSubmitter;

  // Hiding the page ends this page lifetime: its requests stop, and work queued
  // behind them never starts, even if the page is restored from the BFCache.
  let pageLifetime = 0;
  window.addEventListener("pagehide", () => {
    pageLifetime += 1;
    for (const controller of activeRequests) {
      controller.abort(new DOMException("hemx request cancelled because page is hidden", "AbortError"));
    }
  });

  function roots() {
    return dom.query(document, `[${ROOT}]`);
  }

  function formOwner(el) {
    if (!el || el instanceof HTMLFormElement) return el;
    const owner = rootOf(el);
    if (!owner) return null;
    if (el instanceof HTMLInputElement || el instanceof HTMLButtonElement ||
        el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
      return el.form && rootOf(el.form) === owner ? el.form : null;
    }
    return closestInRoot(el, owner, (node) => node instanceof HTMLFormElement);
  }

  function elementById(scope, id) {
    if (attrEquals(scope, "id", id)) return scope;
    return firstElement(scope, (el) => attrEquals(el, "id", id));
  }

  function formHandleId(form) {
    if (!form) return null;
    const holder = dom.has(form, ACTION) ? form : firstElement(form, (el) => dom.has(el, ACTION));
    const raw = holder && dom.attr(holder, ACTION);
    return raw && /^\d+$/.test(raw) ? raw : null;
  }

  function closestInRoot(start, root, predicate) {
    if (!root) return null;
    for (let node = start; node; node = dom.parentElement(node)) {
      if (dom.element(node) && predicate(node)) return node;
      if (node === root || dom.has(node, ISLAND) || dom.has(node, ROOT)) break;
    }
    return null;
  }

  function handleId(el) {
    const raw = el && dom.attr(el, ACTION);
    return raw && /^\d+$/.test(raw) ? raw : null;
  }

  function normalizedPolicy(value) {
    return value === "latest" || value === "queue" || value === "drop" || value === "parallel" ? value : null;
  }

  function requestPolicy(el, eventName) {
    const policy = normalizedPolicy(dom.attr(el, "data-hemx-policy"));
    if (policy) return policy;
    if (dom.has(el, "data-hemx-debounce") || eventName === "input") return "latest";
    if (el instanceof HTMLFormElement) return "drop";
    return "parallel";
  }

  function beginPending(el, root) {
    const klass = dom.attr(el, "data-hemx-pending-class");
    const indicators = elements(root, (node) => dom.has(node, "data-hemx-indicator"));
    const controls = dom.has(el, "data-hemx-disable-while-pending") ? elements(el, isDisableControl) : [];
    if (klass) togglePendingClass(el, klass, true);
    toggleBusy(el, true);
    indicators.forEach((node) => toggleIndicator(node, true));
    controls.forEach((node) => toggleDisabled(node, true));
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (klass) togglePendingClass(el, klass, false);
      toggleBusy(el, false);
      indicators.forEach((node) => toggleIndicator(node, false));
      controls.forEach((node) => toggleDisabled(node, false));
    };
  }

  // Pending feedback is a temporary transport overlay. A server update changes
  // the state restored by the remaining requests, not just the visible overlay.
  function updatePendingAttributes(node, source) {
    const busy = busyStates.get(node);
    if (busy) {
      busy.value = dom.attr(source, "aria-busy");
      dom.setAttribute(node, "aria-busy", "true");
    }
    const classes = pendingClassStates.get(node);
    if (classes) for (const [name, state] of classes) {
      state.hadClass = dom.classList(source).contains(name);
      dom.classList(node).add(name);
    }
    const indicator = indicatorStates.get(node);
    if (indicator) {
      indicator.hidden = dom.attr(source, "hidden");
      dom.removeAttribute(node, "hidden");
    }
    const disabled = disabledStates.get(node);
    if (disabled) {
      disabled.disabled = source.disabled;
      node.disabled = true;
    }
  }

  function toggleBusy(el, on) {
    const state = busyStates.get(el);
    if (on) {
      if (state) state.count += 1;
      else busyStates.set(el, { count: 1, value: dom.attr(el, "aria-busy") });
      dom.setAttribute(el, "aria-busy", "true");
      return;
    }
    if (!state) return;
    state.count -= 1;
    if (state.count <= 0) {
      if (state.value === null) dom.removeAttribute(el, "aria-busy");
      else dom.setAttribute(el, "aria-busy", state.value);
      busyStates.delete(el);
    }
  }

  function togglePendingClass(el, klass, on) {
    let classes = pendingClassStates.get(el);
    const state = classes && classes.get(klass);
    if (on) {
      if (!classes) { classes = new Map(); pendingClassStates.set(el, classes); }
      if (state) state.count += 1;
      else classes.set(klass, { count: 1, hadClass: dom.classList(el).contains(klass) });
      dom.classList(el).add(klass);
      return;
    }
    if (!state) return;
    state.count -= 1;
    if (state.count <= 0) {
      if (state.hadClass) dom.classList(el).add(klass);
      else dom.classList(el).remove(klass);
      classes.delete(klass);
      if (!classes.size) pendingClassStates.delete(el);
    }
  }

  function toggleIndicator(indicator, on) {
    const state = indicatorStates.get(indicator);
    if (on) {
      if (state) state.count += 1;
      else indicatorStates.set(indicator, { count: 1, hidden: dom.attr(indicator, "hidden") });
      dom.removeAttribute(indicator, "hidden");
      return;
    }
    if (!state) return;
    state.count -= 1;
    if (state.count <= 0) {
      if (state.hidden === null) dom.removeAttribute(indicator, "hidden");
      else dom.setAttribute(indicator, "hidden", state.hidden);
      indicatorStates.delete(indicator);
    }
  }

  function toggleDisabled(control, on) {
    const state = disabledStates.get(control);
    if (on) {
      if (state) state.count += 1;
      else disabledStates.set(control, { count: 1, disabled: control.disabled });
      control.disabled = true;
      return;
    }
    if (!state) return;
    state.count -= 1;
    if (state.count <= 0) {
      control.disabled = state.disabled;
      disabledStates.delete(control);
    }
  }

  function ownsSubmitter(form, source) {
    const sourceOwner = rootOf(source);
    return isSubmitter(source) && source.form === form &&
      (sourceOwner === rootOf(form) || (!sourceOwner && !closestInRoot(source, document, (node) => dom.has(node, ISLAND))));
  }

  function formDataFor(el, eventName, source = el, capture) {
    const form = capture ? capture.form : formOwner(el);
    // Before serializing: a `formdata` listener may change the controls.
    const sent = capture ? capture.sent : form ? controlStates(form) : null;
    const data = capture ? capture.data : form ? successfulFormData(form, source) : new FormData();
    const handled = eventName === "submit" && ownsSubmitter(form, source) && handleId(source) ? source : el;
    const id = handleId(handled) || formHandleId(form);
    if (id) data.set("__h", id);
    // Request fields are explicit: form controls plus data-hemx-param-*, and the
    // reserved __drag key for drops. Ordinary data-* stays DOM metadata.
    const dragKey = eventName === "drop" && dragKeys.get(rootOf(el));
    if (dragKey) data.set("__drag", dragKey);
    const PARAM = "data-hemx-param-";
    for (const { name, value } of dom.attributes(handled)) {
      if (name.startsWith(PARAM) && name.length > PARAM.length) data.set(name.slice(PARAM.length).replace(/-/g, "_"), value);
    }
    return { form, data, sent, submission: capture ? capture.submission : forms.submission(form, source) };
  }

  // What a form's controls hold at the moment their submission is serialized.
  // An answer that renders exactly this state brings nothing new for a control.
  function controlStates(form) {
    const states = new Map();
    for (const control of dom.formControls(form)) {
      if (control instanceof HTMLSelectElement) {
        states.set(control, { selected: Array.from(control.options).filter((option) => option.selected)
          .map((option) => ({ option, value: option.value })) });
      } else if (control instanceof HTMLInputElement && control.type !== "file") {
        states.set(control, { value: control.value, checked: control.checked });
      } else if (control instanceof HTMLTextAreaElement) {
        states.set(control, { value: control.value });
      }
    }
    return states;
  }

  function urlEncoded(data) {
    const encoded = new URLSearchParams();
    for (const [name, value] of data.entries()) {
      const text = value instanceof File ? value.name : value;
      encoded.append(name.replace(/\r\n|\r|\n/g, "\r\n"), text.replace(/\r\n|\r|\n/g, "\r\n"));
    }
    return encoded;
  }

  function requestBody(data, multipart) {
    return multipart ? data : urlEncoded(data);
  }

  function requestUrl(action, data, method) {
    const url = new URL(action, location.href);
    if (method === "GET") url.search = urlEncoded(data).toString();
    return url.href;
  }

  function successfulFormData(form, source) {
    return isSubmitter(source) ? new FormData(form, source) : new FormData(form);
  }

  // A link or GET form navigates partially when it, or an element around it in
  // its root, carries data-hemx-boost. POST forms are enhanced only
  // as generated actions.
  function boosted(el) {
    return Boolean(el && closestInRoot(el, rootOf(el), (node) => dom.has(node, "data-hemx-boost")));
  }

  // data-hemx-history on the submitter, or on the link or form or an element
  // around it, chooses `replace`; anything else pushes. It never enables
  // enhancement by itself.
  function historyFor(el, source) {
    const holder = source && source !== el && dom.has(source, "data-hemx-history") ? source
      : closestInRoot(el, rootOf(el), (node) => dom.has(node, "data-hemx-history"));
    return holder && dom.attr(holder, "data-hemx-history").trim() === "replace" ? "replace" : "push";
  }

  // A rejected response is never read. Cancel its body so the stream and
  // connection are released now, not whenever the response is collected.
  function discard(response) {
    response.body?.cancel().catch(() => {});
  }

  // A failure the page is told about under one of the public codes. `target`
  // is the resource a missing effect target named.
  class HemxError extends Error {
    constructor(code, message, { status = null, target = null } = {}) {
      super(message);
      this.code = code;
      this.status = status;
      this.target = target;
    }
  }
  // Ends a request whose failure `hemx:error` has already told.
  class ReportedError extends Error {}
  // HTML whose elements the morph cannot bring into the live ones.
  class UnmatchedPage extends Error {}
  function matching(morph) {
    try { return morph(); } catch (error) { throw new UnmatchedPage(error.message); }
  }

  // A response from another build means this page is stale, whatever its status
  // (a stale form submission is answered 409). Report once; never replay.
  function staleError(status = null) {
    return new HemxError("HEMX_STALE_BUILD", "hemx surface fingerprint mismatch; reload this page", { status });
  }

  function requireCurrentBuild(response, root) {
    if (compatibleFingerprint(response, root)) return;
    discard(response);
    throw staleError(response.status);
  }

  // An action's answer that is no success. Text that names this root's build is
  // the application's refusal in words for the person; any other body (a proxy's
  // page, a diagnostic) is nobody's words and stays unread.
  async function requireSuccess(response) {
    if (response.ok) return;
    const { status } = response;
    const inWords = response.headers.has("x-hemx-fingerprint") &&
      (response.headers.get("content-type") || "").startsWith("text/plain");
    let text = "";
    // The status is the answer; words that get lost on the way do not undo it.
    if (inWords) try { text = new TextDecoder().decode(await readWireBody(response)).trim(); } catch (_) { /* told by its status */ }
    if (text) throw new HemxError("HEMX_REFUSED", text, { status });
    discard(response);
    throw httpError(status);
  }

  function httpError(status) {
    // 425: the ledger still runs this submission's first request.
    return new HemxError(status === 425 ? "HEMX_SUBMISSION_PENDING" : "HEMX_REQUEST_FAILED", `HTTP ${status}`, { status });
  }

  // An unguessable name: one per enhanced POST attempt, which its resend
  // reuses, and one per marked history entry.
  function randomToken() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function ledgerKey(url) {
    const parsed = new URL(url, location.href);
    parsed.hash = "";
    return parsed.href;
  }

  // Only a lost or late response is worth one resend; HTTP answers, effect
  // failures and deliberate aborts are final outcomes.
  function transientFailure(error) {
    return !(error instanceof HemxError) && !(error instanceof ReportedError) &&
      (error.name === "TimeoutError" || error.name === "TypeError");
  }

  function showError(el, error, root = rootOf(el)) {
    const message = !error ? "" : error.code === "HEMX_REFUSED" ? error.message
      : error.code === "HEMX_STALE_BUILD" ? "This page is out of date. Reload to continue."
      : error.status ? `Request failed (${error.status})` : "Request failed";
    select(root, "[data-hemx-error]").forEach((outlet) => {
      dom.setText(outlet, message);
      if (message) dom.removeAttribute(outlet, "hidden");
      else dom.setAttribute(outlet, "hidden", "");
    });
  }

  // The outlet's default text is final before the event: an application can
  // synchronously translate it without a later request catch overwriting it.
  // `source` is the form or trigger whose request, or whose answer, failed;
  // null for anything no element asked for (a stream, an application's batch).
  function reportError(root, error, code = "HEMX_RUNTIME_FAILED", message = String(error), source = answering?.source ?? null) {
    showError(root, error, root);
    // Only our own errors carry a public code: DOMException.code is a legacy
    // number (TimeoutError is 23).
    const own = error instanceof HemxError;
    emit(root, "hemx:error", {
      code: own ? error.code : code,
      message: own && error.code === "HEMX_REFUSED" ? error.message : message,
      status: own ? error.status : null,
      target: own ? error.target : null,
      source,
    });
  }

  async function send(el, eventName, source = el, capture) {
    const owner = rootOf(el);
    if (!dom.isConnected(el) || dom.ownerDocument(el) !== document || !owner || !isBuilt(owner)) return;
    const lifetime = pageLifetime;
    const target = formOwner(el) || el;
    const request = { el: target, superseded: false, abort: null };
    actions.add(request);
    try {
      if (dom.attr(el, "data-hemx-confirm") && !confirm(dom.attr(el, "data-hemx-confirm"))) return;
      const policy = requestPolicy(target, eventName);
      const active = pending.get(target);
      const tail = queues.get(target);
      if ((active || tail) && policy === "drop") return;
      // Capture policy with the submitted data, before replacing an active request.
      const timeoutMs = requestTimeout(target);
      // Capture successful controls once, at submission, also for queued work.
      const { form, data, submission, sent } = formDataFor(el, eventName, source, capture);
      const answer = { source: target, sent, request };
      const { action, method, enctype } = submission;
      const mode = method === "GET" && form && historyFor(form, source);
      const body = method === "GET" || method === "HEAD" ? undefined : requestBody(data, enctype === "multipart/form-data");
      const headers = { "X-HEMX-Partial": "1", "Accept": "application/hemx, text/html" };
      if (body instanceof URLSearchParams) headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8";
      const token = !mode && method === "POST" ? randomToken() : null;
      if (token) headers["X-Hemx-Token"] = token;
      const url = requestUrl(action, data, method);
      if (active && policy === "latest") {
        active.abort.abort();
        active.release();
      }

      // One network execution per pass: the first attempt and, after a lost
      // or late response from a ledger-backed action, at most one resend with
      // the same token. Each pass has its own deadline and pending state.
      const execute = async () => {
        let finish;
        const done = new Promise((resolve) => { finish = resolve; });
        let lost = null;
        try {
          for (let resend = false; ; resend = true) {
            if (request.superseded || lifetime !== pageLifetime) return;
            if (!dom.isConnected(el) || dom.ownerDocument(el) !== document || rootOf(el) !== owner || !isBuilt(owner)) {
              // Without its element nothing is sent again, so the loss is the outcome.
              if (lost) throw lost;
              return;
            }
            const abort = new AbortController();
            request.abort = abort;
            const timeout = setTimeout(
              () => abort.abort(new DOMException(`hemx request timed out after ${timeoutMs} ms`, "TimeoutError")),
              timeoutMs,
            );
            activeRequests.add(abort);
            const release = beginPending(target, owner);
            pending.set(target, { abort, done, release });
            // Once the answer is here no deadline can end it any more, and a
            // listener told that it is in place may submit again.
            const settle = () => {
              clearTimeout(timeout);
              if (pending.get(target)?.abort === abort) pending.delete(target);
              release();
            };
            if (!resend) showError(target, null, owner);
            try {
              if (mode) {
                await navigateUrl(url, owner, mode, settle, abort.signal, answer);
                return;
              }
              const response = await fetch(url, {
                method, body, headers, credentials: "same-origin", signal: abort.signal,
              });
              if (token && response.headers.has("x-hemx-ledger")) ledgerActions.add(ledgerKey(url));
              if (request.superseded || (pending.get(target)?.abort !== abort && policy === "latest") ||
                  !dom.isConnected(owner) || dom.ownerDocument(owner) !== document || !dom.has(owner, ROOT)) {
                discard(response);
                return;
              }
              requireCurrentBuild(response, owner);
              await requireSuccess(response);
              const result = await applyResponse(response, owner, settle, abort.signal, answer);
              if (!result) throw new Error("hemx response has no applicable content");
              if (result !== "navigating") tellApplied(owner, target);
              return;
            } catch (rejection) {
              // Why the request stopped is the reason Hemx gave its own signal
              // (deadline, replacement, hidden page). WebKit rejects every
              // aborted fetch with a generic AbortError instead of that reason.
              // A deadline that passes after the status was known changes nothing.
              const stopped = abort.signal.aborted ? abort.signal.reason : null;
              const error = stopped && !(stopped.name === "TimeoutError" && rejection instanceof HemxError) ? stopped : rejection;
              if (resend || !token || !ledgerActions.has(ledgerKey(url)) || !transientFailure(error)) throw error;
              // The token is sent once more, and what comes of that is what
              // the action came to: a lost attempt alone is not its outcome.
              lost = error;
            } finally {
              settle();
              activeRequests.delete(abort);
            }
          }
        } finally {
          finish();
        }
      };
      if ((active || tail) && policy === "queue") {
        const base = tail || active.done;
        let queued;
        queued = base.then(execute, execute).finally(() => {
          if (queues.get(target) === queued) queues.delete(target);
        });
        queues.set(target, queued);
        await queued;
      } else await execute();
    } catch (error) {
      if (error.name !== "AbortError" && !(error instanceof ReportedError)) {
        reportError(owner, error, "HEMX_REQUEST_FAILED", undefined, target);
      }
    } finally {
      actions.delete(request);
    }
  }

  async function navigate(anchor, mode = "push") {
    const href = anchor.href;
    const root = rootOf(anchor);
    const release = beginPending(anchor, root);
    try {
      await navigateUrl(href, root, mode, release, undefined, { source: anchor });
    } finally {
      release();
    }
  }

  // Requests belong to the page that started them. When a navigation to another
  // page replaces content, every request and scheduled send started inside it
  // ends: its answer was made for content that is going away, and a morph may
  // keep the asking element for the next page's content. What a page replaces is
  // what its templates name: its slots, rows and forms. The rest of the root is
  // the shell around them, whose requests go on as long as their element stays.
  // The form that navigates is the exception: what it sends next (a search
  // following what is typed) continues the navigation instead of belonging to
  // the old page.
  function endRequests(ends) {
    if (!answering?.navigation) return;
    const navigating = answering.request?.el;
    const leaving = (el) => el !== navigating && ends(el);
    for (const request of actions) {
      if (!leaving(request.el)) continue;
      request.superseded = true;
      request.abort?.abort(new DOMException("hemx request superseded by navigation", "AbortError"));
    }
    for (const el of Array.from(timers.keys())) if (leaving(el)) cancelScheduled(el);
  }

  // Partial navigation fetches only this origin's HTTP(S) pages, whose answers
  // the root can check by build. Another origin is an ordinary navigation; any
  // other scheme (javascript:, data:) is never navigated to at all.
  function navigationUrl(href) {
    const url = new URL(href, document.baseURI);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(`hemx navigation requires an HTTP(S) URL, not ${url.protocol}`);
    }
    return url;
  }

  // One navigation per root: a later one (or a history refetch) supersedes an
  // earlier one, whose response must never land after it.
  const navigations = new WeakMap();
  function beginNavigation(root, mode, signal) {
    supersedeNavigation(root);
    const controller = new AbortController();
    const navigation = { controller, mode, done: null };
    navigations.set(root, navigation);
    activeRequests.add(controller);
    if (signal?.aborted) controller.abort(signal.reason);
    else signal?.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
    return navigation;
  }

  function supersedeNavigation(root) {
    navigations.get(root)?.controller.abort(new DOMException("hemx navigation superseded", "AbortError"));
  }

  // Whether the root is on its way to a page somebody asked for.
  const isNavigating = (root) => navigations.has(root) && navigations.get(root).mode !== "refresh";

  function endNavigation(root, navigation) {
    activeRequests.delete(navigation.controller);
    if (navigations.get(root) === navigation) navigations.delete(root);
  }

  // History entries name the root they belong to, never its HTML, so going
  // back refetches into that root.
  function rootLocator(root) {
    const id = dom.attr(root, "id");
    if (id) return { id };
    const name = dom.attr(root, ROOT);
    const named = roots().filter((node) => dom.attr(node, ROOT) === name && !closestRootAncestor(node));
    return named.length === 1 && named[0] === root ? { name } : null;
  }

  function rootFromLocator(locator) {
    if (!locator || typeof locator !== "object") return null;
    const found = roots().filter(isBuilt).filter((node) => typeof locator.id === "string"
      ? attrEquals(node, "id", locator.id)
      : typeof locator.name === "string" && dom.attr(node, ROOT) === locator.name && !closestRootAncestor(node));
    return found.length === 1 ? found[0] : null;
  }

  // The page (path and query; the fragment is not another page) whose content
  // the document shows, and the root that put it there by navigating.
  const pageOf = (url) => url.pathname + url.search;
  let shown = { page: pageOf(location), root: null };

  // The history state that marks an entry as the runtime's: one `hemx` key
  // beside any plain-object state of the application, naming the root that
  // shows the entry and the entry itself. The key is the runtime's; copied
  // into an entry the application pushes, it would name two entries as one.
  // `null` when the state is something else that cannot carry the mark
  // without changing it.
  function markedState(state, root) {
    const given = state !== null && state !== undefined;
    if (given && (typeof state !== "object" || Object.getPrototypeOf(state) !== Object.prototype)) return null;
    const entry = markOf(state)?.entry ?? randomToken();
    return { ...(given ? state : {}), hemx: { root: rootLocator(root), entry } };
  }
  function markOf(state) {
    const mark = state && typeof state === "object" ? state.hemx : null;
    return mark && typeof mark === "object" && typeof mark.entry === "string" ? mark : null;
  }

  // Where the window stood when each history entry of this document was left,
  // by the entry's mark. A page reached again through history returns there
  // once its content is applied: the browser restores its own record while
  // the page being left is still shown, cut short by that page's height.
  // Memory is enough, since an entry of another document is loaded whole and
  // restored by the browser.
  const places = new Map();
  // Where the window stands, as the last scroll event saw it. A response that
  // has just changed the page's height, or a browser that has just moved the
  // window for a traversal, shows only in a later scroll event, so this is
  // still the place of the page being left. Followed from the first
  // navigation on.
  let windowPlace = null;
  // The marked entry whose page the window shows. None while another entry is
  // on its way, and none once the window is seen to move under another
  // entry: one the browser made for a place on the page, or the application
  // for itself, whose places are not this entry's.
  let standing = null;
  function followWindow() {
    if (windowPlace) return;
    const see = () => {
      if (standing !== null && markOf(history.state)?.entry !== standing) standing = null;
      windowPlace = [window.scrollX, window.scrollY];
    };
    see();
    window.addEventListener("scroll", see, { passive: true });
  }
  // Move the window at once, whatever `scroll-behavior` the page styles.
  function scrollWindow(left, top) {
    window.scrollTo({ left, top, behavior: "instant" });
    windowPlace = [window.scrollX, window.scrollY];
  }
  // The current entry's page is shown now. Returns where its window was left,
  // for this one arrival: a later refetch of the page shown leaves the window be.
  function standOnEntry() {
    standing = markOf(history.state)?.entry ?? null;
    const place = places.get(standing);
    places.delete(standing);
    return place;
  }
  function leaveEntry() {
    if (standing !== null) places.set(standing, windowPlace);
    standing = null;
  }

  // Whether a navigation only carries on what its own form is being used for:
  // a search that follows what is typed, a filter being set. The form holds
  // the focus and stays, so this is no arrival: the window and the focus stay
  // with the person at work in it.
  function continuesOwnForm(asked) {
    const form = asked?.request?.el;
    return Boolean(form) && dom.isConnected(form) && formOwner(document.activeElement) === form;
  }

  // A page that arrives by navigation gives the focus to its first autofocus
  // element that takes it, as a loaded page does; browsers honour the
  // attribute only while a document loads.
  function focusArrival(root) {
    for (const field of select(root, "[autofocus]")) {
      if (!dom.canFocus(field)) continue;
      dom.focus(field);
      if (document.activeElement === field) return;
    }
  }

  // `mode` is what becomes of the history entry: `push` or `replace` for a
  // navigation, `traverse` for one reached through history, `refresh` for the
  // page already shown. `asked` names the link or form that started it, if one did.
  //
  // A navigation shows what the server answers, as loading the page would: also
  // a page that says 404, and natively whatever this root cannot show. Only a
  // refresh nobody asked for keeps the page and reports a failure instead.
  //
  // Resolves to true once the page is in place, false when it failed and that was
  // told, and null when it ended without either: superseded, or the browser loads.
  function navigateUrl(href, root, mode = "replace", finishPending, signal, asked) {
    const navigation = beginNavigation(root, mode, signal);
    navigation.done = showPage(href, root, mode, finishPending, navigation.controller.signal, asked)
      .finally(() => endNavigation(root, navigation));
    return navigation.done;
  }

  async function showPage(href, root, mode, finishPending, signal, asked) {
    let another = false;
    followWindow();
    try {
      const url = navigationUrl(href);
      // Another origin, or an entry being left that cannot be marked for its
      // way back, is an ordinary navigation.
      if (url.origin !== location.origin || url.username || url.password ||
          (mode === "push" && markedState(history.state, root) === null)) {
        finishPending?.();
        fallbackNavigation(url.href, mode);
        return null;
      }
      const response = await fetch(url.href, {
        headers: { "X-HEMX-Partial": "1", "Accept": "text/html" },
        credentials: "same-origin", signal,
      });
      // A superseded navigation has no further effect of any kind: no
      // content, redirect, fallback or history entry.
      signal.throwIfAborted();
      requireCurrentBuild(response, root);
      if (mode === "refresh" && (!response.ok || response.redirected)) {
        discard(response);
        throw response.redirected ? new Error(UNSHOWABLE) : httpError(response.status);
      }
      // applyResponse checks the signal again after reading the body.
      another = mode !== "refresh" && pageOf(url) !== shown.page;
      const result = await applyResponse(response, root, finishPending, signal,
        { ...asked, navigation: another });
      if (result === "navigating") return null;
      if (!result) {
        if (mode === "refresh") throw new Error(UNSHOWABLE);
        fallbackNavigation(url.href, mode);
        return null;
      }
      // Another fetched page is another chance for its rows to follow deltas.
      if (mode !== "refresh") drifted.delete(root);
      // The entry is made for the page; its fragment follows natively below.
      const page = new URL(url.href);
      page.hash = "";
      if (mode === "push") {
        // The entry being left must be able to return to this root as well,
        // and to where its window stands now.
        history.replaceState(markedState(history.state, root), "");
        standOnEntry();
        leaveEntry();
        history.pushState(markedState(null, root), "", page.href);
      } else if (mode === "replace") {
        history.replaceState(markedState(history.state, root) ?? markedState(null, root), "", page.href);
      }
      shown = { page: pageOf(url), root };
      if (mode === "push" || mode === "replace") {
        // Another page arrives as a loaded page does: from its top, then at
        // the place its URL names or with the focus where it asks for it. The
        // page already shown stays as it stands.
        const arrives = another && !continuesOwnForm(asked);
        if (arrives) scrollWindow(0, 0);
        if (url.href !== page.href) {
          // Only the browser's own fragment navigation scrolls to the place,
          // sets :target and the focus starting point, and fires hashchange.
          // It makes this entry's state null, so the entry is marked again.
          const state = history.state;
          location.replace(url.href);
          history.replaceState(state, "");
        } else if (arrives) focusArrival(root);
      }
      // Reached through history, the window returns to where this entry was left.
      const place = standOnEntry();
      if (mode === "traverse" && place) scrollWindow(...place);
      // Islands hold state for the page they were shown with; tell them when
      // the root shows another, once its history entry is in place.
      emit(root, "hemx:navigated", { url: location.href });
      tellApplied(root, asked?.source);
      return true;
    } catch (rejection) {
      // Prefer the caller's own abort reason; WebKit rejects with AbortError.
      const error = signal.aborted ? signal.reason : rejection;
      if (error.name === "AbortError") return null;
      if (!(error instanceof ReportedError)) reportError(root, error, "HEMX_REQUEST_FAILED", undefined, asked?.source ?? null);
      // The mistake in a page is told, but it must not make the page unreachable.
      // One already shown stays instead: loading it again would lose its state.
      if (error instanceof UnmatchedPage && another) {
        fallbackNavigation(href, mode);
        return null;
      }
      return false;
    }
  }

  const UNSHOWABLE = "hemx refetch brought no page this root can show";

  function fallbackNavigation(href, mode) {
    const url = new URL(href, document.baseURI);
    // The browser only scrolls to a place on the address it already shows.
    const place = url.origin === location.origin && pageOf(url) === pageOf(location) && url.href.includes("#");
    if (mode !== "traverse") location.href = url.href;
    if (mode === "traverse" || place) location.reload();
  }

  async function readWireBody(response) {
    if (Number(response.headers.get("content-length")) > MAX_WIRE_BYTES) {
      await response.body?.cancel();
      throw new Error(`hemx batch exceeds ${MAX_WIRE_BYTES} bytes`);
    }
    if (!response.body) return new ArrayBuffer(0);
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value.byteLength > MAX_WIRE_BYTES - length) {
          await reader.cancel();
          throw new Error(`hemx batch exceeds ${MAX_WIRE_BYTES} bytes`);
        }
        length += value.byteLength;
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes.buffer;
  }

  // `answer` describes who asked for this response; see `answering`.
  async function applyResponse(response, root, finishPending, signal, answer) {
    if (response.status === 204) { finishPending?.(); return true; }
    if (response.redirected) {
      discard(response);
      finishPending?.();
      location.href = response.url;
      return "navigating";
    }
    requireCurrentBuild(response, root);
    // A root accepts content only from a response naming its build: any other
    // answer is not a Hemx page and is never applied to the root.
    if (!response.headers.has("x-hemx-fingerprint")) {
      discard(response);
      finishPending?.();
      return false;
    }
    const type = response.headers.get("content-type") || "";
    if (type.includes("text/html")) {
      const html = await response.text();
      signal?.throwIfAborted();
      // The root may have changed build while the body was read.
      if (!compatibleFingerprint(response, root)) { finishPending?.(); throw staleError(response.status); }
      finishPending?.();
      return withAnswer(answer, () => updateHtml(html, root, response.headers.get("x-hemx-title")));
    }
    if (type.includes("application/hemx")) {
      const bytes = await readWireBody(response);
      signal?.throwIfAborted();
      finishPending?.();
      // Whoever asked may be gone by now, with the content the answer is for.
      const gone = Boolean(answer?.source) && !dom.isConnected(answer.source);
      const outcome = withAnswer({ ...answer, gone }, () => applyBatch(bytes, root));
      if (outcome.applied) return true;
      if (!outcome.healing) throw new ReportedError("hemx effect application failed");
      // The next page that arrives is what brings the answer.
      const landed = await outcome.healing;
      signal?.throwIfAborted();
      if (landed === null) throw new DOMException("hemx page left", "AbortError");
      if (!landed) throw new Error("hemx could not refetch the page for its rows");
      return true;
    }
    discard(response);
    finishPending?.();
    return false;
  }

  // A response naming another build means this page is stale.
  function compatibleFingerprint(response, root) {
    const received = response.headers.get("x-hemx-fingerprint");
    return received === null || received === dom.attr(root, BUILD);
  }

  // Every root is rendered by a Hemx build, which stamps it. An element that
  // only carries the root marker is reported once, never bound, and receives
  // no content: without a build it could not tell a stale answer from a
  // current one.
  const unbuiltRoots = new WeakSet();
  const isBuilt = (root) => dom.attr(root, BUILD) !== null;
  function built(root) {
    if (dom.attr(root, BUILD) !== null) return true;
    if (!unbuiltRoots.has(root)) {
      unbuiltRoots.add(root);
      reportError(root, new Error("hemx root has no data-hemx-build; render it from a built template"));
    }
    return false;
  }

  function applyBatch(buffer, root) {
    try {
      return applyDecoded(decodeBatch(buffer), root);
    } catch (error) {
      reportError(root, error, "HEMX_BATCH_FAILED");
      return { applied: false, healing: null };
    }
  }

  // Decoding has already checked every declaration's structure;
  // effects then apply in order and stop at the first failure. `healing` is the
  // refetch that brings what a batch could not, because rows had drifted.
  function applyDecoded(batch, root) {
    const scope = root;
    try {
      if (String(batch.fingerprint) !== dom.attr(root, BUILD)) throw staleError();
      for (const op of batch.ops) {
        try {
          applyOp(scope, op);
        } catch (error) {
          // Nobody waits for an effect whose asking element has left the page
          // and whose place has left with it. The others still have theirs.
          if (error.code !== MISSING || !answering?.gone) throw error;
        }
      }
      roots().forEach(bindEnhancedRoot);
      return { applied: true, healing: null };
    } catch (error) {
      if (error.code === DRIFT) return { applied: false, healing: recoverDrift(scope, root, error) };
      reportError(scope, error, "HEMX_BATCH_FAILED");
      return { applied: false, healing: null };
    }
  }

  function isInputControl(el) {
    return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
  }

  function isDisableControl(el) {
    return isInputControl(el) || el instanceof HTMLButtonElement;
  }

  function clearField(scope, ref) {
    const controls = fieldTargets(scope, ref);
    if (!controls.length) throw missing(ref);
    if (controls.some((control) => !isInputControl(control))) throw new Error("hemx clearing requires native form controls");
    if (controls.some((control) => control instanceof HTMLSelectElement &&
        Array.from(control.options).some((option) => rootOf(option) !== rootOf(control)))) {
      throw new Error("hemx cannot clear selections owned by another root or island");
    }
    for (const control of controls) {
      if (control instanceof HTMLSelectElement) {
        for (const option of control.options) option.selected = false;
        control.selectedIndex = -1;
      } else if (control instanceof HTMLInputElement && (control.type === "checkbox" || control.type === "radio")) {
        control.checked = false;
      } else control.value = "";
    }
  }

  function singleElement(nodes) {
    const elements = nodes.filter(dom.element);
    if (elements.length !== 1 || nodes.some((node) => !dom.element(node) &&
        dom.nodeType(node) !== 8 && (dom.nodeType(node) !== 3 || dom.textContent(node).trim() !== ""))) return null;
    return elements[0];
  }

  // A collection row is exactly one element of the current root, stamped with
  // its key. Insertion and replacement share this shape.
  function rowElement(nodes, ref, key, [action, adjective]) {
    const row = singleElement(nodes);
    if (!row) throw new Error(`hemx keyed ${action} requires one element`);
    if (dom.has(row, ROOT) || dom.has(row, ISLAND)) throw new Error(`hemx ${adjective} row must belong to the current root`);
    const declared = dom.attr(row, KEY);
    if (declared !== null && declared !== key) throw new Error(`hemx ${adjective} key conflicts with rendered key`);
    if (attrEquals(row, RESOURCE, ref.resource.id) && !dom.has(row, COLLECTION)) {
      throw new Error(`hemx ${adjective} row shadows its collection resource`);
    }
    dom.setAttribute(row, KEY, key);
    return row;
  }

  // A live row belongs to its collection's root. A nested root or island among
  // the rows is owned elsewhere and is never reconciled, moved or removed.
  function liveRowKey(child, seen) {
    const key = dom.attr(child, KEY);
    if (key === null) throw new Error("hemx collection children must all be keyed rows");
    if (dom.has(child, ROOT) || dom.has(child, ISLAND)) throw new Error(`hemx row ${key} belongs to another root or island`);
    if (seen.has(key)) throw new Error(`hemx ambiguous row ${key}`);
    return key;
  }

  // Inserted markup joins native radio groups by name and form owner, and a
  // checked radio unchecks its peers. Like Morph, fresh content must not make a
  // group span owners: once inserted, every member, live or fresh, must belong
  // to the same root or island. Live radios inside `leaving` are about to go.
  function checkJoinedRadios(parent, nodes, leaving = []) {
    const isRadio = (el) => dom.localName(el) === "input" && (dom.attr(el, "type") || "").toLowerCase() === "radio";
    // Ancestors after insertion: up through the fresh markup, then from the
    // insertion parent; live elements simply use their own ancestors.
    const ancestors = function* (el) {
      for (let node = el; node; node = nodes.includes(node) ? parent : dom.parentElement(node)) yield node;
    };
    const owner = (el) => {
      for (const node of ancestors(el)) if (dom.element(node) && (dom.has(node, ROOT) || dom.has(node, ISLAND))) return node;
      return null;
    };
    // The form a radio belongs to after insertion, for fresh and live radios
    // alike: a `form` attribute may name a form the fresh markup brings or a
    // live form that is leaving.
    const formOf = (radio) => {
      const id = dom.attr(radio, "form");
      if (id === null) {
        for (const node of ancestors(radio)) if (dom.element(node) && dom.localName(node) === "form") return node;
        return null;
      }
      const live = document.getElementById(id);
      const kept = live && !leaving.some((node) => dom.contains(node, live)) ? live : null;
      let arriving = null;
      for (const node of nodes) forEachElement(node, (el) => { if (!arriving && dom.attr(el, "id") === id) arriving = el; });
      if (kept && arriving) throw new Error(`hemx radio form #${id} would be ambiguous`);
      const named = kept || arriving;
      return named && dom.localName(named) === "form" ? named : null;
    };
    const fresh = [];
    for (const node of nodes) forEachElement(node, (el) => { if (isRadio(el) && dom.attr(el, "name")) fresh.push(el); });
    for (const radio of fresh) {
      const name = dom.attr(radio, "name");
      const form = formOf(radio);
      const live = dom.query(document, `input[type="radio"]${dom.attrSelector("name", name)}`)
        .filter((peer) => !leaving.some((node) => dom.contains(node, peer)) && formOf(peer) === form);
      const others = fresh.filter((other) => other !== radio && dom.attr(other, "name") === name && formOf(other) === form);
      if ([...live, ...others].some((peer) => owner(peer) !== owner(radio))) {
        throw new Error("hemx radio group crosses another root or island");
      }
    }
  }

  // Without moveBefore a row can still be reinserted, unless that would lose
  // browser state it holds. Such a row stays where it is and the rows around
  // it move instead; only two of them having to pass each other fails.
  function stateError(key) {
    return new Error(`hemx row ${key} holds focus, a selection, a frame, media or an open dialog and cannot move without native moveBefore`);
  }

  // Indices of a longest strictly increasing subsequence.
  function increasing(values) {
    const tails = [], previous = new Array(values.length);
    for (let i = 0; i < values.length; i++) {
      let low = 0, high = tails.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (values[tails[middle]] < values[i]) low = middle + 1; else high = middle;
      }
      previous[i] = low > 0 ? tails[low - 1] : -1;
      tails[low] = i;
    }
    const found = [];
    for (let i = tails.length ? tails[tails.length - 1] : -1; i !== -1; i = previous[i]) found.push(i);
    return found;
  }

  // The rows that need not move: a longest run already in the declared
  // relative order that contains every `pinned` index (ascending). Returns the
  // first pinned index that would have to pass an earlier pinned one instead,
  // as `{ blocked }`, when no such run exists.
  function stableIndices(values, pinned) {
    const stable = new Set();
    let from = 0, low = -1;
    for (const stop of [...pinned, values.length]) {
      const high = stop < values.length ? values[stop] : Infinity;
      if (high <= low) return { blocked: stop };
      const between = [];
      for (let i = from; i < stop; i++) if (values[i] > low && values[i] < high) between.push(i);
      for (const index of increasing(between.map((i) => values[i]))) stable.add(between[index]);
      if (stop < values.length) stable.add(stop);
      low = high;
      from = stop + 1;
    }
    return { stable };
  }

  // Which of `order`'s live rows must move so that they stand in that order.
  // `supplied` rows are what live rows become, so their state counts as well.
  // Throws before anything changes when rows that cannot move would have to.
  function rowsToMove(container, live, supplied, order) {
    const position = new Map(Array.from(live.keys(), (key, index) => [key, index]));
    const retained = order.filter((key) => live.has(key));
    const fixed = (key) => !dom.canRelocate(container, live.get(key)) ||
      (supplied.has(key) && !dom.canRelocate(container, supplied.get(key)));
    const pinned = dom.canMove(container) ? [] : retained.flatMap((key, index) => fixed(key) ? [index] : []);
    const { stable, blocked } = stableIndices(retained.map((key) => position.get(key)), pinned);
    if (!stable) throw stateError(retained[blocked]);
    return new Set(retained.filter((_, index) => !stable.has(index)));
  }

  // Make `container` hold exactly `order`: `live` maps every current row's key
  // to its element in document order, `supplied` the new or changed rows.
  // Returns the commit, having checked everything it will do.
  function declareRows(container, live, supplied, order) {
    for (const key of order) {
      if (!live.has(key) && !supplied.has(key)) throw new Error(`hemx row ${key} has no element`);
    }
    const declared = new Set(order);
    checkJoinedRadios(container,
      [...supplied].filter(([key]) => !live.has(key)).map(([, row]) => row),
      [...live].filter(([key]) => !declared.has(key)).map(([, row]) => row));
    const moved = rowsToMove(container, live, supplied, order);
    // Every reconciliation is checked before the first one runs.
    for (const [key, row] of supplied) if (live.has(key)) morphing.checkElement(live.get(key), row);
    return () => {
      // Changed rows reconcile in place, absent rows go, then placement. A row
      // whose tag changed is a new element: placement must use that one.
      for (const [key, row] of supplied) if (live.has(key)) {
        forgetSubtreeOrders(live.get(key));
        live.set(key, morphing.morphElement(live.get(key), row));
      }
      for (const [key, row] of live) if (!declared.has(key)) dom.remove(row);
      let reference = null;
      for (let i = order.length - 1; i >= 0; i--) {
        const key = order[i];
        const node = live.get(key) || supplied.get(key);
        if (!live.has(key)) dom.insertBefore(container, node, reference);
        else if (moved.has(key)) morphing.move(container, node, reference);
        reference = node;
      }
    };
  }

  // A collection holds exactly the declared keys in the declared order. Every
  // check runs before the first DOM change; retained rows keep their identity
  // and state, and only rows outside the stable order move natively.
  function applyRows(scope, op) {
    const container = collectionTarget(scope, op.target);
    if (!container) throw missing(op.target);
    const live = new Map();
    for (const child of dom.children(container)) live.set(liveRowKey(child, live), child);
    const supplied = new Map(op.rows.map(([key, html]) =>
      [key, rowElement(morphing.parse(container, html), op.target, key, ["row", "declared"])]));
    declareRows(container, live, supplied, op.order)();
    orderHashes.delete(container);
  }

  // The order hash names a collection's key order: FNV-1a 64 over
  // each key's UTF-8 bytes followed by 0xFF, exactly as hemx_core::order_hash.
  // Computed in 32-bit halves; the prime is 2^40 + 0x1b3.
  const utf8 = new TextEncoder();
  function orderHash(keys) {
    let hi = 0xcbf29ce4, lo = 0x84222325;
    const mix = (byte) => {
      lo = (lo ^ byte) >>> 0;
      const low = lo * 0x1b3;
      hi = (hi * 0x1b3 + ((lo << 8) >>> 0) + Math.floor(low / 0x100000000)) >>> 0;
      lo = low >>> 0;
    };
    for (const key of keys) {
      for (const byte of utf8.encode(key)) mix(byte);
      mix(0xff);
    }
    return (BigInt(hi) << 32n) | BigInt(lo);
  }

  // A collection's current order hash, computed from its rows once and then
  // carried forward by each applied delta. Anything else that may change the
  // rows (a Patch around them, a full Rows declaration, a page swap) forgets it.
  let orderHashes = new WeakMap();
  function currentOrder(container) {
    if (orderHashes.has(container)) return orderHashes.get(container);
    const keys = [];
    const seen = new Set();
    for (const child of dom.children(container)) {
      const key = dom.attr(child, KEY);
      if (key === null) throw new Error("hemx collection children must all be keyed rows");
      if (seen.has(key)) throw new Error(`hemx ambiguous row ${key}`);
      seen.add(key);
      keys.push(key);
    }
    const hash = orderHash(keys);
    orderHashes.set(container, hash);
    return hash;
  }
  function forgetOrders(nodes) {
    for (const node of nodes) if (node) orderHashes.delete(node);
  }
  // Reconciliation can retain a nested collection element while changing its
  // children. Forget before changing it, not just the outer collection's hash.
  function forgetSubtreeOrders(node) {
    forgetOrders([node, ...dom.query(node, `[${COLLECTION}]`)]);
  }

  // A delta changes a collection from one named order to another.
  // At its `to` order it is a duplicate and is skipped; anywhere else but
  // `from` the client missed something and nothing changes. Every step is
  // checked against the live rows and supplied HTML first.
  function applyRowsDelta(scope, op) {
    const container = collectionTarget(scope, op.target);
    if (!container) throw missing(op.target);
    const state = currentOrder(container);
    if (state !== op.from) {
      // Skipping a duplicate applies nothing, so it proves nothing about the page.
      if (state === op.to) return;
      throw new HemxError(DRIFT, "hemx rows are not in the state this change starts from");
    }
    // A few steps look rows up natively; a delta with many steps indexes
    // the rows once instead of searching them for every step.
    const found = new Map();
    const indexed = op.steps.length + op.rows.length > 16;
    if (indexed) {
      for (const child of dom.children(container)) found.set(liveRowKey(child, found), child);
    }
    const liveRow = (key) => {
      if (indexed) return found.get(key) || null;
      if (!found.has(key)) {
        const rows = dom.query(container, `:scope > ${dom.attrSelector(KEY, key)}`);
        if (rows.length > 1) throw new Error(`hemx ambiguous row ${key}`);
        if (rows[0]) liveRowKey(rows[0], found);
        found.set(key, rows[0] || null);
      }
      return found.get(key);
    };
    const html = new Map(op.rows);
    const parsed = new Map();
    const parse = (key) => rowElement(morphing.parse(container, html.get(key)), op.target, key, ["row", "declared"]);
    for (const key of html.keys()) parsed.set(key, parse(key));
    // Preflight on a model: which keys are live after each step.
    const removed = new Set(), created = new Set(), everRemoved = new Set(), everCreated = new Set();
    const alive = (key) => created.has(key) || (!removed.has(key) && liveRow(key) !== null);
    const moving = new Set();
    for (const step of op.steps) {
      if (step.op === "remove") {
        if (!alive(step.key)) throw new Error(`hemx row ${step.key} is not there to remove`);
        removed.add(step.key);
        created.delete(step.key);
        everRemoved.add(step.key);
      } else {
        if (step.before !== null && (step.before === step.key || !alive(step.before))) {
          throw new Error(`hemx row ${step.key} has no place before ${step.before}`);
        }
        if (alive(step.key)) {
          if (!created.has(step.key)) moving.add(step.key);
        } else if (html.has(step.key)) {
          created.add(step.key);
          everCreated.add(step.key);
        } else {
          throw new Error(`hemx row ${step.key} has no element`);
        }
      }
    }
    const fixed = Array.from(moving).find((key) => !dom.canRelocate(container, liveRow(key)) ||
      (parsed.has(key) && !dom.canRelocate(container, parsed.get(key))));
    if (fixed !== undefined) {
      // A step moves a row that cannot be reinserted. The order the steps
      // produce may still be reached by moving the rows around it, so declare
      // that order instead. Steps that remove a row and create it again ask
      // for a fresh element, which a declaration would not make.
      if (Array.from(everCreated).some((key) => liveRow(key) !== null)) throw stateError(fixed);
      const live = new Map();
      for (const child of dom.children(container)) live.set(liveRowKey(child, live), child);
      const order = Array.from(live.keys());
      for (const step of op.steps) {
        const at = order.indexOf(step.key);
        if (at !== -1) order.splice(at, 1);
        if (step.op === "place") order.splice(step.before === null ? order.length : order.indexOf(step.before), 0, step.key);
      }
      const kept = new Set(order);
      declareRows(container, live, new Map(Array.from(parsed).filter(([key]) => kept.has(key))), order)();
      orderHashes.set(container, op.to);
      drifted.delete(scope);
      return;
    }
    // Every row a step inserts is checked, also one a later step removes again:
    // while it is in the document it belongs to its radio groups.
    checkJoinedRadios(container, [...everCreated].map((key) => parsed.get(key)));
    const reconciled = [...html.keys()].filter((key) => !everRemoved.has(key) && liveRow(key));
    for (const key of reconciled) morphing.checkElement(liveRow(key), parsed.get(key));
    // Commit: live rows that stay reconcile in place (a changed tag is a new
    // element, which the steps must see), then the steps run.
    for (const key of reconciled) {
      forgetSubtreeOrders(liveRow(key));
      found.set(key, morphing.morphElement(liveRow(key), parsed.get(key)));
    }
    const current = new Map();
    const node = (key) => current.has(key) ? current.get(key) : liveRow(key);
    const fresh = new Set();
    for (const step of op.steps) {
      if (step.op === "remove") {
        dom.remove(node(step.key));
        current.set(step.key, null);
        continue;
      }
      const reference = step.before === null ? null : node(step.before);
      let row = node(step.key);
      if (row && !fresh.has(row)) {
        morphing.move(container, row, reference);
        continue;
      }
      if (!row) {
        row = parsed.get(step.key);
        if (!row || dom.parentNode(row)) row = parse(step.key);
        fresh.add(row);
        current.set(step.key, row);
      }
      dom.insertBefore(container, row, reference);
    }
    orderHashes.set(container, op.to);
    drifted.delete(scope);
  }

  // A client that missed an update heals by fetching its page again, once.
  // If the next delta still finds another order before any delta
  // applied, refetching will not help: report it instead of looping. Missing
  // capabilities (moveBefore) are not drift and never refetch.
  const DRIFT = "HEMX_ROWS_DRIFT";
  // The recovery of a scope since a delta last applied to it.
  const drifted = new WeakMap();
  // Resolves like `navigateUrl` once a page brought the rows; null when that
  // will not help and was reported.
  function recoverDrift(scope, root, error) {
    const known = drifted.get(scope);
    if (known?.last) {
      reportError(scope, error, DRIFT, `${error.message}; reload to continue`);
      return null;
    }
    // The page on its way may have been rendered before this delta's change.
    if (known) {
      known.missed = true;
      return known.healing;
    }
    // A navigation answered by this very batch has no page on its way.
    if (answering?.navigation !== undefined) {
      supersedeNavigation(root);
      navigations.delete(root);
    }
    const recovery = { healing: null, missed: false, last: false };
    drifted.set(scope, recovery);
    recovery.healing = nextPage(root).then((landed) => {
      recovery.last = true;
      return landed && recovery.missed ? nextPage(root) : landed;
    });
    emit(scope, "hemx:resync", null);
    return recovery.healing;
  }

  // The next page that arrives in the root: the one already on its way, which a
  // refetch must not cancel, else a refetch. An attempt that was superseded, or
  // a navigation that failed, brought nothing, so the next one decides. False when
  // the refetch failed or all took too long, null when the page was left meanwhile.
  async function nextPage(root) {
    const lifetime = pageLifetime;
    const late = AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS);
    const tooLate = new Promise((resolve) => late.addEventListener("abort", () => resolve(false), { once: true }));
    while (lifetime === pageLifetime && activeRoot(root)) {
      const asked = isNavigating(root);
      const arriving = navigations.get(root)?.done ?? navigateUrl(location.href, root, "refresh", undefined, late);
      const landed = await Promise.race([arriving, tooLate]);
      if (landed || late.aborted || (landed === false && !asked)) return landed || false;
    }
    return null;
  }

  function applyOp(scope, op) {
    if (op.kind === "patch") {
      if (op.mode === "morph" && op.target.scope?.kind === "field") {
        if (op.html !== "") throw new Error("hemx form-field HTML patches only support clearing");
        clearField(scope, op.target);
        return;
      }
      const target = targetFor(scope, op.target);
      if (!target) throw missing(op.target);
      // A Patch may change rows of collections inside it; replacing a row may
      // change its collection's order. Reconciling a row keeps its key.
      forgetSubtreeOrders(target);
      if (op.mode === "replace") forgetOrders([dom.parentNode(target)]);
      if (op.mode === "replace") {
        const parent = dom.parentNode(target);
        if (!parent) throw new Error("hemx replacement requires a parent");
        const nodes = morphing.parse(parent, op.html);
        checkJoinedRadios(parent, nodes, [target]);
        dom.replaceWith(target, ...nodes);
      } else if (op.target.scope?.kind === "key") {
        const nodes = morphing.parse(dom.parentNode(target), op.html);
        const wrapper = singleElement(nodes);
        // Collection targets always supply a row. Explicit row resources also
        // reconcile a matching keyed wrapper, but still accept content-only HTML.
        if (!attrEquals(target, RESOURCE, op.target.resource.id)) {
          morphing.morphElement(target, rowElement(nodes, op.target, op.target.scope.value, ["replacement", "replacement"]));
        } else if (wrapper && attrEquals(wrapper, KEY, op.target.scope.value)) {
          if (dom.has(wrapper, ROOT) || dom.has(wrapper, ISLAND)) throw new Error("hemx replacement row must belong to the current root");
          // The row keeps its own resource marker: a wrapper may omit it, but
          // may not rename it, or later patches could no longer find the row.
          if (!dom.has(wrapper, RESOURCE)) dom.setAttribute(wrapper, RESOURCE, dom.attr(target, RESOURCE));
          else if (!attrEquals(wrapper, RESOURCE, op.target.resource.id)) throw new Error("hemx replacement row declares another resource");
          morphing.morphElement(target, wrapper);
        } else morphing.morph(target, op.html);
      } else morphing.morph(target, op.html);
    } else if (op.kind === "rows") {
      applyRows(scope, op);
    } else if (op.kind === "rowsDelta") {
      applyRowsDelta(scope, op);
    } else if (op.kind === "focus") {
      const fields = op.target.scope?.kind === "field" ? fieldTargets(scope, op.target) : null;
      const target = fields ? fields.find((field) => field instanceof HTMLInputElement && field.type === "radio" && field.checked && !field.disabled) ||
        fields.find((field) => !field.disabled) || fields[0] : targetFor(scope, op.target);
      if (!target) throw missing(op.target);
      dom.focus(target, { preventScroll: op.preventScroll });
    } else if (op.kind === "scroll") {
      const target = targetFor(scope, op.target);
      if (!target) throw missing(op.target);
      dom.scrollIntoView(target, { block: op.block, behavior: op.behavior });
    } else if (op.kind === "visit") {
      // Navigation reports its own failures; the batch does not wait for it.
      navigateUrl(op.url, scope, op.history);
    } else if (op.kind === "dispatch") {
      emit(scope, op.event, op.payload);
    }
  }

  const MISSING = "HEMX_MISSING_TARGET";
  function missing(target) {
    const scoped = target.scope ? `/${target.scope.value}` : "";
    return new HemxError(MISSING, `hemx effect target ${target.resource.kind} ${target.resource.id}${scoped} is not on this page`, { target });
  }

  function applyHtml(html, root, title) {
    try {
      if (updateHtml(html, root, title)) return true;
      throw new HemxError(MISSING, "hemx HTML has neither this root nor a resource of this page");
    } catch (error) {
      reportError(root, error);
      return false;
    }
  }

  // The element of an HTML answer that is this root, rendered by its build: the
  // same element, name, `id` and place among other roots. `undefined` when the
  // answer is a part, `null` when it has other roots or more than one like it.
  // Roots inside a slot that no root surrounds are content of that part.
  function incomingRoot(doc, root) {
    const incoming = [];
    const loose = inLooseResource(root);
    forEachElement(doc, (node) => {
      if (dom.has(node, ROOT) && (loose || !inLooseResource(node))) incoming.push(node);
    });
    if (!incoming.length) return undefined;
    const same = incoming.filter((node) => dom.localName(node) === dom.localName(root) &&
      [ROOT, "id", BUILD].every((name) => dom.attr(node, name) === dom.attr(root, name)) &&
      Boolean(closestRootAncestor(node)) === Boolean(closestRootAncestor(root)));
    return same.length === 1 ? same[0] : null;
  }

  function closestRootAncestor(node) {
    for (let parent = dom.parentElement(node); parent; parent = dom.parentElement(parent)) {
      if (dom.has(parent, ROOT)) return parent;
    }
    return null;
  }

  // A page answer is the whole root, its attributes included, so no part of it
  // keeps saying what the page before said. Only HTML without any root is a
  // fragment, which updates just the resources it holds.
  function updateHtml(html, root, title) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const page = incomingRoot(doc, root);
    if (page === null) return false;
    if (page) {
      matching(() => morphing.checkElement(root, page));
      orderHashes = new WeakMap();
      endRequests((el) => rootOf(el) === root && (insideResource(el, root) || dom.has(root, RESOURCE)));
      matching(() => morphing.morphElement(root, page));
      endRequests((el) => !dom.isConnected(el));
      // The page says anew which stream it follows, also one that had ended.
      endedStreams.delete(root);
    } else if (!updateResources(root, doc.body)) return false;
    const nextTitle = title || doc.title;
    if (nextTitle) document.title = nextTitle;
    roots().forEach(bindEnhancedRoot);
    return true;
  }

  function inLooseResource(root) {
    let outermost = root;
    for (let outer = root; outer; outer = closestRootAncestor(outer)) outermost = outer;
    return insideResource(dom.parentElement(outermost), null);
  }

  // Whether `el` is or lies in a slot, row or form below `root`.
  function insideResource(el, root) {
    for (let node = el; node && node !== root; node = dom.parentElement(node)) if (dom.has(node, RESOURCE)) return true;
    return false;
  }

  function updateResources(scope, sourceScope) {
    const plans = [];
    let missingTarget = false;
    forEachOwned(sourceScope, (source) => {
      const id = dom.attr(source, RESOURCE);
      if (id === null) return;
      if (source !== sourceScope) {
        for (let parent = dom.parentElement(source); parent; parent = dom.parentElement(parent)) {
          if (dom.has(parent, RESOURCE)) return;
          if (parent === sourceScope) break;
        }
      }
      if (!/^\d+$/.test(id) || Number(id) > 0xffffffff || String(Number(id)) !== id) throw new Error("hemx invalid resource marker in HTML response");
      const key = nearestKey(source, sourceScope);
      const ref = { resource: { kind: "slot", id: Number(id) }, scope: key === null ? null : { kind: "key", value: key } };
      const target = dom.has(source, COLLECTION) ? collectionTarget(scope, ref) : targetFor(scope, ref);
      if (!target) { missingTarget = true; return; }
      if (plans.some((plan) => dom.contains(plan.target, target) || dom.contains(target, plan.target))) {
        throw new Error("hemx overlapping HTML slot updates require an enclosing resource");
      }
      plans.push({ target, source });
    });
    if (missingTarget) return false;
    matching(() => plans.forEach((plan) => morphing.checkElement(plan.target, plan.source)));
    orderHashes = new WeakMap();
    // A nested root keeps its content, and its requests, unless it goes itself.
    endRequests((el) => rootOf(el) === scope && plans.some((plan) => dom.contains(plan.target, el)));
    matching(() => plans.forEach((plan) => morphing.morphElement(plan.target, plan.source)));
    endRequests((el) => !dom.isConnected(el));
    return plans.length > 0;
  }

  // The counterpart of `hemx:error`: an answer, a stream's batch or the
  // application's own content is in place in this root. `source` is the form,
  // trigger or link that asked, null for what nobody asked for.
  function tellApplied(root, source = null) {
    emit(root, "hemx:applied", { source });
  }

  function emit(root, name, detail) {
    dom.dispatch(root || document, new CustomEvent(name, { bubbles: true, detail }));
  }

  function defaultEvent(el) {
    if (dom.attr(el, "data-hemx-on")) return dom.attr(el, "data-hemx-on").trim().split(/\s+/)[0];
    if (el instanceof HTMLFormElement) return "submit";
    return "click";
  }

  function handlesEvent(el, name) {
    const declared = dom.attr(el, "data-hemx-on");
    return declared ? declared.trim().split(/\s+/).includes(name) : defaultEvent(el) === name;
  }

  function bindRoot(root) {
    if (boundRoots.has(root)) return;
    boundRoots.add(root);
    ["click", "submit", "input", "change", "keydown", "dragstart", "dragover", "drop"].forEach((name) => {
      if (name === "submit") return; // Native submission admission is owned by forms.js.
      dom.on(root, name, (event) => {
        if (!dom.isConnected(root) || dom.ownerDocument(root) !== document || !isBuilt(root) || event.defaultPrevented) return;
        // A press may leave an island for the link or button around it, as
        // it does for the browser; nothing else that happens in one is ours.
        const target = name === "click" ? pressPlace(event, root) : event.target;
        if (!target || rootOf(target) !== root) return;
        if (name === "dragstart") {
          const item = closestInRoot(target, root, (el) => dom.has(el, "data-hemx-key"));
          if (item) {
            dragKeys.set(root, dom.attr(item, "data-hemx-key"));
            if (event.dataTransfer) event.dataTransfer.setData("text/plain", dom.attr(item, "data-hemx-key"));
          }
          return;
        }
        if (name === "dragover") {
          const drop = closestInRoot(target, root, (el) => dom.has(el, ACTION) && dom.attr(el, "data-hemx-on") === "drop");
          if (drop) event.preventDefault();
          return;
        }
        const nav = closestInRoot(target, root, (el) =>
          el instanceof HTMLAnchorElement && dom.has(el, "href") && boosted(el));
        if (name === "click" && nav && sameOriginNav(event, nav)) {
          // A place on the page already shown is the browser's to go to:
          // nothing is fetched, and :target, scrolling and hashchange are native.
          const to = new URL(nav.href);
          if (pageOf(to) === pageOf(location) && nav.href.includes("#")) {
            // The latest navigation wins here too: one still on its way to
            // another page must not arrive after this choice.
            if (isNavigating(root)) supersedeNavigation(root);
            return;
          }
          event.preventDefault();
          navigate(nav, historyFor(nav));
          return;
        }
        if (name === "click") {
          const submitter = closestInRoot(target, root, isSubmitter);
          if (submitter && submitter.form) return;
          const direct = closestInRoot(target, root, (el) => dom.has(el, ACTION));
          if (direct && handlesEvent(direct, "click")) {
            if (direct instanceof HTMLAnchorElement && dom.has(direct, "href")) event.preventDefault();
            schedule(direct, name);
            return;
          }
        }
        let el = closestInRoot(target, root, (node) =>
          dom.has(node, ACTION) ||
          (node instanceof HTMLFormElement && boosted(node))
        );
        if (!el || !handlesEvent(el, name)) return;
        if (name === "drop") event.preventDefault();
        schedule(el, name, event.submitter || el);
      });
    });
  }

  function schedule(el, eventName, source = el, capture) {
    const owner = rootOf(el);
    if (!owner || !dom.isConnected(el) || dom.ownerDocument(el) !== document) return;
    try {
      const debounce = duration(dom.attr(el, "data-hemx-debounce"));
      const throttle = duration(dom.attr(el, "data-hemx-throttle"));
      if (timers.has(el) && timers.get(el).owner !== owner) cancelScheduled(el);
      if (debounce) {
        cancelScheduled(el);
        const id = setTimeout(() => {
          timers.delete(el);
          if (rootOf(el) === owner) send(el, eventName, source, capture);
        }, debounce);
        timers.set(el, { id, owner });
      } else if (throttle) {
        if (timers.has(el)) return;
        const id = setTimeout(() => timers.delete(el), throttle);
        timers.set(el, { id, owner });
        send(el, eventName, source, capture);
      } else send(el, eventName, source, capture);
    } catch (error) {
      reportError(owner, error);
    }
  }

  function cancelScheduled(el) {
    clearTimeout(timers.get(el)?.id);
    timers.delete(el);
  }

  // Removed attributes and moved nodes are handled by the mutation observer;
  // scanning only current declarations keeps rebinding proportional to them.
  function bindPolling(root) {
    select(root, "[data-hemx-every]").forEach((el) => {
      const setting = dom.attr(el, "data-hemx-every");
      const previous = everyTimers.get(el);
      if (previous && (previous.owner !== root || previous.setting !== setting)) stopPolling(el);
      if (setting === null || everyTimers.has(el)) return;
      const ms = duration(setting);
      if (!ms) return;
      const id = setInterval(() => {
        if (!dom.isConnected(el) || dom.ownerDocument(el) !== document || rootOf(el) !== root || dom.attr(el, "data-hemx-every") !== setting) stopPolling(el);
        else schedule(el, "every");
      }, ms);
      everyTimers.set(el, { id, owner: root, setting });
    });
  }

  function stopPolling(el) {
    clearInterval(everyTimers.get(el)?.id);
    everyTimers.delete(el);
  }

  function revealedRootMargin(el) {
    const ahead = Number(dom.attr(el, "data-hemx-revealed-ahead") || "0");
    const viewports = Number.isFinite(ahead) && ahead >= 0 ? ahead : 0;
    return `0px 0px ${viewports * window.innerHeight}px 0px`;
  }

  function stopRevealed(el) {
    const binding = revealBindings.get(el);
    if (binding) binding.observer.unobserve(el);
    revealBindings.delete(el);
  }

  function bindRevealed(root) {
    let observers = revealObservers.get(root);
    select(root, "[data-hemx-revealed]").forEach((el) => {
      if (revealed.get(el) === root) {
        stopRevealed(el);
        return;
      }
      if (typeof IntersectionObserver === "undefined") throw new Error("hemx revealed requires IntersectionObserver");
      const rootMargin = revealedRootMargin(el);
      const binding = revealBindings.get(el);
      if (binding && binding.root === root && binding.rootMargin === rootMargin) return;
      stopRevealed(el);
      if (!observers) {
        observers = new Map();
        revealObservers.set(root, observers);
      }
      let observer = observers.get(rootMargin);
      if (!observer) {
        observer = new IntersectionObserver((entries) => {
          entries.forEach((entry) => {
            const node = entry.target;
            if (revealBindings.get(node)?.observer !== observer) return;
            if (!dom.isConnected(node) || dom.ownerDocument(node) !== document || rootOf(node) !== root || !dom.has(node, "data-hemx-revealed")) {
              stopRevealed(node);
              return;
            }
            if (!entry.isIntersecting || revealed.get(node) === root) return;
            revealed.set(node, root);
            stopRevealed(node);
            schedule(node, "revealed");
          });
        }, { rootMargin });
        observers.set(rootMargin, observer);
      }
      revealBindings.set(el, { root, rootMargin, observer });
      observer.observe(el);
    });
  }

  function activeRoot(root) {
    return dom.isConnected(root) && dom.ownerDocument(root) === document && dom.has(root, ROOT);
  }

  function bindSse(root) {
    const url = dom.attr(root, "data-hemx-sse");
    const previous = sseSources.get(root);
    let href;
    try {
      if (url) {
        href = new URL(url, document.baseURI);
        if (href.origin !== location.origin || !/^https?:$/.test(href.protocol) || href.username || href.password) throw new Error("invalid stream URL");
        if (previous && previous.url === href.href) return;
        if (endedStreams.get(root)?.has(href.href)) {
          sseSources.delete(root);
          previous?.close();
          return;
        }
      }
    } catch (_) {
      sseSources.delete(root);
      previous?.close();
      throw new Error("hemx SSE requires a same-origin HTTP(S) URL without embedded credentials");
    }
    sseSources.delete(root);
    previous?.close();
    if (!url) return;
    if (typeof EventSource === "undefined") throw new Error("hemx SSE requires EventSource");
    const source = new EventSource(href.href);
    const current = () => activeRoot(root) && sseSources.get(root) === source;
    source.addEventListener("hemx", (event) => { if (current()) applySseMessage(root, event); });
    source.addEventListener("message", (event) => { if (current()) applySseMessage(root, event); });
    source.addEventListener("error", () => { if (current()) emit(root, "hemx:sse-error", "SSE connection failed"); });
    // A finished stream says so. Its URL is never reopened for this root, also
    // after the attribute or root is removed and restored, or the URL changes
    // and comes back. A different data-hemx-sse URL starts a new stream.
    source.addEventListener("hemx-end", () => {
      if (!current()) return;
      source.close();
      sseSources.delete(root);
      if (!endedStreams.has(root)) endedStreams.set(root, new Set());
      endedStreams.get(root).add(href.href);
    });
    sseSources.set(root, source);
  }

  // Drain once per frame, but preserve every operation and message boundary.
  // Even Morph A -> B -> A differs from just A for a dirty input. A failed
  // message stops its own effects, not the next independently received batch.
  // A batch whose stream the root no longer names is of another page by now.
  const sseInbox = new WeakMap();
  function applySseMessage(root, event) {
    const stream = dom.attr(root, "data-hemx-sse");
    let inbox = sseInbox.get(root);
    if (!inbox) {
      inbox = [];
      sseInbox.set(root, inbox);
      let frame = null, timer = null;
      const flush = () => {
        if (sseInbox.get(root) !== inbox) return;
        sseInbox.delete(root);
        if (frame !== null) cancelAnimationFrame(frame);
        clearTimeout(timer);
        for (const { batch, stream } of inbox) {
          if (activeRoot(root) && dom.attr(root, "data-hemx-sse") === stream && applyDecoded(batch, root).applied) tellApplied(root);
        }
      };
      // Hidden documents get no animation frames, and a page may become hidden
      // after the frame was requested: the timer drains whichever comes first.
      if (typeof requestAnimationFrame === "function") frame = requestAnimationFrame(flush);
      timer = setTimeout(flush, 100);
    }
    try {
      inbox.push({ stream, batch: decodeBatch(base64UrlBytes(event.data).buffer) });
    } catch (error) {
      reportError(root, error, "HEMX_BATCH_FAILED");
    }
  }

  function requestTimeout(target) {
    const value = dom.attr(target, "data-hemx-timeout");
    if (value === null) return DEFAULT_REQUEST_TIMEOUT_MS;
    const ms = duration(value);
    if (ms === 0) throw new Error("hemx data-hemx-timeout must be greater than zero");
    return ms;
  }

  function duration(value) {
    if (value === null || value === undefined) return 0;
    const match = String(value).trim().match(/^(\d+)(ms|s)?$/);
    const ms = match ? Number(match[1]) * (match[2] === "s" ? 1000 : 1) : NaN;
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 0x7fffffff) throw new Error("hemx duration must be an integer from 0 to 2147483647 milliseconds");
    return ms;
  }

  function base64UrlBytes(encoded) {
    if (typeof encoded !== "string" || encoded.length > Math.ceil(MAX_WIRE_BYTES * 4 / 3) + 4) {
      throw new Error(`encoded hemx state exceeds ${MAX_WIRE_BYTES} bytes`);
    }
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    return Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
  }

  const MAX_WIRE_BYTES = 1024 * 1024;
  const MAX_WIRE_ITEMS = 1024;
  const MAX_ROW_KEYS = 65536;
  const MAX_WIRE_FIELD_BYTES = 256 * 1024;

  function boundedLength(value, maximum, field) {
    if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
      throw new Error(`${field} length ${value} exceeds ${maximum}`);
    }
    return value;
  }

  function decoder(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length > MAX_WIRE_BYTES) throw new Error(`hemx batch exceeds ${MAX_WIRE_BYTES} bytes`);
    let offset = 0;
    const need = (len) => {
      boundedLength(len, bytes.length - offset, "hemx batch field");
      const end = offset + len;
      if (end > bytes.length) throw new Error("truncated hemx batch");
      const slice = bytes.subarray(offset, end);
      offset = end;
      return slice;
    };
    const u8 = () => need(1)[0];
    const u32 = () => {
      const b = need(4);
      return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
    };
    const u64 = () => {
      const lo = BigInt(u32());
      const hi = BigInt(u32());
      return lo | (hi << 32n);
    };
    const str = () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      need(boundedLength(u32(), MAX_WIRE_FIELD_BYTES, "hemx string")),
    );
    const bytesField = () => need(boundedLength(u32(), MAX_WIRE_FIELD_BYTES, "hemx bytes"));
    const enumValue = (values, field) => {
      const discriminant = u8();
      if (discriminant >= values.length) throw new Error(`unknown ${field} ${discriminant}`);
      return values[discriminant];
    };
    const resource = () => {
      const kind = u8();
      if (kind === 0) return { kind: "slot", id: u32() };
      if (kind === 2) return { kind: "handle", id: u32() };
      if (kind === 3) return { kind: "form", id: u32() };
      throw new Error(`unknown hemx resource ${kind}`);
    };
    const scope = () => {
      const kind = u8();
      if (kind === 0) return null;
      if (kind === 1) return { kind: "key", value: str() };
      if (kind === 2) return { kind: "field", value: str() };
      throw new Error(`unknown hemx scope ${kind}`);
    };
    const ref = () => ({ resource: resource(), scope: scope() });
    // Same structural rules as the Rust codec.
    const rowsDeclaration = () => {
      const target = ref();
      const order = [];
      const orderLength = boundedLength(u32(), Math.min(MAX_ROW_KEYS, Math.floor((bytes.length - offset) / 4)), "hemx Rows keys");
      for (let index = 0; index < orderLength; index += 1) order.push(str());
      const rowsLength = boundedLength(u32(), orderLength, "hemx Rows rows");
      const rows = [];
      for (let index = 0; index < rowsLength; index += 1) rows.push([str(), str()]);
      const ordered = new Set(order);
      const supplied = new Set();
      if (ordered.size !== order.length || rows.some(([key]) => !ordered.has(key) || supplied.size === supplied.add(key).size)) {
        throw new Error("hemx Rows declaration repeats a key or supplies a row outside its order");
      }
      return { kind: "rows", target, order, rows };
    };
    const rowsDelta = () => {
      const target = ref();
      const from = u64();
      const to = u64();
      const stepsLength = boundedLength(u32(), Math.min(MAX_ROW_KEYS, Math.floor((bytes.length - offset) / 5)), "hemx RowsDelta steps");
      const steps = [];
      for (let index = 0; index < stepsLength; index += 1) {
        const tag = u8();
        if (tag === 0) steps.push({ op: "remove", key: str() });
        else if (tag === 1) {
          const key = str();
          steps.push({ op: "place", key, before: enumValue([false, true], "hemx RowsDelta anchor") ? str() : null });
        } else throw new Error(`unknown hemx RowsDelta step ${tag}`);
      }
      const rowsLength = boundedLength(u32(), Math.min(MAX_ROW_KEYS, Math.floor((bytes.length - offset) / 8)), "hemx RowsDelta rows");
      const rows = [];
      for (let index = 0; index < rowsLength; index += 1) rows.push([str(), str()]);
      if (new Set(rows.map(([key]) => key)).size !== rows.length) {
        throw new Error("hemx row declaration repeats a key");
      }
      return { kind: "rowsDelta", target, from, to, steps, rows };
    };
    const effect = () => {
      const kind = u8();
      if (kind === 0) return { kind: "patch", target: ref(), mode: enumValue(["morph", "replace"], "hemx patch mode"), html: str() };
      if (kind === 1) return rowsDeclaration();
      if (kind === 2) return { kind: "focus", target: ref(), preventScroll: enumValue([false, true], "hemx boolean") };
      if (kind === 3) return { kind: "scroll", target: ref(), block: enumValue(["start", "center", "end", "nearest"], "hemx scroll block"), behavior: enumValue(["auto", "instant", "smooth"], "hemx scroll behavior") };
      if (kind === 4) {
        const url = str();
        if (!isVisitUrl(url)) throw new Error("hemx Visit URL is neither a path on this origin nor an HTTP(S) URL");
        return { kind: "visit", url, history: enumValue(["push", "replace"], "hemx history mode") };
      }
      if (kind === 5) return { kind: "dispatch", event: str(), payload: bytesField() };
      if (kind === 6) return rowsDelta();
      throw new Error(`unknown hemx effect ${kind}`);
    };
    const vec = (read) => {
      const length = boundedLength(u32(), MAX_WIRE_ITEMS, "hemx effect vector");
      const values = [];
      for (let index = 0; index < length; index += 1) values.push(read());
      return values;
    };
    return { u8, u32, u64, vec, effect, done: () => offset === bytes.length };
  }

  // Exactly hemx_core::is_visit_url: a path on this origin, or an
  // http(s) URL whose authority is an ASCII host name or bracketed IPv6
  // address with an optional port up to 65535. The excluded characters are
  // Rust's control and White_Space characters plus U+FEFF, listed explicitly
  // because JavaScript's \s is a different set.
  function isVisitUrl(url) {
    if (/[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff\\]/.test(url)) return false;
    if (url.startsWith("/")) return !url.startsWith("//");
    const match = /^https?:\/\/([^/?#]*)/i.exec(url);
    if (!match) return false;
    const parts = /^(?:\[([0-9a-f:.]*)\]|([A-Za-z0-9.-]*))(?::([0-9]{1,5}))?$/i.exec(match[1]);
    if (!parts) return false;
    const host = parts[1] ?? parts[2];
    if (parts[1] !== undefined && !host.includes(":")) return false;
    return host !== "" && (parts[3] === undefined || Number(parts[3]) <= 65535);
  }

  function decodeBatch(buffer) {
    const d = decoder(buffer);
    if (String.fromCharCode(d.u8(), d.u8(), d.u8(), d.u8()) !== "HEMX") throw new Error("bad hemx batch magic");
    const abiVersion = d.u32();
    if (abiVersion !== EFFECT_BATCH_ABI_VERSION) {
      throw new HemxError("HEMX_UNSUPPORTED_ABI",
        `unsupported hemx batch ABI version ${abiVersion}; expected ${EFFECT_BATCH_ABI_VERSION}`);
    }
    const batch = { abiVersion, fingerprint: d.u64(), ops: d.vec(d.effect) };
    if (!d.done()) throw new Error("trailing hemx batch bytes");
    return batch;
  }

  function sameOriginNav(event, anchor) {
    // Test the attribute: an empty `download` value still requests a download.
    // Without an own target the document's first <base target> applies.
    const target = dom.attr(anchor, "target") ?? document.querySelector("base[target]")?.getAttribute("target") ?? "";
    return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey &&
      anchor.origin === location.origin && !dom.has(anchor, "download") && (target === "" || target === "_self");
  }

  function descendantRoots(node) {
    const found = [];
    forEachElement(node, (child) => { if (child !== node && dom.has(child, ROOT)) found.push(child); });
    return found;
  }

  function cleanupRemovedFragment(node) {
    forEachElement(node, (element) => {
      const connected = dom.isConnected(element) && dom.ownerDocument(element) === document;
      const owner = connected ? rootOf(element) : null;
      if (!connected || (timers.has(element) && timers.get(element).owner !== owner)) cancelScheduled(element);
      if (!connected || (everyTimers.has(element) && everyTimers.get(element).owner !== owner)) stopPolling(element);
      if (!connected || (revealBindings.has(element) && revealBindings.get(element).root !== owner)) stopRevealed(element);
      if (!connected || (revealed.has(element) && revealed.get(element) !== owner)) revealed.delete(element);
      if ((!connected || !dom.has(element, ROOT)) &&
          (dom.has(element, ROOT) || sseSources.has(element) || revealObservers.has(element))) cleanupRemovedRoot(element);
    });
  }

  function cleanupRemovedRoot(root) {
    const source = sseSources.get(root);
    sseSources.delete(root);
    source?.close();
    const observers = revealObservers.get(root);
    if (observers) observers.forEach((observer) => observer.disconnect());
    revealObservers.delete(root);
    forEachElement(root, (el) => {
      if (everyTimers.get(el)?.owner === root) stopPolling(el);
      if (revealBindings.get(el)?.root === root) stopRevealed(el);
    });
    // A connected move keeps its owner and listeners. Detached roots may later
    // reattach; the same guarded listener set remains valid without rebinding.
  }

  function rebindRevealed(resetDispatched) {
    roots().filter(isBuilt).forEach((root) => {
      const observers = revealObservers.get(root);
      if (observers) observers.forEach((observer) => observer.disconnect());
      revealObservers.delete(root);
      forEachOwned(root, (el) => {
        stopRevealed(el);
        if (resetDispatched) revealed.delete(el);
      });
      bindAdapter(root, () => bindRevealed(root));
    });
  }

  function restoreRevealed(event) {
    if (event.persisted) rebindRevealed(true);
  }

  function bindEnhancedRoot(root) {
    if (!activeRoot(root) || !built(root)) return;
    bindAdapter(root, () => bindRoot(root));
    bindAdapter(root, () => bindSse(root));
    bindAdapter(root, () => bindPolling(root));
    bindAdapter(root, () => bindRevealed(root));
  }

  function bindAdapter(root, bind) {
    try {
      bind();
    } catch (error) {
      reportError(root, error);
    }
  }

  function start() {
    forms.bind();
    roots().forEach(bindEnhancedRoot);
    new MutationObserver((records) => {
      const owners = new Set();
      const collect = (node) => {
        if (!dom.element(node)) return;
        cleanupRemovedFragment(node);
        if (dom.has(node, ROOT)) owners.add(node);
        descendantRoots(node).forEach((root) => owners.add(root));
        const owner = rootOf(node);
        if (owner) owners.add(owner);
      };
      for (const record of records) {
        if (record.type === "attributes") {
          const node = record.target;
          // A root that loses its build stops: streams, timers and observers end,
          // and its listeners ignore events until a build returns.
          if (record.attributeName === BUILD && dom.has(node, ROOT) && !isBuilt(node)) cleanupRemovedRoot(node);
          if (record.attributeName === "data-hemx-every") stopPolling(node);
          if (record.attributeName === "data-hemx-revealed" || record.attributeName === "data-hemx-revealed-ahead") stopRevealed(node);
          if (record.attributeName === "data-hemx-revealed" && !dom.has(node, "data-hemx-revealed")) revealed.delete(node);
          if (record.attributeName === "data-hemx-debounce" || record.attributeName === "data-hemx-throttle") cancelScheduled(node);
          collect(node);
        } else {
          record.removedNodes.forEach((node) => { if (dom.element(node)) cleanupRemovedFragment(node); });
          record.addedNodes.forEach(collect);
        }
      }
      owners.forEach(bindEnhancedRoot);
    }).observe(document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: [ROOT, BUILD, ISLAND, "data-hemx-sse", "data-hemx-every",
        "data-hemx-revealed", "data-hemx-revealed-ahead", "data-hemx-debounce", "data-hemx-throttle"],
    });
  }

  window.addEventListener("pageshow", restoreRevealed);
  window.addEventListener("resize", () => rebindRevealed(false));

  // The server is the truth for every history entry: refetch it, never restore
  // page HTML from history state (which would show stale server state).
  // A marked entry names its root. An unmarked one (an application's state, a
  // fragment link, or a mark the browser lost) stays native while it shows the
  // page Hemx last put on screen; for any other page the root that navigated
  // last refetches it, so the document never shows another URL's content.
  addEventListener("popstate", (event) => {
    leaveEntry();
    const mark = markOf(event.state);
    if (!mark && (shown.root === null || pageOf(location) === shown.page)) return;
    const root = mark ? rootFromLocator(mark.root) : shown.root;
    if (root && activeRoot(root) && isBuilt(root)) navigateUrl(location.href, root, "traverse");
    else location.reload();
  });

  // Applications apply content only to a connected root, whose build every
  // batch is checked against; there is no document-wide fallback.
  function ownedRoot(root) {
    if (!dom.element(root) || !dom.has(root, ROOT) || !activeRoot(root) || dom.attr(root, BUILD) === null) {
      throw new TypeError("hemx requires a connected data-hemx-root element with its data-hemx-build");
    }
    return root;
  }

  // An application's own content answers no request, also when it is applied
  // from a listener that runs while an answer is.
  function applyOwn(root, apply) {
    ownedRoot(root);
    const applied = withAnswer(null, apply);
    if (applied) tellApplied(root);
    return applied;
  }

  window.hemx = Object.freeze({
    runtimeAbiVersion,
    roots,
    rootOf,
    applyHtml: (html, root, title) => applyOwn(root, () => applyHtml(html, root, title)),
    applyBatch: (buffer, root) => applyOwn(root, () => applyBatch(buffer, root).applied),
    decodeBatch,
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
