/** @typedef {import("./hemx.d.ts").HemxErrorCode} HemxErrorCode */
/** @typedef {import("./hemx.d.ts").ResourceRef} ResourceRef */

/**
 * A failure the page is told about under one of the public codes. `target` is
 * the resource a missing effect target named.
 */
export class HemxError extends Error {
  /**
   * @param {HemxErrorCode} code
   * @param {string} message
   * @param {{ status?: number | null, target?: ResourceRef | null }} [known]
   */
  constructor(code, message, { status = null, target = null } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.target = target;
  }
}

/** Ends a request whose failure `hemx:error` has already told. */
export class ReportedError extends Error {}

/** HTML whose elements the morph cannot bring into the live ones. */
export class UnmatchedPage extends Error {}

/** @param {unknown} error */
export const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** @param {unknown} error */
export const nameOf = (error) =>
  error instanceof Error || error instanceof DOMException ? error.name : "";

/**
 * @template T
 * @param {() => T} morph
 */
export function matching(morph) {
  try {
    return morph();
  } catch (error) {
    throw new UnmatchedPage(messageOf(error), { cause: error });
  }
}

/**
 * A response from another build means this page is stale, whatever its status
 * (a stale form submission is answered 409). Report once; never replay.
 *
 * @param {number | null} [status]
 */
export const staleError = (status = null) =>
  new HemxError("HEMX_STALE_BUILD", "hemx surface fingerprint mismatch; reload this page", {
    status,
  });

const STILL_RUNNING = 425;

/**
 * 425: the ledger still runs this submission's first request.
 *
 * @param {number} status
 */
export const httpError = (status) =>
  new HemxError(
    status === STILL_RUNNING ? "HEMX_SUBMISSION_PENDING" : "HEMX_REQUEST_FAILED",
    `HTTP ${status}`,
    { status },
  );

/** @param {ResourceRef} target */
export function missing(target) {
  const { kind, id } = target.resource;
  const scoped = target.scope ? `/${target.scope.value}` : "";
  return new HemxError(
    "HEMX_MISSING_TARGET",
    `hemx effect target ${kind} ${id}${scoped} is not on this page`,
    { target },
  );
}

/**
 * @param {unknown} error
 * @param {HemxErrorCode} code
 * @returns {error is HemxError}
 */
export const hasCode = (error, code) => error instanceof HemxError && error.code === code;
