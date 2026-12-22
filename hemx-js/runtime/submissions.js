// Native submission owns validation, successful controls and submit cancellation.
// Hemx decides after every other submit listener has run and then takes the
// submission over by canceling that submit event. It never starts, cancels or
// intercepts a navigation, so browsers and automation see an ordinary submit.
import { dom } from "./dom.js";
import {
  boosted,
  captureForm,
  formHandleId,
  handleId,
  handlesEvent,
  ownsSubmitter,
} from "./form-data.js";
import { rootOf } from "./resources.js";
import { isBuilt } from "./roots.js";
import { schedule } from "./scheduling.js";

const URL_ENCODED = "application/x-www-form-urlencoded";
export const MULTIPART = "multipart/form-data";

/** @typedef {{ action: string, method: string, enctype: string, target: string }} Submission */

/**
 * @param {unknown} node
 * @returns {node is HTMLButtonElement | HTMLInputElement}
 */
export const isSubmitter = (node) =>
  (node instanceof HTMLButtonElement && node.type === "submit") ||
  (node instanceof HTMLInputElement && (node.type === "submit" || node.type === "image"));

/**
 * Without an own target the document's first <base target> applies.
 */
export const baseTarget = () =>
  document.querySelector("base[target]")?.getAttribute("target") ?? "";

/**
 * A form's own property, which a control of that name hides on the form itself.
 *
 * @param {HTMLFormElement} form
 * @param {"action" | "method" | "enctype" | "target"} name
 * @returns {string}
 */
const formProperty = (form, name) =>
  Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, name)?.get?.call(form);

/**
 * @param {HTMLFormElement | null} form
 * @param {Element} source
 * @returns {Submission}
 */
export function nativeSubmission(form, source) {
  if (!form) {
    return { action: location.href, method: "POST", enctype: URL_ENCODED, target: "" };
  }
  const submitter = isSubmitter(source) ? source : null;
  /**
   * @param {"action" | "method" | "enctype" | "target"} name
   * @param {"formAction" | "formMethod" | "formEnctype" | "formTarget"} property
   */
  const value = (name, property) =>
    submitter && dom.has(submitter, `form${name}`) ? submitter[property] : formProperty(form, name);
  return {
    action: value("action", "formAction"),
    method: value("method", "formMethod").toUpperCase(),
    enctype: value("enctype", "formEnctype"),
    target: value("target", "formTarget") || baseTarget(),
  };
}

/**
 * `new FormData(form, submitter)` is the one serialization of a taken-over
 * submission; without submitter support it would drop the clicked button.
 */
function serializesSubmitter() {
  const form = document.createElement("form");
  const button = document.createElement("button");
  button.name = "hemx";
  button.value = "submitter";
  form.append(button);
  try {
    return new FormData(form, button).get("hemx") === "submitter";
  } catch {
    return false;
  }
}

export function bindSubmissions() {
  if (!serializesSubmitter()) {
    return;
  }
  dom.on(
    document,
    "submit",
    (/** @type {Event} */ event) => {
      const form = event.target;
      const owner = form instanceof HTMLFormElement && event.isTrusted ? rootOf(form) : null;
      if (!(owner && form instanceof HTMLFormElement && event instanceof SubmitEvent)) {
        return;
      }
      // A window listener added while the event is still capturing runs after
      // every listener already on its path. (A listener that a submit handler
      // adds to the window during this dispatch runs after it.) Each submission
      // owns its listener: a nested submit (requestSubmit inside a submit
      // listener) reaches this one first but leaves it in place, because the
      // outer event is still dispatching. One left behind by stopped
      // propagation removes itself when a later submit finds its event done.
      const last = (/** @type {Event} */ current) => {
        if (current !== event && event.eventPhase !== Event.NONE) {
          return;
        }
        window.removeEventListener("submit", last);
        if (current === event) {
          takeSubmission(event, form, owner);
        }
      };
      window.addEventListener("submit", last);
    },
    true,
  );
}

/**
 * Whether Hemx answers this submission instead of the browser.
 *
 * @param {HTMLFormElement} form
 * @param {Element} source
 * @param {Submission} submission
 */
function isEnhanced(form, source, submission) {
  return (
    isBuilt(rootOf(form)) &&
    handlesEvent(form, "submit") &&
    Boolean(
      formHandleId(form) ||
        (ownsSubmitter(form, source) && handleId(source)) ||
        (submission.method === "GET" && boosted(form)),
    )
  );
}

/** @param {Submission} submission */
function isFetchable({ action, method, enctype, target }) {
  const url = new URL(action, location.href);
  return (
    ["GET", "POST"].includes(method) &&
    ["", "_self"].includes(target) &&
    [URL_ENCODED, MULTIPART].includes(enctype) &&
    url.origin === location.origin &&
    ["http:", "https:"].includes(url.protocol)
  );
}

/**
 * @param {SubmitEvent} event
 * @param {HTMLFormElement} form
 * @param {Element} owner
 */
function takeSubmission(event, form, owner) {
  // A listener that canceled the event vetoes; one that stopped propagation
  // (also on the window itself, before this listener) keeps it native.
  const kept = event.defaultPrevented || event.cancelBubble;
  if (kept || !dom.isConnected(form) || rootOf(form) !== owner) {
    return;
  }
  const { submitter } = event;
  if (submitter && !(isSubmitter(submitter) && submitter.form === form)) {
    return;
  }
  const source = submitter ?? form;
  const submission = nativeSubmission(form, source);
  if (!(isEnhanced(form, source, submission) && isFetchable(submission))) {
    return;
  }
  // Serialize exactly once, including formdata hooks and image coordinates.
  // If that throws, the native submission proceeds untouched.
  const { data, sent } = captureForm(form, source);
  event.preventDefault();
  const action = new URL(submission.action, location.href).href;
  schedule(form, {
    eventName: "submit",
    source,
    capture: { form, data, sent, submission: { ...submission, action } },
  });
}
