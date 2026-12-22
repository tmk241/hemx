// Resource references are exact metadata, not selectors or first-match queries.
import { ACTION, COLLECTION, ISLAND, KEY, RESOURCE, ROOT } from "./attributes.js";
import { dom } from "./dom.js";

/** @typedef {import("./hemx.d.ts").ResourceRef} ResourceRef */
/** @typedef {import("./hemx.d.ts").ResourceId} ResourceId */

/**
 * @param {Node | null | undefined} node
 * @returns {Element | null}
 */
export function rootOf(node) {
  for (let el = node ?? null; el; el = dom.parentElement(el)) {
    if (dom.has(el, ROOT)) {
      return /** @type {Element} */ (el);
    }
    if (dom.has(el, ISLAND)) {
      return null;
    }
  }
  return null;
}

/**
 * Whether `node` begins a root or an island of its own.
 *
 * @param {Node | null} node
 */
export const isBoundary = (node) => dom.has(node, ROOT) || dom.has(node, ISLAND);

/**
 * Every node in `scope`; with `owned`, without nested roots and islands.
 *
 * @param {Node | null | undefined} scope
 * @param {(el: Element) => void} visit
 * @param {boolean} owned
 */
function walk(scope, visit, owned) {
  if (!scope || (owned && dom.has(scope, ISLAND) && !dom.has(scope, ROOT))) {
    return;
  }
  /** @type {Node[]} */
  const stack = [scope];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (owned && node !== scope && isBoundary(node)) {
      continue;
    }
    if (dom.element(node)) {
      visit(node);
    }
    for (const child of dom.childNodes(node).reverse()) {
      stack.push(child);
    }
  }
}

/**
 * @param {Node} scope
 * @param {(el: Element) => void} visit
 */
export const forEachElement = (scope, visit) => walk(scope, visit, false);

/**
 * @param {Node | null} scope
 * @param {(el: Element) => void} visit
 */
export const forEachOwned = (scope, visit) => walk(scope, visit, true);

/**
 * @param {Element} node
 * @param {Node} scope
 */
function isOwned(node, scope) {
  /** @type {Element | null} */
  let el = node;
  while (el && el !== scope) {
    if (isBoundary(el)) {
      return false;
    }
    el = dom.parentElement(el);
  }
  return true;
}

/**
 * The same owned set as forEachOwned for one selector, in document order. The
 * engine finds candidates; explicit ancestry keeps nested roots and islands out.
 *
 * @param {Node | null} scope
 * @param {string} selector
 * @returns {Element[]}
 */
export function select(scope, selector) {
  if (!scope || (dom.has(scope, ISLAND) && !dom.has(scope, ROOT))) {
    return [];
  }
  const own = dom.element(scope) && dom.matches(scope, selector) ? [scope] : [];
  return [...own, ...dom.query(scope, selector).filter((node) => isOwned(node, scope))];
}

/**
 * @param {Node | null} scope
 * @param {(el: Element) => boolean} predicate
 */
export function elements(scope, predicate) {
  /** @type {Element[]} */
  const found = [];
  forEachOwned(scope, (node) => {
    if (predicate(node)) {
      found.push(node);
    }
  });
  return found;
}

/**
 * @param {Element[]} nodes
 * @param {string} description
 */
function unique(nodes, description) {
  const found = [...new Set(nodes)];
  if (found.length > 1) {
    throw new Error(`hemx ambiguous ${description}`);
  }
  return found[0] ?? null;
}

/**
 * @param {Node} node
 * @param {string} name
 * @param {string | number} value
 */
export const attrEquals = (node, name, value) => dom.attr(node, name) === String(value);

/**
 * @param {Node} scope
 * @param {ResourceId} resource
 */
function bindings(scope, resource) {
  const marker = resource.kind === "handle" ? ACTION : RESOURCE;
  return select(scope, dom.attrSelector(marker, resource.id));
}

/**
 * @param {Element} node
 * @param {Node} scope
 */
export function nearestKey(node, scope) {
  /** @type {Element | null} */
  let current = node;
  while (current) {
    const key = dom.attr(current, KEY);
    if (key !== null) {
      return key;
    }
    if (current === scope || isBoundary(current)) {
      break;
    }
    current = dom.parentElement(current);
  }
  return null;
}

/**
 * @param {Element} node
 * @param {Node} scope
 */
function collectionOwner(node, scope) {
  let current = dom.parentElement(node);
  while (current) {
    if (dom.has(current, COLLECTION)) {
      return current;
    }
    if (current === scope || dom.has(current, KEY) || isBoundary(current)) {
      break;
    }
    current = dom.parentElement(current);
  }
  return null;
}

/**
 * @param {Node} scope
 * @param {Element[]} containers
 * @param {string} key
 */
function collectionRows(scope, containers, key) {
  const owners = new Set(containers);
  return select(scope, dom.attrSelector(KEY, key)).filter((node) => {
    const owner = collectionOwner(node, scope);
    return owner !== null && owners.has(owner);
  });
}

/**
 * A key on a Rows target scopes one collection instance; row keys never
 * participate in finding the collection itself.
 *
 * @param {Node} scope
 * @param {ResourceRef} ref
 */
export function collectionTarget(scope, ref) {
  if (ref.resource.kind !== "slot" || (ref.scope && ref.scope.kind !== "key")) {
    throw new Error("hemx Rows require a slot destination");
  }
  const bound = bindings(scope, ref.resource);
  const containers = bound.filter((node) => dom.has(node, COLLECTION));
  if (bound.length > 0 && containers.length === 0) {
    throw new Error("hemx Rows require data-hemx-collection");
  }
  const key = ref.scope?.value;
  const matches =
    key === undefined ? containers : containers.filter((node) => nearestKey(node, scope) === key);
  return unique(matches, `collection destination ${ref.resource.id}`);
}

/**
 * @param {Node} scope
 * @param {ResourceRef} ref
 */
export function fieldTargets(scope, ref) {
  if (ref.resource.kind !== "form" || ref.scope?.kind !== "field") {
    throw new Error("hemx field scope requires a form resource");
  }
  const form = unique(bindings(scope, ref.resource), `form resource ${ref.resource.id}`);
  if (!form) {
    return [];
  }
  const named = dom.attrSelector("name", ref.scope.value);
  if (!(form instanceof HTMLFormElement)) {
    return select(form, named);
  }
  /** @type {Set<Element>} */
  const controls = new Set(dom.formControls(form));
  return select(scope, named).filter(
    (node) =>
      controls.has(node) ||
      (node instanceof HTMLInputElement && node.type === "image" && node.form === form),
  );
}

/**
 * @param {Node} scope
 * @param {ResourceRef} ref
 */
export function targetFor(scope, ref) {
  if (ref.scope?.kind === "field") {
    return unique(fieldTargets(scope, ref), `form field ${ref.scope.value}`);
  }
  const all = bindings(scope, ref.resource);
  const containers = all.filter((node) => dom.has(node, COLLECTION));
  if (ref.scope) {
    const key = ref.scope.value;
    const matches =
      containers.length > 0 && ref.resource.kind === "slot"
        ? collectionRows(scope, containers, key)
        : all.filter((node) => nearestKey(node, scope) === key);
    return unique(matches, `keyed resource ${ref.resource.id}/${key}`);
  }
  return unique(containers.length > 0 ? containers : all, `resource ${ref.resource.id}`);
}
