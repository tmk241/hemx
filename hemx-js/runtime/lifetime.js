/**
 * Everything on its way to the server.
 *
 * @type {Set<AbortController>}
 */
export const activeRequests = new Set();

/** Hiding the page ends this page lifetime: its requests stop, and work queued
 * behind them never starts, even if the page is restored from the BFCache. */
export let pageLifetime = 0;

/** @param {string} why */
export const aborted = (why) => new DOMException(why, "AbortError");

window.addEventListener("pagehide", () => {
  pageLifetime += 1;
  for (const controller of activeRequests) {
    controller.abort(aborted("hemx request cancelled because page is hidden"));
  }
});
