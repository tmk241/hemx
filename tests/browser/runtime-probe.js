// Runtime request and navigation behavior that is not specific to forms or
// effects. Native dialogs cannot be answered by page script, so the confirm
// case replaces window.confirm with a recorded answer sequence.
export async function observeRuntimeCases({ observe, root, waitFor, pause }) {
  await observe(
    "runtime-confirm",
    root(
      '<button id="act" type="button" data-hemx-action="5" data-hemx-confirm="Delete?">Delete</button>',
    ),
    async (w, d) => {
      const button = d.querySelector("#act");
      button.click(); // declined
      button.click(); // accepted
      await waitFor(() => w.observed.requests.length === 1, "confirmed request");
      await waitFor(() => !button.hasAttribute("aria-busy"), "confirmed request completion");
      return {
        prompts: w.prompts,
        requests: w.observed.requests.length,
        credentials: w.observed.credentials,
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) => {
        const answers = [false, true];
        w.prompts = [];
        w.confirm = (message) => {
          w.prompts.push(message);
          return answers.shift();
        };
      },
    },
  );

  await observe(
    "runtime-pagehide",
    root('<button id="act" type="button" data-hemx-action="5">Load</button>'),
    async (w, d) => {
      const button = d.querySelector("#act");
      button.click();
      await waitFor(() => w.pendingSignal, "request start");
      const busy = button.getAttribute("aria-busy");
      // Synthetic lifecycle event: the probe tests the runtime's handler, not
      // the browser's decision to unload this document.
      w.dispatchEvent(new w.PageTransitionEvent("pagehide", { persisted: false }));
      await waitFor(
        () => w.pendingSignal.aborted && !button.hasAttribute("aria-busy"),
        "page-hide abort",
      );
      await pause();
      return { busy, reason: w.pendingSignal.reason.name, diagnostics: w.observed.diagnostics };
    },
    {
      beforeRuntime: (w) => {
        w.fetch = (_url, options) =>
          new Promise((_, reject) => {
            w.pendingSignal = options.signal;
            options.signal.addEventListener("abort", () => reject(options.signal.reason));
          });
      },
    },
  );

  await observe(
    "runtime-drag-drop",
    root(
      '<ul><li id="other" data-hemx-key="6" draggable="true">Other</li><li id="item" data-hemx-key="7" draggable="true">Item</li></ul><div id="zone" data-hemx-action="9" data-hemx-on="drop" data-tooltip="Drop here" data-hemx-param-list="inbox">Drop</div>',
    ),
    async (w, d) => {
      // Synthetic drag events: the probe checks the runtime's key transfer, not
      // the browser's pointer gesture recognition.
      const transfer = new w.DataTransfer();
      const fire = (id, type) => {
        const event = new w.DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        });
        const el = d.querySelector(`#${id}`);
        // Dragging selected text starts at its text node.
        (id === "item" ? el.firstChild : el).dispatchEvent(event);
        return event.defaultPrevented;
      };
      fire("other", "dragstart");
      fire("item", "dragstart");
      const overAccepted = fire("zone", "dragover");
      fire("zone", "drop");
      await waitFor(() => w.observed.requests.length === 1, "drop request");
      return {
        overAccepted,
        text: transfer.getData("text/plain"),
        entries: w.observed.requests[0].entries,
      };
    },
  );

  const pageOne =
    '<nav data-hemx-slot="nav">one</nav><a id="go" href="/page-two" data-hemx-boost>Go</a><section data-hemx-slot="content"><p id="content">page one</p></section>';
  await observe(
    "runtime-page-swap",
    root(pageOne),
    async (w, d) => {
      const history = w.history.length;
      d.querySelector("#go").click();
      await waitFor(() => w.location.pathname === "/page-two", "partial navigation");
      const afterNavigation = {
        path: w.location.pathname,
        historyDelta: w.history.length - history,
        title: d.title,
        content: d.querySelector("#content").textContent,
        nav: d.querySelector("nav").textContent,
      };
      // No page HTML may be stored in history.
      const storedState = JSON.stringify(w.history.state);
      w.history.back();
      // The server's current page one differs from what was first rendered, so
      // only a refetch, not a stored snapshot, can produce this text.
      await waitFor(
        () =>
          w.location.pathname === "/frame" &&
          d.querySelector("#content")?.textContent === "page one, refetched",
        "history refetch",
      );
      return {
        afterNavigation,
        storedState,
        afterBack: {
          title: d.title,
          content: d.querySelector("#content").textContent,
          nav: d.querySelector("nav").textContent,
        },
        requests: w.pageRequests,
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) => {
        w.pageRequests = [];
        const page = (nav, content, title) =>
          new Response(
            `<!doctype html><main data-hemx-root data-hemx-build="0"><nav data-hemx-slot="nav">${nav}</nav><section data-hemx-slot="content"><p id="content">${content}</p></section></main>`,
            {
              headers: {
                "Content-Type": "text/html",
                "X-Hemx-Title": title,
                "X-Hemx-Fingerprint": "0",
              },
            },
          );
        w.fetch = async (url, options) => {
          w.pageRequests.push({
            url: String(url),
            headers: options.headers,
            credentials: options.credentials,
          });
          return new URL(url, w.location.href).pathname === "/page-two"
            ? page("two", "page two", "Page two")
            : page("one", "page one, refetched", "Page one");
        };
      },
    },
  );

  const escapes = ["ctrl", "blank", "download", "external", "prevented", "plain"];
  await observe(
    "runtime-native-navigation",
    root(
      '<a id="ctrl" href="/x" data-hemx-boost>c</a><a id="blank" href="/x" target="_blank" data-hemx-boost>b</a>' +
        '<a id="download" href="/x" download data-hemx-boost>d</a><a id="external" href="https://example.invalid/x" data-hemx-boost>e</a>' +
        '<a id="prevented" href="/x" data-hemx-boost>p</a><a id="plain" href="/plain" data-hemx-boost>n</a>',
    ),
    async (w, d) => {
      const handled = {};
      // Runs after the root listener; records its decision, then stops any
      // native navigation so the fixture document remains under test.
      w.addEventListener("click", (event) => {
        handled[event.target.id] = event.defaultPrevented;
        event.preventDefault();
      });
      d.querySelector("#prevented").addEventListener("click", (event) => event.preventDefault());
      for (const id of escapes) {
        d.querySelector(`#${id}`).dispatchEvent(
          new w.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: id === "ctrl" }),
        );
      }
      // Report the decisions even if the positive control fails; Rust owns the verdict.
      await waitFor(() => w.observed.requests.length === 1, "plain partial navigation").catch(
        () => {},
      );
      return {
        handled,
        requests: w.observed.requests.map((request) => request.url),
        diagnostics: w.observed.diagnostics,
      };
    },
  );

  // A stale page is told apart from an application conflict by the server's
  // build header on the 409. Either way the request is reported once, never replayed.
  const outlet = '<p id="error" data-hemx-error hidden></p>';
  for (const [
    name,
    markup,
    trigger,
    headers,
  ] of /** @type {[string, string, (d: any) => void, Record<string, string>][]} */ ([
    [
      "integrity-stale-action",
      `<button id="act" type="button" data-hemx-action="5">Go</button>${outlet}`,
      (d) => d.querySelector("#act").click(),
      { "x-hemx-fingerprint": "99" },
    ],
    [
      "integrity-stale-form",
      `<form id="f" method="post" action="/mutate" data-hemx-action="7"><input name="title" value="x"><button>Go</button></form>${outlet}`,
      (d) => d.querySelector("#f button").click(),
      { "x-hemx-fingerprint": "99" },
    ],
    [
      "integrity-app-conflict",
      `<button id="act" type="button" data-hemx-action="5">Go</button>${outlet}`,
      (d) => d.querySelector("#act").click(),
      {},
    ],
  ])) {
    await observe(
      name,
      root(markup),
      async (w, d) => {
        const content = () =>
          [...d.querySelector("main").children]
            .filter((node) => node.id !== "error")
            .map((node) => node.outerHTML)
            .join("");
        const before = { content: content(), url: w.location.href, history: w.history.length };
        const errors = [];
        d.addEventListener("hemx:error", (event) => errors.push(String(event.detail?.message)));
        trigger(d);
        await waitFor(() => errors.length > 0, "rejection diagnostic");
        await pause(150); // A replay would arrive in this window.
        const error = d.querySelector("#error");
        return {
          requests: w.rejectedRequests.length,
          errors,
          outlet: { text: error.textContent, hidden: error.hasAttribute("hidden") },
          unchanged: content() === before.content,
          sameUrl: w.location.href === before.url,
          sameHistory: w.history.length === before.history,
          busy: d.querySelectorAll("[aria-busy]").length,
        };
      },
      {
        beforeRuntime: (w) => {
          w.rejectedRequests = [];
          w.fetch = async (_url, options = {}) => {
            w.rejectedRequests.push(options.method || "GET");
            return new Response("conflict", { status: 409, headers });
          };
        },
      },
    );
  }

  // History entries the runtime did not create (application state, fragment
  // links) stay native: going back to one neither refetches nor reloads.
  await observe(
    "runtime-popstate-foreign",
    root('<p id="content">initial</p>'),
    async (w, d) => {
      w.history.pushState(null, "", "/elsewhere");
      w.history.back();
      await waitFor(() => w.location.pathname === "/frame", "history back");
      await pause(150); // A refetch or reload would start in this window.
      return {
        sameDocument: w.document === d,
        content: d.querySelector("#content").textContent,
        requests: w.fallbackRequests,
      };
    },
    {
      beforeRuntime: (w) => {
        w.fallbackRequests = [];
        w.fetch = async (url) => {
          w.fallbackRequests.push(String(url));
          return new Response("", { status: 204 });
        };
      },
    },
  );

  // An entry whose mark is gone (some engines drop it) but which shows another
  // page than the document does is refetched into the root that navigated last.
  await observe(
    "runtime-popstate-unmarked",
    root(
      '<a id="go" href="/page-two" data-hemx-boost>Go</a><div data-hemx-slot="content"><p id="text">one</p></div>',
    ),
    async (w, d) => {
      d.querySelector("#go").click();
      await waitFor(
        () => w.location.pathname === "/page-two" && d.querySelector("#text").textContent === "two",
        "navigation",
      );
      w.history.back();
      await waitFor(
        () =>
          w.location.pathname === "/frame" &&
          d.querySelector("#text").textContent === "one, refetched",
        "first refetch",
      );
      w.history.replaceState(null, "");
      w.history.forward();
      await waitFor(
        () => w.location.pathname === "/page-two" && d.querySelector("#text").textContent === "two",
        "forward refetch",
      );
      w.history.back();
      await waitFor(
        () =>
          w.location.pathname === "/frame" &&
          d.querySelector("#text").textContent === "one, refetched",
        "unmarked refetch",
      );
      return { requests: w.unmarkedRequests, diagnostics: w.observed.diagnostics };
    },
    {
      beforeRuntime: (w) => {
        w.unmarkedRequests = [];
        const page = (text) =>
          new Response(
            `<main data-hemx-root data-hemx-build="0"><div data-hemx-slot="content"><p id="text">${text}</p></div></main>`,
            { headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" } },
          );
        w.fetch = async (url) => {
          const path = new URL(url, w.location.href).pathname;
          w.unmarkedRequests.push(path);
          return page(path === "/page-two" ? "two" : "one, refetched");
        };
      },
    },
  );

  // A Hemx entry whose root cannot be found again is an ordinary reload,
  // never a refetch into some other root.
  await observe(
    "runtime-popstate-fallback",
    root('<p id="content">initial</p>'),
    async (w, d) => {
      const requests = w.fallbackRequests; // The reloaded document has a new global.
      w.history.replaceState({ hemx: { root: { id: "gone" }, entry: "gone" } }, "");
      w.history.pushState(null, "", "/elsewhere");
      w.history.back();
      await waitFor(
        () => w.document !== d && w.document.readyState === "complete",
        "document reload",
      );
      return { reloaded: true, path: w.location.pathname, requests };
    },
    {
      beforeRuntime: (w) => {
        w.fallbackRequests = [];
        w.fetch = async (url) => {
          w.fallbackRequests.push(String(url));
          return new Response("", { status: 204 });
        };
      },
    },
  );

  // data-hemx-boost on a link, a GET form or an element around them opts them
  // into partial navigation; data-hemx-history only picks push or replace.
  await observe(
    "runtime-boost",
    root(
      '<nav data-hemx-boost data-hemx-history="replace"><a id="boosted" href="/boosted">b</a>' +
        '<form id="search" action="/found"><input name="q" value="x"><button id="find">Find</button></form></nav>' +
        '<a id="plain" href="/x">p</a><a id="history-only" href="/y" data-hemx-history="push">h</a>',
    ),
    async (w, d) => {
      // Runs after the root listener: records its decision, then keeps the
      // fixture document by stopping the native navigation.
      const handled = {};
      const decide = (event) => {
        handled[event.target.id] = event.defaultPrevented;
        event.preventDefault();
      };
      w.addEventListener("click", decide);
      for (const id of ["plain", "history-only"]) {
        d.querySelector(`#${id}`).dispatchEvent(
          new w.MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      }
      w.removeEventListener("click", decide);
      const { length } = w.history;
      d.querySelector("#boosted").click();
      await waitFor(() => w.location.pathname === "/boosted", "boosted link");
      d.querySelector("#find").click();
      await waitFor(() => w.location.pathname === "/found", "boosted GET form");
      return {
        handled,
        historyDelta: w.history.length - length,
        requests: w.observed.requests.map(
          (request) =>
            new URL(request.url, w.location.href).pathname +
            new URL(request.url, w.location.href).search,
        ),
        diagnostics: w.observed.diagnostics,
      };
    },
  );

  // Boost on the link or GET form itself is enough; without history it pushes.
  await observe(
    "runtime-boost-self",
    root(
      '<a id="self" href="/self" data-hemx-boost>s</a><form action="/self-found" data-hemx-boost><input name="q" value="y"><button id="find">Find</button></form>',
    ),
    async (w, d) => {
      const { length } = w.history;
      d.querySelector("#self").click();
      await waitFor(() => w.location.pathname === "/self", "self-boosted link");
      d.querySelector("#find").click();
      await waitFor(() => w.location.pathname === "/self-found", "self-boosted GET form");
      // Pushed entries: going back returns to the previous page, not past it.
      w.history.back();
      await waitFor(() => w.location.pathname !== "/self-found", "history back");
      const back = w.location.pathname;
      return {
        historyGrew: w.history.length > length,
        back,
        requests: w.observed.requests.map(
          (request) =>
            new URL(request.url, w.location.href).pathname +
            new URL(request.url, w.location.href).search,
        ),
        diagnostics: w.observed.diagnostics,
      };
    },
  );

  // History alone does not enhance a GET form.
  await observe(
    "runtime-history-only-form",
    root(
      '<form action="/native-get" data-hemx-history="replace"><button id="go">Go</button></form>',
    ),
    async (w, d) => {
      let unloading = false;
      w.addEventListener("beforeunload", () => {
        unloading = true;
      });
      const { requests } = w.observed;
      d.querySelector("#go").click();
      await waitFor(() => unloading, "native GET");
      return { unloading, requests: requests.length };
    },
  );

  // Boost never turns an ordinary POST form into a Hemx request.
  await observe(
    "runtime-boost-post",
    root(
      '<div data-hemx-boost><form id="save" method="post" action="/saved-natively"><button id="submit">Save</button></form></div>',
    ),
    async (w, d) => {
      let unloading = false;
      w.addEventListener("beforeunload", () => {
        unloading = true;
      });
      const { requests } = w.observed;
      d.querySelector("#submit").click();
      await waitFor(() => unloading, "native POST");
      return { unloading, requests: requests.length };
    },
  );

  // A built root never applies a page that names no build: the browser
  // navigates to it instead.
  await observe(
    "runtime-nav-unbuilt",
    root(
      '<a id="go" href="/not-hemx" data-hemx-boost>Go</a><div data-hemx-slot="content"><p id="text">mine</p></div>',
    ),
    async (w, d) => {
      let unloading = false;
      w.addEventListener("beforeunload", () => {
        unloading = true;
      });
      const text = () => d.querySelector("#text")?.textContent ?? null;
      // The frame navigates away; keep what is read from it before that.
      const requests = w.unbuiltRequests;
      // The navigation is seen through to its end: one still on its way when
      // the fixture goes would leave the session history in either of two
      // states for the fixtures after it.
      let loaded = false;
      w.frameElement.addEventListener(
        "load",
        () => {
          loaded = true;
        },
        { once: true },
      );
      d.querySelector("#go").click();
      await waitFor(() => unloading, "native navigation");
      const before = text();
      await waitFor(() => loaded, "the page the browser went to");
      return { unloading, text: before, requests, landed: w.location.pathname };
    },
    {
      beforeRuntime: (w) => {
        w.unbuiltRequests = [];
        w.fetch = async (url) => {
          w.unbuiltRequests.push(new URL(url, w.location.href).pathname);
          return new Response(
            '<main data-hemx-root><div data-hemx-slot="content"><p id="text">foreign</p></div></main>',
            { headers: { "Content-Type": "text/html" } },
          );
        };
      },
    },
  );

  // A later navigation of the root wins, even when the earlier response
  // arrives afterwards and the transport ignores the abort: the earlier one
  // applies no content, history entry (204) or native fallback (no build).
  for (const slow of ["html", "body", "empty", "unbuilt"]) {
    await observe(
      `runtime-nav-supersede-${slow}`,
      root(
        '<a id="slow" href="/slow" data-hemx-boost>Slow</a><a id="fast" href="/fast" data-hemx-boost>Fast</a><div data-hemx-slot="content"><p id="text">start</p></div>',
      ),
      async (w, d) => {
        let unloading = false;
        w.addEventListener("beforeunload", () => {
          unloading = true;
        });
        const { length } = w.history;
        d.querySelector("#slow").click();
        await waitFor(() => w.navSignals.slow, "slow request");
        d.querySelector("#fast").click();
        await waitFor(() => d.querySelector("#text").textContent === "fast", "fast page");
        w.releaseSlow();
        await pause(150);
        return {
          text: d.querySelector("#text").textContent,
          path: w.location.pathname,
          historyDelta: w.history.length - length,
          unloading,
          slowAborted: w.navSignals.slow.aborted,
          diagnostics: w.observed.diagnostics,
        };
      },
      {
        beforeRuntime: (w) => {
          w.navSignals = {};
          const gate = new Promise((resolve) => {
            w.releaseSlow = resolve;
          });
          const page = (text, headers) =>
            new Response(
              `<main data-hemx-root data-hemx-build="0"><div data-hemx-slot="content"><p id="text">${text}</p></div></main>`,
              { headers: { "Content-Type": "text/html", ...headers } },
            );
          w.fetch = async (url, options) => {
            const name = new URL(url, w.location.href).pathname.slice(1);
            w.navSignals[name] = options.signal;
            if (name !== "slow") {
              return page(name, { "X-Hemx-Fingerprint": "0" });
            }
            if (slow === "body") {
              // Headers arrive at once; the body only after the newer navigation.
              const text = new w.TextEncoder().encode(
                `<main data-hemx-root data-hemx-build="0"><div data-hemx-slot="content"><p id="text">slow</p></div></main>`,
              );
              const body = new w.ReadableStream({
                async pull(controller) {
                  await gate;
                  controller.enqueue(text);
                  controller.close();
                },
              });
              return new w.Response(body, {
                headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" },
              });
            }
            await gate;
            if (slow === "empty") {
              return new Response(null, { status: 204 });
            }
            return page(name, slow === "html" ? { "X-Hemx-Fingerprint": "0" } : {});
          };
        },
      },
    );
  }

  // Application history state survives, and its entry still returns to the
  // root that navigated away from it.
  await observe(
    "runtime-popstate-app-state",
    root(
      '<a id="go" href="/two" data-hemx-boost>Go</a><div data-hemx-slot="content"><p id="text">one</p></div>',
    ),
    async (w, d) => {
      // WebKit drops the replaced state of a new iframe's first entry once an
      // earlier, removed fixture frame left history entries behind; measure that
      // here, so the assertion asks only what this engine can keep.
      w.history.replaceState({ probe: 1 }, "");
      w.history.pushState(null, "", "/probe");
      await new Promise((resolve) => {
        w.addEventListener("popstate", resolve, { once: true });
        w.history.back();
      });
      const keepsFirstEntryState = JSON.stringify(w.history.state) === '{"probe":1}';
      w.history.replaceState({ app: 1 }, "");
      d.querySelector("#go").click();
      await waitFor(
        () => w.location.pathname === "/two" && d.querySelector("#text").textContent === "two",
        "navigation",
      );
      w.history.back();
      await waitFor(
        () =>
          w.location.pathname === "/frame" &&
          d.querySelector("#text").textContent === "one, refetched",
        "history refetch",
      );
      return { keepsFirstEntryState, state: w.history.state, diagnostics: w.observed.diagnostics };
    },
    {
      beforeRuntime: (w) => {
        const page = (text) =>
          new Response(
            `<main data-hemx-root data-hemx-build="0"><div data-hemx-slot="content"><p id="text">${text}</p></div></main>`,
            { headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" } },
          );
        w.fetch = async (url) =>
          page(new URL(url, w.location.href).pathname === "/two" ? "two" : "one, refetched");
      },
    },
  );

  // A link's effective target includes the document's <base target>.
  await observe(
    "runtime-base-target",
    root(
      '<a id="inherits" href="/x" data-hemx-boost>i</a><a id="self" href="/y" target="_self" data-hemx-boost>s</a>',
    ),
    async (w, d) => {
      const handled = {};
      w.addEventListener("click", (event) => {
        handled[event.target.id] = event.defaultPrevented;
        event.preventDefault();
      });
      for (const id of ["inherits", "self"]) {
        d.querySelector(`#${id}`).dispatchEvent(
          new w.MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      }
      await waitFor(() => w.observed.requests.length === 1, "self navigation").catch(() => {});
      return {
        handled,
        requests: w.observed.requests.map(
          (request) => new URL(request.url, w.location.href).pathname,
        ),
      };
    },
    {
      beforeRuntime: (_w, d) => {
        const base = d.createElement("base");
        base.setAttribute("target", "_blank");
        d.head.prepend(base);
      },
    },
  );

  // Hiding the page cancels its request; the one queued behind it never starts.
  await observe(
    "runtime-pagehide-queue",
    root(
      '<button id="act" type="button" data-hemx-action="5" data-hemx-policy="queue">Save</button>',
    ),
    async (w, d) => {
      const button = d.querySelector("#act");
      button.click();
      button.click();
      await waitFor(() => w.queueRequests === 1, "first request");
      w.dispatchEvent(new w.PageTransitionEvent("pagehide", { persisted: true }));
      await waitFor(() => !button.hasAttribute("aria-busy"), "page-hide abort");
      await pause(150); // The queued request would start in this window.
      return { requests: w.queueRequests, diagnostics: w.observed.diagnostics };
    },
    {
      beforeRuntime: (w) => {
        w.queueRequests = 0;
        w.fetch = (_url, options) =>
          new Promise((_, reject) => {
            w.queueRequests += 1;
            options.signal.addEventListener("abort", () => reject(options.signal.reason));
          });
      },
    },
  );

  // Back refetches into the root that made the entry, not the first root.
  const second =
    '<section id="second" data-hemx-root data-hemx-build="0"><a id="go" href="/second-two" data-hemx-boost>Go</a><div data-hemx-slot="content"><p id="text">second one</p></div></section>';
  await observe(
    "runtime-popstate-root",
    root('<p id="first">first</p>') + second,
    async (w, d) => {
      d.querySelector("#go").click();
      await waitFor(() => w.location.pathname === "/second-two", "second root navigation");
      w.history.back();
      await waitFor(
        () =>
          w.location.pathname === "/frame" &&
          d.querySelector("#text")?.textContent === "second one, refetched",
        "refetch into the second root",
      );
      return {
        first: d.querySelector("#first")?.textContent ?? null,
        state: w.history.state,
        requests: w.rootRequests,
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) => {
        w.rootRequests = [];
        const page = (text) =>
          new Response(
            `<section id="second" data-hemx-root data-hemx-build="0"><div data-hemx-slot="content"><p id="text">${text}</p></div></section>`,
            { headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" } },
          );
        w.fetch = async (url) => {
          const path = new URL(url, w.location.href).pathname;
          w.rootRequests.push(path);
          return page(path === "/second-two" ? "second two" : "second one, refetched");
        };
      },
    },
  );
}
