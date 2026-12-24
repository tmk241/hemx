// Triggers nobody presses: polling and coming into view. Removed attributes and
// moved nodes are handled by the mutation observer; scanning only current
// declarations keeps rebinding proportional to them.
import { dom } from "./dom.js";
import { duration } from "./durations.js";
import { forEachElement, rootOf, select } from "./resources.js";
import { isLive } from "./roots.js";
import { schedule } from "./scheduling.js";

/** @type {WeakMap<Element, { id: number, owner: Element, setting: string }>} */
const polls = new WeakMap();

/** @param {Element} el */
export function stopPolling(el) {
  clearInterval(polls.get(el)?.id);
  polls.delete(el);
}

/**
 * @param {Element} el
 * @param {Element} root
 */
function startPolling(el, root) {
  const setting = dom.attr(el, "data-hemx-every") ?? "";
  const known = polls.get(el);
  if (known?.owner === root && known.setting === setting) {
    return;
  }
  stopPolling(el);
  const ms = duration(setting);
  if (ms === 0) {
    return;
  }
  const poll = () => {
    const isStill = rootOf(el) === root && dom.attr(el, "data-hemx-every") === setting;
    if (isLive(el) && isStill) {
      schedule(el, { eventName: "every" });
    } else {
      stopPolling(el);
    }
  };
  polls.set(el, { id: window.setInterval(poll, ms), owner: root, setting });
}

/** @param {Element} root */
export function bindPolling(root) {
  for (const el of select(root, "[data-hemx-every]")) {
    startPolling(el, root);
  }
}

/**
 * The root an element was revealed in: it sends once there.
 *
 * @type {WeakMap<Element, Element>}
 */
const revealed = new WeakMap();

/** @type {WeakMap<Element, { root: Element, margin: string, observer: IntersectionObserver }>} */
const watched = new WeakMap();

/**
 * Each root's observers, by root margin.
 *
 * @type {WeakMap<Element, Map<string, IntersectionObserver>>}
 */
const observersOf = new WeakMap();

/** @param {Element} el */
export function stopRevealed(el) {
  watched.get(el)?.observer.unobserve(el);
  watched.delete(el);
}

/** @param {Element} el */
export const forgetRevealed = (el) => revealed.delete(el);

/**
 * Another page sends for what it shows, as a loaded one does, whatever the
 * elements that a morph kept for it had sent before.
 *
 * @param {Element} part
 */
export function revealAgain(part) {
  select(part, "[data-hemx-revealed]").forEach(forgetRevealed);
}

/** @param {Element} el */
function revealedMargin(el) {
  const ahead = Number(dom.attr(el, "data-hemx-revealed-ahead"));
  const viewports = Number.isFinite(ahead) && ahead >= 0 ? ahead : 0;
  return `0px 0px ${viewports * window.innerHeight}px 0px`;
}

/**
 * @param {Element} root
 * @param {string} margin
 */
function observerFor(root, margin) {
  const observers = observersOf.get(root) ?? new Map();
  observersOf.set(root, observers);
  const known = observers.get(margin);
  if (known) {
    return known;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (watched.get(target)?.observer === observer) {
          seen(target, root, isIntersecting);
        }
      }
    },
    { rootMargin: margin },
  );
  observers.set(margin, observer);
  return observer;
}

/**
 * @param {Element} el
 * @param {Element} root
 * @param {boolean} isVisible
 */
function seen(el, root, isVisible) {
  if (!isLive(el) || rootOf(el) !== root || !dom.has(el, "data-hemx-revealed")) {
    stopRevealed(el);
  } else if (isVisible && revealed.get(el) !== root) {
    revealed.set(el, root);
    stopRevealed(el);
    schedule(el, { eventName: "revealed" });
  }
}

/** @param {Element} root */
export function bindRevealed(root) {
  for (const el of select(root, "[data-hemx-revealed]")) {
    if (typeof IntersectionObserver === "undefined") {
      throw new Error("hemx revealed requires IntersectionObserver");
    }
    const margin = revealedMargin(el);
    const known = watched.get(el);
    if (revealed.get(el) === root) {
      stopRevealed(el);
    } else if (known?.root !== root || known.margin !== margin) {
      stopRevealed(el);
      const observer = observerFor(root, margin);
      watched.set(el, { root, margin, observer });
      observer.observe(el);
    }
  }
}

/** @param {Element} root */
export function stopObserving(root) {
  for (const observer of observersOf.get(root)?.values() ?? []) {
    observer.disconnect();
  }
  observersOf.delete(root);
}

/** @param {Element} el */
export const hasObservers = (el) => observersOf.has(el);

/**
 * `el` stands under `owner` now, null when it left the document: what it was
 * bound to elsewhere ends.
 *
 * @param {Element} el
 * @param {Element | null} owner
 */
export function stopTriggersOutside(el, owner) {
  if (polls.get(el)?.owner !== owner) {
    stopPolling(el);
  }
  if (watched.get(el)?.root !== owner) {
    stopRevealed(el);
  }
  if (revealed.get(el) !== owner) {
    revealed.delete(el);
  }
}

/** @param {Element} root */
export function stopTriggersOf(root) {
  stopObserving(root);
  forEachElement(root, (el) => {
    if (polls.get(el)?.owner === root) {
      stopPolling(el);
    }
    if (watched.get(el)?.root === root) {
      stopRevealed(el);
    }
  });
}
