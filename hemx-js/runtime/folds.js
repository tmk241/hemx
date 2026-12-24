// Whether a <details> or <dialog> is open belongs to the person, as what a field
// holds does. The one attribute `open` says both what the server rendered and what
// became of it since, so what the server said last is remembered here.
import { answering, arriving } from "./answering.js";
import { ACTION } from "./attributes.js";
import { dom } from "./dom.js";
import { is } from "./morph-tree.js";

/** @typedef {import("./morph-tree.js").TreeRecord} TreeRecord */

const PARAM = "data-hemx-param-";

/**
 * The folds that the server's markup last said were open.
 *
 * @type {WeakSet<Node>}
 */
const saidOpen = new WeakSet();

/**
 * @param {Node | null | undefined} node
 * @returns {node is HTMLDetailsElement | HTMLDialogElement}
 */
export const isFold = (node) => is(node, "details") || is(node, "dialog");

/**
 * Remember what the server says of the folds in content that comes in as it
 * rendered it, before anybody can open or close them.
 *
 * @param {Node} node
 */
export function rememberFolds(node) {
  for (const el of [node, ...dom.query(node, "details[open], dialog[open]")]) {
    if (isFold(el) && dom.has(el, "open")) {
      saidOpen.add(el);
    }
  }
}

/**
 * The nearest fold around what a person pressed. With the answer that press is
 * over: a question is settled, a form is sent. A fold's own summary is no such
 * press, also where the fold itself is the trigger: it only opens and closes it.
 *
 * @param {Element} pressed
 */
export function foldAround(pressed) {
  if (isFold(pressed)) {
    return null;
  }
  /** @type {Element | null} */
  let node = pressed;
  while (node && !isFold(node)) {
    if (is(node, "summary")) {
      return null;
    }
    node = dom.parentElement(node);
  }
  return node;
}

/**
 * What each form and trigger in a fold would do: where it sends, and the fields
 * that nobody sees, which name the item it is about.
 *
 * @param {Element} fold
 */
const deeds = (fold) =>
  dom.query(fold, `form, [${ACTION}]`).map((el) => {
    const fields = dom.query(el, "input[type=hidden], button[name]");
    const named = fields.map((field) => [dom.attr(field, "name"), dom.attr(field, "value")]);
    const own = dom.attributes(el).filter(({ name }) => name.startsWith(PARAM));
    const params = own.map(({ name, value }) => [name, value]);
    return JSON.stringify([dom.attr(el, "action"), named, params]);
  });

/**
 * Whether a fold that corresponds only by position is now about something else. An
 * open question about one item must not become the question about another, only
 * because items came, went or changed places.
 *
 * @param {TreeRecord} record
 * @param {Element} live
 */
function asksElse({ node, ids }, live) {
  if (ids.length > 0 || !dom.has(live, "open")) {
    return false;
  }
  const before = new Set(deeds(live));
  const after = deeds(/** @type {Element} */ (node));
  return before.size > 0 && after.length > 0 && !after.some((deed) => before.has(deed));
}

/**
 * @param {HTMLDetailsElement | HTMLDialogElement} fold
 * @param {boolean} isOpen
 */
function setOpen(fold, isOpen) {
  if (dom.has(fold, "open") === isOpen) {
    return;
  }
  if (isOpen) {
    dom.setAttribute(fold, "open", "");
  } else if (is(fold, "dialog")) {
    // Without its attribute alone a modal dialog would be out of sight and still
    // keep the rest of the page from being used.
    dom.closeDialog(fold);
  } else {
    dom.removeAttribute(fold, "open");
  }
}

/**
 * Decide for every fold that stays, before the first change, whether it is left
 * as it is or becomes what the server renders. Returns what carries it out.
 *
 * Only a fold in the document was a person's to open, not one in a template.
 *
 * @param {TreeRecord[]} records
 */
export function planFolds(records) {
  return records.flatMap((record) => {
    const { node, match, opaque } = record;
    const live = match?.node;
    if (opaque || !isFold(live)) {
      return [];
    }
    const says = dom.has(node, "open");
    const isPersons =
      saidOpen.has(live) === says &&
      dom.isConnected(live) &&
      !(arriving() || live === answering?.fold || asksElse(record, live));
    return [
      () => {
        if (says) {
          saidOpen.add(live);
        } else {
          saidOpen.delete(live);
        }
        if (!isPersons) {
          setOpen(live, says);
        }
      },
    ];
  });
}
