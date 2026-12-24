// The two trees of a morph: how nodes are read, and what identifies them.
import { ISLAND, KEY, RESOURCE, ROOT } from "./attributes.js";
import { dom } from "./dom.js";
import { rememberFolds } from "./folds.js";
import { isBoundary } from "./resources.js";

export const HTML = "http://www.w3.org/1999/xhtml";

/**
 * One node of a tree. `ids` are its identities within its `scope`; `match` is the
 * live node it corresponds to, and `live` what will stand in the document for it.
 *
 * @typedef {{ node: Node, ids: string[], own: Ownership | null, scope: Ownership[],
 *   children: TreeRecord[], opaque: boolean, match: TreeRecord | null,
 *   live: Node | null }} TreeRecord
 */
/** @typedef {[kind: string, name: string | null, key?: string | null]} Ownership */
/**
 * @typedef {{ roots: TreeRecord[], all: TreeRecord[], byNode: Map<Node, TreeRecord>,
 *   identities: Map<string, TreeRecord>, repeated: Set<string> }} Tree
 */

/**
 * @param {string} message
 * @returns {never}
 */
export function fail(message) {
  throw new Error(`hemx Morph: ${message}`);
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {Node | null | undefined} node
 * @param {K} name
 * @returns {node is HTMLElementTagNameMap[K]}
 */
export const is = (node, name) =>
  dom.element(node) && dom.namespaceURI(node) === HTML && dom.localName(node) === name;

/** @param {Node} node */
export const content = (node) => (is(node, "template") ? node.content : node);

/** @param {Node} node */
export const contents = (node) => dom.childNodes(content(node));

/** @param {Node} context */
export function inertDocument(context) {
  const doc = dom.ownerDocument(context) ?? document;
  return doc.implementation.createHTMLDocument("");
}

/**
 * @param {Element} target
 * @param {Element} source
 * @param {string | null} [except] an attribute that is settled elsewhere
 */
export function copyAttributes(target, source, except = null) {
  const wanted = dom.attributes(source).filter(({ localName }) => localName !== except);
  /**
   * @param {Attr} one
   * @param {Attr} other
   */
  const isSame = (one, other) =>
    one.namespaceURI === other.namespaceURI && one.localName === other.localName;
  for (const attr of dom.attributes(target)) {
    if (attr.localName !== except && !wanted.some((next) => isSame(next, attr))) {
      dom.removeAttributeNS(target, attr.namespaceURI, attr.localName);
    }
  }
  for (const attr of wanted) {
    const previous = dom.attributes(target).find((old) => isSame(old, attr));
    if (previous?.value !== attr.value || previous.name !== attr.name) {
      dom.setAttributeNS(target, attr.namespaceURI, attr.name, attr.value);
    }
  }
}

/**
 * @param {Element} context
 * @param {string} html
 */
export function parseBox(context, html) {
  // A separate document has no custom-element registry. Unlike a contextual
  // fragment, innerHTML also gives scripts the non-executing parsing path.
  const doc = inertDocument(context);
  const box = doc.createElementNS(dom.namespaceURI(context), dom.localName(context));
  copyAttributes(box, context);
  dom.setHTML(box, html);
  return box;
}

/**
 * @param {Element} context
 * @param {string} html
 */
export function parseNodes(context, html) {
  const nodes = contents(parseBox(context, html));
  for (const node of nodes) {
    dom.remove(node);
    rememberFolds(node);
  }
  return nodes;
}

/**
 * @param {Node} a
 * @param {Node} b
 * @param {boolean} [ownRoot]
 */
export function compatible(a, b, ownRoot = false) {
  if (dom.nodeType(a) !== dom.nodeType(b)) {
    return false;
  }
  if (!(dom.element(a) && dom.element(b))) {
    return true;
  }
  if (dom.namespaceURI(a) !== dom.namespaceURI(b) || dom.localName(a) !== dom.localName(b)) {
    return false;
  }
  if (
    ((is(a, "input") && is(b, "input")) || (is(a, "select") && is(b, "select"))) &&
    a.type !== b.type
  ) {
    return false;
  }
  // A boundary cannot become an ordinary element, or a differently owned
  // boundary, just because it occupies the same position.
  return ownRoot || [ROOT, ISLAND].every((name) => dom.attr(a, name) === dom.attr(b, name));
}

/**
 * @param {TreeRecord} a
 * @param {TreeRecord} b
 */
export const sameOwnership = (a, b) => JSON.stringify(a.own) === JSON.stringify(b.own);

/**
 * @param {Node} node
 * @returns {Ownership | null}
 */
function ownership(node) {
  const resource = dom.attr(node, RESOURCE);
  const key = dom.attr(node, KEY);
  return resource !== null || key !== null ? ["resource", resource, key] : null;
}

/**
 * Every identity of a node: as a resource, by `id`, and as a named island.
 *
 * @param {Node} node
 * @param {Ownership | null} own
 * @param {Ownership[]} scope
 */
function identitiesOf(node, own, scope) {
  const inside = own ? [...scope, own] : scope;
  const id = dom.attr(node, "id");
  const island = dom.attr(node, ISLAND);
  return [
    ...(own ? [JSON.stringify([scope, own])] : []),
    ...(id ? [JSON.stringify([inside, ["id", id]])] : []),
    ...(island ? [JSON.stringify([inside, ["island", island]])] : []),
  ];
}

/**
 * @param {Tree} tree
 * @param {TreeRecord} record
 */
function addToIndex(tree, record) {
  tree.all.push(record);
  tree.byNode.set(record.node, record);
  for (const [index, identity] of record.ids.entries()) {
    // A resource may render more than once in a scope, such as one form per
    // action of a row. It then names no single node; only an effect that
    // addresses it is an error, where the runtime reports it.
    const isResource = record.own !== null && index === 0;
    if (tree.identities.has(identity)) {
      if (!isResource) {
        fail(`duplicate explicit identity ${identity}`);
      }
      tree.repeated.add(identity);
    }
    tree.identities.set(identity, record);
  }
}

/**
 * @param {Node[]} nodes
 * @param {Node | null} transparentRoot the root this operation owns
 */
export function indexTree(nodes, transparentRoot) {
  /** @type {Tree} */
  const tree = {
    roots: [],
    all: [],
    byNode: new Map(),
    identities: new Map(),
    repeated: new Set(),
  };
  /**
   * @param {Node} node
   * @param {Ownership[]} scope
   * @param {number[]} path
   * @returns {TreeRecord}
   */
  const visit = (node, scope, path) => {
    const own = ownership(node);
    const ids = identitiesOf(node, own, scope);
    const opaque = isBoundary(node) && node !== transparentRoot;
    /** @type {TreeRecord} */
    const record = {
      node,
      ids,
      own,
      scope,
      children: [],
      opaque,
      match: null,
      live: null,
    };
    addToIndex(tree, record);
    if (!opaque) {
      const inside = own ? [...scope, own] : scope;
      // Template contents form a different tree, not an empty element and not
      // a pool of identities available to the containing live document.
      /** @type {Ownership[]} */
      const inner = is(node, "template")
        ? [...inside, ["template", ids[0] ?? JSON.stringify(path)]]
        : inside;
      const start = own ? [] : path;
      record.children = contents(node).map((child, i) => visit(child, inner, [...start, i]));
    }
    return record;
  };
  tree.roots = nodes.map((node, i) => visit(node, [], [i]));
  return tree;
}

/**
 * A resource repeated in a scope of either tree corresponds in both like
 * unmarked nodes: by position.
 *
 * @param {Tree} tree
 * @param {Set<string>} repeated
 */
export function matchByPosition(tree, repeated) {
  if (repeated.size === 0) {
    return;
  }
  for (const identity of repeated) {
    tree.identities.delete(identity);
  }
  for (const record of tree.all) {
    record.ids = record.ids.filter((identity) => !repeated.has(identity));
  }
}
