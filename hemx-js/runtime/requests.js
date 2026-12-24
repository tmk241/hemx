// One request per submission: its policy, deadline, pending state and resend.
import { answering } from "./answering.js";
import { prepare } from "./asking.js";
import { goesOnLater, wouldTakeBack } from "./by-itself.js";
import { HemxError, nameOf, ReportedError } from "./errors.js";
import { clearError, reportError, tellApplied } from "./events.js";
import { formOwner, isConfirmed, requestPolicy } from "./form-data.js";
import { aborted, activeRequests, pageLifetime } from "./lifetime.js";
import { navigateUrl } from "./navigation.js";
import { beginPending } from "./pending.js";
import { rootOf } from "./resources.js";
import { applyResponse, discard, requireCurrentBuild, requireSuccess } from "./responses.js";
import { activeRoot, isBuilt, isLive } from "./roots.js";
import { cancelScheduledWhere } from "./scheduling.js";

/** @typedef {import("./answering.js").ActionRequest} ActionRequest */
/** @typedef {import("./answering.js").Answer} Answer */
/** @typedef {import("./scheduling.js").Cause} Cause */
/** @typedef {import("./asking.js").Submitted} Submitted */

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

/** @param {string} url */
function ledgerKey(url) {
  const parsed = new URL(url, location.href);
  parsed.hash = "";
  return parsed.href;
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
 * One network execution with its own deadline and pending state and, after a
 * lost or late response from a ledger-backed action, at most one resend with the
 * same token. What comes of that is what the action came to: a lost attempt alone
 * is not its outcome. The resend starts at once, so that the action never looks
 * settled in between.
 *
 * @param {Submitted} submitted
 * @param {Promise<void>} done
 * @param {boolean} [isResend]
 */
async function attempt(submitted, done, isResend = false) {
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
  /** @type {unknown} */
  let lost = null;
  try {
    await exchange(submitted, abort, settle);
    return;
  } catch (rejection) {
    lost = reasonFor(rejection, abort.signal);
    if (isResend || !isLost(submitted, lost)) {
      throw lost;
    }
  } finally {
    settle();
    activeRequests.delete(abort);
  }
  if (isEnded(submitted)) {
    return;
  }
  // Without its element nothing is sent again, so the loss is the outcome.
  if (!isInPlace(submitted)) {
    throw lost;
  }
  await attempt(submitted, done, true);
}

/** @param {Submitted} submitted */
async function execute(submitted) {
  const { promise: done, resolve: finish } = settled();
  try {
    if (!isEnded(submitted) && isInPlace(submitted)) {
      clearError(submitted.owner);
      await attempt(submitted, done);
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

/**
 * @param {Element} el
 * @param {Cause} cause
 * @param {{ target: Element, owner: Element, request: ActionRequest }} admitted
 */
async function submit(el, cause, admitted) {
  const { target, owner } = admitted;
  const { eventName } = cause;
  if (!isConfirmed(el)) {
    return;
  }
  // Only here may anything wait: a submission is serialized as it is made. Of
  // several that waited one goes first, so the others look again.
  while (wouldTakeBack(el, eventName, owner)) {
    if (!(await goesOnLater(el, eventName, owner))) {
      return;
    }
  }
  const policy = requestPolicy(target, eventName);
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
