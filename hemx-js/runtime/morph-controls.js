// What a person did in a control survives an update that brings nothing new for
// it: the server's default is unchanged, or the response renders just what its
// own request submitted, so whatever was typed since is newer than that.
import { submitted } from "./answering.js";
import { dom } from "./dom.js";
import { fail, is } from "./morph-tree.js";

/** @typedef {import("./morph-tree.js").Tree} Tree */
/** @typedef {import("./morph-tree.js").TreeRecord} TreeRecord */

/** Restores one control once the update is in place. @typedef {() => void} Finish */

const resetForm = HTMLFormElement.prototype.reset;

/**
 * @param {HTMLInputElement} live
 * @param {HTMLInputElement} source
 * @param {(node: Node) => boolean} isGrouped
 * @returns {Finish}
 */
function finishInput(live, source, isGrouped) {
  const sent = submitted(live);
  const isValueKept = live.defaultValue === source.defaultValue || sent?.value === source.value;
  const value = isValueKept ? live.value : source.value;
  const isCheckKept =
    live.defaultChecked === source.defaultChecked || sent?.checked === source.defaultChecked;
  const checked = isCheckKept ? live.checked : source.defaultChecked;
  return () => {
    if (live.type !== "file" && live.value !== value) {
      live.value = value;
    }
    // Named radios are reconciled together after all associations settle.
    const isAlone = live.type === "checkbox" || (live.type === "radio" && !isGrouped(live));
    if (isAlone && live.checked !== checked) {
      live.checked = checked;
    }
  };
}

/**
 * @param {HTMLTextAreaElement} live
 * @param {HTMLTextAreaElement} source
 * @returns {Finish}
 */
function finishTextarea(live, source) {
  const after = source.defaultValue;
  const isKept = live.defaultValue === after || submitted(live)?.value === after;
  const value = isKept ? live.value : after;
  return () => {
    // defaultValue is text content, so this must follow child reconciliation.
    if (live.defaultValue !== after) {
      live.defaultValue = after;
    }
    if (live.value !== value) {
      live.value = value;
    }
  };
}

/**
 * The options a select has chosen before anybody touched it.
 *
 * @param {HTMLSelectElement} select
 * @param {Document} doc
 */
function defaultOptions(select, doc) {
  // importNode into the inert document avoids constructing registered custom
  // descendants while preflight is still in progress.
  const clone = doc.importNode(select, true);
  dom.removeAttribute(clone, "form");
  const form = doc.createElement("form");
  dom.insertBefore(form, clone, null);
  resetForm.call(form);
  const chosen = Array.from(clone.options, (option) => option.selected);
  return Array.from(select.options).filter((_, index) => chosen[index]);
}

/** @typedef {{ option: HTMLOptionElement, value: string }} Choice */

/** @param {HTMLOptionElement[]} options */
const choices = (options) => options.map((option) => ({ option, value: option.value }));

/** @param {TreeRecord[]} children @returns {boolean} */
const hasBoundary = (children) =>
  children.some((child) => child.opaque || hasBoundary(child.children));

/**
 * Which incoming options end up chosen.
 *
 * @param {HTMLSelectElement | null} live
 * @param {HTMLSelectElement} source
 * @param {Tree} next
 */
function chosenOptions(live, source, next) {
  const doc = dom.ownerDocument(source) ?? document;
  const after = defaultOptions(source, doc);
  if (live?.multiple !== source.multiple) {
    return after;
  }
  /**
   * @param {Choice[]} some
   * @param {HTMLOptionElement} incoming
   */
  const includes = (some, incoming) =>
    some.some(
      ({ option, value }) =>
        option === next.byNode.get(incoming)?.match?.node && value === incoming.value,
    );
  /** @param {Choice[] | undefined} some */
  const isRendered = (some) =>
    some?.length === after.length && after.every((option) => includes(some, option));
  // Unchanged defaults, or exactly what the answered request had submitted.
  const isKept =
    isRendered(choices(defaultOptions(live, doc))) || isRendered(submitted(live)?.selected);
  const now = choices(Array.from(live.options).filter((option) => option.selected));
  return isKept ? Array.from(source.options).filter((option) => includes(now, option)) : after;
}

/**
 * @param {TreeRecord} record
 * @param {HTMLSelectElement} source
 * @param {Tree} next
 * @returns {Finish}
 */
function finishSelect(record, source, next) {
  if (hasBoundary(record.children)) {
    fail("select options cross an opaque ownership boundary");
  }
  const before = record.match?.node;
  const chosen = chosenOptions(is(before, "select") ? before : null, source, next);
  return () => {
    const select = /** @type {HTMLSelectElement} */ (record.live);
    const wanted = new Set(chosen.map((option) => next.byNode.get(option)?.live));
    for (const option of Array.from(select.options)) {
      const isWanted = wanted.has(option);
      if (option.selected && !isWanted) {
        option.selected = false;
      }
    }
    for (const option of Array.from(select.options)) {
      if (wanted.has(option) && !option.selected) {
        option.selected = true;
      }
    }
    if (wanted.size === 0 && select.selectedIndex !== -1) {
      select.selectedIndex = -1;
    }
  };
}

/**
 * Read every control before the first change. `isGrouped` tells, afterwards,
 * whether a radio belongs to a group that is settled as one.
 *
 * @param {TreeRecord[]} records
 * @param {Tree} next
 * @param {(node: Node) => boolean} isGrouped
 */
export function planControls(records, next, isGrouped) {
  return records.flatMap((record) => {
    const { node, match, opaque } = record;
    const live = match?.node;
    if (opaque) {
      return [];
    }
    if (is(node, "input") && is(live, "input")) {
      return [finishInput(live, node, isGrouped)];
    }
    if (is(node, "textarea") && is(live, "textarea")) {
      return [finishTextarea(live, node)];
    }
    return is(node, "select") ? [finishSelect(record, node, next)] : [];
  });
}
