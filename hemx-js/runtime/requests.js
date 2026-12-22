// One request per submission: its policy, deadline, pending state and resend.
import { answering } from "./answering.js";
import { dom } from "./dom.js";
import { requestTimeout } from "./durations.js";
import { HemxError, nameOf, ReportedError } from "./errors.js";
import { clearError, reportError, tellApplied } from "./events.js";
import { addRequestFields, captureForm, formOwner, historyFor, urlEncoded } from "./form-data.js";
import { aborted, activeRequests, pageLifetime } from "./lifetime.js";
import { navigateUrl } from "./navigation.js";
import { beginPending } from "./pending.js";
import { rootOf } from "./resources.js";
import { applyResponse, discard, requireCurrentBuild, requireSuccess } from "./responses.js";
import { activeRoot, isBuilt, isLive } from "./roots.js";
import { cancelScheduledWhere } from "./scheduling.js";
import { MULTIPART, nativeSubmission } from "./submissions.js";
import { randomToken } from "./tokens.js";

/** @typedef {import("./answering.js").ActionRequest} ActionRequest */
/** @typedef {import("./answering.js").Answer} Answer */
/** @typedef {import("./scheduling.js").Cause} Cause */

/**
 * Everything one submission sends, fixed when it was made.
 *
 * @typedef {{ el: Element, owner: Element, target: Element, request: ActionRequest,
 *   lifetime: number, latest: boolean, timeoutMs: number, url: string,
 *   init: RequestInit, token: string | null, history: "push" | "replace" | null,
 *   answer: Answer }} Submitted
 */

/**
 * The running request of a form or trigger.
 *
 * @type {WeakMap<Element, { abort: AbortController, done: Promise<void>, release: () => void }>}
 */
const pending = new WeakMap();

/**
 * The last request waiting its turn.
 *
 * @type {WeakMap<Element, Promise<void>>}
 */
const queues = new WeakMap();

/**
 * Admitted requests until they end: a navigation to another page must find
 * those started inside what it replaces.
 *
 * @type {Set<ActionRequest>}
 */
const actions = new Set();

/**
 * Action URLs whose responses declared a submission ledger (x-hemx-ledger):
 * only those may receive one automatic resend of a token.
 *
 * @type {Set<string>}
 */
const ledgerActions = new Set();

/**
 * @param {Element} el
 * @param {string} eventName
 */
function requestPolicy(el, eventName) {
  const declared = dom.attr(el, "data-hemx-policy");
  if (declared && ["latest", "queue", "drop", "parallel"].includes(declared)) {
    return declared;
  }
  if (dom.has(el, "data-hemx-debounce") || eventName === "input") {
    return "latest";
  }
  return el instanceof HTMLFormElement ? "drop" : "parallel";
}

/** @param {string} url */
function ledgerKey(url) {
  const parsed = new URL(url, location.href);
  parsed.hash = "";
  return parsed.href;
}

/**
 * @param {Element} el
 * @param {Cause} cause
 * @param {{ target: Element, owner: Element, request: ActionRequest, latest: boolean }} admitted
 * @returns {Submitted}
 */
function prepare(el, { eventName, source = el, capture }, { target, owner, request, latest }) {
  // Capture policy and successful controls once, at submission, also for
  // queued work and before replacing an active request.
  const timeoutMs = requestTimeout(target);
  const form = capture ? capture.form : formOwner(el);
  const captured = capture ?? (form && captureForm(form, source));
  const data = captured?.data ?? new FormData();
  const submission = captured?.submission ?? nativeSubmission(null, source);
  addRequestFields(data, { el, eventName, source, form });
  const url = new URL(submission.action, location.href);
  const { method } = submission;
  /** @type {Record<string, string>} */
  const headers = { "X-HEMX-Partial": "1", accept: "application/hemx, text/html" };
  /** @type {RequestInit} */
  const init = { method, headers, credentials: "same-origin" };
  if (method === "GET") {
    url.search = urlEncoded(data).toString();
  } else if (submission.enctype === MULTIPART) {
    init.body = data;
  } else {
    init.body = urlEncoded(data);
    headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8";
  }
  const token = method === "POST" ? randomToken() : null;
  if (token) {
    headers["X-Hemx-Token"] = token;
  }
  const history = method === "GET" && form ? historyFor(form, source) : null;
  const answer = { source: target, sent: captured?.sent ?? null, request };
  const { href } = url;
  return {
    el,
    owner,
    target,
    request,
    lifetime: pageLifetime,
    latest,
    timeoutMs,
    url: href,
    init,
    token,
    history,
    answer,
  };
}

/** @param {Submitted} submitted */
const isEnded = ({ request, lifetime }) => request.superseded || lifetime !== pageLifetime;

/** @param {Submitted} submitted */
const isInPlace = ({ el, owner }) => isLive(el) && rootOf(el) === owner && isBuilt(owner);

/**
 * @param {Submitted} submitted
 * @param {AbortController} abort
 * @param {() => void} settle
 */
async function exchange(submitted, abort, settle) {
  const { url, owner, target, init, answer, history, request, token, latest } = submitted;
  const { signal } = abort;
  if (history) {
    await navigateUrl(url, owner, { mode: history, settle, signal, asked: answer });
    return;
  }
  const response = await fetch(url, { ...init, signal });
  if (token && response.headers.has("x-hemx-ledger")) {
    ledgerActions.add(ledgerKey(url));
  }
  const replaced = latest && pending.get(target)?.abort !== abort;
  if (request.superseded || replaced || !activeRoot(owner)) {
    discard(response);
    return;
  }
  requireCurrentBuild(response, owner);
  await requireSuccess(response);
  const result = await applyResponse(response, owner, { settle, signal, answer });
  if (!result) {
    throw new Error("hemx response has no applicable content");
  }
  if (result !== "navigating") {
    tellApplied(owner, target);
  }
}

/**
 * Why a request stopped is the reason Hemx gave its own signal (deadline,
 * replacement, hidden page). WebKit rejects every aborted fetch with a generic
 * AbortError instead of that reason. A deadline that passes after the status
 * was known changes nothing.
 *
 * @param {unknown} rejection
 * @param {AbortSignal} signal
 */
function reasonFor(rejection, signal) {
  if (!signal.aborted) {
    return rejection;
  }
  const late = nameOf(signal.reason) === "TimeoutError";
  return late && rejection instanceof HemxError ? rejection : signal.reason;
}

/**
 * Only a lost or late response is worth one resend; HTTP answers, effect
 * failures and deliberate aborts are final outcomes.
 *
 * @param {Submitted} submitted
 * @param {unknown} error
 */
const isLost = ({ token, url }, error) =>
  token !== null &&
  ledgerActions.has(ledgerKey(url)) &&
  ["TimeoutError", "TypeError"].includes(nameOf(error));

/**
 * One network execution with its own deadline and pending state. Returns the
 * error of a submission that may have been lost, null when it was answered.
 *
 * @param {Submitted} submitted
 * @param {Promise<void>} done
 */
async function attempt(submitted, done) {
  const { request, target, owner, timeoutMs } = submitted;
  const abort = new AbortController();
  request.abort = abort;
  const late = `hemx request timed out after ${timeoutMs} ms`;
  const deadline = setTimeout(() => abort.abort(new DOMException(late, "TimeoutError")), timeoutMs);
  activeRequests.add(abort);
  const release = beginPending(target, owner);
  pending.set(target, { abort, done, release });
  // Once the answer is here no deadline can end it any more, and a listener
  // told that it is in place may submit again.
  const settle = () => {
    clearTimeout(deadline);
    if (pending.get(target)?.abort === abort) {
      pending.delete(target);
    }
    release();
  };
  try {
    await exchange(submitted, abort, settle);
    return null;
  } catch (rejection) {
    const error = reasonFor(rejection, abort.signal);
    if (!isLost(submitted, error)) {
      throw error;
    }
    return error;
  } finally {
    settle();
    activeRequests.delete(abort);
  }
}

/**
 * The first attempt and, after a lost or late response from a ledger-backed
 * action, at most one resend with the same token. What comes of that is what
 * the action came to: a lost attempt alone is not its outcome.
 *
 * @param {Submitted} submitted
 */
async function execute(submitted) {
  const { promise: done, resolve: finish } = settled();
  try {
    if (isEnded(submitted) || !isInPlace(submitted)) {
      return;
    }
    clearError(submitted.owner);
    const lost = await attempt(submitted, done);
    if (lost === null || isEnded(submitted)) {
      return;
    }
    // Without its element nothing is sent again, so the loss is the outcome.
    const again = isInPlace(submitted) ? await attempt(submitted, done) : lost;
    if (again !== null) {
      throw again;
    }
  } finally {
    finish();
  }
}

function settled() {
  /** @type {() => void} */
  let resolve = () => undefined;
  /** @type {Promise<void>} */
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/**
 * @param {Element} target
 * @param {Promise<void>} before
 * @param {() => Promise<void>} run
 */
async function runAfter(target, before, run) {
  const queued = before.then(run, run).finally(() => {
    if (queues.get(target) === queued) {
      queues.delete(target);
    }
  });
  queues.set(target, queued);
  await queued;
}

/** @param {Element} el */
function isConfirmed(el) {
  const question = dom.attr(el, "data-hemx-confirm");
  // biome-ignore lint/suspicious/noAlert: data-hemx-confirm is the browser's own question.
  return !question || window.confirm(question);
}

/**
 * @param {Element} el
 * @param {Cause} cause
 * @param {{ target: Element, owner: Element, request: ActionRequest }} admitted
 */
async function submit(el, cause, admitted) {
  if (!isConfirmed(el)) {
    return;
  }
  const { target } = admitted;
  const policy = requestPolicy(target, cause.eventName);
  const active = pending.get(target);
  const before = queues.get(target) ?? active?.done;
  if (before && policy === "drop") {
    return;
  }
  const submitted = prepare(el, cause, { ...admitted, latest: policy === "latest" });
  if (active && policy === "latest") {
    active.abort.abort();
    active.release();
  }
  if (before && policy === "queue") {
    await runAfter(target, before, () => execute(submitted));
  } else {
    await execute(submitted);
  }
}

/**
 * @param {Element} el
 * @param {Cause} cause
 */
export async function send(el, cause) {
  const owner = rootOf(el);
  if (!(owner && isLive(el) && isBuilt(owner))) {
    return;
  }
  const target = formOwner(el) ?? el;
  /** @type {ActionRequest} */
  const request = { el: target, superseded: false, abort: null };
  actions.add(request);
  try {
    await submit(el, cause, { target, owner, request });
  } catch (error) {
    if (nameOf(error) !== "AbortError" && !(error instanceof ReportedError)) {
      reportError(owner, error, "HEMX_REQUEST_FAILED", target);
    }
  } finally {
    actions.delete(request);
  }
}

/**
 * Requests belong to the page that started them. When a navigation to another
 * page replaces content, every request and scheduled send started inside it
 * ends: its answer was made for content that is going away, and a morph may
 * keep the asking element for the next page's content. What a page replaces is
 * what its templates name: its slots, rows and forms. The rest of the root is
 * the shell around them, whose requests go on as long as their element stays.
 * The form that navigates is the exception: what it sends next (a search
 * following what is typed) continues the navigation instead of belonging to
 * the old page.
 *
 * @param {(el: Element) => boolean} ends
 */
export function endRequests(ends) {
  if (!answering?.navigation) {
    return;
  }
  const navigating = answering.request?.el;
  /** @param {Element} el */
  const isLeaving = (el) => el !== navigating && ends(el);
  for (const request of Array.from(actions).filter(({ el }) => isLeaving(el))) {
    request.superseded = true;
    request.abort?.abort(aborted("hemx request superseded by navigation"));
  }
  cancelScheduledWhere(isLeaving);
}
