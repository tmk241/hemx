// Pending feedback is a temporary transport overlay. Several requests may lay
// it over one element, and a server update meanwhile changes the state the last
// of them restores, not just the visible overlay.
import { dom } from "./dom.js";
import { elements } from "./resources.js";

/** @typedef {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement} InputControl */

/**
 * @param {unknown} el
 * @returns {el is InputControl}
 */
export const isInputControl = (el) =>
  el instanceof HTMLInputElement ||
  el instanceof HTMLTextAreaElement ||
  el instanceof HTMLSelectElement;

/**
 * @param {unknown} el
 * @returns {el is InputControl | HTMLButtonElement}
 */
const isDisableControl = (el) => isInputControl(el) || el instanceof HTMLButtonElement;

/**
 * @template S
 * @param {{ read: (el: Element) => S, show: (el: Element) => void,
 *   restore: (el: Element, saved: S) => void }} state
 */
function overlay({ read, show, restore }) {
  /** @type {WeakMap<Element, { count: number, saved: S }>} */
  const shown = new WeakMap();
  return {
    /** @param {Element} el */
    lay(el) {
      const state = shown.get(el);
      if (state) {
        state.count += 1;
      } else {
        shown.set(el, { count: 1, saved: read(el) });
      }
      show(el);
    },
    /** @param {Element} el */
    lift(el) {
      const state = shown.get(el);
      if (!state) {
        return;
      }
      state.count -= 1;
      if (state.count === 0) {
        shown.delete(el);
        restore(el, state.saved);
      }
    },
    /**
     * `el` was just given the attributes of `source`.
     *
     * @param {Element} el
     * @param {Element} source
     */
    update(el, source) {
      const state = shown.get(el);
      if (state) {
        state.saved = read(source);
        show(el);
      }
    },
  };
}

/** @param {string} name */
const restoreAttribute =
  (name) =>
  /**
   * @param {Element} el
   * @param {string | null} saved
   */
  (el, saved) => {
    if (saved === null) {
      dom.removeAttribute(el, name);
    } else {
      dom.setAttribute(el, name, saved);
    }
  };

const busy = overlay({
  read: (el) => dom.attr(el, "aria-busy"),
  show: (el) => dom.setAttribute(el, "aria-busy", "true"),
  restore: restoreAttribute("aria-busy"),
});
const indicator = overlay({
  read: (el) => dom.attr(el, "hidden"),
  show: (el) => dom.removeAttribute(el, "hidden"),
  restore: restoreAttribute("hidden"),
});
const disabled = overlay({
  read: (el) => isDisableControl(el) && el.disabled,
  show: (el) => setDisabled(el, true),
  restore: (el, saved) => setDisabled(el, saved),
});

/**
 * @param {Element} el
 * @param {boolean} value
 */
function setDisabled(el, value) {
  if (isDisableControl(el)) {
    el.disabled = value;
  }
}

/** @param {string} name */
const classOverlay = (name) =>
  overlay({
    read: (el) => dom.classList(el).contains(name),
    show: (el) => dom.classList(el).add(name),
    restore: (el, saved) => dom.classList(el).toggle(name, saved),
  });
/** @type {Map<string, ReturnType<typeof classOverlay>>} */
const pendingClasses = new Map();

/** @param {string} name */
function pendingClass(name) {
  const known = pendingClasses.get(name) ?? classOverlay(name);
  pendingClasses.set(name, known);
  return known;
}

/**
 * Show that `el` waits for an answer. Returns what ends it.
 *
 * @param {Element} el
 * @param {Element | null} root
 */
export function beginPending(el, root) {
  const name = dom.attr(el, "data-hemx-pending-class");
  const indicators = elements(root, (node) => dom.has(node, "data-hemx-indicator"));
  const controls = dom.has(el, "data-hemx-disable-while-pending")
    ? elements(el, isDisableControl)
    : [];
  /** @typedef {{ lay: (el: Element) => void, lift: (el: Element) => void }} Overlay */
  /** @type {[Overlay, Element][]} */
  const laid = [];
  // First, since a class the browser refuses must leave nothing behind.
  if (name) {
    laid.push([pendingClass(name), el]);
  }
  laid.push([busy, el]);
  for (const node of indicators) {
    laid.push([indicator, node]);
  }
  for (const node of controls) {
    laid.push([disabled, node]);
  }
  for (const [kind, node] of laid) {
    kind.lay(node);
  }
  return () => {
    for (const [kind, node] of laid.splice(0)) {
      kind.lift(node);
    }
  };
}

/**
 * @param {Element} el
 * @param {Element} source
 */
export function updatePendingAttributes(el, source) {
  for (const kind of [busy, indicator, disabled, ...pendingClasses.values()]) {
    kind.update(el, source);
  }
}
