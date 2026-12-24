// Applying a decoded batch: its effects in order, up to the first failure.
import { answering } from "./answering.js";
import { BUILD, KEY, RESOURCE } from "./attributes.js";
import { dom } from "./dom.js";
import { hasCode, missing, staleError } from "./errors.js";
import { emit, reportError } from "./events.js";
import { checkJoinedRadios } from "./joined-radios.js";
import { bindRoots } from "./lifecycle.js";
import { morph, morphElement } from "./morph.js";
import { parseNodes } from "./morph-tree.js";
import { navigateUrl } from "./navigation.js";
import { isInputControl } from "./pending.js";
import { recoverDrift } from "./recovery.js";
import { attrEquals, fieldTargets, isBoundary, rootOf, targetFor } from "./resources.js";
import { forgetOrder, forgetSubtreeOrders } from "./row-order.js";
import { applyRows, rowElement, singleElement } from "./rows.js";
import { applyRowsDelta } from "./rows-delta.js";
import { decodeBatch } from "./wire.js";

/** @typedef {import("./hemx.d.ts").Effect} Effect */
/** @typedef {import("./hemx.d.ts").EffectBatch} EffectBatch */
/** @typedef {import("./hemx.d.ts").ResourceRef} ResourceRef */
/** @typedef {import("./navigation.js").Landing} Landing */
/** @typedef {Extract<Effect, { kind: "patch" }>} Patch */

/**
 * `healing` is the refetch that brings what a batch could not, because rows
 * had drifted.
 *
 * @typedef {{ applied: boolean, healing: Promise<Landing> | null }} Outcome
 */

/**
 * @param {Element} root
 * @param {ResourceRef} ref
 */
function requireTarget(root, ref) {
  const target = targetFor(root, ref);
  if (!target) {
    throw missing(ref);
  }
  return target;
}

/** @param {import("./pending.js").InputControl} control */
function clearControl(control) {
  if (control instanceof HTMLSelectElement) {
    for (const option of Array.from(control.options)) {
      option.selected = false;
    }
    control.selectedIndex = -1;
  } else if (
    control instanceof HTMLInputElement &&
    (control.type === "checkbox" || control.type === "radio")
  ) {
    control.checked = false;
  } else {
    control.value = "";
  }
}

/**
 * @param {Element} root
 * @param {ResourceRef} ref
 */
function clearField(root, ref) {
  const found = fieldTargets(root, ref);
  const controls = found.filter(isInputControl);
  if (found.length === 0) {
    throw missing(ref);
  }
  if (controls.length !== found.length) {
    throw new Error("hemx clearing requires native form controls");
  }
  const options = controls.flatMap((control) =>
    control instanceof HTMLSelectElement
      ? Array.from(control.options, (option) => ({ option, control }))
      : [],
  );
  if (options.some(({ option, control }) => rootOf(option) !== rootOf(control))) {
    throw new Error("hemx cannot clear selections owned by another root or island");
  }
  for (const control of controls) {
    clearControl(control);
  }
}

/**
 * @param {Element} target
 * @param {string} html
 */
function replaceTarget(target, html) {
  const parent = dom.parentNode(target);
  if (!dom.element(parent)) {
    throw new Error("hemx replacement requires a parent");
  }
  forgetOrder(parent);
  const nodes = parseNodes(parent, html);
  checkJoinedRadios({ parent, nodes, leaving: [target] });
  dom.replaceWith(target, ...nodes);
}

/**
 * Collection targets always supply a row. Explicit row resources also reconcile
 * a matching keyed wrapper, but still accept content-only HTML.
 *
 * @param {Element} target
 * @param {Patch} op
 * @param {string} key
 */
function morphRow(target, op, key) {
  const { id } = op.target.resource;
  const parent = /** @type {Element} */ (dom.parentNode(target));
  const nodes = parseNodes(parent, op.html);
  if (!attrEquals(target, RESOURCE, id)) {
    morphElement(target, rowElement(nodes, op.target, key, "replacement"));
    return;
  }
  const wrapper = singleElement(nodes);
  if (!(wrapper && attrEquals(wrapper, KEY, key))) {
    morph(target, op.html);
    return;
  }
  if (isBoundary(wrapper)) {
    throw new Error("hemx replacement row must belong to the current root");
  }
  // The row keeps its own resource marker: a wrapper may omit it, but may not
  // rename it, or later patches could no longer find the row.
  if (!dom.has(wrapper, RESOURCE)) {
    dom.setAttribute(wrapper, RESOURCE, String(id));
  } else if (!attrEquals(wrapper, RESOURCE, id)) {
    throw new Error("hemx replacement row declares another resource");
  }
  morphElement(target, wrapper);
}

/**
 * @param {Element} root
 * @param {Patch} op
 */
function applyPatch(root, op) {
  const { scope } = op.target;
  if (op.mode === "morph" && scope?.kind === "field") {
    if (op.html !== "") {
      throw new Error("hemx form-field HTML patches only support clearing");
    }
    clearField(root, op.target);
    return;
  }
  const target = requireTarget(root, op.target);
  // A Patch may change rows of collections inside it; replacing a row may
  // change its collection's order. Reconciling a row keeps its key.
  forgetSubtreeOrders(target);
  if (op.mode === "replace") {
    replaceTarget(target, op.html);
  } else if (scope?.kind === "key") {
    morphRow(target, op, scope.value);
  } else {
    morph(target, op.html);
  }
}

/** @param {Element} field */
const isEnabled = (field) => !("disabled" in field && field.disabled);

/** @param {Element} field */
const isChosenRadio = (field) =>
  field instanceof HTMLInputElement && field.type === "radio" && field.checked && isEnabled(field);

/**
 * A field may be several controls: the chosen radio, else the first enabled one.
 *
 * @param {Element} root
 * @param {ResourceRef} ref
 */
function focusTarget(root, ref) {
  if (ref.scope?.kind !== "field") {
    return requireTarget(root, ref);
  }
  const fields = fieldTargets(root, ref);
  const target = fields.find(isChosenRadio) ?? fields.find(isEnabled) ?? fields[0];
  if (!target) {
    throw missing(ref);
  }
  return target;
}

/**
 * @param {Element} root
 * @param {Effect} op
 */
function applyOp(root, op) {
  switch (op.kind) {
    case "patch":
      applyPatch(root, op);
      break;
    case "rows":
      applyRows(root, op);
      break;
    case "rowsDelta":
      applyRowsDelta(root, op);
      break;
    case "focus":
      dom.focus(focusTarget(root, op.target), { preventScroll: op.preventScroll });
      break;
    case "scroll":
      dom.scrollIntoView(requireTarget(root, op.target), {
        block: op.block,
        behavior: op.behavior,
      });
      break;
    case "visit":
      // Navigation reports its own failures; the batch does not wait for it.
      navigateUrl(op.url, root, { mode: op.history, fold: answering?.fold ?? null });
      break;
    default:
      emit(root, op.event, op.payload);
  }
}

/**
 * Decoding has already checked every declaration's structure.
 *
 * @param {EffectBatch} batch
 * @param {Element} root
 * @returns {Outcome}
 */
export function applyDecoded(batch, root) {
  try {
    if (String(batch.fingerprint) !== dom.attr(root, BUILD)) {
      throw staleError();
    }
    for (const op of batch.ops) {
      try {
        applyOp(root, op);
      } catch (error) {
        // Nobody waits for an effect whose asking element has left the page
        // and whose place has left with it. The others still have theirs.
        if (!(answering?.gone && hasCode(error, "HEMX_MISSING_TARGET"))) {
          throw error;
        }
      }
    }
    bindRoots();
    return { applied: true, healing: null };
  } catch (error) {
    if (hasCode(error, "HEMX_ROWS_DRIFT")) {
      return { applied: false, healing: recoverDrift(root, error) };
    }
    reportError(root, error, "HEMX_BATCH_FAILED");
    return { applied: false, healing: null };
  }
}

/**
 * @param {ArrayBuffer} buffer
 * @param {Element} root
 * @returns {Outcome}
 */
export function applyBatch(buffer, root) {
  try {
    return applyDecoded(decodeBatch(buffer), root);
  } catch (error) {
    reportError(root, error, "HEMX_BATCH_FAILED");
    return { applied: false, healing: null };
  }
}
