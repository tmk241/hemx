// What a person does in a root: each event finds its link, form or trigger.
import { ACTION, KEY } from "./attributes.js";
import { dom } from "./dom.js";
import { boosted, dragKeys, handlesEvent, historyFor, pressPlace } from "./form-data.js";
import { pageOf } from "./history.js";
import { isGoingOn, isNavigating, navigate, supersedeNavigation } from "./navigation.js";
import { rootOf } from "./resources.js";
import { closestInRoot, isBuilt, isLive } from "./roots.js";
import { schedule } from "./scheduling.js";
import { baseTarget, isSubmitter } from "./submissions.js";

/**
 * `target` may be a text node: dragging selected text starts at one.
 *
 * @typedef {{ event: Event, root: Element, target: Node }} Happening
 */

/** @type {WeakSet<Element>} */
const boundRoots = new WeakSet();

/** @param {Element} el */
const isTrigger = (el) => dom.has(el, ACTION);

/** @param {Happening} happening */
function onDragStart({ event, root, target }) {
  const key = dom.attr(
    closestInRoot(target, root, (el) => dom.has(el, KEY)),
    KEY,
  );
  if (key !== null) {
    dragKeys.set(root, key);
    if (event instanceof DragEvent) {
      event.dataTransfer?.setData("text/plain", key);
    }
  }
}

/** @param {Happening} happening */
function onDragOver({ event, root, target }) {
  const place = closestInRoot(
    target,
    root,
    (el) => isTrigger(el) && dom.attr(el, "data-hemx-on") === "drop",
  );
  if (place) {
    event.preventDefault();
  }
}

/** @param {Happening} happening */
function onTrigger({ event, root, target }) {
  const el = closestInRoot(
    target,
    root,
    (node) => isTrigger(node) || (node instanceof HTMLFormElement && boosted(node)),
  );
  if (!(el && handlesEvent(el, event.type))) {
    return;
  }
  if (event.type === "drop") {
    event.preventDefault();
  }
  schedule(el, { eventName: event.type });
}

/**
 * Whether the browser would open this link here and now.
 *
 * @param {MouseEvent} event
 * @param {HTMLAnchorElement} anchor
 */
function opensHere(event, anchor) {
  const isPlain =
    event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
  // Test the attribute: an empty `download` value still requests a download.
  const target = dom.attr(anchor, "target") ?? baseTarget();
  return (
    isPlain &&
    anchor.origin === location.origin &&
    !dom.has(anchor, "download") &&
    ["", "_self"].includes(target)
  );
}

/**
 * @param {Event} event
 * @param {Element} root
 * @param {HTMLAnchorElement} anchor
 */
function follow(event, root, anchor) {
  // A place on the page already shown is the browser's to go to: nothing is
  // fetched, and :target, scrolling and hashchange are native.
  if (pageOf(new URL(anchor.href)) === pageOf(location) && anchor.href.includes("#")) {
    // The latest navigation wins here too: one still on its way to another
    // page must not arrive after this choice.
    if (isNavigating(root) && !isGoingOn(root)) {
      supersedeNavigation(root);
    }
    return;
  }
  event.preventDefault();
  navigate(anchor, historyFor(anchor));
}

/** @param {Happening} happening */
function onClick({ event, root, target }) {
  const link = closestInRoot(
    target,
    root,
    (el) => el instanceof HTMLAnchorElement && dom.has(el, "href") && boosted(el),
  );
  if (link instanceof HTMLAnchorElement && event instanceof MouseEvent && opensHere(event, link)) {
    follow(event, root, link);
    return;
  }
  const submitter = closestInRoot(target, root, isSubmitter);
  if (isSubmitter(submitter) && submitter.form) {
    return;
  }
  const trigger = closestInRoot(target, root, isTrigger);
  if (trigger && handlesEvent(trigger, "click")) {
    if (trigger instanceof HTMLAnchorElement && dom.has(trigger, "href")) {
      event.preventDefault();
    }
    schedule(trigger, { eventName: "click" });
    return;
  }
  onTrigger({ event, root, target });
}

/**
 * Native submission is taken over in submissions.js, not here.
 *
 * @type {[string, (happening: Happening) => void][]}
 */
const LISTENERS = [
  ["click", onClick],
  ["input", onTrigger],
  ["change", onTrigger],
  ["keydown", onTrigger],
  ["dragstart", onDragStart],
  ["dragover", onDragOver],
  ["drop", onTrigger],
];

/** @param {Element} root */
export function bindEvents(root) {
  if (boundRoots.has(root)) {
    return;
  }
  boundRoots.add(root);
  for (const [name, listener] of LISTENERS) {
    dom.on(root, name, (/** @type {Event} */ event) => {
      if (event.defaultPrevented || !isLive(root) || !isBuilt(root)) {
        return;
      }
      // A press may leave an island for the link or button around it, as it
      // does for the browser; nothing else that happens in one is ours.
      const place = name === "click" ? pressPlace(event, root) : event.target;
      if (place instanceof Node && rootOf(place) === root) {
        listener({ event, root, target: place });
      }
    });
  }
}
