// Which answers a root accepts, and what becomes of them.
import { withAnswer } from "./answering.js";
import { BUILD } from "./attributes.js";
import { dom } from "./dom.js";
import { applyBatch } from "./effects.js";
import { HemxError, httpError, ReportedError, staleError } from "./errors.js";
import { aborted } from "./lifetime.js";
import { updateHtml } from "./pages.js";
import { MAX_WIRE_BYTES } from "./wire.js";

/** @typedef {import("./answering.js").Answer} Answer */

const FINGERPRINT = "x-hemx-fingerprint";

/** @param {Response} response */
const typeOf = (response) => response.headers.get("content-type") ?? "";

/**
 * A rejected response is never read. Cancel its body so the stream and
 * connection are released now, not whenever the response is collected.
 *
 * @param {Response} response
 */
export function discard(response) {
  response.body?.cancel().catch(() => undefined);
}

/**
 * A response naming another build means this page is stale.
 *
 * @param {Response} response
 * @param {Element} root
 */
function isCurrent(response, root) {
  const received = response.headers.get(FINGERPRINT);
  return received === null || received === dom.attr(root, BUILD);
}

/**
 * @param {Response} response
 * @param {Element} root
 */
export function requireCurrentBuild(response, root) {
  if (!isCurrent(response, root)) {
    discard(response);
    throw staleError(response.status);
  }
}

/**
 * An action's answer that is no success. Text that names this root's build is
 * the application's refusal in words for the person; any other body (a proxy's
 * page, a diagnostic) is nobody's words and stays unread.
 *
 * @param {Response} response
 */
export async function requireSuccess(response) {
  if (response.ok) {
    return;
  }
  const { status } = response;
  const inWords = response.headers.has(FINGERPRINT) && typeOf(response).startsWith("text/plain");
  const text = inWords ? await readWords(response) : "";
  if (text) {
    throw new HemxError("HEMX_REFUSED", text, { status });
  }
  discard(response);
  throw httpError(status);
}

/** @param {Response} response */
async function readWords(response) {
  try {
    return new TextDecoder().decode(await readWireBody(response)).trim();
  } catch {
    // The status is the answer; words that get lost on the way do not undo it.
    return "";
  }
}

const tooLarge = () => new Error(`hemx batch exceeds ${MAX_WIRE_BYTES} bytes`);

/**
 * @param {ReadableStreamDefaultReader<Uint8Array>} reader
 */
async function readParts(reader) {
  /** @type {Uint8Array[]} */
  const parts = [];
  let length = 0;
  let part = await reader.read();
  while (!part.done) {
    length += part.value.byteLength;
    if (length > MAX_WIRE_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    parts.push(part.value);
    part = await reader.read();
  }
  return { parts, length };
}

/** @param {Response} response */
async function readWireBody(response) {
  if (Number(response.headers.get("content-length")) > MAX_WIRE_BYTES) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (!response.body) {
    return new ArrayBuffer(0);
  }
  const reader = response.body.getReader();
  try {
    const { parts, length } = await readParts(reader);
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return bytes.buffer;
  } finally {
    reader.releaseLock();
  }
}

/**
 * `settle` ends the pending state once the answer is read; `answer` describes
 * who asked for it.
 *
 * @typedef {{ settle?: (() => void) | undefined, signal: AbortSignal, answer: Answer }} Asking
 */

/**
 * @param {Response} response
 * @param {Element} root
 * @param {Asking} asking
 */
async function applyPage(response, root, { settle, signal, answer }) {
  const html = await response.text();
  signal.throwIfAborted();
  settle?.();
  // The root may have changed build while the body was read.
  if (!isCurrent(response, root)) {
    throw staleError(response.status);
  }
  return withAnswer(answer, () => updateHtml(html, root, response.headers.get("x-hemx-title")));
}

/**
 * @param {Response} response
 * @param {Element} root
 * @param {Asking} asking
 */
async function applyEffects(response, root, { settle, signal, answer }) {
  const bytes = await readWireBody(response);
  signal.throwIfAborted();
  settle?.();
  // Whoever asked may be gone by now, with the content the answer is for.
  const gone = answer.source !== undefined && !dom.isConnected(answer.source);
  const outcome = withAnswer({ ...answer, gone }, () => applyBatch(bytes, root));
  if (outcome.applied) {
    return true;
  }
  if (!outcome.healing) {
    throw new ReportedError("hemx effect application failed");
  }
  // The next page that arrives is what brings the answer.
  const landed = await outcome.healing;
  signal.throwIfAborted();
  if (landed === null) {
    throw aborted("hemx page left");
  }
  if (!landed) {
    throw new Error("hemx could not refetch the page for its rows");
  }
  return true;
}

/**
 * True once the answer is in place, "navigating" when the browser follows it to
 * another page, and false when it holds nothing this root can show.
 *
 * @param {Response} response
 * @param {Element} root
 * @param {Asking} asking
 * @returns {Promise<boolean | "navigating">}
 */
export async function applyResponse(response, root, asking) {
  if (response.status === 204) {
    asking.settle?.();
    return true;
  }
  if (response.redirected) {
    discard(response);
    asking.settle?.();
    location.href = response.url;
    return "navigating";
  }
  requireCurrentBuild(response, root);
  // A root accepts content only from a response naming its build: any other
  // answer is not a Hemx page and is never applied to the root.
  if (response.headers.has(FINGERPRINT)) {
    const type = typeOf(response);
    if (type.includes("text/html")) {
      return await applyPage(response, root, asking);
    }
    if (type.includes("application/hemx")) {
      return await applyEffects(response, root, asking);
    }
  }
  discard(response);
  asking.settle?.();
  return false;
}
