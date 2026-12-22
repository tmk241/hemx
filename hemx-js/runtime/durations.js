import { dom } from "./dom.js";

export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const LONGEST_MS = 0x7f_ff_ff_ff;
const DURATION = /^(?<count>\d+)(?<unit>ms|s)?$/u;

/** @param {string | null} value */
export function duration(value) {
  if (value === null) {
    return 0;
  }
  const { count, unit } = value.trim().match(DURATION)?.groups ?? {};
  const ms = Number(count) * (unit === "s" ? 1000 : 1);
  if (!Number.isSafeInteger(ms) || ms > LONGEST_MS) {
    throw new Error(`hemx duration must be an integer from 0 to ${LONGEST_MS} milliseconds`);
  }
  return ms;
}

/** @param {Element} target */
export function requestTimeout(target) {
  const value = dom.attr(target, "data-hemx-timeout");
  if (value === null) {
    return DEFAULT_REQUEST_TIMEOUT_MS;
  }
  const ms = duration(value);
  if (ms === 0) {
    throw new Error("hemx data-hemx-timeout must be greater than zero");
  }
  return ms;
}
