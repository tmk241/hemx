// The runtime's entry: binds the document and offers `window.hemx`.
import { withAnswer } from "./answering.js";
import { dom } from "./dom.js";
import { applyBatch } from "./effects.js";
import { tellApplied } from "./events.js";
import { rememberFolds } from "./folds.js";
import { leaveEntry, markOf, pageOf, rootFromLocator } from "./history.js";
import { bindRoots, observeRoots, rebindRevealed } from "./lifecycle.js";
import { navigateUrl, shown } from "./navigation.js";
import { applyHtml } from "./pages.js";
import { rootOf } from "./resources.js";
import { activeRoot, isBuilt, roots } from "./roots.js";
import { bindSubmissions } from "./submissions.js";
import { ABI_VERSION, decodeBatch } from "./wire.js";

function start() {
  rememberFolds(document);
  bindSubmissions();
  bindRoots();
  observeRoots();
}

window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    rebindRevealed(true);
  }
});
window.addEventListener("resize", () => rebindRevealed(false));

// The server is the truth for every history entry: refetch it, never restore
// page HTML from history state (which would show stale server state).
// A marked entry names its root. An unmarked one (an application's state, a
// fragment link, or a mark the browser lost) stays native while it shows the
// page Hemx last put on screen; for any other page the root that navigated
// last refetches it, so the document never shows another URL's content.
window.addEventListener("popstate", (event) => {
  leaveEntry();
  const mark = markOf(event.state);
  if (!mark && (shown.root === null || pageOf(location) === shown.page)) {
    return;
  }
  const root = mark ? rootFromLocator(mark.root) : shown.root;
  if (root && activeRoot(root) && isBuilt(root)) {
    navigateUrl(location.href, root, { mode: "traverse" });
  } else {
    location.reload();
  }
});

/**
 * Applications apply content only to a connected root, whose build every batch
 * is checked against; there is no document-wide fallback. Their own content
 * answers no request, also when it is applied from a listener that runs while
 * an answer is.
 *
 * @param {Element} root
 * @param {() => boolean} apply
 */
function applyOwn(root, apply) {
  if (!(dom.element(root) && activeRoot(root) && isBuilt(root))) {
    throw new TypeError(
      "hemx requires a connected data-hemx-root element with its data-hemx-build",
    );
  }
  const applied = withAnswer(null, apply);
  if (applied) {
    tellApplied(root);
  }
  return applied;
}

/** @type {import("./hemx.d.ts").HemxRuntime} */
const runtime = {
  runtimeAbiVersion: ABI_VERSION,
  roots,
  rootOf,
  applyHtml: (html, root, title) => applyOwn(root, () => applyHtml(html, root, title)),
  applyBatch: (buffer, root) => applyOwn(root, () => applyBatch(buffer, root).applied),
  decodeBatch,
};
window.hemx = Object.freeze(runtime);

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start);
} else {
  start();
}
