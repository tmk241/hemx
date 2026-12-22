// A collection's rows: what counts as one, and declaring which it holds.
import { COLLECTION, KEY, RESOURCE } from "./attributes.js";
import { dom } from "./dom.js";
import { missing } from "./errors.js";
import { checkJoinedRadios } from "./joined-radios.js";
import { checkElement, morphElement } from "./morph.js";
import { moveNode } from "./morph-moves.js";
import { parseNodes } from "./morph-tree.js";
import { attrEquals, collectionTarget, isBoundary } from "./resources.js";
import { forgetOrder, forgetSubtreeOrders, stableRows } from "./row-order.js";

/** @typedef {import("./hemx.d.ts").Effect} Effect */
/** @typedef {import("./hemx.d.ts").ResourceRef} ResourceRef */
/** @typedef {Map<string, Element>} Rows */

const COMMENT = 8;
const TEXT = 3;

/** @param {Node} node */
const isBlank = (node) =>
  dom.nodeType(node) === COMMENT ||
  (dom.nodeType(node) === TEXT && dom.textContent(node)?.trim() === "");

/** @param {Node[]} nodes */
export function singleElement(nodes) {
  const [only = null, ...others] = nodes.filter((node) => !isBlank(node));
  return others.length === 0 && dom.element(only) ? only : null;
}

/**
 * A collection row is exactly one element of the current root, stamped with
 * its key. Insertion and replacement share this shape; `what` names the row in
 * a diagnostic.
 *
 * @param {Node[]} nodes
 * @param {ResourceRef} ref
 * @param {string} key
 * @param {"declared" | "replacement"} what
 */
export function rowElement(nodes, ref, key, what) {
  const row = singleElement(nodes);
  if (!row) {
    throw new Error(`hemx keyed ${what === "declared" ? "row" : what} requires one element`);
  }
  if (isBoundary(row)) {
    throw new Error(`hemx ${what} row must belong to the current root`);
  }
  const rendered = dom.attr(row, KEY);
  if (rendered !== null && rendered !== key) {
    throw new Error(`hemx ${what} key conflicts with rendered key`);
  }
  if (attrEquals(row, RESOURCE, ref.resource.id) && !dom.has(row, COLLECTION)) {
    throw new Error(`hemx ${what} row shadows its collection resource`);
  }
  dom.setAttribute(row, KEY, key);
  return row;
}

/**
 * A live row belongs to its collection's root. A nested root or island among
 * the rows is owned elsewhere and is never reconciled, moved or removed.
 *
 * @param {Element} child
 */
export function liveRowKey(child) {
  const key = dom.attr(child, KEY);
  if (key === null) {
    throw new Error("hemx collection children must all be keyed rows");
  }
  if (isBoundary(child)) {
    throw new Error(`hemx row ${key} belongs to another root or island`);
  }
  return key;
}

/** @param {Element} container */
export function liveRows(container) {
  /** @type {Rows} */
  const live = new Map();
  for (const child of dom.children(container)) {
    const key = liveRowKey(child);
    if (live.has(key)) {
      throw new Error(`hemx ambiguous row ${key}`);
    }
    live.set(key, child);
  }
  return live;
}

/**
 * Without moveBefore a row can still be reinserted, unless that would lose
 * browser state it holds. Such a row stays where it is and the rows around
 * it move instead; only two of them having to pass each other fails.
 *
 * @param {string} key
 */
export const stateError = (key) =>
  new Error(
    `hemx row ${key} holds focus, a selection, a frame, media or an open dialog and cannot move without native moveBefore`,
  );

/**
 * What live rows become counts as their state as well.
 *
 * @param {Element} container
 * @param {(Element | null | undefined)[]} states
 */
export const canMoveRow = (container, states) =>
  states.every((state) => !state || dom.canRelocate(container, state));

/**
 * Rows a collection is about to hold: `live` maps every current row's key to
 * its element in document order, `supplied` the new or changed ones.
 *
 * @typedef {{ container: Element, live: Rows, supplied: Rows, order: string[] }} Declaration
 */

/**
 * Which of the wanted live rows must move so that they stand in that order.
 * Throws before anything changes when rows that cannot move would have to.
 *
 * @param {Declaration} declaration
 */
function rowsToMove({ container, live, supplied, order }) {
  const positions = new Map(Array.from(live.keys(), (key, index) => [key, index]));
  const retained = order.filter((key) => live.has(key));
  /** @param {string} key */
  const isPinned = (key) =>
    !(dom.canMove(container) || canMoveRow(container, [live.get(key), supplied.get(key)]));
  const { stable, blocked } = stableRows(retained, (key) => positions.get(key) ?? -1, isPinned);
  if (blocked !== null) {
    throw stateError(blocked);
  }
  return new Set(retained.filter((key) => !stable.has(key)));
}

/**
 * Bring a live row to what was supplied. A row whose tag changed is a new
 * element: whatever follows must use that one.
 *
 * @param {Element} row
 * @param {Element} supplied
 */
export function reconcileRow(row, supplied) {
  forgetSubtreeOrders(row);
  return morphElement(row, supplied);
}

/**
 * Make a collection hold exactly `order`. Every check runs before the first
 * change; then changed rows reconcile in place, absent rows go, and the rest is
 * placed.
 *
 * @param {Declaration} declaration
 */
export function declareRows(declaration) {
  const { container, live, supplied, order } = declaration;
  const unknown = order.find((key) => !(live.has(key) || supplied.has(key)));
  if (unknown !== undefined) {
    throw new Error(`hemx row ${unknown} has no element`);
  }
  const declared = new Set(order);
  const changed = Array.from(supplied).filter(([key]) => live.has(key));
  const leaving = Array.from(live).filter(([key]) => !declared.has(key));
  checkJoinedRadios({
    parent: container,
    nodes: Array.from(supplied).flatMap(([key, row]) => (live.has(key) ? [] : [row])),
    leaving: leaving.map(([, row]) => row),
  });
  const moved = rowsToMove(declaration);
  const standing = new Map(live);
  for (const [key, row] of changed) {
    checkElement(/** @type {Element} */ (live.get(key)), row);
  }
  for (const [key, row] of changed) {
    standing.set(key, reconcileRow(/** @type {Element} */ (live.get(key)), row));
  }
  for (const [, row] of leaving) {
    dom.remove(row);
  }
  /** @type {Element | null} */
  let reference = null;
  for (const key of [...order].reverse()) {
    const node = /** @type {Element} */ (standing.get(key) ?? supplied.get(key));
    if (!live.has(key)) {
      dom.insertBefore(container, node, reference);
    } else if (moved.has(key)) {
      moveNode(container, node, reference);
    }
    reference = node;
  }
}

/**
 * A collection holds exactly the declared keys in the declared order. Retained
 * rows keep their identity and state, and only rows outside the stable order
 * move natively.
 *
 * @param {Element} root
 * @param {Extract<Effect, { kind: "rows" }>} op
 */
export function applyRows(root, op) {
  const container = collectionTarget(root, op.target);
  if (!container) {
    throw missing(op.target);
  }
  const live = liveRows(container);
  const supplied = new Map(
    op.rows.map(([key, html]) => [
      key,
      rowElement(parseNodes(container, html), op.target, key, "declared"),
    ]),
  );
  declareRows({ container, live, supplied, order: op.order });
  forgetOrder(container);
}
