// Where nodes go: planned on a model of the trees first, so a move the browser
// cannot make is found before anything changed.
import { goingOn, leavingPage } from "./answering.js";
import { dom } from "./dom.js";
import { rememberFolds } from "./folds.js";
import { content, fail, is } from "./morph-tree.js";

/** @typedef {import("./morph-tree.js").TreeRecord} TreeRecord */
/** @typedef {import("./morph.js").Update} Update */

/**
 * What a node is called while it may not exist yet: the live node, or the
 * record it will be made from.
 *
 * @typedef {Node | TreeRecord} Token
 */

const DOCUMENT = 9;

/**
 * A retained node keeps what it holds (focus, a selection, playing media)
 * only through a native move. Where there is none, a page that stays must
 * not lose it without a word, so the update fails; a page being left owes
 * its nodes no state, as loading the next page would not keep any, so the
 * node is put in again and the navigation goes on.
 *
 * @param {Node} parent
 * @param {Node} node
 */
const movable = (parent, node) => leavingPage() || dom.canRelocate(parent, node);

/**
 * @param {Node} parent
 * @param {Node} node
 * @param {Node | null} reference
 */
export function moveNode(parent, node, reference) {
  if (reference !== null && dom.parentNode(reference) !== parent) {
    fail("move reference is not a child of its destination");
  }
  const isThere = dom.parentNode(node) === parent && dom.nextSibling(node) === reference;
  if (node === reference || isThere) {
    return;
  }
  if (dom.contains(node, parent)) {
    fail("move would create a cycle");
  }
  if (!dom.isConnected(node)) {
    dom.insertBefore(parent, node, reference);
    return;
  }
  const destination = dom.nodeType(parent) === DOCUMENT ? parent : dom.ownerDocument(parent);
  const isSameDocument = dom.isConnected(parent) && destination === dom.ownerDocument(node);
  if (!(isSameDocument && movable(parent, node))) {
    fail(
      "moving a node that holds browser state requires native moveBefore in the same connected document",
    );
  }
  dom.relocate(parent, node, reference);
}

/**
 * Put a new node in. A browser focuses a field that comes in with `autofocus`,
 * and scrolls to it, once it next draws the page; it looks for the attribute only
 * as the field comes in. Where nobody arrives, the field gets it a moment later.
 *
 * @param {Node} parent
 * @param {Node} node
 * @param {Node | null} reference
 */
function insertNew(parent, node, reference) {
  rememberFolds(node);
  const own = dom.has(node, "autofocus") ? [/** @type {Element} */ (node)] : [];
  const fields = goingOn() ? [...own, ...dom.query(node, "[autofocus]")] : [];
  for (const field of fields) {
    dom.removeAttribute(field, "autofocus");
  }
  moveNode(parent, node, reference);
  for (const field of fields) {
    dom.setAttribute(field, "autofocus", "");
  }
}

/** The host whose children are planned; it may be the document itself. */
const HOST = {};

/** @typedef {Token | typeof HOST} ParentToken */
/** @typedef {{ parent: ParentToken, record: TreeRecord, reference: Token | null }} Move */

/** @param {TreeRecord} record */
const tokenOf = (record) => record.match?.node ?? record;

class MovePlan {
  /**
   * @param {Update} update
   * @param {Node[]} oldNodes
   * @param {Node | null} endReference
   */
  constructor({ target, host, old }, oldNodes, endReference) {
    this.document = dom.ownerDocument(target);
    this.endReference = endReference;
    /** @type {Move[]} */
    this.moves = [];
    /** @type {Map<ParentToken, Token[]>} */
    this.lists = new Map([[HOST, [...oldNodes]]]);
    /** @type {Map<ParentToken, Node>} */
    this.containers = new Map([[HOST, host]]);
    /** @type {Map<ParentToken, boolean>} */
    this.connected = new Map([[HOST, dom.isConnected(host)]]);
    for (const { node } of old.all.filter(({ opaque }) => !opaque)) {
      const container = content(node);
      this.lists.set(node, dom.childNodes(container));
      this.containers.set(node, container);
    }
    /** @type {Map<ParentToken, ParentToken>} */
    this.parents = new Map();
    for (const [parent, list] of this.lists) {
      for (const node of list) {
        this.parents.set(node, parent);
      }
    }
  }

  /**
   * @param {ParentToken} parent
   * @param {TreeRecord} record
   */
  requireMovable(parent, record) {
    const live = record.match?.node;
    if (live && dom.isConnected(live)) {
      const destination = this.containers.get(parent);
      const isInDocument = this.connected.get(parent) && dom.ownerDocument(live) === this.document;
      if (!(isInDocument && destination && movable(destination, live))) {
        fail("relocating a node that holds browser state requires a native moveBefore destination");
      }
    }
    /** @type {ParentToken | undefined} */
    let ancestor = parent;
    while (ancestor) {
      if (ancestor === tokenOf(record)) {
        fail("correspondence would create an ancestor cycle");
      }
      ancestor = this.parents.get(ancestor);
    }
  }

  /**
   * @param {ParentToken} parent
   * @param {TreeRecord} record
   * @param {Token | null} reference
   */
  move(parent, record, reference) {
    this.requireMovable(parent, record);
    const token = tokenOf(record);
    const from = this.lists.get(this.parents.get(token) ?? HOST) ?? [];
    if (this.parents.has(token)) {
      from.splice(from.indexOf(token), 1);
    }
    const list = this.lists.get(parent) ?? [];
    const isLast = reference === null || reference === this.endReference;
    list.splice(isLast ? list.length : list.indexOf(reference), 0, token);
    this.parents.set(token, parent);
    this.moves.push({ parent, record, reference });
  }

  /**
   * @param {ParentToken} parent
   * @param {TreeRecord[]} records
   */
  place(parent, records) {
    const wanted = new Set(records.map(tokenOf));
    // Ignore obsolete siblings, but keep their wrappers connected until every
    // retained descendant has escaped. Deleting a sibling needs no native move.
    const anchors = (this.lists.get(parent) ?? []).filter((token) => wanted.has(token));
    for (const record of records) {
      const token = tokenOf(record);
      const reference = anchors[0] ?? (parent === HOST ? this.endReference : null);
      if (token === reference) {
        anchors.shift();
      } else {
        this.move(parent, record, reference);
        const anchor = anchors.indexOf(token);
        if (anchor !== -1) {
          anchors.splice(anchor, 1);
        }
      }
      if (!record.opaque) {
        this.enter(token, parent, record);
        this.place(token, record.children);
      }
    }
  }

  /**
   * @param {Token} token
   * @param {ParentToken} parent
   * @param {TreeRecord} record
   */
  enter(token, parent, { node }) {
    this.lists.set(token, this.lists.get(token) ?? []);
    this.containers.set(token, this.containers.get(token) ?? content(node));
    const isConnected = this.connected.get(parent) === true && !is(node, "template");
    this.connected.set(token, isConnected);
  }
}

/**
 * The moves that bring the new order about. Returns what makes them.
 *
 * @param {Update} update
 * @param {Node[]} oldNodes
 */
export function planMoves(update, oldNodes) {
  const { target, host, next, whole } = update;
  const plan = new MovePlan(update, oldNodes, whole ? dom.nextSibling(target) : null);
  plan.place(HOST, next.roots);
  const records = new Set(next.all);
  /** @param {Token} token */
  const liveNode = (token) =>
    /** @type {Node} */ (
      records.has(/** @type {TreeRecord} */ (token))
        ? /** @type {TreeRecord} */ (token).live
        : token
    );
  return () => {
    for (const { parent, record, reference } of plan.moves) {
      const put = record.live ? moveNode : insertNew;
      record.live ??= dom.clone(record.node, record.opaque);
      const container = parent === HOST ? host : content(liveNode(/** @type {Token} */ (parent)));
      put(container, record.live, reference && liveNode(reference));
    }
  };
}
