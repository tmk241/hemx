// Which live node each incoming node corresponds to: by identity, then a
// select's options by value, then unmarked nodes by position.
import { ROOT } from "./attributes.js";
import { dom } from "./dom.js";
import { compatible, fail, is, sameOwnership } from "./morph-tree.js";

/** @typedef {import("./morph-tree.js").Tree} Tree */
/** @typedef {import("./morph-tree.js").TreeRecord} TreeRecord */

/** @param {Node} node */
const readValue = (node) => (is(node, "option") ? node.value : null);

/**
 * The options directly in a select, by value; null where a value is not unique.
 *
 * @param {TreeRecord[]} records
 */
function optionsByValue(records) {
  /** @type {Map<string, TreeRecord | null>} */
  const options = new Map();
  /** @param {TreeRecord} record */
  const visit = (record) => {
    const value = readValue(record.node);
    if (value !== null) {
      options.set(value, options.has(value) ? null : record);
    }
    if (!(record.opaque || is(record.node, "select"))) {
      record.children.forEach(visit);
    }
  };
  records.forEach(visit);
  return options;
}

/**
 * Duplicate option values are not a value-based identity. Only an unchanged
 * local position and text can supply anonymous correspondence.
 *
 * @param {TreeRecord} record
 * @param {TreeRecord} candidate
 */
const optionFits = (record, candidate) =>
  !is(record.node, "option") ||
  (readValue(candidate.node) === record.node.value &&
    dom.textContent(candidate.node) === dom.textContent(record.node));

class Matcher {
  constructor() {
    /** @type {Set<TreeRecord>} */
    this.used = new Set();
  }

  /**
   * @param {TreeRecord} record
   * @param {TreeRecord} previous
   */
  pair(record, previous) {
    if (record.match || this.used.has(previous)) {
      fail("conflicting explicit correspondence");
    }
    record.match = previous;
    record.live = previous.node;
    this.used.add(previous);
  }

  /** @param {TreeRecord} record */
  isFree(record) {
    return !this.used.has(record) && record.ids.length === 0;
  }

  /**
   * @param {TreeRecord} record
   * @param {Tree} old
   */
  matchIdentity(record, old) {
    const found = record.ids.flatMap((id) => old.identities.get(id) ?? []);
    const [previous, ...others] = new Set(found);
    if (others.length > 0) {
      fail("explicit identities refer to different old nodes");
    }
    if (previous && compatible(previous.node, record.node) && sameOwnership(previous, record)) {
      this.pair(record, previous);
    }
  }

  /**
   * @param {TreeRecord[]} incoming
   * @param {TreeRecord[]} previous
   */
  matchOptions(incoming, previous) {
    const before = optionsByValue(previous);
    for (const [value, option] of optionsByValue(incoming)) {
      const candidate = before.get(value);
      if (
        option &&
        candidate &&
        !option.match &&
        option.ids.length === 0 &&
        this.isFree(candidate) &&
        compatible(candidate.node, option.node) &&
        JSON.stringify(candidate.scope) === JSON.stringify(option.scope)
      ) {
        this.pair(option, candidate);
      }
    }
  }

  /** @param {TreeRecord} record */
  matchSelect(record) {
    if (record.match && is(record.node, "select")) {
      this.matchOptions(record.children, record.match.children);
    }
  }

  /**
   * @param {TreeRecord[]} incoming
   * @param {TreeRecord[]} previous
   */
  matchPositions(incoming, previous) {
    const available = previous.filter((record) => this.isFree(record));
    for (const record of incoming) {
      const candidate = record.ids.length === 0 && !record.match ? available.shift() : null;
      if (
        candidate &&
        compatible(candidate.node, record.node) &&
        sameOwnership(candidate, record) &&
        optionFits(record, candidate)
      ) {
        this.pair(record, candidate);
      }
      if (!record.opaque) {
        this.matchSelect(record);
        this.matchPositions(record.children, record.match?.children ?? []);
      }
    }
  }
}

/**
 * @param {import("./morph.js").Update} update
 * @param {Element} box
 */
export function correspond({ target, old, next, whole }, box) {
  const matcher = new Matcher();
  const [incoming] = next.roots;
  const [host] = old.roots;
  const ownRoot = dom.has(target, ROOT) || dom.has(box, ROOT);
  if (whole && incoming && host && compatible(target, box, ownRoot)) {
    // The caller supplied the corresponding host. Its changing attributes
    // (including id/defaults) are updates, not a request to match a sibling.
    matcher.pair(incoming, host);
  }
  for (const record of next.all) {
    if (!(whole && record === incoming)) {
      matcher.matchIdentity(record, old);
    }
  }
  if (!whole && is(target, "select")) {
    matcher.matchOptions(next.roots, old.roots);
  }
  for (const record of next.all) {
    matcher.matchSelect(record);
  }
  matcher.matchPositions(next.roots, old.roots);
}
