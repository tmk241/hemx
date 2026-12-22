// Inserted markup joins native radio groups by name and form owner, and a
// checked radio unchecks its peers. Like Morph, fresh content must not make a
// group span owners: once inserted, every member, live or fresh, must belong
// to the same root or island.
import { dom } from "./dom.js";
import { forEachElement, isBoundary } from "./resources.js";

/**
 * `nodes` are about to be inserted into `parent`; live content inside
 * `leaving` is about to go.
 *
 * @typedef {{ parent: Node, nodes: Node[], leaving: Element[] }} Insertion
 */

/** @param {Element} el */
const isNamedRadio = (el) =>
  dom.localName(el) === "input" &&
  dom.attr(el, "type")?.toLowerCase() === "radio" &&
  Boolean(dom.attr(el, "name"));

/** @param {Element} el */
const isForm = (el) => dom.localName(el) === "form";

/**
 * @param {Insertion} insertion
 * @param {Element} el
 */
const isLeaving = ({ leaving }, el) => leaving.some((node) => dom.contains(node, el));

/**
 * The nearest fitting element once inserted: up through the fresh markup, then
 * from the insertion parent; live elements simply use their own ancestors.
 *
 * @param {Insertion} insertion
 * @param {Element} el
 * @param {(el: Element) => boolean} fits
 */
function closest({ parent, nodes }, el, fits) {
  /** @type {Node | null} */
  let node = el;
  while (node) {
    if (dom.element(node) && fits(node)) {
      return node;
    }
    node = nodes.includes(node) ? parent : dom.parentElement(node);
  }
  return null;
}

/**
 * @param {Node[]} nodes
 * @param {(el: Element) => boolean} fits
 */
function findAll(nodes, fits) {
  /** @type {Element[]} */
  const found = [];
  for (const node of nodes) {
    forEachElement(node, (el) => {
      if (fits(el)) {
        found.push(el);
      }
    });
  }
  return found;
}

/**
 * The form a radio belongs to after insertion, for fresh and live radios alike:
 * a `form` attribute may name a form the fresh markup brings or a live form
 * that is leaving.
 *
 * @param {Insertion} insertion
 * @param {Element} radio
 */
function formOf(insertion, radio) {
  const id = dom.attr(radio, "form");
  if (id === null) {
    return closest(insertion, radio, isForm);
  }
  const [live] = dom.query(document, dom.attrSelector("id", id));
  const kept = live && !isLeaving(insertion, live) ? live : null;
  const [arriving = null] = findAll(insertion.nodes, (el) => dom.attr(el, "id") === id);
  if (kept && arriving) {
    throw new Error(`hemx radio form #${id} would be ambiguous`);
  }
  const named = kept ?? arriving;
  return named && isForm(named) ? named : null;
}

/** @param {Insertion} insertion */
export function checkJoinedRadios(insertion) {
  const fresh = findAll(insertion.nodes, isNamedRadio);
  for (const radio of fresh) {
    const name = dom.attr(radio, "name") ?? "";
    const form = formOf(insertion, radio);
    const owner = closest(insertion, radio, isBoundary);
    const live = dom
      .query(document, `input[type="radio"]${dom.attrSelector("name", name)}`)
      .filter((peer) => !isLeaving(insertion, peer));
    const joined = fresh.filter((other) => dom.attr(other, "name") === name);
    const peers = [...live, ...joined].filter((peer) => formOf(insertion, peer) === form);
    if (peers.some((peer) => closest(insertion, peer, isBoundary) !== owner)) {
      throw new Error("hemx radio group crosses another root or island");
    }
  }
}
