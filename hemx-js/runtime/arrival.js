// How a page arrives in place of another: where the window stands, what has the focus.
import { dom } from "./dom.js";
import { formOwner } from "./form-data.js";
import { scrollWindow } from "./history.js";
import { select } from "./resources.js";

/**
 * Whether a navigation only carries on what its own form is being used for:
 * a search that follows what is typed, a filter being set. The form stays, and
 * something in it was just entered or chosen, or it holds the focus (Safari gives
 * a pressed checkbox or button none), so this is no arrival: the window and the focus stay
 * with the person at work in it.
 *
 * @param {import("./answering.js").Answer | undefined} asked
 */
function continuesOwnForm(asked) {
  const form = asked?.request?.el;
  const isAtWork = asked?.atWork || (form && formOwner(document.activeElement) === form);
  return Boolean(form && dom.isConnected(form) && isAtWork);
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
 * @param {import("./navigation.js").Visit} visit
 * @param {string} page
 */
export function arrive({ root, url, wish, another }, page) {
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
