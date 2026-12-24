// Applying an HTML answer: the whole root, or the parts it holds.
import { leavingPage } from "./answering.js";
import { BUILD, COLLECTION, RESOURCE, ROOT } from "./attributes.js";
import { dom } from "./dom.js";
import { HemxError, matching } from "./errors.js";
import { reportError } from "./events.js";
import { bindRoots } from "./lifecycle.js";
import { checkElement, morphElement } from "./morph.js";
import { endRequests } from "./requests.js";
import {
  collectionTarget,
  forEachElement,
  forEachOwned,
  nearestKey,
  rootOf,
  targetFor,
} from "./resources.js";
import { closestRootAncestor, inLooseResource, insideResource } from "./roots.js";
import { forgetAllOrders } from "./row-order.js";
import { followStreamAgain } from "./streams.js";
import { revealAgain } from "./triggers.js";

/** @typedef {import("./hemx.d.ts").ResourceRef} ResourceRef */
/** @typedef {{ target: Element, source: Element }} Update */

/**
 * The element of an HTML answer that is this root, rendered by its build: the
 * same element, name, `id` and place among other roots. `undefined` when the
 * answer is a part, `null` when it has other roots or more than one like it.
 * Roots inside a slot that no root surrounds are content of that part.
 *
 * @param {Document} doc
 * @param {Element} root
 */
function incomingRoot(doc, root) {
  /** @type {Element[]} */
  const incoming = [];
  const loose = inLooseResource(root);
  forEachElement(doc, (node) => {
    if (dom.has(node, ROOT) && (loose || !inLooseResource(node))) {
      incoming.push(node);
    }
  });
  if (incoming.length === 0) {
    return;
  }
  /** @param {Element} node */
  const isOutermost = (node) => closestRootAncestor(node) === null;
  const [page = null, ...others] = incoming.filter(
    (node) =>
      dom.localName(node) === dom.localName(root) &&
      isOutermost(node) === isOutermost(root) &&
      [ROOT, "id", BUILD].every((name) => dom.attr(node, name) === dom.attr(root, name)),
  );
  return others.length === 0 ? page : null;
}

const RESOURCE_ID = /^(?:0|[1-9]\d{0,9})$/u;
const LARGEST_ID = 0xff_ff_ff_ff;

/**
 * @param {Element} source
 * @param {Element} scope
 * @returns {ResourceRef}
 */
function partRef(source, scope) {
  const marker = dom.attr(source, RESOURCE) ?? "";
  const id = Number(marker);
  if (!RESOURCE_ID.test(marker) || id > LARGEST_ID) {
    throw new Error("hemx invalid resource marker in HTML response");
  }
  const key = nearestKey(source, scope);
  return {
    resource: { kind: "slot", id },
    scope: key === null ? null : { kind: "key", value: key },
  };
}

/**
 * What a part updates: each of its outermost slots, rows and forms with its
 * place in `root`. Null when one has none.
 *
 * @param {Element} root
 * @param {Element} part
 */
function planUpdates(root, part) {
  /** @type {Element[]} */
  const sources = [];
  forEachOwned(part, (el) => {
    if (dom.has(el, RESOURCE) && !insideResource(dom.parentElement(el), dom.parentElement(part))) {
      sources.push(el);
    }
  });
  /** @type {Update[]} */
  const updates = [];
  // Every part is checked, also after one without a place.
  let isPlaced = true;
  for (const source of sources) {
    const ref = partRef(source, part);
    const target = dom.has(source, COLLECTION) ? collectionTarget(root, ref) : targetFor(root, ref);
    if (!target) {
      isPlaced = false;
      continue;
    }
    const isOverlapping = updates.some(
      (update) => dom.contains(update.target, target) || dom.contains(target, update.target),
    );
    if (isOverlapping) {
      throw new Error("hemx overlapping HTML slot updates require an enclosing resource");
    }
    updates.push({ target, source });
  }
  return isPlaced ? updates : null;
}

/**
 * @param {Element} root
 * @param {Update[]} updates
 * @param {(el: Element) => boolean} isReplaced
 */
function applyUpdates(root, updates, isReplaced) {
  matching(() => {
    for (const { target, source } of updates) {
      checkElement(target, source);
    }
  });
  forgetAllOrders();
  // A nested root keeps its content, and its requests, unless it goes itself.
  endRequests((el) => rootOf(el) === root && isReplaced(el));
  matching(() => {
    for (const { target, source } of updates) {
      const shown = morphElement(target, source);
      if (leavingPage()) {
        revealAgain(shown);
      }
    }
  });
  endRequests((el) => !dom.isConnected(el));
}

/**
 * A page answer is the whole root, its attributes included, so no part of it
 * keeps saying what the page before said. Only HTML without any root is a
 * fragment, which updates just the resources it holds.
 *
 * @param {string} html
 * @param {Element} root
 * @param {string | null | undefined} title
 */
export function updateHtml(html, root, title) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const page = incomingRoot(doc, root);
  if (page === null) {
    return false;
  }
  if (page) {
    const isWhole = dom.has(root, RESOURCE);
    applyUpdates(
      root,
      [{ target: root, source: page }],
      (el) => isWhole || insideResource(el, root),
    );
    followStreamAgain(root);
  } else {
    const updates = planUpdates(root, doc.body);
    if (!updates || updates.length === 0) {
      return false;
    }
    applyUpdates(root, updates, (el) => updates.some(({ target }) => dom.contains(target, el)));
  }
  const nextTitle = title || doc.title;
  if (nextTitle) {
    document.title = nextTitle;
  }
  bindRoots();
  return true;
}

/**
 * @param {string} html
 * @param {Element} root
 * @param {string | null | undefined} title
 */
export function applyHtml(html, root, title) {
  try {
    if (updateHtml(html, root, title)) {
      return true;
    }
    throw new HemxError(
      "HEMX_MISSING_TARGET",
      "hemx HTML has neither this root nor a resource of this page",
    );
  } catch (error) {
    reportError(root, error);
    return false;
  }
}
