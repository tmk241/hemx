// When a trigger sends: at once, after a pause, or at most so often.
import { dom } from "./dom.js";
import { duration } from "./durations.js";
import { reportError } from "./events.js";
import { send } from "./requests.js";
import { rootOf } from "./resources.js";
import { isLive } from "./roots.js";

/**
 * What a trigger is sending for: the event, the element it came from (the
 * trigger itself unless a submitter did), and a submission serialized already.
 *
 * @typedef {{ eventName: string, source?: Element | undefined,
 *   capture?: import("./form-data.js").Capture }} Cause
 */

/**
 * Elements with a scheduled send, or none allowed yet.
 *
 * @type {Map<Element, { id: number, owner: Element }>}
 */
const timers = new Map();

/** @param {Element} el */
export function cancelScheduled(el) {
  clearTimeout(timers.get(el)?.id);
  timers.delete(el);
}

/** @param {(el: Element) => boolean} ends */
export function cancelScheduledWhere(ends) {
  for (const el of Array.from(timers.keys()).filter(ends)) {
    cancelScheduled(el);
  }
}

/**
 * An element moved to another root does not send for the one it left.
 *
 * @param {Element} el
 * @param {Element | null} owner
 */
export function cancelScheduledOutside(el, owner) {
  const timer = timers.get(el);
  if (timer && timer.owner !== owner) {
    cancelScheduled(el);
  }
}

/**
 * @param {Element} el
 * @param {Element} owner
 * @param {Cause} cause
 */
function start(el, owner, cause) {
  const debounce = duration(dom.attr(el, "data-hemx-debounce"));
  const throttle = duration(dom.attr(el, "data-hemx-throttle"));
  cancelScheduledOutside(el, owner);
  if (debounce) {
    cancelScheduled(el);
    const later = () => {
      timers.delete(el);
      if (rootOf(el) === owner) {
        send(el, cause);
      }
    };
    timers.set(el, { id: window.setTimeout(later, debounce), owner });
    return;
  }
  if (throttle) {
    if (timers.has(el)) {
      return;
    }
    timers.set(el, { id: window.setTimeout(() => timers.delete(el), throttle), owner });
  }
  send(el, cause);
}

/**
 * @param {Element} el
 * @param {Cause} cause
 */
export function schedule(el, cause) {
  const owner = rootOf(el);
  if (!(owner && isLive(el))) {
    return;
  }
  try {
    start(el, owner, cause);
  } catch (error) {
    reportError(owner, error);
  }
}
