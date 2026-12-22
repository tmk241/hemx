// A root's server-sent events: which stream it follows, and what it brings.
import { dom } from "./dom.js";
import { applyDecoded } from "./effects.js";
import { emit, reportError, tellApplied } from "./events.js";
import { activeRoot } from "./roots.js";
import { decodeMessage } from "./wire.js";

const STREAM = "data-hemx-sse";
const HIDDEN_DRAIN_MS = 100;

/** @type {WeakMap<Element, EventSource>} */
const sources = new WeakMap();

/**
 * A finished stream says so. Its URL is never reopened for this root, also
 * after the attribute or root is removed and restored, or the URL changes and
 * comes back. A different data-hemx-sse URL starts a new stream.
 *
 * @type {WeakMap<Element, Set<string>>}
 */
const ended = new WeakMap();

/**
 * Open streams whose page was drawn again since they opened. Their end may have
 * been on its way already: it was said for the drawing before.
 *
 * @type {WeakSet<EventSource>}
 */
const redrawn = new WeakSet();

/**
 * A page says anew which stream it follows, also one that had ended.
 *
 * @param {Element} root
 */
export function followStreamAgain(root) {
  ended.delete(root);
  const source = sources.get(root);
  if (source) {
    redrawn.add(source);
  }
}

/** @param {Element} el */
export const hasStream = (el) => sources.has(el);

/** @param {Element} root */
export function closeStream(root) {
  sources.get(root)?.close();
  sources.delete(root);
}

/** @param {string} address */
function streamUrl(address) {
  try {
    const url = new URL(address, document.baseURI);
    const isPlain = url.origin === location.origin && !(url.username || url.password);
    return isPlain && ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** @param {Element} root */
export function bindStream(root) {
  const address = dom.attr(root, STREAM);
  const url = address ? streamUrl(address) : null;
  if (url && sources.get(root)?.url === url) {
    return;
  }
  closeStream(root);
  if (!address || (url && ended.get(root)?.has(url))) {
    return;
  }
  if (!url) {
    throw new Error("hemx SSE requires a same-origin HTTP(S) URL without embedded credentials");
  }
  if (typeof EventSource === "undefined") {
    throw new Error("hemx SSE requires EventSource");
  }
  openStream(root, url);
}

/**
 * @param {Element} root
 * @param {string} url
 */
function openStream(root, url) {
  const source = new EventSource(url);
  /**
   * @param {string} name
   * @param {(event: Event) => void} listener
   */
  const listen = (name, listener) => {
    source.addEventListener(name, (event) => {
      if (activeRoot(root) && sources.get(root) === source) {
        listener(event);
      }
    });
  };
  /** @param {Event} event */
  const receive = (event) => receiveBatch(root, /** @type {MessageEvent} */ (event).data);
  listen("hemx", receive);
  listen("message", receive);
  listen("error", () => emit(root, "hemx:sse-error", "SSE connection failed"));
  listen("hemx-end", () => {
    closeStream(root);
    if (redrawn.has(source)) {
      openStream(root, url);
      return;
    }
    ended.set(root, (ended.get(root) ?? new Set()).add(url));
  });
  sources.set(root, source);
}

/** @typedef {{ stream: string | null, batch: import("./hemx.d.ts").EffectBatch }} Received */

/** @type {WeakMap<Element, Received[]>} */
const inboxes = new WeakMap();

/**
 * Drain once per frame, but preserve every operation and message boundary.
 * Even Morph A -> B -> A differs from just A for a dirty input. A failed
 * message stops its own effects, not the next independently received batch.
 * A batch whose stream the root no longer names is of another page by now.
 *
 * @param {Element} root
 */
function drain(root) {
  const inbox = inboxes.get(root) ?? [];
  inboxes.delete(root);
  for (const { batch, stream } of inbox) {
    const isCurrent = activeRoot(root) && dom.attr(root, STREAM) === stream;
    if (isCurrent && applyDecoded(batch, root).applied) {
      tellApplied(root);
    }
  }
}

/**
 * @param {Element} root
 * @param {unknown} data
 */
function receiveBatch(root, data) {
  /** @type {Received[]} */
  const inbox = inboxes.get(root) ?? [];
  if (!inboxes.has(root)) {
    inboxes.set(root, inbox);
    const drainThis = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      if (inboxes.get(root) === inbox) {
        drain(root);
      }
    };
    // Hidden documents get no animation frames, and a page may become hidden
    // after the frame was requested: the timer drains whichever comes first.
    const frame = requestAnimationFrame(drainThis);
    const timer = setTimeout(drainThis, HIDDEN_DRAIN_MS);
  }
  try {
    inbox.push({ stream: dom.attr(root, STREAM), batch: decodeMessage(data) });
  } catch (error) {
    reportError(root, error, "HEMX_BATCH_FAILED");
  }
}
