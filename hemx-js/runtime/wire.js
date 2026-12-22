// The canonical effect batch, with the same structural rules as the Rust codec.
import { HemxError } from "./errors.js";

/** @typedef {import("./hemx.d.ts").Effect} Effect */
/** @typedef {import("./hemx.d.ts").EffectBatch} EffectBatch */
/** @typedef {import("./hemx.d.ts").ResourceId} ResourceId */
/** @typedef {import("./hemx.d.ts").ResourceRef} ResourceRef */
/** @typedef {import("./hemx.d.ts").RowStep} RowStep */
/** @typedef {import("./hemx.d.ts").ScopeKey} ScopeKey */

export const ABI_VERSION = 3;
export const MAX_WIRE_BYTES = 1024 * 1024;
const MAX_WIRE_ITEMS = 1024;
const MAX_ROW_KEYS = 65_536;
const MAX_WIRE_FIELD_BYTES = 256 * 1024;
const MAX_PORT = 65_535;

/**
 * @param {number} value
 * @param {number} maximum
 * @param {string} field
 */
function boundedLength(value, maximum, field) {
  if (value > maximum) {
    throw new Error(`${field} length ${value} exceeds ${maximum}`);
  }
  return value;
}

class Reader {
  /** @param {ArrayBuffer} buffer */
  constructor(buffer) {
    this.bytes = new Uint8Array(buffer);
    this.offset = 0;
    if (this.bytes.length > MAX_WIRE_BYTES) {
      throw new Error(`hemx batch exceeds ${MAX_WIRE_BYTES} bytes`);
    }
    this.view = new DataView(this.bytes.buffer);
  }

  get remaining() {
    return this.bytes.length - this.offset;
  }

  /** @param {number} length */
  take(length) {
    const start = this.offset;
    this.offset += boundedLength(length, this.remaining, "hemx batch field");
    return start;
  }

  u8() {
    return this.view.getUint8(this.take(1));
  }

  u32() {
    return this.view.getUint32(this.take(4), true);
  }

  u64() {
    return this.view.getBigUint64(this.take(8), true);
  }

  /** @param {string} field */
  field(field) {
    const length = boundedLength(this.u32(), MAX_WIRE_FIELD_BYTES, field);
    const start = this.take(length);
    return this.bytes.subarray(start, start + length);
  }

  str() {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    return decoder.decode(this.field("hemx string"));
  }

  /**
   * @template T
   * @param {readonly T[]} values
   * @param {string} field
   * @returns {T}
   */
  oneOf(values, field) {
    const discriminant = this.u8();
    if (discriminant >= values.length) {
      throw new Error(`unknown ${field} ${discriminant}`);
    }
    return /** @type {T} */ (values[discriminant]);
  }

  /** @param {string} field */
  flag(field) {
    return this.oneOf([false, true], field);
  }

  /**
   * @template T
   * @param {() => T} read
   * @param {number} maximum
   * @param {string} field
   */
  list(read, maximum, field) {
    const length = boundedLength(this.u32(), maximum, field);
    /** @type {T[]} */
    const values = [];
    while (values.length < length) {
      values.push(read());
    }
    return values;
  }

  /**
   * The most items of at least `size` bytes that can still follow.
   *
   * @param {number} size
   */
  atMost(size) {
    return Math.min(MAX_ROW_KEYS, Math.floor(Math.max(this.remaining - 4, 0) / size));
  }
}

/** @type {readonly (ResourceId["kind"] | null)[]} */
const RESOURCE_KINDS = ["slot", null, "handle", "form"];

/**
 * @param {Reader} reader
 * @returns {ResourceId}
 */
function resource(reader) {
  const tag = reader.u8();
  const kind = RESOURCE_KINDS[tag];
  if (!kind) {
    throw new Error(`unknown hemx resource ${tag}`);
  }
  return { kind, id: reader.u32() };
}

/**
 * @param {Reader} reader
 * @returns {ScopeKey | null}
 */
function scope(reader) {
  const kind = reader.oneOf(/** @type {const} */ ([null, "key", "field"]), "hemx scope");
  return kind && { kind, value: reader.str() };
}

/**
 * @param {Reader} reader
 * @returns {ResourceRef}
 */
const ref = (reader) => ({ resource: resource(reader), scope: scope(reader) });

/**
 * @param {Reader} reader
 * @returns {[key: string, html: string]}
 */
const row = (reader) => [reader.str(), reader.str()];

/**
 * @param {Reader} reader
 * @returns {Effect}
 */
function rowsDeclaration(reader) {
  const target = ref(reader);
  const order = reader.list(() => reader.str(), reader.atMost(4), "hemx Rows keys");
  const rows = reader.list(() => row(reader), order.length, "hemx Rows rows");
  const ordered = new Set(order);
  const supplied = new Set(rows.map(([key]) => key));
  const isKnown = Array.from(supplied).every((key) => ordered.has(key));
  if (ordered.size !== order.length || supplied.size !== rows.length || !isKnown) {
    throw new Error("hemx Rows declaration repeats a key or supplies a row outside its order");
  }
  return { kind: "rows", target, order, rows };
}

/**
 * @param {Reader} reader
 * @returns {RowStep}
 */
function rowStep(reader) {
  const op = reader.oneOf(/** @type {const} */ (["remove", "place"]), "hemx RowsDelta step");
  const key = reader.str();
  if (op === "remove") {
    return { op, key };
  }
  return { op, key, before: reader.flag("hemx RowsDelta anchor") ? reader.str() : null };
}

/**
 * @param {Reader} reader
 * @returns {Effect}
 */
function rowsDelta(reader) {
  const target = ref(reader);
  const from = reader.u64();
  const to = reader.u64();
  const steps = reader.list(() => rowStep(reader), reader.atMost(5), "hemx RowsDelta steps");
  const rows = reader.list(() => row(reader), reader.atMost(8), "hemx RowsDelta rows");
  if (new Set(rows.map(([key]) => key)).size !== rows.length) {
    throw new Error("hemx row declaration repeats a key");
  }
  return { kind: "rowsDelta", target, from, to, steps, rows };
}

/**
 * @param {Reader} reader
 * @returns {Effect}
 */
function patch(reader) {
  const target = ref(reader);
  const mode = reader.oneOf(/** @type {const} */ (["morph", "replace"]), "hemx patch mode");
  return { kind: "patch", target, mode, html: reader.str() };
}

/**
 * @param {Reader} reader
 * @returns {Effect}
 */
const focus = (reader) => ({
  kind: "focus",
  target: ref(reader),
  preventScroll: reader.flag("hemx boolean"),
});

const BLOCKS = /** @type {const} */ (["start", "center", "end", "nearest"]);
const BEHAVIORS = /** @type {const} */ (["auto", "instant", "smooth"]);

/**
 * @param {Reader} reader
 * @returns {Effect}
 */
const scroll = (reader) => ({
  kind: "scroll",
  target: ref(reader),
  block: reader.oneOf(BLOCKS, "hemx scroll block"),
  behavior: reader.oneOf(BEHAVIORS, "hemx scroll behavior"),
});

// The control and White_Space characters of Rust plus U+FEFF, listed explicitly
// because JavaScript's \s is a different set.
const NOT_IN_URL =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses.
  /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff\\]/u;
// Not the `i` flag: with `u` it takes U+017F for an s.
const AUTHORITY = /^[Hh][Tt][Tt][Pp][Ss]?:\/\/(?<authority>[^/?#]*)/u;
const HOST =
  /^(?:\[(?<address>[0-9a-fA-F:.]*)\]|(?<name>[A-Za-z0-9.-]*))(?::(?<port>[0-9]{1,5}))?$/u;

/**
 * Exactly hemx_core::is_visit_url: a path on this origin, or an http(s) URL
 * whose authority is an ASCII host name or bracketed IPv6 address with an
 * optional port up to 65535.
 *
 * @param {string} url
 */
function isVisitUrl(url) {
  if (NOT_IN_URL.test(url)) {
    return false;
  }
  if (url.startsWith("/")) {
    return !url.startsWith("//");
  }
  const { authority } = AUTHORITY.exec(url)?.groups ?? {};
  const parts = authority ? HOST.exec(authority)?.groups : null;
  if (!parts) {
    return false;
  }
  const { address, name, port = "0" } = parts;
  return Boolean(name || address?.includes(":")) && Number(port) <= MAX_PORT;
}

/**
 * @param {Reader} reader
 * @returns {Effect}
 */
function visit(reader) {
  const url = reader.str();
  if (!isVisitUrl(url)) {
    throw new Error("hemx Visit URL is neither a path on this origin nor an HTTP(S) URL");
  }
  const modes = /** @type {const} */ (["push", "replace"]);
  return { kind: "visit", url, history: reader.oneOf(modes, "hemx history mode") };
}

/**
 * @param {Reader} reader
 * @returns {Effect}
 */
const dispatch = (reader) => ({
  kind: "dispatch",
  event: reader.str(),
  payload: reader.field("hemx bytes"),
});

const EFFECTS = [patch, rowsDeclaration, focus, scroll, visit, dispatch, rowsDelta];

/**
 * @param {ArrayBuffer} buffer
 * @returns {EffectBatch}
 */
export function decodeBatch(buffer) {
  const reader = new Reader(buffer);
  const magic = String.fromCharCode(reader.u8(), reader.u8(), reader.u8(), reader.u8());
  if (magic !== "HEMX") {
    throw new Error("bad hemx batch magic");
  }
  const abiVersion = reader.u32();
  if (abiVersion !== ABI_VERSION) {
    throw new HemxError(
      "HEMX_UNSUPPORTED_ABI",
      `unsupported hemx batch ABI version ${abiVersion}; expected ${ABI_VERSION}`,
    );
  }
  const fingerprint = reader.u64();
  const effect = () => reader.oneOf(EFFECTS, "hemx effect")(reader);
  const ops = reader.list(effect, MAX_WIRE_ITEMS, "hemx effect vector");
  if (reader.remaining > 0) {
    throw new Error("trailing hemx batch bytes");
  }
  return { abiVersion, fingerprint, ops };
}

const LONGEST_ENCODED = Math.ceil((MAX_WIRE_BYTES * 4) / 3) + 4;

/**
 * A stream's message: a batch in base64url.
 *
 * @param {unknown} encoded
 */
export function decodeMessage(encoded) {
  if (typeof encoded !== "string" || encoded.length > LONGEST_ENCODED) {
    throw new Error(`encoded hemx state exceeds ${MAX_WIRE_BYTES} bytes`);
  }
  const text = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
  return decodeBatch(Uint8Array.from(text, (char) => char.charCodeAt(0)).buffer);
}
