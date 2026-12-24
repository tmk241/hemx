// History entries name the root they belong to, never its HTML, so going back
// refetches into that root. Each marked entry also keeps where its window stood.
import { ROOT } from "./attributes.js";
import { dom } from "./dom.js";
import { attrEquals } from "./resources.js";
import { closestRootAncestor, isBuilt, roots } from "./roots.js";
import { randomToken } from "./tokens.js";

/** @typedef {{ id?: string, name?: string | null }} Locator */
/** @typedef {{ root?: Locator | null, entry: string }} Mark */

/**
 * The page a URL names: path and query; the fragment is not another page.
 *
 * @param {URL | Location} url
 */
export const pageOf = (url) => url.pathname + url.search;

/** @param {Element} root */
const isOutermost = (root) => closestRootAncestor(root) === null;

/**
 * @param {Element} root
 * @returns {Locator | null}
 */
function rootLocator(root) {
  const id = dom.attr(root, "id");
  if (id) {
    return { id };
  }
  const name = dom.attr(root, ROOT);
  const named = roots().filter((node) => dom.attr(node, ROOT) === name && isOutermost(node));
  return named.length === 1 && named[0] === root ? { name } : null;
}

/** @param {Locator | null | undefined} locator */
export function rootFromLocator(locator) {
  if (!locator || typeof locator !== "object") {
    return null;
  }
  const { id, name } = locator;
  const found = roots()
    .filter(isBuilt)
    .filter((node) => {
      if (typeof id === "string") {
        return attrEquals(node, "id", id);
      }
      return typeof name === "string" && attrEquals(node, ROOT, name) && isOutermost(node);
    });
  return found.length === 1 ? (found[0] ?? null) : null;
}

/**
 * @param {unknown} state
 * @returns {Mark | null}
 */
export function markOf(state) {
  const mark = state && typeof state === "object" && "hemx" in state ? state.hemx : null;
  return mark && typeof mark === "object" && "entry" in mark && typeof mark.entry === "string"
    ? { ...mark, entry: mark.entry }
    : null;
}

/**
 * The history state that marks an entry as the runtime's: one `hemx` key
 * beside any plain-object state of the application, naming the root that
 * shows the entry and the entry itself. The key is the runtime's; copied
 * into an entry the application pushes, it would name two entries as one.
 * `null` when the state is something else that cannot carry the mark
 * without changing it.
 *
 * @param {unknown} state
 * @param {Element} root
 */
export function markedState(state, root) {
  const given = state ?? {};
  if (typeof given !== "object" || Object.getPrototypeOf(given) !== Object.prototype) {
    return null;
  }
  const entry = markOf(state)?.entry ?? randomToken();
  return { ...given, hemx: { root: rootLocator(root), entry } };
}

/** @typedef {[left: number, top: number]} Place */

/**
 * Where the window stood when each history entry of this document was left,
 * by the entry's mark. A page reached again through history returns there
 * once its content is applied: the browser restores its own record while
 * the page being left is still shown, cut short by that page's height.
 * Memory is enough, since an entry of another document is loaded whole and
 * restored by the browser.
 *
 * @type {Map<string, Place>}
 */
const places = new Map();

/**
 * Where the window stands, as the last scroll event saw it. A response that
 * has just changed the page's height, or a browser that has just moved the
 * window for a traversal, shows only in a later scroll event, so this is
 * still the place of the page being left. Followed from the first
 * navigation on.
 *
 * @type {Place | null}
 */
let windowPlace = null;

/**
 * The marked entry whose page the window shows. None while another entry is
 * on its way, and none once the window is seen to move under another
 * entry: one the browser made for a place on the page, or the application
 * for itself, whose places are not this entry's.
 *
 * @type {string | null}
 */
let standing = null;

const currentEntry = () => markOf(history.state)?.entry ?? null;

function seeWindow() {
  if (standing !== null && currentEntry() !== standing) {
    standing = null;
  }
  windowPlace = [window.scrollX, window.scrollY];
}

export function followWindow() {
  if (windowPlace === null) {
    seeWindow();
    window.addEventListener("scroll", seeWindow, { passive: true });
  }
}

/**
 * Move the window at once, whatever `scroll-behavior` the page styles.
 *
 * @param {Place} place
 */
export function scrollWindow([left, top]) {
  window.scrollTo({ left, top, behavior: "instant" });
  windowPlace = [window.scrollX, window.scrollY];
}

/**
 * The current entry's page is shown now. Returns where its window was left,
 * for this one arrival: a later refetch of the page shown leaves the window be.
 */
export function standOnEntry() {
  standing = currentEntry();
  const place = standing === null ? undefined : places.get(standing);
  places.delete(standing ?? "");
  return place;
}

export function leaveEntry() {
  if (standing !== null && windowPlace) {
    places.set(standing, windowPlace);
  }
  standing = null;
}

/**
 * The entry is made for the page; its fragment follows natively afterwards.
 *
 * @param {string} page
 * @param {Element} root
 * @param {import("./navigation.js").Mode} mode
 */
export function makeEntry(page, root, mode) {
  if (mode === "push") {
    // The entry being left must be able to return to this root as well, and
    // to where its window stands now.
    history.replaceState(markedState(history.state, root), "");
    standOnEntry();
    leaveEntry();
    history.pushState(markedState(null, root), "", page);
  } else if (mode === "replace") {
    const state = markedState(history.state, root) ?? markedState(null, root);
    history.replaceState(state, "", page);
  }
}
