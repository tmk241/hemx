import { answering } from "./answering.js";
import { dom } from "./dom.js";
import { HemxError, hasCode } from "./errors.js";
import { select } from "./resources.js";

/** @typedef {import("./hemx.d.ts").HemxErrorCode} HemxErrorCode */

/**
 * @param {Element} root
 * @param {string} name
 * @param {unknown} detail
 */
export function emit(root, name, detail) {
  dom.dispatch(root, new CustomEvent(name, { bubbles: true, detail }));
}

/**
 * The counterpart of `hemx:error`: an answer, a stream's batch or the
 * application's own content is in place in this root. `source` is the form,
 * trigger or link that asked, null for what nobody asked for.
 *
 * @param {Element} root
 * @param {Element | null} [source]
 */
export function tellApplied(root, source = null) {
  emit(root, "hemx:applied", { source });
}

/** @param {unknown} error */
function outletText(error) {
  if (!(error instanceof HemxError)) {
    return "Request failed";
  }
  if (error.code === "HEMX_REFUSED") {
    return error.message;
  }
  if (error.code === "HEMX_STALE_BUILD") {
    return "This page is out of date. Reload to continue.";
  }
  return error.status ? `Request failed (${error.status})` : "Request failed";
}

/**
 * @param {Element} root
 * @param {string} text
 */
function setOutlets(root, text) {
  for (const outlet of select(root, "[data-hemx-error]")) {
    dom.setText(outlet, text);
    if (text) {
      dom.removeAttribute(outlet, "hidden");
    } else {
      dom.setAttribute(outlet, "hidden", "");
    }
  }
}

/** @param {Element} root */
export const clearError = (root) => setOutlets(root, "");

/**
 * The outlet's default text is final before the event: an application can
 * synchronously translate it without a later request catch overwriting it.
 * `code` is used for a failure that carries none of its own. `source` is the
 * form or trigger whose request, or whose answer, failed; null for anything no
 * element asked for (a stream, an application's batch).
 *
 * @param {Element} root
 * @param {unknown} error
 * @param {HemxErrorCode} [code]
 * @param {Element | null} [source]
 */
export function reportError(
  root,
  error,
  code = "HEMX_RUNTIME_FAILED",
  source = answering?.source ?? null,
) {
  setOutlets(root, outletText(error));
  // Only our own errors carry a public code: DOMException.code is a legacy
  // number (TimeoutError is 23).
  const own = error instanceof HemxError ? error : null;
  emit(root, "hemx:error", {
    code: own?.code ?? code,
    message: hasCode(error, "HEMX_REFUSED") ? error.message : String(error),
    status: own?.status ?? null,
    target: own?.target ?? null,
    source,
  });
}
