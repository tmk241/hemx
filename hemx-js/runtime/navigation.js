// Partial navigation: fetch a page into its root, make its history entry, and
// arrive as a loaded page does.
import { goOnAfterAll } from "./by-itself.js";
import { dom } from "./dom.js";
import { httpError, nameOf, ReportedError, UnmatchedPage } from "./errors.js";
import { emit, reportError, tellApplied } from "./events.js";
import { formOwner } from "./form-data.js";
import {
  followWindow,
  makeEntry,
  markedState,
  pageOf,
  scrollWindow,
  standOnEntry,
} from "./history.js";
import { aborted, activeRequests, pageLifetime } from "./lifetime.js";
import { beginPending } from "./pending.js";
import { forgetRecovery } from "./recovery.js";
import { rootOf, select } from "./resources.js";
import { applyResponse, discard, requireCurrentBuild } from "./responses.js";

/** @typedef {import("./answering.js").Answer} Answer */

/**
 * What becomes of the history entry: `push` or `replace` for a navigation,
 * `traverse` for one reached through history, `refresh` for the page already shown.
 *
 * @typedef {"push" | "replace" | "traverse" | "refresh"} Mode
 */

/**
 * `asked` names the link or form that started the navigation, if one did.
 *
 * @typedef {{ mode: Mode, settle?: () => void, signal?: AbortSignal, asked?: Answer }} Wish
 */

/**
 * True once the page is in place, false when it failed and that was told, and
 * null when it ended without either: superseded, or the browser loads.
 *
 * @typedef {boolean | null} Landing
 */

/**
 * @typedef {{ controller: AbortController, mode: Mode, asked: Answer | undefined,
 *   done: Promise<Landing> }} Navigation
 */

/**
 * `another` is whether the person leaves the page shown, when it answers, for it.
 *
 * @typedef {{ root: Element, url: URL, wish: Wish, signal: AbortSignal, another: boolean }} Visit
 */

const UNSHOWABLE = "hemx fetched no page this root can show";

/**
 * One navigation per root: a later one (or a history refetch) supersedes an
 * earlier one, whose response must never land after it.
 *
 * @type {WeakMap<Element, Navigation>}
 */
const navigations = new WeakMap();

/**
 * The page whose content the document shows, and the root that put it there by
 * navigating.
 *
 * @type {{ page: string, root: Element | null }}
 */
export let shown = { page: pageOf(location), root: null };

/** How often the page was left for another, also for one the browser loads. */
let pagesLeft = 0;

/** @param {Element} root */
export function supersedeNavigation(root) {
  navigations.get(root)?.controller.abort(aborted("hemx navigation superseded"));
  navigations.delete(root);
}

/** @param {Element} root */
export const pageOnItsWay = (root) => navigations.get(root);

/**
 * Whether the root is on its way to a page other than by a refetch.
 *
 * @param {Element} root
 */
export const isNavigating = (root) => (navigations.get(root)?.mode ?? "refresh") !== "refresh";

/**
 * Resolves once the navigation on its way is over: to whether the page stayed.
 *
 * @param {Element} root
 */
export async function staysHere(root) {
  const before = pagesLeft;
  const lifetime = pageLifetime;
  await navigations.get(root)?.done;
  return pagesLeft === before && pageLifetime === lifetime;
}

/**
 * Whether a person is on the way to another page: by a link, a form or Back, not
 * by what the page or the server does.
 *
 * @param {Element} root
 */
export function isLeaving(root) {
  const { mode, asked } = navigations.get(root) ?? {};
  return mode === "traverse" || (asked !== undefined && !asked.byItself);
}

/**
 * Whether the page on its way is only the one shown going on by itself.
 *
 * @param {Element} root
 */
export const isGoingOn = (root) => navigations.get(root)?.asked?.byItself === true;

/**
 * Partial navigation fetches only this origin's HTTP(S) pages, whose answers
 * the root can check by build. Another origin is an ordinary navigation; any
 * other scheme (javascript:, data:) is never navigated to at all.
 *
 * @param {string} href
 */
function navigationUrl(href) {
  const url = new URL(href, document.baseURI);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`hemx navigation requires an HTTP(S) URL, not ${url.protocol}`);
  }
  return url;
}

/**
 * @param {URL} url
 * @param {Mode} mode
 */
function loadNatively(url, mode) {
  pagesLeft += 1;
  // The browser only scrolls to a place on the address it already shows.
  const isPlace =
    url.origin === location.origin && pageOf(url) === pageOf(location) && url.href.includes("#");
  if (mode !== "traverse") {
    location.href = url.href;
  }
  if (mode === "traverse" || isPlace) {
    location.reload();
  }
}

/**
 * Whether a navigation only carries on what its own form is being used for:
 * a search that follows what is typed, a filter being set. The form holds
 * the focus and stays, so this is no arrival: the window and the focus stay
 * with the person at work in it.
 *
 * @param {Answer | undefined} asked
 */
function continuesOwnForm(asked) {
  const form = asked?.request?.el;
  return Boolean(form && dom.isConnected(form) && formOwner(document.activeElement) === form);
}

/**
 * A page that arrives by navigation gives the focus to its first autofocus
 * element that takes it, as a loaded page does; browsers honour the attribute
 * only while a document loads.
 *
 * @param {Element} root
 */
function focusArrival(root) {
  for (const field of select(root, "[autofocus]").filter(dom.canFocus)) {
    dom.focus(field);
    if (document.activeElement === field) {
      return;
    }
  }
}

/**
 * Another page arrives as a loaded page does: from its top, then at the place
 * its URL names or with the focus where it asks for it. The page already shown
 * stays as it stands.
 *
 * @param {Visit} visit
 * @param {string} page
 */
function arrive({ root, url, wish, another }, page) {
  const arrives = another && !continuesOwnForm(wish.asked);
  if (arrives) {
    scrollWindow([0, 0]);
  }
  if (url.href !== page) {
    // Only the browser's own fragment navigation scrolls to the place, sets
    // :target and the focus starting point, and fires hashchange. It makes
    // this entry's state null, so the entry is marked again.
    const { state } = history;
    location.replace(url.href);
    history.replaceState(state, "");
  } else if (arrives) {
    focusArrival(root);
  }
}

/** @param {Visit} visit */
function land(visit) {
  const { root, url, wish } = visit;
  const { mode, asked } = wish;
  if (mode !== "refresh") {
    // Another fetched page is another chance for its rows to follow deltas.
    forgetRecovery(root);
  }
  const page = new URL(url.href);
  page.hash = "";
  makeEntry(page.href, root, mode);
  pagesLeft += visit.another ? 1 : 0;
  shown = { page: pageOf(url), root };
  if (mode === "push" || mode === "replace") {
    arrive(visit, page.href);
  }
  // Reached through history, the window returns to where this entry was left.
  const place = standOnEntry();
  if (mode === "traverse" && place) {
    scrollWindow(place);
  }
  // Islands hold state for the page they were shown with; tell them when the
  // root shows another, once its history entry is in place.
  emit(root, "hemx:navigated", { url: location.href });
  tellApplied(root, asked?.source);
}

/**
 * A navigation shows what the server answers, as loading the page would: also
 * a page that says 404, and natively whatever this root cannot show. Only a
 * refresh nobody asked for keeps the page and reports a failure instead.
 *
 * @param {Visit} visit
 * @returns {Promise<Landing>}
 */
async function showPage(visit) {
  const { root, url, wish, signal } = visit;
  const { mode, settle, asked } = wish;
  // Another origin, or an entry being left that cannot be marked for its way
  // back, is an ordinary navigation.
  const isForeign = url.origin !== location.origin || Boolean(url.username || url.password);
  if (isForeign || (mode === "push" && markedState(history.state, root) === null)) {
    settle?.();
    loadNatively(url, mode);
    return null;
  }
  const response = await fetch(url.href, {
    headers: { "X-HEMX-Partial": "1", accept: "text/html" },
    credentials: "same-origin",
    signal,
  });
  // A superseded navigation has no further effect of any kind: no content,
  // redirect, fallback or history entry.
  signal.throwIfAborted();
  requireCurrentBuild(response, root);
  // Nobody asked for a refetch, or for a page that goes on by itself: a failure
  // there is told and takes nobody's page. Only a redirect of the latter is the
  // server's word that it goes on elsewhere, as when what a page polls for is done.
  const isUnasked = mode === "refresh" || Boolean(asked?.byItself);
  if (mode === "refresh" && response.redirected) {
    discard(response);
    throw new Error(UNSHOWABLE);
  }
  if (isUnasked && !response.ok && !response.redirected) {
    discard(response);
    throw httpError(response.status);
  }
  // What is shown may have changed since this navigation started. A page that
  // goes on by itself, such as a list growing at its end, is left by nobody.
  visit.another = mode !== "refresh" && !asked?.byItself && pageOf(url) !== shown.page;
  // applyResponse checks the signal again after reading the body.
  const answer = { ...asked, navigation: visit.another };
  const result = await applyResponse(response, root, { settle, signal, answer });
  if (result === true) {
    land(visit);
    return true;
  }
  if (result === "navigating") {
    pagesLeft += 1;
    return null;
  }
  if (isUnasked) {
    throw new Error(UNSHOWABLE);
  }
  loadNatively(url, mode);
  return null;
}

/**
 * @param {Element} root
 * @param {string} href
 * @param {Wish} wish
 * @param {AbortSignal} signal
 * @returns {Promise<Landing>}
 */
async function visitPage(root, href, wish, signal) {
  followWindow();
  /** @type {Visit | null} */
  let visit = null;
  try {
    visit = { root, url: navigationUrl(href), wish, signal, another: false };
    return await showPage(visit);
  } catch (rejection) {
    // Prefer the caller's own abort reason; WebKit rejects with AbortError.
    const error = signal.aborted ? signal.reason : rejection;
    if (nameOf(error) === "AbortError") {
      if (wish.asked?.revealed && isLeaving(root)) {
        goOnAfterAll(wish.asked.revealed, root);
      }
      return null;
    }
    if (!(error instanceof ReportedError)) {
      reportError(root, error, "HEMX_REQUEST_FAILED", wish.asked?.source ?? null);
    }
    // The mistake in a page is told, but it must not make the page unreachable.
    // One already shown stays instead: loading it again would lose its state.
    if (error instanceof UnmatchedPage && visit?.another) {
      loadNatively(visit.url, wish.mode);
      return null;
    }
    return false;
  }
}

/**
 * @param {string} href
 * @param {Element} root
 * @param {Wish} wish
 */
export function navigateUrl(href, root, wish) {
  supersedeNavigation(root);
  const controller = new AbortController();
  const { signal } = controller;
  // Not AbortSignal.any: Safari has it only since 17.4.
  const caller = wish.signal;
  const follow = () => controller.abort(caller?.reason);
  caller?.addEventListener("abort", follow, { once: true, signal });
  if (caller?.aborted) {
    follow();
  }
  activeRequests.add(controller);
  const { mode, asked } = wish;
  /** @type {Navigation} */
  const navigation = { controller, mode, asked, done: Promise.resolve(null) };
  navigations.set(root, navigation);
  navigation.done = visitPage(root, href, wish, signal).finally(() => {
    activeRequests.delete(controller);
    if (navigations.get(root) === navigation) {
      navigations.delete(root);
    }
  });
  return navigation.done;
}

/**
 * @param {HTMLAnchorElement} anchor
 * @param {"push" | "replace"} mode
 */
export async function navigate(anchor, mode) {
  const root = rootOf(anchor);
  if (!root) {
    return;
  }
  const settle = beginPending(anchor, root);
  try {
    await navigateUrl(anchor.href, root, { mode, settle, asked: { source: anchor } });
  } finally {
    settle();
  }
}
