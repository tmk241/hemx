/**
 * What one control held when its form was submitted.
 *
 * @typedef {{ value?: string, checked?: boolean,
 *   selected?: { option: HTMLOptionElement, value: string }[] }} ControlState
 */

/**
 * An admitted request until it ends: the form or trigger it belongs to.
 *
 * @typedef {{ el: Element, superseded: boolean, abort: AbortController | null }} ActionRequest
 */

/**
 * Who asked for an answer: the form, trigger or link (`source`), the control
 * states its request submitted (`sent`), its request record, whether the answer
 * is a navigation to another page (absent when it is no navigation at all), and
 * whether the asking element has left the page meanwhile. `byItself` says that
 * nobody did anything for it: its trigger came into view (`revealed`) or its poll was due.
 * `atWork` says that something was just entered or chosen in the asking form, and
 * `fold` is the <details> or <dialog> around what a person pressed for it.
 *
 * @typedef {{ source?: Element, sent?: Map<Element, ControlState> | null,
 *   request?: ActionRequest, navigation?: boolean, gone?: boolean, byItself?: boolean,
 *   revealed?: Element | null, atWork?: boolean, fold?: Element | null }} Answer
 */

/**
 * The answer being applied right now; null between answers.
 *
 * @type {Answer | null}
 */
export let answering = null;

/**
 * @template T
 * @param {Answer | null} context
 * @param {() => T} apply
 */
export function withAnswer(context, apply) {
  const outer = answering;
  answering = context;
  try {
    return apply();
  } finally {
    answering = outer;
  }
}

/**
 * What the request being answered sent for a control, if its form was part of it.
 *
 * @param {Node} control
 */
export const submitted = (control) => answering?.sent?.get(/** @type {Element} */ (control));

/** Whether what is being replaced belongs to a page that is being left. */
export const leavingPage = () => Boolean(answering?.navigation);

/**
 * Whether another page arrives, as a loaded one does: not where a form at work, such
 * as a search that follows typing, only goes on.
 */
export const arriving = () => leavingPage() && !answering?.atWork;

/** Whether what is applied is the page shown going on by itself. */
export const goingOn = () => answering?.navigation !== undefined && answering.byItself === true;
