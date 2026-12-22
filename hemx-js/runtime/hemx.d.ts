export type ResourceKind = "slot" | "handle" | "form";

export interface ResourceId {
  kind: ResourceKind;
  id: number;
}

export type ScopeKey = { kind: "key"; value: string } | { kind: "field"; value: string };

export interface ResourceRef {
  resource: ResourceId;
  scope: ScopeKey | null;
}

/** Remove a live row, or place a row before another (`null`: at the end). */
export type RowStep =
  { op: "remove"; key: string } | { op: "place"; key: string; before: string | null };

export type PatchMode = "morph" | "replace";
export type ScrollBlock = "start" | "center" | "end" | "nearest";
export type ScrollBehavior = "auto" | "instant" | "smooth";
export type HistoryMode = "push" | "replace";

export type Effect =
  | { kind: "patch"; target: ResourceRef; mode: PatchMode; html: string }
  /** The collection holds exactly `order`; `rows` supplies new or changed rows. */
  | { kind: "rows"; target: ResourceRef; order: string[]; rows: [key: string, html: string][] }
  /** Change the collection from the order hash `from` to `to` by applying `steps`. */
  | {
      kind: "rowsDelta";
      target: ResourceRef;
      from: bigint;
      to: bigint;
      steps: RowStep[];
      rows: [key: string, html: string][];
    }
  | { kind: "focus"; target: ResourceRef; preventScroll: boolean }
  | { kind: "scroll"; target: ResourceRef; block: ScrollBlock; behavior: ScrollBehavior }
  | { kind: "visit"; url: string; history: HistoryMode }
  | { kind: "dispatch"; event: string; payload: Uint8Array };

export interface EffectBatch {
  abiVersion: number;
  fingerprint: bigint;
  ops: Effect[];
}

/** Stable discriminants on the existing root-scoped hemx:error event. */
export type HemxErrorCode =
  | "HEMX_REQUEST_FAILED"
  | "HEMX_STALE_BUILD"
  | "HEMX_BATCH_FAILED"
  | "HEMX_ROWS_DRIFT"
  | "HEMX_UNSUPPORTED_ABI"
  | "HEMX_RUNTIME_FAILED"
  /** The page has no place for an effect of the answer; see `target`. */
  | "HEMX_MISSING_TARGET"
  /** The application refused the action; `message` is its text for the person. */
  | "HEMX_REFUSED"
  /** A resent submission whose first request the server still runs (HTTP 425). */
  | "HEMX_SUBMISSION_PENDING";

export interface HemxErrorDetail {
  code: HemxErrorCode;
  /**
   * English diagnostic text, not a translation key or a write-outcome guarantee;
   * for `HEMX_REFUSED` the application's own words for the person.
   */
  message: string;
  /** HTTP status when available; null for failures without one. */
  status: number | null;
  /**
   * The form, standalone trigger or link whose request, or whose answer,
   * failed; null when no element asked (a stream, `applyBatch`, a Visit).
   */
  source: Element | null;
  /** The resource a `HEMX_MISSING_TARGET` effect named; null for every other code. */
  target: ResourceRef | null;
}

/** Detail of `hemx:applied`: who asked for what is now in place, null for nobody. */
export interface HemxAppliedDetail {
  source: Element | null;
}

/** Detail of `hemx:navigated`: the URL the root shows after a partial navigation. */
export interface HemxNavigatedDetail {
  url: string;
}

export interface HemxRuntime {
  readonly runtimeAbiVersion: number;
  roots: () => Element[];
  rootOf: (node: Element | null) => Element | null;
  /** Throws a TypeError unless `root` is a connected, built `data-hemx-root` element. */
  applyHtml: (html: string, root: Element, title?: string | null) => boolean;
  /** Throws a TypeError unless `root` is a connected, built `data-hemx-root` element. */
  applyBatch: (buffer: ArrayBuffer, root: Element) => boolean;
  decodeBatch: (buffer: ArrayBuffer) => EffectBatch;
}

declare global {
  interface ElementEventMap {
    "hemx:error": CustomEvent<HemxErrorDetail>;
    "hemx:navigated": CustomEvent<HemxNavigatedDetail>;
    "hemx:applied": CustomEvent<HemxAppliedDetail>;
  }
  interface DocumentEventMap {
    "hemx:error": CustomEvent<HemxErrorDetail>;
    "hemx:navigated": CustomEvent<HemxNavigatedDetail>;
    "hemx:applied": CustomEvent<HemxAppliedDetail>;
  }
  interface WindowEventMap {
    "hemx:error": CustomEvent<HemxErrorDetail>;
    "hemx:navigated": CustomEvent<HemxNavigatedDetail>;
    "hemx:applied": CustomEvent<HemxAppliedDetail>;
  }
  interface Window {
    hemx: HemxRuntime;
  }
}

declare const hemx: HemxRuntime;
export default hemx;
