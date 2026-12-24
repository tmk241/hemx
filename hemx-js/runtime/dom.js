// Native DOM access must not consult named properties on HTMLFormElement.
// A successful control named "getAttribute" or "ownerDocument" is still data.
// Everything here is taken from the prototypes once, when the runtime loads.

const { apply } = Reflect;

/**
 * @template {object} T
 * @template {keyof T} K
 * @param {T} prototype
 * @param {K} name
 * @returns {(node: T) => T[K]}
 */
function getter(prototype, name) {
  const read = Object.getOwnPropertyDescriptor(prototype, name)?.get;
  if (!read) {
    throw new Error(`hemx needs the native ${String(name)}`);
  }
  return (node) => apply(read, node, []);
}

/**
 * @template {object} T
 * @template {keyof T} K
 * @param {T} prototype
 * @param {K} name
 * @returns {(node: T, value: T[K]) => void}
 */
function setter(prototype, name) {
  const write = Object.getOwnPropertyDescriptor(prototype, name)?.set;
  if (!write) {
    throw new Error(`hemx needs the native ${String(name)}`);
  }
  return (node, value) => apply(write, node, [value]);
}

/**
 * @template {(...args: any[]) => any} F
 * @param {F} native
 * @returns {(node: object, ...args: Parameters<F>) => ReturnType<F>}
 */
function method(native) {
  return (node, ...args) => apply(native, node, args);
}

const nodeType = getter(Node.prototype, "nodeType");
const childNodeList = getter(Node.prototype, "childNodes");
const parentNode = getter(Node.prototype, "parentNode");
const ownerDocument = getter(Node.prototype, "ownerDocument");
const attributeMap = getter(Element.prototype, "attributes");
const getAttribute = method(Element.prototype.getAttribute);
const hasAttribute = method(Element.prototype.hasAttribute);
const insertBefore = method(Node.prototype.insertBefore);
const removeChild = method(Node.prototype.removeChild);
const contains = method(Node.prototype.contains);
const matches = method(Element.prototype.matches);
const escapeCss = CSS.escape;

const ELEMENT = 1;
const DOCUMENT = 9;
const FRAGMENT = 11;

/**
 * @param {unknown} node
 * @returns {node is Element}
 */
const element = (node) =>
  node !== null && node !== undefined && nodeType(/** @type {Node} */ (node)) === ELEMENT;

/** @param {Node | null | undefined} node */
const childNodes = (node) => (node ? Array.from(childNodeList(node)) : []);

// Attribute queries run in the engine instead of visiting every node from
// script; callers still decide ownership explicitly.
const queryMethods = new Map([
  [ELEMENT, Element.prototype.querySelectorAll],
  [DOCUMENT, Document.prototype.querySelectorAll],
  [FRAGMENT, DocumentFragment.prototype.querySelectorAll],
]);

/**
 * @param {Node} scope
 * @param {string} selector
 * @returns {Element[]}
 */
function query(scope, selector) {
  const search = queryMethods.get(nodeType(scope));
  return search ? Array.from(apply(search, scope, [selector])) : [];
}

const htmlFocus = HTMLElement.prototype.focus;
const svgFocus = SVGElement.prototype.focus;
const mathFocus = typeof MathMLElement === "undefined" ? null : MathMLElement.prototype.focus;

/** @param {Element} node */
function focusOf(node) {
  if (node instanceof HTMLElement) {
    return htmlFocus;
  }
  if (node instanceof SVGElement) {
    return svgFocus;
  }
  return mathFocus && node instanceof MathMLElement ? mathFocus : null;
}

/** @typedef {(node: Node, reference: Node | null) => void} MoveBefore */

/** @param {object} prototype */
const moveBeforeOf = (prototype) =>
  /** @type {{ moveBefore?: MoveBefore }} */ (prototype).moveBefore;
const moveMethods = new Map([
  [ELEMENT, moveBeforeOf(Element.prototype)],
  [DOCUMENT, moveBeforeOf(Document.prototype)],
  [FRAGMENT, moveBeforeOf(DocumentFragment.prototype)],
]);

/** @param {Node} parent */
const canMove = (parent) => typeof moveMethods.get(nodeType(parent)) === "function";

// Without moveBefore (Safari today) a connected element can only be removed
// and inserted again. It stays the same node with its control values, but
// loses focus, selection, frame documents, playing media, open dialogs and
// popovers, and fullscreen. That loss must never happen silently, so only a
// row holding none of them may be reinserted.
const STATEFUL = "iframe, frame, embed, object, audio, video, dialog[open]";

/**
 * A selection that merely covers a row (Range.selectNode) has both ends in the
 * parent, so the ends say nothing: ask each range whether it meets the row.
 *
 * @param {Document} doc
 * @param {Element} node
 */
function holdsSelection(doc, node) {
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed) {
    return false;
  }
  return Array.from({ length: selection.rangeCount }, (_, index) =>
    selection.getRangeAt(index),
  ).some((range) => !range.collapsed && range.intersectsNode(node));
}

/** @param {Element} node */
function isOpenPopover(node) {
  try {
    return matches(node, ":popover-open");
  } catch {
    // A browser without popovers has none open.
    return false;
  }
}

/** @param {Node} node */
function holdsState(node) {
  if (!element(node)) {
    return false;
  }
  const doc = ownerDocument(node) ?? document;
  return (
    [doc.activeElement, doc.fullscreenElement].some((held) => held && contains(node, held)) ||
    holdsSelection(doc, node) ||
    matches(node, STATEFUL) ||
    query(node, STATEFUL).length > 0 ||
    [node, ...query(node, "[popover]")].some(isOpenPopover)
  );
}

const { getElementById } = Document.prototype;

export const dom = {
  /**
   * @param {string} id
   * @returns {Element | null}
   */
  byId: (id) => apply(getElementById, document, [id]),

  nodeType,
  parentNode,
  ownerDocument,
  textContent: getter(Node.prototype, "textContent"),
  nodeValue: getter(Node.prototype, "nodeValue"),
  parentElement: getter(Node.prototype, "parentElement"),
  firstChild: getter(Node.prototype, "firstChild"),
  nextSibling: getter(Node.prototype, "nextSibling"),
  isConnected: getter(Node.prototype, "isConnected"),
  localName: getter(Element.prototype, "localName"),
  namespaceURI: getter(Element.prototype, "namespaceURI"),
  classList: getter(Element.prototype, "classList"),
  formControls: getter(HTMLFormElement.prototype, "elements"),
  setHTML: setter(Element.prototype, "innerHTML"),
  setText: setter(Node.prototype, "textContent"),
  setNodeValue: setter(Node.prototype, "nodeValue"),
  setAttribute: method(Element.prototype.setAttribute),
  setAttributeNS: method(Element.prototype.setAttributeNS),
  removeAttribute: method(Element.prototype.removeAttribute),
  removeAttributeNS: method(Element.prototype.removeAttributeNS),
  replaceWith: method(Element.prototype.replaceWith),
  scrollIntoView: method(Element.prototype.scrollIntoView),
  closeDialog: method(HTMLDialogElement.prototype.close),
  clone: method(Node.prototype.cloneNode),
  getRootNode: method(Node.prototype.getRootNode),
  dispatch: method(EventTarget.prototype.dispatchEvent),
  on: method(EventTarget.prototype.addEventListener),
  insertBefore,
  removeChild,
  contains,
  matches,
  element,
  childNodes,
  query,
  canMove,

  /**
   * @param {Node | null | undefined} node
   * @param {string} name
   * @returns {string | null}
   */
  attr: (node, name) => (element(node) ? getAttribute(node, name) : null),

  /**
   * @param {Node | null | undefined} node
   * @param {string} name
   */
  has: (node, name) => element(node) && hasAttribute(node, name),

  /** @param {Node} node */
  children: (node) => childNodes(node).filter(element),

  /** @param {Element} node */
  attributes: (node) => Array.from(attributeMap(node)),

  /**
   * @param {string} name
   * @param {string | number} value
   */
  attrSelector: (name, value) => `[${name}="${escapeCss(String(value))}"]`,

  /** @param {Element} node */
  canFocus: (node) => typeof focusOf(node) === "function",

  /**
   * @param {Element} node
   * @param {FocusOptions} [options]
   */
  focus(node, options) {
    const focus = focusOf(node);
    if (!focus) {
      throw new Error("hemx target does not support native focus");
    }
    apply(focus, node, [options]);
  },

  /** @param {Node} node */
  remove(node) {
    const parent = parentNode(node);
    if (parent) {
      removeChild(parent, node);
    }
  },

  /**
   * @param {Node} parent
   * @param {Node} node
   */
  canRelocate: (parent, node) => canMove(parent) || !holdsState(node),

  /**
   * @param {Node} parent
   * @param {Node} node
   * @param {Node | null} reference
   */
  relocate(parent, node, reference) {
    const move = moveMethods.get(nodeType(parent));
    if (move) {
      apply(move, parent, [node, reference]);
    } else {
      insertBefore(parent, node, reference);
    }
  },
};
