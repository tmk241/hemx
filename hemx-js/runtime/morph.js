// Bring live content to what the server rendered, keeping the nodes that
// correspond and what a person did in them. The correspondence and control
// snapshots live for one operation only: the DOM remains the source of both
// server defaults and browser-owned control state.
import { ROOT } from "./attributes.js";
import { dom } from "./dom.js";
import { isFold, planFolds } from "./folds.js";
import { planControls } from "./morph-controls.js";
import { correspond } from "./morph-match.js";
import { planMoves } from "./morph-moves.js";
import { finishRadios, planRadios, planTemplateRadios } from "./morph-radios.js";
import {
  content,
  contents,
  copyAttributes,
  fail,
  HTML,
  indexTree,
  inertDocument,
  matchByPosition,
  parseBox,
} from "./morph-tree.js";
import { updatePendingAttributes } from "./pending.js";

/** @typedef {import("./morph-tree.js").Tree} Tree */
/** @typedef {import("./morph-tree.js").TreeRecord} TreeRecord */

/**
 * One operation: `target` itself (`whole`) or its content becomes `incoming`,
 * the roots of `next`. `host` holds the nodes that change.
 *
 * @typedef {{ target: Element, host: Node, old: Tree, next: Tree, incoming: TreeRecord[],
 *   whole: boolean }} Update
 */

const SVG = "http://www.w3.org/2000/svg";
const DOCUMENT = 9;

/**
 * @param {Element} target
 * @param {Element} box
 * @param {boolean} whole
 * @returns {Update}
 */
function compare(target, box, whole) {
  const host = whole ? dom.parentNode(target) : content(target);
  if (!host) {
    fail("element update requires an existing parent");
  }
  // An explicitly addressed root owns this operation. Only its descendant
  // roots are opaque; an island without an owning root remains opaque.
  const isOwnRoot = whole && (dom.has(target, ROOT) || dom.has(box, ROOT));
  const old = indexTree(whole ? [target] : contents(target), isOwnRoot ? target : null);
  const next = indexTree(whole ? [box] : contents(box), isOwnRoot ? box : null);
  const repeated = new Set([...old.repeated, ...next.repeated]);
  matchByPosition(old, repeated);
  matchByPosition(next, repeated);
  const update = { target, host, old, next, incoming: next.roots, whole };
  correspond(update, box);
  if (whole && dom.nodeType(host) === DOCUMENT && !next.roots[0]?.match) {
    // Two document elements cannot coexist while retained descendants move.
    fail("cannot connect a replacement document element before removing its predecessor");
  }
  return update;
}

/** @param {Update} update */
function writeNodes({ next }) {
  for (const { node, live, match, opaque } of next.all) {
    if (opaque || !live) {
      continue;
    }
    if (!dom.element(node)) {
      if (dom.nodeValue(live) !== dom.nodeValue(node)) {
        dom.setNodeValue(live, dom.nodeValue(node));
      }
    } else if (match && dom.element(live)) {
      copyAttributes(live, node, isFold(live) ? "open" : null);
      updatePendingAttributes(live, node);
    }
  }
}

/**
 * @param {Node} parent
 * @param {TreeRecord[]} records
 * @param {Node[]} candidates
 */
function prune(parent, records, candidates) {
  const wanted = new Set(records.map(({ live }) => live));
  for (const node of candidates) {
    if (!wanted.has(node) && dom.parentNode(node) === parent) {
      dom.removeChild(parent, node);
    }
  }
  for (const { live, children, opaque } of records) {
    if (live && !opaque) {
      const container = content(live);
      prune(container, children, dom.childNodes(container));
    }
  }
}

/**
 * Check an update completely: indexing, correspondence, movement and control
 * planning. No live clones, attribute writes, insertions or removals happen
 * here, so a failure leaves the subtree untouched. Returns what carries it out.
 *
 * @param {Element} target
 * @param {Element} box
 * @param {boolean} whole
 */
function plan(target, box, whole) {
  const update = compare(target, box, whole);
  const { host, next } = update;
  const oldNodes = whole ? [target] : contents(target);
  const move = planMoves(update, oldNodes);
  /** @type {Set<unknown>} */
  const grouped = new Set();
  // The content of an addressed select stands in the box, not in a record.
  /** @type {TreeRecord} */
  const holder = {
    node: box,
    ids: [],
    own: null,
    scope: [],
    children: next.roots,
    opaque: false,
    match: { ...emptyRecord(target) },
    live: target,
  };
  const records = whole ? next.all : [holder, ...next.all];
  const controls = planControls(records, next, (node) => grouped.has(node));
  const folds = planFolds(next.all);
  const radios = [...planRadios(update), ...planTemplateRadios(update)];
  for (const { token } of radios.flatMap((group) => group.radios)) {
    grouped.add(token);
  }
  return () => {
    move();
    writeNodes(update);
    // In element mode the region is one host, not all children of its parent.
    // Its preceding/following siblings are neither indexed nor pruned.
    prune(host, next.roots, whole ? oldNodes : dom.childNodes(host));
    for (const finish of [...controls, ...folds]) {
      finish();
    }
    finishRadios(radios);
    return whole ? /** @type {Element} */ (next.roots[0]?.live) : target;
  };
}

/**
 * @param {Node} node
 * @returns {TreeRecord}
 */
const emptyRecord = (node) => ({
  node,
  ids: [],
  own: null,
  scope: [],
  children: [],
  opaque: false,
  match: null,
  live: node,
});

/**
 * A supplied source need not have come from our innerHTML parser. Seed script
 * nodes through that parser so even a source created by script cannot introduce
 * an executable script when its inert clone is inserted.
 *
 * @param {Element} script
 * @param {Document} doc
 */
function inertScript(script, doc) {
  const namespace = dom.namespaceURI(script);
  const container = doc.createElementNS(namespace, namespace === HTML ? "div" : "svg");
  dom.setHTML(container, "<script></script>");
  const inert = /** @type {Element} */ (dom.firstChild(container));
  copyAttributes(inert, script);
  dom.setText(inert, dom.textContent(script));
  return inert;
}

/** @param {Node} node */
const isScript = (node) =>
  dom.element(node) &&
  dom.localName(node) === "script" &&
  [HTML, SVG].includes(dom.namespaceURI(node) ?? "");

/** @param {Element} source */
function inertSource(source) {
  const doc = inertDocument(source);
  /**
   * @param {Node} node
   * @returns {Node}
   */
  const visit = (node) => {
    if (isScript(node)) {
      return inertScript(/** @type {Element} */ (node), doc);
    }
    for (const child of contents(node)) {
      const replacement = visit(child);
      if (replacement !== child) {
        dom.insertBefore(content(node), replacement, child);
        dom.remove(child);
      }
    }
    return node;
  };
  return /** @type {Element} */ (visit(doc.importNode(source, true)));
}

/**
 * @param {Element} target
 * @param {string} html
 */
export function morph(target, html) {
  plan(target, parseBox(target, html), false)();
}

/**
 * Returns the element now standing where `target` stood: `target` itself, or
 * a new element when the tag changed. Callers that keep references must use it.
 *
 * @param {Element} target
 * @param {Element} source
 */
export const morphElement = (target, source) => plan(target, inertSource(source), true)();

/**
 * Throw exactly what `morphElement` would, before anything changes.
 *
 * @param {Element} target
 * @param {Element} source
 */
export function checkElement(target, source) {
  plan(target, inertSource(source), true);
}
