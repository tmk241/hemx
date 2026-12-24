// A client that missed an update heals by fetching its page again. If the next
// delta still finds another order before any delta applied, refetching will not
// help: report it instead of looping. Missing capabilities (moveBefore) are not
// drift and never refetch.
import { answering } from "./answering.js";
import { DEFAULT_REQUEST_TIMEOUT_MS } from "./durations.js";
import { HemxError, messageOf } from "./errors.js";
import { emit, reportError } from "./events.js";
import { pageLifetime } from "./lifetime.js";
import { isNavigating, navigateUrl, pageOnItsWay, supersedeNavigation } from "./navigation.js";
import { activeRoot } from "./roots.js";

/** @typedef {import("./navigation.js").Landing} Landing */

/**
 * The recovery of a root since a delta last applied to it.
 *
 * @type {WeakMap<Element, { healing: Promise<Landing>, missed: boolean, last: boolean,
 *   fold: Element | null }>}
 */
const recoveries = new WeakMap();

/** @param {Element} root */
export const forgetRecovery = (root) => recoveries.delete(root);

/**
 * The next page that arrives in the root: the one already on its way, which a
 * refetch must not cancel, else a refetch. An attempt that was superseded, or
 * a navigation that failed, brought nothing, so the next one decides. False when
 * the refetch failed or all took too long, null when the page was left meanwhile.
 *
 * @param {Element} root
 * @param {Element | null} fold what the answer it stands in for was to settle
 * @returns {Promise<Landing>}
 */
async function nextPage(root, fold) {
  const lifetime = pageLifetime;
  const signal = AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS);
  /** @type {Promise<false>} */
  const tooLate = new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });
  while (lifetime === pageLifetime && activeRoot(root)) {
    const asked = isNavigating(root);
    const wish = { mode: /** @type {const} */ ("refresh"), signal, fold };
    const arriving = pageOnItsWay(root)?.done ?? navigateUrl(location.href, root, wish);
    const landed = await Promise.race([arriving, tooLate]);
    if (landed) {
      return true;
    }
    if (signal.aborted || (landed === false && !asked)) {
      return false;
    }
  }
  return null;
}

/**
 * Resolves once a page brought the rows; null when that will not help and was
 * reported.
 *
 * @param {Element} root
 * @param {unknown} error
 */
export function recoverDrift(root, error) {
  const known = recoveries.get(root);
  if (known?.last) {
    const message = `${messageOf(error)}; reload to continue`;
    reportError(root, new HemxError("HEMX_ROWS_DRIFT", message));
    return null;
  }
  // The page that comes stands in for the answer to a press, also for its fold.
  const fold = answering?.fold ?? null;
  // The page on its way may have been rendered before this delta's change.
  if (known) {
    known.missed = true;
    known.fold = fold ?? known.fold;
    return known.healing;
  }
  // A navigation answered by this very batch has no page on its way.
  if (answering?.navigation !== undefined) {
    supersedeNavigation(root);
  }
  const recovery = { healing: nextPage(root, fold), missed: false, last: false, fold };
  recovery.healing = recovery.healing.then((landed) => {
    recovery.last = true;
    const last = recovery.fold;
    recovery.fold = null;
    return landed && recovery.missed ? nextPage(root, last) : landed;
  });
  recoveries.set(root, recovery);
  emit(root, "hemx:resync", null);
  return recovery.healing;
}
