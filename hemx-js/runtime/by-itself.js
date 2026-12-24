// What a page does by itself, without anybody pressing anything: a trigger that
// came into view, a poll that was due. It goes on with the page shown, so it must
// not get in the way of a person who is leaving that page.
import { formOwner } from "./form-data.js";
import { isNavigating, staysHere } from "./navigation.js";
import { activeRoot, isLive } from "./roots.js";
import { nativeSubmission } from "./submissions.js";
import { bindRevealed, forgetRevealed } from "./triggers.js";

/** @param {string} eventName */
export const goesByItself = (eventName) => eventName === "revealed" || eventName === "every";

/**
 * Whether sending now would take a person back from where they are going: a
 * navigation that goes by itself, while another is on its way.
 *
 * @param {Element} el
 * @param {string} eventName
 * @param {Element} owner
 */
export const wouldTakeBack = (el, eventName, owner) =>
  goesByItself(eventName) &&
  isNavigating(owner) &&
  nativeSubmission(formOwner(el), el).method === "GET";

/**
 * Whether a trigger goes on once the navigation on its way is over. A poll is due
 * again anyway; what came into view goes on where the page stayed.
 *
 * @param {Element} el
 * @param {string} eventName
 * @param {Element} owner
 */
export const goesOnLater = async (el, eventName, owner) =>
  eventName === "revealed" && (await staysHere(owner)) && isLive(el);

/**
 * A list given up for a page that a person went to goes on after all, if it still
 * is in view, when that page did not come. Only a person's act leads here: what
 * the server does could be the answer to the list itself, again and again.
 *
 * @param {Element} el
 * @param {Element} owner
 */
export async function goOnAfterAll(el, owner) {
  if ((await staysHere(owner)) && activeRoot(owner)) {
    forgetRevealed(el);
    bindRevealed(owner);
  }
}
