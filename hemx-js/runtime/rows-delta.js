// A delta changes a collection from one named order to another. At its `to`
// order it is a duplicate and is skipped; anywhere else but `from` the client
// missed something and nothing changes. Every step is checked against the live
// rows and supplied HTML first.
import { KEY } from "./attributes.js";
import { dom } from "./dom.js";
import { HemxError, missing } from "./errors.js";
import { checkJoinedRadios } from "./joined-radios.js";
import { checkElement } from "./morph.js";
import { moveNode } from "./morph-moves.js";
import { parseNodes } from "./morph-tree.js";
import { forgetRecovery } from "./recovery.js";
import { collectionTarget } from "./resources.js";
import { currentOrder, rememberOrder } from "./row-order.js";
import {
  canMoveRow,
  declareRows,
  liveRowKey,
  liveRows,
  reconcileRow,
  rowElement,
  stateError,
} from "./rows.js";

/** @typedef {import("./hemx.d.ts").Effect} Effect */
/** @typedef {import("./hemx.d.ts").RowStep} RowStep */
/** @typedef {Extract<Effect, { kind: "rowsDelta" }>} RowsDelta */
/** @typedef {Extract<RowStep, { op: "place" }>} Place */

// A few steps look rows up natively; a delta with many steps indexes the rows
// once instead of searching them for every step.
const INDEXED_FROM = 16;

/**
 * @param {Element} container
 * @param {RowsDelta} op
 * @returns {(key: string) => Element | null}
 */
function rowFinder(container, op) {
  if (op.steps.length + op.rows.length > INDEXED_FROM) {
    const all = liveRows(container);
    return (key) => all.get(key) ?? null;
  }
  /** @type {Map<string, Element | null>} */
  const found = new Map();
  return (key) => {
    const known = found.get(key);
    if (known !== undefined) {
      return known;
    }
    const [row = null, twin] = dom.query(container, `:scope > ${dom.attrSelector(KEY, key)}`);
    if (twin) {
      throw new Error(`hemx ambiguous row ${key}`);
    }
    if (row) {
      liveRowKey(row);
    }
    found.set(key, row);
    return row;
  };
}

/** A delta's steps, run on a model of which keys are live after each of them. */
class Preflight {
  /**
   * @param {(key: string) => Element | null} liveRow
   * @param {Set<string>} supplied
   */
  constructor(liveRow, supplied) {
    this.liveRow = liveRow;
    this.supplied = supplied;
    /** @type {Set<string>} */
    this.gone = new Set();
    /** @type {Set<string>} */
    this.fresh = new Set();
    /** @type {Set<string>} Keys that any step removed, created, or moved while live. */
    this.removed = new Set();
    /** @type {Set<string>} */
    this.created = new Set();
    /** @type {Set<string>} */
    this.moved = new Set();
  }

  /** @param {string} key */
  isAlive(key) {
    return this.fresh.has(key) || !(this.gone.has(key) || this.liveRow(key) === null);
  }

  /** @param {string} key */
  remove(key) {
    if (!this.isAlive(key)) {
      throw new Error(`hemx row ${key} is not there to remove`);
    }
    this.gone.add(key);
    this.fresh.delete(key);
    this.removed.add(key);
  }

  /** @param {Place} step */
  place({ key, before }) {
    if (before !== null && (before === key || !this.isAlive(before))) {
      throw new Error(`hemx row ${key} has no place before ${before}`);
    }
    if (!this.isAlive(key)) {
      if (!this.supplied.has(key)) {
        throw new Error(`hemx row ${key} has no element`);
      }
      this.fresh.add(key);
      this.created.add(key);
    } else if (!this.fresh.has(key)) {
      this.moved.add(key);
    }
  }
}

/**
 * The order the steps lead to.
 *
 * @param {string[]} from
 * @param {RowStep[]} steps
 */
function orderAfter(from, steps) {
  const order = [...from];
  for (const step of steps) {
    const at = order.indexOf(step.key);
    if (at !== -1) {
      order.splice(at, 1);
    }
    if (step.op === "place") {
      const to = step.before === null ? order.length : order.indexOf(step.before);
      order.splice(to, 0, step.key);
    }
  }
  return order;
}

/**
 * @typedef {{ container: Element, op: RowsDelta, liveRow: (key: string) => Element | null,
 *   parse: (key: string) => Element, supplied: Map<string, Element>, plan: Preflight }} Change
 */

/**
 * A step moves a row that cannot be reinserted. The order the steps produce may
 * still be reached by moving the rows around it, so declare that order instead.
 * Steps that remove a row and create it again ask for a fresh element, which a
 * declaration would not make.
 *
 * @param {Change} change
 * @param {string} fixed
 */
function declareInstead({ container, op, liveRow, supplied, plan }, fixed) {
  if (Array.from(plan.created).some((key) => liveRow(key) !== null)) {
    throw stateError(fixed);
  }
  const live = liveRows(container);
  const order = orderAfter(Array.from(live.keys()), op.steps);
  const kept = new Set(order);
  const wanted = new Map(Array.from(supplied).filter(([key]) => kept.has(key)));
  declareRows({ container, live, supplied: wanted, order });
}

/** @param {Change} change */
function runSteps({ container, op, liveRow, parse, supplied, plan }) {
  // Every row a step inserts is checked, also one a later step removes again:
  // while it is in the document it belongs to its radio groups.
  const inserted = Array.from(supplied).flatMap(([key, row]) =>
    plan.created.has(key) ? [row] : [],
  );
  checkJoinedRadios({ parent: container, nodes: inserted, leaving: [] });
  const changed = Array.from(supplied).flatMap(([key, row]) => {
    const live = plan.removed.has(key) ? null : liveRow(key);
    return live ? [{ key, live, row }] : [];
  });
  for (const { live, row } of changed) {
    checkElement(live, row);
  }
  // Live rows that stay reconcile in place (a changed tag is a new element,
  // which the steps must see), then the steps run.
  /** @type {Map<string, Element | null>} */
  const current = new Map(changed.map(({ key, live, row }) => [key, reconcileRow(live, row)]));
  /** @param {string} key */
  const rowNow = (key) => {
    const known = current.get(key);
    return known === undefined ? liveRow(key) : known;
  };
  /** @type {Set<Element>} */
  const fresh = new Set();
  /** @param {string} key */
  const create = (key) => {
    const given = supplied.get(key);
    const row = given && !dom.parentNode(given) ? given : parse(key);
    fresh.add(row);
    current.set(key, row);
    return row;
  };
  for (const step of op.steps) {
    const row = rowNow(step.key);
    if (step.op === "remove") {
      if (row) {
        dom.remove(row);
      }
      current.set(step.key, null);
      continue;
    }
    const reference = step.before === null ? null : rowNow(step.before);
    if (row && !fresh.has(row)) {
      moveNode(container, row, reference);
    } else {
      dom.insertBefore(container, row ?? create(step.key), reference);
    }
  }
}

/**
 * @param {Element} root
 * @param {RowsDelta} op
 */
export function applyRowsDelta(root, op) {
  const container = collectionTarget(root, op.target);
  if (!container) {
    throw missing(op.target);
  }
  const order = currentOrder(container);
  if (order !== op.from) {
    // Skipping a duplicate applies nothing, so it proves nothing about the page.
    if (order === op.to) {
      return;
    }
    throw new HemxError(
      "HEMX_ROWS_DRIFT",
      "hemx rows are not in the state this change starts from",
    );
  }
  const liveRow = rowFinder(container, op);
  const html = new Map(op.rows);
  /** @param {string} key */
  const parse = (key) =>
    rowElement(parseNodes(container, html.get(key) ?? ""), op.target, key, "declared");
  const supplied = new Map(Array.from(html.keys(), (key) => [key, parse(key)]));
  const plan = new Preflight(liveRow, new Set(html.keys()));
  for (const step of op.steps) {
    if (step.op === "remove") {
      plan.remove(step.key);
    } else {
      plan.place(step);
    }
  }
  const change = { container, op, liveRow, parse, supplied, plan };
  const fixed = Array.from(plan.moved).find(
    (key) => !canMoveRow(container, [liveRow(key), supplied.get(key)]),
  );
  if (fixed === undefined) {
    runSteps(change);
  } else {
    declareInstead(change, fixed);
  }
  rememberOrder(container, op.to);
  forgetRecovery(root);
}
