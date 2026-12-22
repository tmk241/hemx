// Radio groups span a whole tree, by name and form. An update may bring, take or
// rename members anywhere in it, so each touched group is settled as one.
import { submitted } from "./answering.js";
import { ISLAND, ROOT } from "./attributes.js";
import { dom } from "./dom.js";
import { content, fail, is } from "./morph-tree.js";
import { rootOf } from "./resources.js";

/** @typedef {import("./morph-tree.js").TreeRecord} TreeRecord */
/** @typedef {import("./morph-moves.js").Token} Token */
/** @typedef {import("./morph.js").Update} Update */

/**
 * One node of a tree as it stands or will stand: `source` tells what it is.
 *
 * @typedef {{ token: Token, source: Node, record: TreeRecord | null, outer: View | null }} View
 */

/**
 * @typedef {{ token: Token, record: TreeRecord | null, value: string, checked: boolean,
 *   defaultChecked: boolean, owned: boolean, key: object }} Radio
 */

/** @typedef {{ radios: Radio[], choice: Radio | null }} Group */

const RADIO = "input[type=radio i]";

/** @param {Node} node */
const hasRadio = (node) =>
  (dom.element(node) && dom.matches(node, RADIO)) || dom.query(node, RADIO).length > 0;

/** @param {TreeRecord} record */
const tokenOf = (record) => record.match?.node ?? record;

/**
 * One key per form and name; a radio without a name is a group of its own.
 */
function groupKeys() {
  /** @type {Map<Token | null, Map<string, object>>} */
  const byForm = new Map();
  /**
   * @param {Token | null} form
   * @param {string} name
   * @param {Token} token
   */
  return (form, name, token) => {
    const association = name ? form : token;
    const names = byForm.get(association) ?? new Map();
    byForm.set(association, names);
    const key = names.get(name) ?? {};
    names.set(name, key);
    return key;
  };
}

/**
 * @param {View} view
 * @param {(view: View) => boolean} fits
 */
function closestView(view, fits) {
  /** @type {View | null} */
  let current = view;
  while (current && !fits(current)) {
    current = current.outer;
  }
  return current;
}

/**
 * The live tree in document order. Template contents belong to a separate tree
 * and have no connected peers.
 *
 * @param {Node} node
 * @param {View | null} outer
 * @returns {View[]}
 */
function liveViews(node, outer) {
  /** @type {View} */
  const view = { token: node, source: node, record: null, outer };
  return [view, ...dom.childNodes(node).flatMap((child) => liveViews(child, view))];
}

/**
 * The same tree once the update is in place.
 *
 * @param {Update} update
 * @param {Node} tree
 */
function finalViews({ target, host, incoming, whole }, tree) {
  /**
   * @param {TreeRecord[]} records
   * @param {View | null} outer
   */
  const visitRecords = (records, outer) =>
    records.flatMap((record) => visit(record.match?.node ?? record.node, record, outer));
  /**
   * @param {TreeRecord} record
   * @param {View | null} outer
   * @returns {View[]}
   */
  const visitUpdated = (record, outer) => {
    const { node, children } = record;
    /** @type {View} */
    const view = { token: tokenOf(record), source: node, record, outer };
    // The template element is present, but its content is not in this tree.
    return is(node, "template") ? [view] : [view, ...visitRecords(children, view)];
  };
  /**
   * @param {Node} node
   * @param {TreeRecord | null} record
   * @param {View | null} outer
   * @returns {View[]}
   */
  const visit = (node, record, outer) => {
    if (record && !record.opaque) {
      return visitUpdated(record, outer);
    }
    if (whole && node === target && !record) {
      return visitRecords(incoming, outer);
    }
    /** @type {View} */
    const view = { token: record ? tokenOf(record) : node, source: node, record, outer };
    const isHost = !(whole || record) && node === host;
    const inside = isHost
      ? visitRecords(incoming, view)
      : dom.childNodes(node).flatMap((child) => visit(child, null, view));
    return [view, ...inside];
  };
  return visit(tree, null, null);
}

/**
 * The form a radio will belong to.
 *
 * @param {View} view
 * @param {Map<string, View>} byId
 */
function formOf(view, byId) {
  const id = dom.attr(view.source, "form");
  const form =
    id === null
      ? view.outer && closestView(view.outer, ({ source }) => is(source, "form"))
      : (byId.get(id) ?? null);
  return form && is(form.source, "form") ? form.token : null;
}

/** @param {View[]} views */
function viewsById(views) {
  /** @type {Map<string, View>} */
  const byId = new Map();
  for (const view of views) {
    const id = dom.attr(view.source, "id");
    if (id && !byId.has(id)) {
      byId.set(id, view);
    }
  }
  return byId;
}

/** @param {Radio[]} radios */
function byKey(radios) {
  /** @type {Map<object, Radio[]>} */
  const groups = new Map();
  for (const radio of radios) {
    const group = groups.get(radio.key) ?? [];
    group.push(radio);
    groups.set(radio.key, group);
  }
  return groups;
}

/** Every radio of the tree before and after an update. */
class RadioScan {
  /**
   * @param {Update} update
   * @param {Node} tree
   */
  constructor(update, tree) {
    this.update = update;
    const keyOf = groupKeys();
    const { target, incoming, whole } = update;
    const owner = rootOf(target);
    const [host] = incoming;
    const isNewOwner = whole && host !== undefined && dom.has(host.node, ROOT);
    this.before = this.radios(liveViews(tree, null), owner, ({ source, token }) =>
      keyOf(/** @type {HTMLInputElement} */ (source).form, nameOf(source), token),
    );
    const views = finalViews(update, tree);
    const byId = viewsById(views);
    this.after = this.radios(views, isNewOwner ? tokenOf(host) : owner, (view) =>
      keyOf(formOf(view, byId), nameOf(view.source), view.token),
    );
  }

  /**
   * @param {View[]} views
   * @param {Token | null} owner
   * @param {(view: View) => object} keyOf
   * @returns {Radio[]}
   */
  radios(views, owner, keyOf) {
    return views.flatMap((view) => {
      const { source, token, record } = view;
      if (!is(source, "input") || source.type !== "radio") {
        return [];
      }
      const { value, checked, defaultChecked } = source;
      const owned = this.isOwned(view, owner);
      return [{ token, record, value, checked, defaultChecked, owned, key: keyOf(view) }];
    });
  }

  /**
   * @param {View} view
   * @param {Token | null} owner
   */
  isOwned(view, owner) {
    const boundary = closestView(
      view,
      ({ source }) => dom.has(source, ROOT) || dom.has(source, ISLAND),
    );
    if (boundary) {
      return dom.has(boundary.source, ROOT) && boundary.token === owner;
    }
    const { whole, host, target } = this.update;
    return owner === null || !(whole || host === target);
  }

  /**
   * The groups this update may change. A fresh opaque subtree may introduce a
   * checked radio that unchecks an existing peer even though no owned input was
   * itself reconciled. Likewise, deleting an opaque member changes a surviving
   * group's defaults.
   */
  touched() {
    const { old } = this.update;
    const before = new Map(this.before.map((radio) => [radio.token, radio]));
    const after = new Map(this.after.map((radio) => [radio.token, radio]));
    const keysBefore = new Set(this.before.map(({ key }) => key));
    const keysAfter = new Set(this.after.map(({ key }) => key));
    /** @type {Set<object>} */
    const touched = new Set();
    for (const { token, key } of this.before) {
      const record = old.byNode.get(/** @type {Node} */ (token));
      const isGone = !after.has(token) && keysAfter.has(key);
      if (isGone || (record && !record.opaque)) {
        touched.add(key);
      }
    }
    for (const { token, key, record } of this.after) {
      const was = before.get(token);
      const isNew = !was && keysBefore.has(key);
      if (isNew || (record && !record.opaque)) {
        touched.add(key);
      }
      if (was && was.key !== key) {
        touched.add(was.key).add(key);
      }
    }
    return touched;
  }
}

/** @param {Node} source */
const nameOf = (source) => (is(source, "input") ? source.name : "");

/**
 * @param {Radio[]} some
 * @param {Radio[]} others
 * @param {(radio: Radio) => string | undefined} readValue
 */
const areSame = (some, others, readValue) =>
  some.length === others.length &&
  some.every(
    (radio, i) => radio.token === others[i]?.token && readValue(radio) === others[i].value,
  );

/**
 * The radio that ends up checked: the person's choice while the server's default
 * is unchanged, or when the response checks exactly what its own request
 * submitted (also nothing); else the server's.
 *
 * @param {Radio[]} before
 * @param {Radio[]} after
 */
function choose(before, after) {
  /** @param {Radio} radio */
  const sentOf = (radio) => submitted(/** @type {Node} */ (radio.token));
  const defaults = after.filter((radio) => radio.defaultChecked);
  const defaultsBefore = before.filter((radio) => radio.defaultChecked);
  const isUnchanged =
    before.length > 0 && areSame(defaultsBefore, defaults, (radio) => radio.value);
  const sent = before.filter((radio) => sentOf(radio)?.checked);
  const isEchoed = before.some(sentOf) && areSame(sent, defaults, (radio) => sentOf(radio)?.value);
  const chosen = isUnchanged || isEchoed ? before.find((radio) => radio.checked) : defaults.at(-1);
  return (
    after.find((radio) => radio.token === chosen?.token && radio.value === chosen.value) ?? null
  );
}

/**
 * @param {Update} update
 * @returns {Group[]}
 */
export function planRadios(update) {
  const tree = dom.getRootNode(update.host);
  // Groups can only change when a radio exists before or after the update.
  // Skip the whole-tree plan when none does; the native query is cheap.
  if (!(hasRadio(tree) || update.incoming.some((record) => hasRadio(record.node)))) {
    return [];
  }
  const scan = new RadioScan(update, tree);
  const groupsBefore = byKey(scan.before);
  const groupsAfter = byKey(scan.after);
  return Array.from(scan.touched(), (key) => {
    const before = groupsBefore.get(key) ?? [];
    const radios = groupsAfter.get(key) ?? [];
    // No update may silently change a group spanning ownership boundaries.
    if ([...before, ...radios].some((radio) => !radio.owned)) {
      fail("radio group crosses another root or island");
    }
    return { radios, choice: choose(before, radios) };
  });
}

/**
 * Each retained template content is a separate native tree, including its radio
 * groups. It must not share a group with the containing document.
 *
 * @param {Update} update
 */
export const planTemplateRadios = (update) =>
  update.next.all.flatMap(({ node, match, opaque, children }) =>
    match && !opaque && is(node, "template")
      ? planRadios({
          ...update,
          target: /** @type {Element} */ (match.node),
          host: content(match.node),
          incoming: children,
          whole: false,
        })
      : [],
  );

/** @param {Radio} radio */
const liveRadio = ({ record, token }) =>
  /** @type {HTMLInputElement} */ (record ? record.live : token);

/** @param {Group[]} groups */
export function finishRadios(groups) {
  for (const { radios, choice } of groups) {
    for (const radio of radios.filter((one) => one !== choice).map(liveRadio)) {
      if (radio.checked) {
        radio.checked = false;
      }
    }
    if (choice && !liveRadio(choice).checked) {
      liveRadio(choice).checked = true;
    }
  }
}
