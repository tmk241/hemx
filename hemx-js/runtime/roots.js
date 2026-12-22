import { BUILD, RESOURCE, ROOT } from "./attributes.js";
import { dom } from "./dom.js";
import { isBoundary } from "./resources.js";

export function roots() {
  return dom.query(document, `[${ROOT}]`);
}

/** @param {Node} node */
export const isLive = (node) => dom.isConnected(node) && dom.ownerDocument(node) === document;

/** @param {Element} root */
export const activeRoot = (root) => isLive(root) && dom.has(root, ROOT);

/**
 * Every root is rendered by a Hemx build, which stamps it. An element that only
 * carries the root marker is never bound and receives no content: without a
 * build it could not tell a stale answer from a current one.
 *
 * @param {Element | null} root
 */
export const isBuilt = (root) => dom.attr(root, BUILD) !== null;

/**
 * The nearest element from `start` up to `root` that fits, inside the same root
 * and outside every island.
 *
 * @param {Node | null} start
 * @param {Node | null} root
 * @param {(el: Element) => boolean} predicate
 * @returns {Element | null}
 */
export function closestInRoot(start, root, predicate) {
  let node = root ? start : null;
  while (node) {
    if (dom.element(node) && predicate(node)) {
      return node;
    }
    if (node === root || isBoundary(node)) {
      break;
    }
    node = dom.parentElement(node);
  }
  return null;
}

/** @param {Element} node */
export function closestRootAncestor(node) {
  let parent = dom.parentElement(node);
  while (parent && !dom.has(parent, ROOT)) {
    parent = dom.parentElement(parent);
  }
  return parent;
}

/**
 * Whether `el` is or lies in a slot, row or form below `root`.
 *
 * @param {Element | null} el
 * @param {Element | null} root
 */
export function insideResource(el, root) {
  let node = el;
  while (node && node !== root) {
    if (dom.has(node, RESOURCE)) {
      return true;
    }
    node = dom.parentElement(node);
  }
  return false;
}

/**
 * Whether the outermost root around `root` lies in a slot that no root surrounds.
 *
 * @param {Element} root
 */
export function inLooseResource(root) {
  let outermost = root;
  let outer = closestRootAncestor(root);
  while (outer) {
    outermost = outer;
    outer = closestRootAncestor(outer);
  }
  return insideResource(dom.parentElement(outermost), null);
}
