// What a form or trigger submits, and what its attributes say about it.
import { ACTION, ISLAND, ROOT } from "./attributes.js";
import { dom } from "./dom.js";
import { elements, rootOf } from "./resources.js";
import { closestInRoot } from "./roots.js";
import { isSubmitter, nativeSubmission } from "./submissions.js";

/** @typedef {import("./answering.js").ControlState} ControlState */
/** @typedef {import("./submissions.js").Submission} Submission */

/**
 * One submission, serialized once.
 *
 * @typedef {{ form: HTMLFormElement, data: FormData, sent: Map<Element, ControlState>,
 *   submission: Submission }} Capture
 */

const PARAM = "data-hemx-param-";
const HANDLE = /^\d+$/u;
const LINE_BREAK = /\r\n|\r|\n/gu;
const SPACES = /\s+/u;

/**
 * The key of the row being dragged, by root.
 *
 * @type {WeakMap<Element, string>}
 */
export const dragKeys = new WeakMap();

/**
 * @param {Element | null} el
 * @returns {HTMLFormElement | null}
 */
export function formOwner(el) {
  if (!el || el instanceof HTMLFormElement) {
    return el;
  }
  const owner = rootOf(el);
  if (!owner) {
    return null;
  }
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLButtonElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
  ) {
    return el.form && rootOf(el.form) === owner ? el.form : null;
  }
  const form = closestInRoot(el, owner, (node) => node instanceof HTMLFormElement);
  return form instanceof HTMLFormElement ? form : null;
}

/** @param {Element | null} el */
export function handleId(el) {
  const raw = dom.attr(el, ACTION);
  return raw !== null && HANDLE.test(raw) ? raw : null;
}

/** @param {HTMLFormElement | null} form */
export function formHandleId(form) {
  if (!form || dom.has(form, ACTION)) {
    return handleId(form);
  }
  const [holder = null] = elements(form, (el) => el !== form && dom.has(el, ACTION));
  return handleId(holder);
}

/**
 * @param {HTMLFormElement | null} form
 * @param {Element} source
 */
export function ownsSubmitter(form, source) {
  if (!(form && isSubmitter(source)) || source.form !== form) {
    return false;
  }
  const owner = rootOf(source);
  return (
    owner === rootOf(form) ||
    !(owner || closestInRoot(source, document, (node) => dom.has(node, ISLAND)))
  );
}

/**
 * @param {Element} control
 * @returns {ControlState | null}
 */
function controlState(control) {
  if (control instanceof HTMLSelectElement) {
    const selected = Array.from(control.options).filter((option) => option.selected);
    return { selected: selected.map((option) => ({ option, value: option.value })) };
  }
  if (control instanceof HTMLInputElement && control.type !== "file") {
    return { value: control.value, checked: control.checked };
  }
  return control instanceof HTMLTextAreaElement ? { value: control.value } : null;
}

/**
 * What a form's controls hold at the moment their submission is serialized.
 * An answer that renders exactly this state brings nothing new for a control.
 *
 * @param {HTMLFormElement} form
 */
export function controlStates(form) {
  /** @type {Map<Element, ControlState>} */
  const states = new Map();
  for (const control of Array.from(dom.formControls(form))) {
    const state = controlState(control);
    if (state) {
      states.set(control, state);
    }
  }
  return states;
}

/**
 * @param {HTMLFormElement} form
 * @param {Element} source
 * @returns {Capture}
 */
export function captureForm(form, source) {
  // Before serializing: a `formdata` listener may change the controls.
  const sent = controlStates(form);
  const data = isSubmitter(source) ? new FormData(form, source) : new FormData(form);
  return { form, data, sent, submission: nativeSubmission(form, source) };
}

/**
 * Request fields are explicit: form controls plus data-hemx-param-*, the handle
 * and the reserved __drag key for drops. Ordinary data-* stays DOM metadata.
 *
 * @param {FormData} data
 * @param {{ el: Element, eventName: string, source: Element, form: HTMLFormElement | null }} from
 */
export function addRequestFields(data, { el, eventName, source, form }) {
  const bySubmitter = eventName === "submit" && ownsSubmitter(form, source) && handleId(source);
  const handled = bySubmitter ? source : el;
  const id = handleId(handled) ?? formHandleId(form);
  if (id) {
    data.set("__h", id);
  }
  const root = rootOf(el);
  const dragKey = eventName === "drop" && root ? dragKeys.get(root) : null;
  if (dragKey) {
    data.set("__drag", dragKey);
  }
  for (const { name, value } of dom.attributes(handled)) {
    if (name.startsWith(PARAM) && name.length > PARAM.length) {
      data.set(name.slice(PARAM.length).replaceAll("-", "_"), value);
    }
  }
}

/** @param {FormData} data */
export function urlEncoded(data) {
  const encoded = new URLSearchParams();
  for (const [name, value] of data.entries()) {
    const text = value instanceof File ? value.name : value;
    encoded.append(name.replace(LINE_BREAK, "\r\n"), text.replace(LINE_BREAK, "\r\n"));
  }
  return encoded;
}

/**
 * A link or GET form navigates partially when it, or an element around it in its
 * root, carries data-hemx-boost. POST forms are enhanced only as generated actions.
 *
 * @param {Element} el
 */
export const boosted = (el) =>
  closestInRoot(el, rootOf(el), (node) => dom.has(node, "data-hemx-boost")) !== null;

/**
 * data-hemx-history on the submitter, or on the link or form or an element
 * around it, chooses `replace`; anything else pushes. It never enables
 * enhancement by itself.
 *
 * @param {Element} el
 * @param {Element} [source]
 */
export function historyFor(el, source = el) {
  const holder = dom.has(source, "data-hemx-history")
    ? source
    : closestInRoot(el, rootOf(el), (node) => dom.has(node, "data-hemx-history"));
  return dom.attr(holder, "data-hemx-history")?.trim() === "replace" ? "replace" : "push";
}

/**
 * Whether `el` sends on this event: `data-hemx-on` names them, else a form
 * submits and anything else is clicked.
 *
 * @param {Element} el
 * @param {string} name
 */
export function handlesEvent(el, name) {
  const declared = dom.attr(el, "data-hemx-on");
  if (declared) {
    return declared.trim().split(SPACES).includes(name);
  }
  return name === (el instanceof HTMLFormElement ? "submit" : "click");
}

/**
 * @param {Element} el
 * @param {string} eventName
 */
export function requestPolicy(el, eventName) {
  const declared = dom.attr(el, "data-hemx-policy");
  if (declared && ["latest", "queue", "drop", "parallel"].includes(declared)) {
    return declared;
  }
  if (dom.has(el, "data-hemx-debounce") || eventName === "input") {
    return "latest";
  }
  return el instanceof HTMLFormElement ? "drop" : "parallel";
}

/** @param {Element} el */
export function isConfirmed(el) {
  const question = dom.attr(el, "data-hemx-confirm");
  // biome-ignore lint/suspicious/noAlert: data-hemx-confirm is the browser's own question.
  return !question || window.confirm(question);
}

// HTML's interactive content: what a press activates by itself.
const INTERACTIVE = [
  "a[href], area[href], audio[controls], button, details, embed, iframe, img[usemap]",
  "input:not([type=hidden]), label, object, select, summary, textarea, video[controls]",
  "[contenteditable]:not([contenteditable=false])",
].join();

/**
 * @param {EventTarget} target
 * @returns {target is Element}
 */
const isElement = (target) => target instanceof Node && dom.element(target);

/**
 * Where a click counts. An island's inside is the island's, and so is a press
 * that activates something there. Any other press the browser gives to the link
 * or button around the island, so it counts where the island stands. Returns
 * null for a press the island keeps. Other events never leave an island: nothing
 * around it would act on them natively.
 *
 * @param {Event} event
 * @param {Element} root
 */
export function pressPlace(event, root) {
  let place = event.target instanceof Node ? event.target : null;
  let left = false;
  /** @type {Element[]} */
  let passed = [];
  // The path goes on to the document and the window; `root`, whose listener
  // this is, comes before them.
  for (const node of event.composedPath().filter(isElement)) {
    // The element around the island just left, also across a shadow tree.
    place = left ? node : place;
    left = false;
    if (node === root || dom.has(node, ROOT)) {
      break;
    }
    passed.push(node);
    if (dom.has(node, ISLAND)) {
      if (passed.some((el) => dom.matches(el, INTERACTIVE))) {
        return null;
      }
      left = true;
      passed = [];
    }
  }
  return left ? null : place;
}
