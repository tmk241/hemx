// Observations only: Rust owns the expected outcomes. These cases follow one
// page through navigation: places on a page, requests that belong to a page,
// who an error is for, and what a response may change in a control.
export async function observePageCases({ observe, root, cases: rust, waitFor, pause }) {
  const visit = rust.wire["visit-same-build"];
  // Requests are held until the case answers them, in whatever order it likes.
  function hold(w) {
    const calls = [];
    w.fetch = (url, options = {}) =>
      new Promise((resolve) => {
        const target = new URL(url, w.location.href);
        calls.push({
          path: target.pathname,
          query: target.search,
          method: options.method || "GET",
          signal: options.signal,
          resolve,
        });
      });
    return calls;
  }
  const answer = (w, body) =>
    new w.Response(`<!doctype html><main data-hemx-root data-hemx-build="0">${body}</main>`, {
      headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" },
    });
  // An answer without a root is a part: it updates the resources it holds.
  const part = (w, body) =>
    new w.Response(body, { headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" } });
  const far = '<p id="place" style="margin-top:3000px">place</p>';

  // A link to a place on the page already shown is the browser's own
  // fragment navigation: nothing is fetched and :target follows.
  // It is also the latest navigation: one still on its way to another page
  // must not arrive after it.
  await observe(
    "page-fragment-same",
    root(
      '<div data-hemx-boost><a id="jump" href="#place">Jump</a><a id="other" href="/other">Other</a></div>' +
        `<div data-hemx-slot="content"><p id="text">one</p></div>${far}`,
    ),
    async (w, d) => {
      const prevented = [];
      w.addEventListener("click", (event) => prevented.push(event.defaultPrevented));
      let navigated = 0;
      d.addEventListener("hemx:navigated", () => navigated++);
      d.querySelector("#other").click();
      await waitFor(() => w.calls.length === 1, "held navigation");
      d.querySelector("#jump").click();
      await waitFor(
        () => w.location.hash === "#place" && w.scrollY > 0,
        "native fragment navigation",
      );
      const superseded = w.calls[0].signal.aborted;
      w.calls[0].resolve(answer(w, '<div data-hemx-slot="content"><p id="text">other</p></div>'));
      await pause(100); // A refetch, or the superseded page, would arrive in this window.
      return {
        prevented,
        target: d.querySelector(":target")?.id ?? null,
        path: w.location.pathname,
        requests: w.calls.map((call) => call.path),
        superseded,
        text: d.querySelector("#text").textContent,
        navigated,
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) => {
        w.calls = hold(w);
      },
    },
  );

  // A boosted link to a place on another page arrives there as a page load
  // would, and the entry it made still refetches on the way back and forth.
  await observe(
    "page-fragment-other",
    root(
      '<a id="go" href="/page-two#place" data-hemx-boost>Go</a><div data-hemx-slot="content"><p id="text">one</p></div>',
    ),
    async (w, d) => {
      const navigated = [];
      d.addEventListener("hemx:navigated", (event) => {
        const url = new URL(event.detail.url);
        navigated.push({
          owner: event.target === d.querySelector("main"),
          to: url.pathname + url.hash,
        });
      });
      const { length } = w.history;
      d.querySelector("#go").click();
      await waitFor(
        () =>
          w.location.pathname === "/page-two" &&
          w.location.hash === "#place" &&
          navigated.length === 1 &&
          w.scrollY > 0,
        "navigation to a place",
      );
      const arrived = {
        target: d.querySelector(":target")?.id ?? null,
        text: d.querySelector("#text").textContent,
        historyDelta: w.history.length - length,
        marked: typeof w.history.state?.hemx?.entry === "string",
      };
      w.history.back();
      await waitFor(
        () =>
          w.location.pathname === "/frame" &&
          d.querySelector("#text").textContent === "one, refetched" &&
          navigated.length === 2,
        "way back",
      );
      w.history.forward();
      await waitFor(
        () =>
          w.location.pathname === "/page-two" &&
          d.querySelector("#text").textContent === "two" &&
          navigated.length === 3,
        "way forth",
      );
      return { arrived, navigated, requests: w.pageRequests, diagnostics: w.observed.diagnostics };
    },
    {
      beforeRuntime: (w) => {
        w.pageRequests = [];
        w.fetch = async (url) => {
          const path = new URL(url, w.location.href).pathname;
          w.pageRequests.push(path);
          return answer(
            w,
            `<div data-hemx-slot="content">${path === "/page-two" ? `<p id="text">two</p>${far}` : '<p id="text">one, refetched</p>'}</div>`,
          );
        };
      },
    },
  );

  // Requests belong to the page that started them. The next page keeps the
  // asking form's element (same id), so only cancelling tells the answers apart.
  const paged = (text, action) =>
    `<div data-hemx-resource="4"><form id="poll" method="post" action="${action}" data-hemx-action="7"><button id="ask">Ask</button></form>` +
    `<button id="late" type="button" data-hemx-action="9" data-hemx-debounce="80ms">Late</button><p id="text" data-hemx-resource="6">${text}</p></div>`;
  // What the templates name (slots, rows, forms) is the page; the shell around
  // them goes on, except for an element the next page no longer has.
  const around = (extra) =>
    '<a id="go" href="/page-two" data-hemx-boost>Go</a>' +
    extra +
    '<form id="shell" method="post" action="/shell" data-hemx-action="8"><button id="keep">Keep</button></form><p id="note" data-hemx-resource="5">shell</p>';
  const once =
    '<button id="once" type="button" data-hemx-action="6" data-hemx-param-only="one">Once</button>';
  await observe(
    "page-leave-cancels",
    root(around(once) + paged("one", "/poll")),
    async (w, d) => {
      const call = (path) => w.calls.find((candidate) => candidate.path === path);
      const poll = d.querySelector("#poll");
      d.querySelector("#ask").click();
      d.querySelector("#keep").click();
      d.querySelector("#once").click();
      d.querySelector("#late").click();
      await waitFor(() => call("/poll") && call("/shell") && call("/frame"), "held requests");
      d.querySelector("#go").click();
      await waitFor(() => call("/page-two"), "navigation request");
      call("/page-two").resolve(answer(w, around("") + paged("two", "/other")));
      await waitFor(
        () => w.location.pathname === "/page-two" && d.querySelector("#text").textContent === "two",
        "navigation",
      );
      const kept = d.querySelector("#poll") === poll;
      const aborted = {
        poll: call("/poll").signal.aborted,
        shell: call("/shell").signal.aborted,
        removed: call("/frame").signal.aborted,
      };
      // Let the cancelled transport answer anyway: none of it may reach the page.
      call("/poll").resolve(part(w, '<p id="text" data-hemx-resource="6">stale</p>'));
      call("/shell").resolve(part(w, '<p id="note" data-hemx-resource="5">kept</p>'));
      await waitFor(() => d.querySelector("#note").textContent === "kept", "the shell's answer");
      await pause(200); // The debounced send would start in this window.
      return {
        kept,
        aborted,
        text: d.querySelector("#text").textContent,
        posts: w.calls
          .filter((candidate) => candidate.method === "POST")
          .map((candidate) => candidate.path),
        busy: d.querySelectorAll("[aria-busy]").length,
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) => {
        w.calls = hold(w);
      },
    },
  );

  // A list that goes on by itself is still the page the person is on: what they
  // asked for there goes on too, and a link they pressed is not taken back.
  const film =
    '<form id="keep" method="post" action="/keep" data-hemx-action="7" data-hemx-resource="8"><button>Keep</button></form>';
  const more = (next) =>
    `<form id="more-${next}" action="/list" data-hemx-boost data-hemx-history="replace" data-hemx-revealed><input type="hidden" name="page" value="${next}">more</form>`;
  const list = (pages) =>
    `<div data-hemx-slot="list"><a id="open" href="/film" data-hemx-boost>Film</a>${film}<p id="pages">${pages}</p><p id="kept" data-hemx-resource="6">no</p><div style="height:${3000 * pages}px"></div>${more(pages + 1)}</div>`;
  const reveal = (w, d) => w.scrollTo(0, d.documentElement.scrollHeight);
  await observe(
    "reveal-keeps-requests",
    root(list(1)),
    async (w, d) => {
      const call = (path) => w.calls.find((candidate) => candidate.path === path);
      d.querySelector("#keep button").click();
      await waitFor(() => call("/keep"), "the action");
      reveal(w, d);
      await waitFor(() => call("/list"), "the next part");
      call("/list").resolve(answer(w, list(2)));
      await waitFor(() => d.querySelector("#pages").textContent === "2", "the longer list");
      const { aborted } = call("/keep").signal;
      call("/keep").resolve(part(w, '<p id="kept" data-hemx-resource="6">yes</p>'));
      await pause(100); // Its answer would be applied, or dropped, in this window.
      return {
        aborted,
        kept: d.querySelector("#kept").textContent,
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) => {
        w.calls = hold(w);
      },
    },
  );
  for (const arrives of [true, false]) {
    await observe(
      `reveal-waits-${arrives ? "arrived" : "failed"}`,
      root(list(1)),
      async (w, d) => {
        const paths = () => w.calls.map((candidate) => candidate.path + candidate.query);
        d.querySelector("#open").click();
        await waitFor(() => w.calls.length === 1, "the pressed link");
        reveal(w, d);
        await pause(150); // The list would ask for its next part in this window.
        const meanwhile = { asked: paths(), aborted: w.calls[0].signal.aborted };
        w.calls[0].resolve(
          arrives
            ? answer(w, '<div data-hemx-slot="list"><p id="film">film</p></div>')
            : new w.Response("other build", { headers: { "X-Hemx-Fingerprint": "1" } }),
        );
        await pause(150);
        return {
          meanwhile,
          asked: paths(),
          path: w.location.pathname,
          film: d.querySelector("#film") !== null,
        };
      },
      {
        beforeRuntime: (w) => {
          w.calls = hold(w);
        },
      },
    );
  }

  // The page that arrives may hold the very same form: it asks for its own list.
  // Two lists that waited go on one after the other, neither cancelling the other.
  // A list whose request was given up for a link goes on once that link failed.
  // A part that cannot be shown is told, and nobody is thrown off the page.
  const grows = (id, action = "/list") =>
    `<form id="${id}" action="${action}" data-hemx-boost data-hemx-history="replace" data-hemx-revealed><input type="hidden" name="page" value="2">more</form>`;
  const film2 = '<a id="open" href="/film" data-hemx-boost>Film</a>';
  const lists = (body, text = "list") =>
    `<div data-hemx-slot="list">${film2}<p id="text">${text}</p>${body}</div>`;
  const stale = (w) => new w.Response("other build", { headers: { "X-Hemx-Fingerprint": "1" } });
  const asked = (w) => w.calls.map((candidate) => candidate.path + candidate.query);
  const add = (d, html) => d.querySelector("#text").insertAdjacentHTML("afterend", html);
  const cases = {
    async "reveal-same-form"(w, d) {
      d.querySelector("#open").click();
      add(d, grows("more-2"));
      await pause(150);
      w.calls[0].resolve(answer(w, lists(grows("more-2", "/film/cast"), "film")));
      await pause(250);
      return { asked: asked(w), path: w.location.pathname };
    },
    async "reveal-two-waiting"(w, d) {
      d.querySelector("#open").click();
      add(d, grows("a", "/a") + grows("b", "/b"));
      await pause(150);
      w.calls[0].resolve(stale(w));
      await waitFor(() => w.calls.length > 1, "the first list to go on");
      await pause(100);
      const first = { count: w.calls.length, aborted: w.calls[1].signal.aborted };
      w.calls[1].resolve(answer(w, lists(grows("b", "/b"), "longer")));
      await pause(250);
      return {
        first,
        asked: asked(w),
        aborted: w.calls.map((candidate) => candidate.signal.aborted),
      };
    },
    async "reveal-given-up"(w, d) {
      add(d, grows("more-2"));
      await waitFor(() => w.calls.length === 1, "the list to go on");
      d.querySelector("#open").click();
      await waitFor(() => w.calls.length === 2, "the pressed link");
      w.calls[0].resolve(stale(w)); // Its transport ends late.
      await pause(50);
      const meanwhile = asked(w);
      w.calls[1].resolve(stale(w));
      await pause(250);
      return { meanwhile, asked: asked(w), path: w.location.pathname };
    },
    // The same where the trigger is a button in the form.
    async "reveal-given-up-button"(w, d) {
      const button = "<button data-hemx-revealed>more</button>";
      add(
        d,
        grows("more-2")
          .replace(" data-hemx-revealed", "")
          .replace("more</form>", `${button}</form>`),
      );
      await waitFor(() => w.calls.length === 1, "the list to go on");
      d.querySelector("#open").click();
      await waitFor(() => w.calls.length === 2, "the pressed link");
      w.calls[0].resolve(stale(w));
      w.calls[1].resolve(stale(w));
      await pause(250);
      return asked(w);
    },
    // A place on the page is no other page: the list goes on.
    async "reveal-place"(w, d) {
      add(d, `${grows("more-2")}<a id="place" href="#text" data-hemx-boost>Top</a>`);
      await waitFor(() => w.calls.length === 1, "the list to go on");
      d.querySelector("#place").click();
      await waitFor(() => w.location.hash === "#text", "the place");
      return w.calls[0].signal.aborted;
    },
    // A Visit may be the list's own doing: it is not sent again for one.
    async "reveal-visit"(w, d) {
      add(d, grows("more-2"));
      await waitFor(() => w.calls.length === 1, "the list to go on");
      w.hemx.applyBatch(new w.Uint8Array(visit).buffer, d.querySelector("main"));
      await waitFor(() => w.calls.length === 2, "the visited page");
      w.calls[0].resolve(stale(w));
      w.calls[1].resolve(stale(w));
      await pause(250);
      return asked(w);
    },
    async "reveal-hidden"(w, d) {
      d.querySelector("#open").click();
      add(d, grows("more-2"));
      await pause(150);
      w.dispatchEvent(new w.PageTransitionEvent("pagehide", { persisted: true }));
      w.calls[0].resolve(stale(w)); // Its transport ends late.
      await pause(250);
      return { asked: asked(w), aborted: w.calls[0].signal.aborted };
    },
    async "reveal-fails"(w, d) {
      let unloading = false;
      w.addEventListener("beforeunload", () => {
        unloading = true;
      });
      add(d, grows("more-2"));
      await waitFor(() => w.calls.length === 1, "the list to go on");
      w.calls[0].resolve(new w.Response("bad gateway", { status: 502 }));
      await pause(200);
      return {
        unloading,
        text: d.querySelector("#text").textContent,
        asked: asked(w),
        diagnostics: w.observed.diagnostics,
      };
    },
    async "poll-waits"(w, d) {
      add(d, grows("poll", "/poll").replace("data-hemx-revealed", 'data-hemx-every="60ms"'));
      await waitFor(() => w.calls.length === 1, "the poll");
      w.calls[0].resolve(answer(w, lists("", "polled")));
      await waitFor(() => d.querySelector("#text").textContent === "polled", "its answer");
      add(d, grows("poll", "/poll").replace("data-hemx-revealed", 'data-hemx-every="60ms"'));
      d.querySelector("#open").click();
      await pause(250); // Several polls would be due in this window.
      const result = { asked: asked(w), aborted: w.calls.at(-1).signal.aborted };
      w.calls.at(-1).resolve(answer(w, lists("", "film")));
      await waitFor(() => d.querySelector("#text").textContent === "film", "the pressed page");
      return result;
    },
  };
  for (const [name, run] of Object.entries(cases)) {
    await observe(name, root(lists("")), run, {
      beforeRuntime: (w) => {
        w.calls = hold(w);
      },
    });
  }

  // Another page sends for what it shows, also where the morph kept the element
  // that had sent for the page before: a search typed on while its list grows.
  const short = (q) =>
    `<div data-hemx-slot="list"><a id="narrow" href="/search?q=ab" data-hemx-boost>ab</a><p id="q">${q}</p><form id="more-2" action="/list" data-hemx-boost data-hemx-history="replace" data-hemx-revealed><input type="hidden" name="q" value="${q}">more</form></div>`;
  await observe(
    "reveal-again",
    root(short("a")),
    async (w, d) => {
      await waitFor(() => w.calls.length === 1, "the first list to go on");
      const form = d.querySelector("#more-2");
      d.querySelector("#narrow").click();
      await waitFor(() => w.calls.length === 2, "the narrower search");
      const superseded = w.calls[0].signal.aborted;
      w.calls[0].resolve(answer(w, short("stale"))); // Its transport ends late.
      w.calls[1].resolve(answer(w, short("ab")));
      await waitFor(() => d.querySelector("#q").textContent === "ab", "its list");
      await pause(150); // The new list would ask for its next part in this window.
      return {
        kept: d.querySelector("#more-2") === form,
        superseded,
        asked: w.calls.map((candidate) => candidate.path + candidate.query),
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) => {
        w.calls = hold(w);
      },
    },
  );

  // An error names the form or link whose request, or whose answer, failed.
  await observe(
    "error-source",
    root(
      '<form id="f" method="post" action="/fail" data-hemx-action="7"><button>F</button></form>' +
        '<form id="g" method="post" action="/garbled" data-hemx-action="8"><button>G</button></form>' +
        '<a id="go" href="/gone" data-hemx-boost>Go</a><p data-hemx-error hidden></p>',
    ),
    async (w, d) => {
      const errors = [];
      // A missing `source` is not the same as the null that says nobody asked.
      const missing = (detail) => ("source" in detail ? null : "missing");
      d.addEventListener("hemx:error", (event) =>
        errors.push({
          code: event.detail.code,
          source:
            event.detail.source instanceof w.Element
              ? event.detail.source.id
              : (event.detail.source ?? missing(event.detail)),
        }),
      );
      // An application's batch applied from a listener, while g's answer is
      // being applied, is still nobody's request.
      let nested = false;
      d.addEventListener("hemx:error", () => {
        if (errors.length !== 2 || nested) {
          return;
        }
        nested = true;
        w.hemx.applyBatch(new w.Uint8Array([0]).buffer, d.querySelector("main"));
      });
      d.querySelector("#f button").click();
      await waitFor(() => errors.length === 1, "failed request");
      d.querySelector("#g button").click();
      await waitFor(() => errors.length === 3, "failed answer and the batch applied meanwhile");
      w.hemx.applyBatch(new w.Uint8Array([0]).buffer, d.querySelector("main"));
      d.querySelector("#go").click();
      await waitFor(() => errors.length === 5, "failed navigation");
      await pause(50);
      return errors;
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async (url) => {
          const path = new URL(url, w.location.href).pathname;
          if (path === "/fail") {
            return new w.Response("no", { status: 500 });
          }
          if (path === "/garbled") {
            return new w.Response(new w.Uint8Array([0]), {
              headers: { "Content-Type": "application/hemx", "X-Hemx-Fingerprint": "0" },
            });
          }
          throw new w.TypeError("controlled network failure");
        };
      },
    },
  );

  // What was typed while a request was on its way is newer than a response
  // that renders what the request submitted; a response that renders something
  // else is the server's word.
  const controls = ({ q, note, flag, pick, radio }) =>
    '<div data-hemx-resource="4"><form id="search" action="/search" data-hemx-boost data-hemx-history="replace">' +
    `<input id="q" name="q" value="${q}"><textarea id="note" name="note">${note}</textarea>` +
    `<input id="flag" type="checkbox" name="flag"${flag ? " checked" : ""}>` +
    `<select id="pick" name="pick"><option value="a"${pick === "a" ? " selected" : ""}>A</option><option value="b"${pick === "b" ? " selected" : ""}>B</option></select>` +
    `<input id="rx" type="radio" name="r" value="x"${radio === "x" ? " checked" : ""}><input id="ry" type="radio" name="r" value="y"${radio === "y" ? " checked" : ""}>` +
    '<button id="go">Go</button></form></div>';
  for (const [name, q, note] of [
    ["control-echo", "ab", "n1"],
    ["control-server", "AB", "N1"],
  ]) {
    await observe(
      name,
      root(controls({ q: "", note: "", flag: false, pick: "a", radio: "x" })),
      async (w, d) => {
        const field = (id) => d.querySelector(`#${id}`);
        // What was submitted is what the controls held when they were
        // serialized, whatever a formdata listener does to them afterwards.
        d.querySelector("#search").addEventListener("formdata", () => {
          field("q").value = "changed by a listener";
        });
        field("q").value = "ab";
        field("note").value = "n1";
        field("flag").checked = true;
        field("pick").value = "b";
        field("ry").checked = true;
        field("go").click();
        await waitFor(() => w.calls.length === 1, "search request");
        const sent = w.calls[0].query;
        field("q").value = "abc";
        field("q").setSelectionRange(1, 1);
        field("note").value = "n12";
        field("flag").checked = false;
        field("pick").value = "a";
        field("rx").checked = true;
        const input = field("q");
        w.calls[0].resolve(answer(w, controls({ q, note, flag: true, pick: "b", radio: "y" })));
        await waitFor(() => w.location.pathname === "/search", "search answer");
        return {
          sent,
          same: field("q") === input,
          q: field("q").value,
          caret: field("q").selectionStart,
          note: field("note").value,
          flag: field("flag").checked,
          pick: field("pick").value,
          radio: d.querySelector("#search input[type=radio]:checked")?.value ?? null,
          defaults: {
            q: field("q").defaultValue,
            note: field("note").defaultValue,
            flag: field("flag").defaultChecked,
          },
          diagnostics: w.observed.diagnostics,
        };
      },
      {
        beforeRuntime: (w) => {
          w.calls = hold(w);
        },
      },
    );
  }

  // A search that follows typing: the answer for what was sent first neither
  // takes back what was typed since nor cancels the send that is due for it.
  const search = (q) =>
    '<div data-hemx-resource="4"><form id="search" action="/search" data-hemx-boost data-hemx-history="replace" ' +
    `data-hemx-on="input submit" data-hemx-debounce="60ms"><input id="q" name="q" value="${q}"></form><p id="results">${q}</p></div>`;
  await observe(
    "search-follows-typing",
    root(search("")),
    async (w, d) => {
      const type = (text) => {
        d.querySelector("#q").value = text;
        d.querySelector("#q").dispatchEvent(new w.Event("input", { bubbles: true }));
      };
      const { length } = w.history;
      type("ab");
      await waitFor(() => w.calls.length === 1, "first search");
      type("abc"); // Its send is due once the debounce has passed.
      w.calls[0].resolve(answer(w, search("ab")));
      await waitFor(() => d.querySelector("#results").textContent === "ab", "first answer");
      const between = d.querySelector("#q").value;
      await waitFor(() => w.calls.length === 2, "the search for what was typed meanwhile");
      w.calls[1].resolve(answer(w, search("abc")));
      await waitFor(() => d.querySelector("#results").textContent === "abc", "second answer");
      return {
        between,
        queries: w.calls.map((call) => call.query),
        q: d.querySelector("#q").value,
        url: w.location.pathname + w.location.search,
        historyDelta: w.history.length - length,
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) => {
        w.calls = hold(w);
      },
    },
  );

  // Polling does not depend on the document being looked at. A page script
  // cannot really hide a tab, so this reports the hidden state to the runtime
  // (property and event) and observes what the runtime does with it; browser
  // timer throttling in real background tabs is the browser's own.
  await observe(
    "polling-while-hidden",
    root(
      '<form id="poll" method="post" action="/poll" data-hemx-action="7" data-hemx-every="40ms" data-hemx-policy="latest"></form>',
    ),
    async (w, d) => {
      let visibility = "hidden";
      Object.defineProperty(d, "visibilityState", { configurable: true, get: () => visibility });
      Object.defineProperty(d, "hidden", {
        configurable: true,
        get: () => visibility === "hidden",
      });
      d.dispatchEvent(new w.Event("visibilitychange"));
      const before = w.observed.requests.length;
      await waitFor(() => w.observed.requests.length >= before + 3, "polls while hidden");
      const whileHidden = w.observed.requests.length - before;
      visibility = "visible";
      const atReturn = w.observed.requests.length;
      d.dispatchEvent(new w.Event("visibilitychange"));
      return {
        whileHidden: whileHidden >= 3,
        sentOnReturn: w.observed.requests.length - atReturn,
        diagnostics: w.observed.diagnostics,
      };
    },
  );

  // A form that names `change` is sent when a choice changes, with its current
  // controls and without the browser's submission (validation, submit event).
  await observe(
    "form-on-change",
    root(
      '<form id="bell" method="post" action="/notify" data-hemx-action="7" data-hemx-on="change submit">' +
        '<input id="all" type="radio" name="level" value="all"><input id="none" type="radio" name="level" value="none"><input name="note" required></form>',
    ),
    async (w, d) => {
      let submits = 0;
      d.addEventListener("submit", () => submits++);
      d.querySelector("#none").click();
      await waitFor(() => w.observed.requests.length === 1, "request on change");
      await pause(50);
      const [request] = w.observed.requests;
      return {
        submits,
        requests: w.observed.requests.length,
        method: request.method,
        path: new URL(request.url).pathname,
        entries: request.entries,
        diagnostics: w.observed.diagnostics,
      };
    },
  );

  // A resource rendered more than once in a scope (one form per action of a
  // row) names no single node: a morph pairs such nodes by position. A
  // repeated id still identifies nothing and is refused.
  const twins = (second) =>
    '<section data-hemx-resource="1"><form class="one" data-hemx-resource="3"><input name="a" value="1"></form>' +
    `<form class="two" data-hemx-resource="3"><input name="a" value="${second}"></form></section>`;
  await observe("morph-repeated-resource", root(twins("2")), (w, d) => {
    const main = d.querySelector("main");
    const before = Array.from(d.querySelectorAll("form"));
    const accepted = w.hemx.applyHtml(twins("2x"), main);
    const after = Array.from(d.querySelectorAll("form"));
    const refused = w.hemx.applyHtml(
      '<section data-hemx-resource="1"><p id="twin">a</p><p id="twin">b</p></section>',
      main,
    );
    return {
      accepted,
      same: after.length === 2 && after.every((form, index) => form === before[index]),
      values: after.map((form) => form.querySelector("input").value),
      refused,
      forms: d.querySelectorAll("form").length,
      diagnostics: w.observed.diagnostics.length,
    };
  });

  // Browser code that follows server-rendered content needs no hook from
  // Hemx: a custom element is told by the browser when a morph inserts it,
  // changes its attributes, or removes it; a retained one is not connected again.
  const live = (until) =>
    `<section data-hemx-resource="1">${until === null ? "" : `<probe-live data-until="${until}"></probe-live>`}</section>`;
  await observe(
    "morph-custom-element",
    root(live(null)),
    (w, d) => {
      const main = d.querySelector("main");
      const accepted = [1, 2, null].map((until) => w.hemx.applyHtml(live(until), main));
      return { accepted, log: w.liveLog, diagnostics: w.observed.diagnostics.length };
    },
    {
      beforeRuntime: (w) => {
        w.liveLog = [];
        w.customElements.define(
          "probe-live",
          class extends w.HTMLElement {
            static observedAttributes = ["data-until"];
            connectedCallback() {
              w.liveLog.push("connected");
            }
            disconnectedCallback() {
              w.liveLog.push("disconnected");
            }
            attributeChangedCallback(_name, _old, value) {
              w.liveLog.push(`until:${value}`);
            }
          },
        );
      },
    },
  );
}
