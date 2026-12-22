// Roots that come, change and go: binding them, and ending what they started.
import { BUILD, ISLAND, ROOT } from "./attributes.js";
import { bindEvents } from "./bindings.js";
import { dom } from "./dom.js";
import { reportError } from "./events.js";
import { forEachElement, forEachOwned, rootOf } from "./resources.js";
import { activeRoot, isBuilt, isLive, roots } from "./roots.js";
import { cancelScheduled, cancelScheduledOutside } from "./scheduling.js";
import { bindStream, closeStream, hasStream } from "./streams.js";
import {
  bindPolling,
  bindRevealed,
  forgetRevealed,
  hasObservers,
  stopObserving,
  stopPolling,
  stopRevealed,
  stopTriggersOf,
  stopTriggersOutside,
} from "./triggers.js";

/**
 * Roots already reported for lacking a build.
 *
 * @type {WeakSet<Element>}
 */
const unbuilt = new WeakSet();

/** @param {Element} root */
function bindRoot(root) {
  if (!activeRoot(root)) {
    return;
  }
  if (!isBuilt(root)) {
    if (!unbuilt.has(root)) {
      unbuilt.add(root);
      reportError(
        root,
        new Error("hemx root has no data-hemx-build; render it from a built template"),
      );
    }
    return;
  }
  for (const bind of [bindEvents, bindStream, bindPolling, bindRevealed]) {
    bindOne(root, bind);
  }
}

/**
 * A mistake in one attribute does not keep the others from working.
 *
 * @param {Element} root
 * @param {(root: Element) => void} bind
 */
function bindOne(root, bind) {
  try {
    bind(root);
  } catch (error) {
    reportError(root, error);
  }
}

export function bindRoots() {
  for (const root of roots()) {
    bindRoot(root);
  }
}

/**
 * A connected move keeps its owner and listeners. Detached roots may later
 * reattach; the same guarded listener set remains valid without rebinding.
 *
 * @param {Element} root
 */
function releaseRoot(root) {
  closeStream(root);
  stopTriggersOf(root);
}

/** @param {Node} node */
function releaseLeft(node) {
  forEachElement(node, (el) => {
    const live = isLive(el);
    const owner = live ? rootOf(el) : null;
    if (live) {
      cancelScheduledOutside(el, owner);
    } else {
      cancelScheduled(el);
    }
    stopTriggersOutside(el, owner);
    const wasRoot = dom.has(el, ROOT) || hasStream(el) || hasObservers(el);
    if (wasRoot && !(live && dom.has(el, ROOT))) {
      releaseRoot(el);
    }
  });
}

/** @param {boolean} again */
export function rebindRevealed(again) {
  for (const root of roots().filter(isBuilt)) {
    stopObserving(root);
    forEachOwned(root, (el) => {
      stopRevealed(el);
      if (again) {
        forgetRevealed(el);
      }
    });
    bindOne(root, bindRevealed);
  }
}

/**
 * What a changed attribute ends, before its root is bound again.
 *
 * @type {Record<string, (el: Element) => void>}
 */
const ENDS = {
  [BUILD]: (el) => {
    // A root that loses its build stops: streams, timers and observers end,
    // and its listeners ignore events until a build returns.
    if (dom.has(el, ROOT) && !isBuilt(el)) {
      releaseRoot(el);
    }
  },
  "data-hemx-every": stopPolling,
  "data-hemx-revealed": (el) => {
    stopRevealed(el);
    if (!dom.has(el, "data-hemx-revealed")) {
      forgetRevealed(el);
    }
  },
  "data-hemx-revealed-ahead": stopRevealed,
  "data-hemx-debounce": cancelScheduled,
  "data-hemx-throttle": cancelScheduled,
};

/**
 * The roots a changed or added node belongs to or brings.
 *
 * @param {Node} node
 * @returns {Element[]}
 */
function rootsAt(node) {
  /** @type {Element[]} */
  const found = [];
  forEachElement(node, (el) => {
    if (dom.has(el, ROOT)) {
      found.push(el);
    }
  });
  const owner = rootOf(node);
  return owner ? [...found, owner] : found;
}

/** @param {MutationRecord[]} records */
function onMutations(records) {
  /** @type {Set<Element>} */
  const changed = new Set();
  /** @param {Node} node */
  const settle = (node) => {
    releaseLeft(node);
    for (const root of rootsAt(node)) {
      changed.add(root);
    }
  };
  for (const { attributeName, target, addedNodes, removedNodes } of records) {
    if (attributeName !== null && dom.element(target)) {
      ENDS[attributeName]?.(target);
      settle(target);
    }
    for (const node of Array.from(removedNodes).filter(dom.element)) {
      releaseLeft(node);
    }
    for (const node of Array.from(addedNodes).filter(dom.element)) {
      settle(node);
    }
  }
  for (const root of changed) {
    bindRoot(root);
  }
}

export function observeRoots() {
  new MutationObserver(onMutations).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [ROOT, ISLAND, "data-hemx-sse", ...Object.keys(ENDS)],
  });
}
