import { requestTimeout } from "./durations.js";
import { foldAround } from "./folds.js";
import { addRequestFields, captureForm, formOwner, historyFor, urlEncoded } from "./form-data.js";
import { pageLifetime } from "./lifetime.js";
import { MULTIPART, nativeSubmission } from "./submissions.js";
import { randomToken } from "./tokens.js";

/** @typedef {import("./answering.js").ActionRequest} ActionRequest */
/** @typedef {import("./answering.js").Answer} Answer */
/** @typedef {import("./scheduling.js").Cause} Cause */

/**
 * Everything one submission sends, fixed when it was made.
 *
 * @typedef {{ el: Element, owner: Element, target: Element, request: ActionRequest,
 *   lifetime: number, latest: boolean, timeoutMs: number, url: string,
 *   init: RequestInit, token: string | null, history: "push" | "replace" | null,
 *   answer: Answer }} Submitted
 */

/** @param {string} eventName */
export const goesByItself = (eventName) => eventName === "revealed" || eventName === "every";

/**
 * @param {Element} el the trigger
 * @param {string} eventName
 * @param {Element} source what a person pressed, if it was not the trigger itself
 * @returns {import("./answering.js").Answer}
 */
const askedFor = (el, eventName, source) => ({
  byItself: goesByItself(eventName),
  revealed: eventName === "revealed" ? el : null,
  atWork: eventName === "input" || eventName === "change",
  fold: eventName === "click" || eventName === "submit" ? foldAround(source) : null,
});

/**
 * @param {Element} el
 * @param {Cause} cause
 * @param {{ target: Element, owner: Element, request: ActionRequest, latest: boolean }} admitted
 * @returns {Submitted}
 */
export function prepare(
  el,
  { eventName, source = el, capture },
  { target, owner, request, latest },
) {
  // Capture policy and successful controls once, at submission, also for
  // queued work and before replacing an active request.
  const timeoutMs = requestTimeout(target);
  const form = capture ? capture.form : formOwner(el);
  const captured = capture ?? (form && captureForm(form, source));
  const data = captured?.data ?? new FormData();
  const submission = captured?.submission ?? nativeSubmission(null, source);
  addRequestFields(data, { el, eventName, source, form });
  const url = new URL(submission.action, location.href);
  const { method } = submission;
  /** @type {Record<string, string>} */
  const headers = { "X-HEMX-Partial": "1", accept: "application/hemx, text/html" };
  /** @type {RequestInit} */
  const init = { method, headers, credentials: "same-origin" };
  if (method === "GET") {
    url.search = urlEncoded(data).toString();
  } else if (submission.enctype === MULTIPART) {
    init.body = data;
  } else {
    init.body = urlEncoded(data);
    headers["Content-Type"] = "application/x-www-form-urlencoded;charset=UTF-8";
  }
  const token = method === "POST" ? randomToken() : null;
  if (token) {
    headers["X-Hemx-Token"] = token;
  }
  const history = method === "GET" && form ? historyFor(form, source) : null;
  const answer = {
    ...askedFor(el, eventName, source),
    source: target,
    sent: captured?.sent ?? null,
    request,
  };
  const { href } = url;
  return {
    el,
    owner,
    target,
    request,
    lifetime: pageLifetime,
    latest,
    timeoutMs,
    url: href,
    init,
    token,
    history,
    answer,
  };
}
