// The order of a collection's rows: its hash, and which rows need not move.
import { COLLECTION, KEY } from "./attributes.js";
import { dom } from "./dom.js";

const utf8 = new TextEncoder();
const PRIME_LOW = 0x1_b3;
const TWO_32 = 0x1_00_00_00_00;

/**
 * The order hash names a collection's key order: FNV-1a 64 over each key's
 * UTF-8 bytes followed by 0xFF, exactly as hemx_core::order_hash. Computed in
 * 32-bit halves; the prime is 2^40 + 0x1b3.
 *
 * @param {string[]} keys
 */
function orderHash(keys) {
  let hi = 0xcb_f2_9c_e4;
  let lo = 0x84_22_23_25;
  /** @param {number} byte */
  const mix = (byte) => {
    lo = (lo ^ byte) >>> 0;
    const low = lo * PRIME_LOW;
    hi = (hi * PRIME_LOW + ((lo << 8) >>> 0) + Math.floor(low / TWO_32)) >>> 0;
    lo = low >>> 0;
  };
  for (const key of keys) {
    for (const byte of utf8.encode(key)) {
      mix(byte);
    }
    mix(0xff);
  }
  return (BigInt(hi) << 32n) | BigInt(lo);
}

/**
 * A collection's current order hash, computed from its rows once and then
 * carried forward by each applied delta. Anything else that may change the
 * rows (a Patch around them, a full Rows declaration, a page swap) forgets it.
 *
 * @type {WeakMap<Node, bigint>}
 */
let orderHashes = new WeakMap();

/** @param {Element} container */
export function currentOrder(container) {
  const known = orderHashes.get(container);
  if (known !== undefined) {
    return known;
  }
  const keys = dom.children(container).map((child) => {
    const key = dom.attr(child, KEY);
    if (key === null) {
      throw new Error("hemx collection children must all be keyed rows");
    }
    return key;
  });
  const seen = new Set();
  for (const key of keys) {
    if (seen.has(key)) {
      throw new Error(`hemx ambiguous row ${key}`);
    }
    seen.add(key);
  }
  const hash = orderHash(keys);
  orderHashes.set(container, hash);
  return hash;
}

/**
 * @param {Element} container
 * @param {bigint} order
 */
export function rememberOrder(container, order) {
  orderHashes.set(container, order);
}

/** @param {Node} container */
export function forgetOrder(container) {
  orderHashes.delete(container);
}

/**
 * Reconciliation can retain a nested collection element while changing its
 * children. Forget before changing it, not just the outer collection's hash.
 *
 * @param {Element} node
 */
export function forgetSubtreeOrders(node) {
  for (const inner of [node, ...dom.query(node, `[${COLLECTION}]`)]) {
    orderHashes.delete(inner);
  }
}

export function forgetAllOrders() {
  orderHashes = new WeakMap();
}

/**
 * Where `value` belongs among the smallest ends of increasing runs.
 *
 * @param {number[]} ends
 * @param {number} value
 */
function lowerBound(ends, value) {
  let low = 0;
  let high = ends.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (/** @type {number} */ (ends[middle]) < value) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/**
 * The items of a longest strictly increasing subsequence.
 *
 * @template T
 * @param {T[]} items
 * @param {(item: T) => number} readValue
 */
function longestIncreasing(items, readValue) {
  /** @typedef {{ item: T, before: Link | null }} Link */
  /** @type {Link[]} */
  const runs = [];
  /** @type {number[]} */
  const ends = [];
  for (const item of items) {
    const at = lowerBound(ends, readValue(item));
    runs[at] = { item, before: runs[at - 1] ?? null };
    ends[at] = readValue(item);
  }
  /** @type {T[]} */
  const found = [];
  let link = runs.at(-1) ?? null;
  while (link) {
    found.push(link.item);
    link = link.before;
  }
  return found;
}

/**
 * The rows that need not move: a longest run already in the wanted relative
 * order that contains every pinned row. `rows` stand in the wanted order,
 * `position` is where each stands now. Returns the first pinned row that would
 * have to pass an earlier pinned one instead, as `blocked`, when there is no
 * such run.
 *
 * @param {string[]} rows
 * @param {(key: string) => number} position
 * @param {(key: string) => boolean} isPinned
 * @returns {{ stable: Set<string>, blocked: string | null }}
 */
export function stableRows(rows, position, isPinned) {
  /** @type {Set<string>} */
  const stable = new Set();
  /** @type {string[]} */
  let between = [];
  let low = -1;
  /** @param {number} high */
  const close = (high) => {
    const free = between.filter((key) => position(key) > low && position(key) < high);
    for (const key of longestIncreasing(free, position)) {
      stable.add(key);
    }
    between = [];
    low = high;
  };
  for (const key of rows) {
    if (!isPinned(key)) {
      between.push(key);
    } else if (position(key) > low) {
      close(position(key));
      stable.add(key);
    } else {
      return { stable, blocked: key };
    }
  }
  close(Number.POSITIVE_INFINITY);
  return { stable, blocked: null };
}
