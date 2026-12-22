// Observations only: Rust owns the expected outcomes. These cases are about
// what an answer shows: the whole page it renders, whatever its status, and
// what the person is told when there is nothing to show.

/** Streams under the probe's control: `w.streams`, in the order they opened. */
function fakeStreams(w) {
  w.streams = [];
  w.EventSource = class extends w.EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.closed = false;
      w.streams.push(this);
    }
    close() {
      this.closed = true;
    }
  };
}

export async function observeAnswerCases({ observe, root, cases, waitFor, pause }) {
  /** @type {(w: any, body: string, how?: { status?: number, attributes?: string,
   *   headers?: Record<string, string> }) => Response} */
  const html = (
    w,
    body,
    {
      status = 200,
      attributes = 'data-hemx-build="0"',
      headers = { "X-Hemx-Fingerprint": "0" },
    } = {},
  ) =>
    new w.Response(
      `<!doctype html><title>Answer</title><main data-hemx-root ${attributes}>${body}</main>`,
      { status, headers: { "Content-Type": "text/html", ...headers } },
    );
  const track = (d) => {
    const seen = [];
    d.addEventListener("hemx:error", ({ detail }) =>
      seen.push({
        code: detail.code,
        message: detail.message,
        status: detail.status,
        target: detail.target
          ? `${detail.target.resource.kind} ${detail.target.resource.id}`
          : null,
        source: detail.source?.id ?? null,
      }),
    );
    d.addEventListener("hemx:navigated", () => seen.push("navigated"));
    return seen;
  };
  const outlet = '<p id="out" data-hemx-error hidden></p>';
  const go = '<a id="go" href="/next" data-hemx-boost>Go</a>';
  const told = (d) => ({
    text: d.querySelector("#out").textContent,
    hidden: d.querySelector("#out").hidden,
  });

  // Nothing here lies in a slot: a counter, repeated forms, the root's own
  // class and stream. All of it is the page's, so all of it follows the page.
  const list = (count, title) =>
    `${go}<p id="count">${count}</p><ul>${[1, 2]
      .map(
        (n) =>
          `<li><b class="title">${title}</b><form data-hemx-resource="3" method="post"><input name="n" value="${title}${n}"></form></li>`,
      )
      .join("")}</ul>${outlet}`;
  await observe(
    "answer-whole-root",
    `<main data-hemx-root data-hemx-build="0" class="list">${list("1 unread", "a")}</main>`,
    async (_w, d) => {
      const seen = track(d);
      const main = d.querySelector("main");
      const first = d.querySelector("form");
      d.querySelector("#go").click();
      await waitFor(() => seen.length > 0, "navigation");
      return {
        seen,
        sameRoot: d.querySelector("main") === main,
        sameForm: d.querySelector("form") === first,
        root: main.className,
        count: d.querySelector("#count").textContent,
        titles: Array.from(d.querySelectorAll(".title"), (e) => e.textContent),
        fields: Array.from(d.querySelectorAll("input"), (e) => e.value),
        title: d.title,
      };
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async () =>
          html(w, list("2 unread", "b"), { attributes: 'data-hemx-build="0" class="detail"' });
      },
    },
  );

  // Without any root an answer is a part: it updates the resources it holds.
  await observe(
    "answer-fragment",
    root(`${go}<p id="around">stays</p><section data-hemx-resource="1">one</section>`),
    async (_w, d) => {
      const seen = track(d);
      d.querySelector("#go").click();
      await waitFor(() => seen.length > 0, "navigation");
      return {
        seen,
        around: d.querySelector("#around").textContent,
        part: d.querySelector("section").textContent,
      };
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async () =>
          new w.Response('<section data-hemx-resource="1">two</section>', {
            headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" },
          });
      },
    },
  );

  // A part may hold a root of its own, which is not the page around it.
  await observe(
    "answer-part-with-root",
    root(`${go}<p id="around">stays</p><section data-hemx-resource="1">one</section>`),
    async (_w, d) => {
      const seen = track(d);
      d.querySelector("#go").click();
      await waitFor(() => seen.length > 0, "navigation");
      return {
        seen,
        around: d.querySelector("#around")?.textContent ?? null,
        part: d.querySelector("section")?.textContent ?? null,
      };
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async () =>
          new w.Response(
            '<section data-hemx-resource="1">two <aside data-hemx-root data-hemx-build="0">chat</aside></section>',
            { headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" } },
          );
      },
    },
  );

  // A root that a layout slot surrounds is found by an answer without the layout.
  await observe(
    "answer-root-in-slot",
    `<div data-hemx-resource="8">${root(`${go}<p id="text">one</p>`)}</div>`,
    async (_w, d) => {
      const seen = track(d);
      d.querySelector("#go").click();
      await waitFor(() => seen.length > 0, "navigation");
      return { seen, text: d.querySelector("#text").textContent };
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async () => html(w, '<p id="text">two</p>');
      },
    },
  );

  // A nested root is no part of the page around it, and neither are its requests.
  const nested =
    '<aside data-hemx-root="chat" data-hemx-build="0"><form id="say" method="post" action="/say" data-hemx-resource="9" data-hemx-action="7"><button>Say</button></form></aside>';
  await observe(
    "answer-nested-request",
    root(`${go}<p id="text">one</p>${nested}`),
    async (w, d) => {
      d.querySelector("#say button").click();
      await waitFor(() => w.said, "the nested request");
      d.querySelector("#go").click();
      await waitFor(() => d.querySelector("#text").textContent === "two", "navigation");
      return { aborted: w.said.aborted, kept: d.querySelector("#say") !== null };
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async (url, { signal } = /** @type {RequestInit} */ ({})) => {
          if (!String(url).endsWith("/say")) {
            return html(w, `${go}<p id="text">two</p>${nested}`);
          }
          w.said = signal;
          return new Promise(() => {});
        };
      },
    },
  );

  // A page is shown whatever its status; one this root cannot show, because no
  // build or another root rendered it, is the browser's to load.
  await observe(
    "answer-status-own",
    root(`${go}<p id="text">one</p>${outlet}`),
    async (w, d) => {
      const seen = track(d);
      d.querySelector("#go").click();
      await waitFor(() => seen.length > 0, "navigation");
      return { seen, path: w.location.pathname, text: d.querySelector("#text").textContent };
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async () => html(w, '<p id="text">no such page</p>', { status: 404 });
      },
    },
  );
  const elsewhere = "<p>elsewhere</p>";
  const twins = '<i id="twin"></i><i id="twin"></i>';
  for (const [name, native] of /** @type {[string, (w: any) => Response][]} */ ([
    ["foreign", (w) => html(w, elsewhere, { status: 404, headers: {} })],
    ["other-root", (w) => html(w, elsewhere, { attributes: 'id="other" data-hemx-build="0"' })],
    [
      "other-element",
      (w) =>
        new w.Response('<div data-hemx-root data-hemx-build="0">elsewhere</div>', {
          headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" },
        }),
    ],
    ["unmatched", (w) => html(w, twins)],
  ])) {
    await observe(
      `answer-native-${name}`,
      root(`<a id="go" href="/not-hemx" data-hemx-boost>Go</a><p id="text">one</p>${outlet}`),
      async (w, d) => {
        const seen = track(d);
        let loaded = false;
        w.frameElement.addEventListener(
          "load",
          () => {
            loaded = true;
          },
          { once: true },
        );
        d.querySelector("#go").click();
        await waitFor(() => loaded, "the browser's own navigation");
        return {
          seen: seen.map(({ code, source }) => ({ code, source })),
          landed: w.location.pathname,
        };
      },
      {
        beforeRuntime: (w) => {
          w.fetch = async () => native(w);
        },
      },
    );
  }

  // Nobody asked for a recovery refetch, so its failure must not take the page.
  const rows =
    '<ul data-hemx-resource="1" data-hemx-collection=""><li data-hemx-key="z">Z</li></ul>';
  const drift = (w) => new w.Uint8Array(cases.wire["delta-move-last"]);
  for (const [name, page] of /** @type {[string, (w: any) => Response][]} */ ([
    ["fails", (w) => new w.Response("bad gateway", { status: 502 })],
    [
      "foreign",
      (w) => new w.Response("<h1>Sign in</h1>", { headers: { "Content-Type": "text/html" } }),
    ],
  ])) {
    await observe(
      `answer-refresh-${name}`,
      root(rows + outlet),
      async (w, d) => {
        const seen = track(d);
        let unloading = false;
        w.addEventListener("beforeunload", () => {
          unloading = true;
        });
        w.hemx.applyBatch(drift(w).buffer, d.querySelector("main"));
        await waitFor(() => seen.length > 0, "refetch failure");
        await pause(50);
        return {
          seen,
          unloading,
          keys: Array.from(d.querySelectorAll("li"), (e) => e.textContent),
        };
      },
      {
        beforeRuntime: (w) => {
          w.fetch = async () => page(w);
        },
      },
    );
  }

  // An effect without its place, for someone who waits and for no one.
  const batch = (w, bytes) =>
    new w.Response(bytes, {
      headers: { "Content-Type": "application/hemx", "X-Hemx-Fingerprint": "0" },
    });
  const missing = (w) => batch(w, new w.Uint8Array(cases.wire["missing-then-text"]));
  const ask =
    '<form id="ask" method="post" action="/ask" data-hemx-action="7"><button>Ask</button></form>';
  for (const gone of [false, true]) {
    await observe(
      `answer-missing-${gone ? "gone" : "waiting"}`,
      root(`${ask}<p id="text" data-hemx-resource="2">one</p>${outlet}`),
      async (w, d) => {
        const seen = track(d);
        d.querySelector("#ask button").click();
        await waitFor(() => w.release, "the request");
        if (gone) {
          d.querySelector("#ask").remove();
        }
        w.release(missing(w));
        if (gone) {
          await pause(100); // A report would come in this window.
        } else {
          await waitFor(() => seen.length > 0, "the report");
        }
        return { seen, told: told(d), text: d.querySelector("#text").textContent };
      },
      {
        beforeRuntime: (w) => {
          w.fetch = () =>
            new Promise((resolve) => {
              w.release = resolve;
            });
        },
      },
    );
  }

  // What the application refused in words is said in its words; what merely
  // failed, or was answered by something in between, is not quoted.
  for (const [name, body, status, headers] of [
    [
      "refused",
      " Diese Quelle gibt es schon. ",
      422,
      { "X-Hemx-Fingerprint": "0", "Content-Type": "text/plain; charset=utf-8" },
    ],
    ["proxy", "upstream 10.0.0.7 refused", 422, { "Content-Type": "text/plain" }],
    ["page", "<h1>Teapot</h1>", 418, { "X-Hemx-Fingerprint": "0", "Content-Type": "text/html" }],
  ]) {
    await observe(
      `answer-words-${name}`,
      root(ask + outlet),
      async (w, d) => {
        const seen = track(d);
        d.querySelector("#ask button").click();
        await waitFor(() => seen.length > 0, "the report");
        return { seen, told: told(d), requests: w.asked };
      },
      {
        beforeRuntime: (w) => {
          w.asked = 0;
          w.fetch = async () => {
            w.asked += 1;
            return new w.Response(body, { status, headers });
          };
        },
      },
    );
  }

  // The status is the answer, also when its words are lost on the way: nothing
  // is sent again, even where a ledger would allow it.
  await observe(
    "answer-words-lost",
    root(ask + outlet),
    async (w, d) => {
      const seen = track(d);
      d.querySelector("#ask button").click();
      await waitFor(() => seen.length > 0, "the report");
      await pause(50);
      return { seen, told: told(d), requests: w.asked };
    },
    {
      beforeRuntime: (w) => {
        w.asked = 0;
        w.fetch = async () => {
          w.asked += 1;
          const body = new w.ReadableStream({
            pull(controller) {
              controller.error(new w.TypeError("connection lost"));
            },
          });
          return new w.Response(body, {
            status: 422,
            headers: {
              "X-Hemx-Fingerprint": "0",
              "Content-Type": "text/plain",
              "X-Hemx-Ledger": "1",
            },
          });
        };
      },
    },
  );

  // An answer whose rows had drifted is in place once the refetched page is.
  const outcomes = (d) => {
    const seen = [];
    for (const name of ["hemx:applied", "hemx:error"]) {
      d.addEventListener(name, ({ detail }) =>
        seen.push([name.slice(5), detail.source?.id ?? null, d.querySelector("ul").textContent]),
      );
    }
    return seen;
  };
  for (const status of [200, 502]) {
    await observe(
      `answer-healed-${status}`,
      root(ask + rows),
      async (w, d) => {
        const seen = outcomes(d);
        d.querySelector("#ask button").click();
        await waitFor(() => w.release, "the refetch");
        await pause(50); // Told too early, it would be told here.
        const before = [...seen];
        w.release(html(w, ask + rows.replace(">Z<", ">healed<"), { status }));
        await waitFor(() => seen.length >= 2, "both outcomes");
        return { before, seen };
      },
      {
        beforeRuntime: (w) => {
          w.fetch = async (_url, { method } = /** @type {RequestInit} */ ({})) =>
            method === "POST"
              ? batch(w, drift(w))
              : new Promise((resolve) => {
                  w.release = resolve;
                });
        },
      },
    );
  }

  // A change made while the page was being fetched may not be on it yet: one
  // more fetch brings it, and only then is the second answer in place.
  await observe(
    "answer-healed-meanwhile",
    root(ask + rows),
    async (w, d) => {
      const seen = outcomes(d);
      const button = d.querySelector("#ask button");
      const page = (text) => html(w, ask + rows.replace(">Z<", `>${text}<`));
      button.click();
      await waitFor(() => w.pages.length === 1, "the refetch");
      button.click();
      await waitFor(
        () => w.posts === 2 && !d.querySelector("[aria-busy=true]"),
        "the second answer",
      );
      await pause(20);
      w.pages[0](page("early"));
      await waitFor(() => w.pages.length === 2, "the further refetch");
      const between = seen.filter(([, source]) => source).length;
      w.pages[1](page("late"));
      await waitFor(() => seen.filter(([, source]) => source).length === 2, "both outcomes");
      await pause(50);
      return { between, seen: seen.filter(([, source]) => source), fetched: w.pages.length };
    },
    {
      beforeRuntime: (w) => {
        w.pages = [];
        w.posts = 0;
        w.fetch = async (_url, { method } = /** @type {RequestInit} */ ({})) => {
          if (method !== "POST") {
            return new Promise((resolve) => {
              w.pages.push(resolve);
            });
          }
          w.posts += 1;
          return batch(w, drift(w));
        };
      },
    },
  );

  // Rows that drift while somebody is on the way to another page do not hold
  // that up, and going to a place on this page does not stop their refetch.
  await observe(
    "answer-drift-leaving",
    root(`${go}${rows}<p id="text">one</p>`),
    async (w, d) => {
      const seen = track(d);
      d.querySelector("#go").click();
      await waitFor(() => w.asked.length === 1, "the navigation");
      w.hemx.applyBatch(drift(w).buffer, d.querySelector("main"));
      await pause(20);
      w.release(html(w, `<p id="text">two</p>`));
      await waitFor(() => seen.length > 0, "the page");
      return { seen, asked: w.asked, text: d.querySelector("#text").textContent };
    },
    {
      beforeRuntime: (w) => {
        w.asked = [];
        w.fetch = (url) => {
          w.asked.push(new URL(url, w.location.href).pathname);
          return new Promise((resolve) => {
            w.release = resolve;
          });
        };
      },
    },
  );
  // A navigation that brings no page brings no rows either: the refetch follows,
  // and only then is the answer in place.
  await observe(
    "answer-drift-failed-leaving",
    root(`${go}${ask}${rows}`),
    async (w, d) => {
      const seen = outcomes(d);
      d.querySelector("#go").click();
      await waitFor(() => w.pages.length === 1, "the navigation");
      d.querySelector("#ask button").click();
      await waitFor(() => w.posts === 1, "the action");
      await pause(20);
      const early = [...seen];
      w.pages[0].reject(new w.TypeError("connection lost"));
      await waitFor(() => w.pages.length === 2, "the refetch");
      w.pages[1].resolve(html(w, ask + rows.replace(">Z<", ">healed<")));
      await waitFor(() => seen.some(([, source]) => source === "ask"), "the answer");
      return { early, seen };
    },
    {
      beforeRuntime: (w) => {
        w.pages = [];
        w.posts = 0;
        w.fetch = async (_url, { method } = /** @type {RequestInit} */ ({})) => {
          if (method !== "POST") {
            return new Promise((resolve, reject) => {
              w.pages.push({ resolve, reject });
            });
          }
          w.posts += 1;
          return batch(w, drift(w));
        };
      },
    },
  );
  // A navigation answered by effects does not wait for itself.
  await observe(
    "answer-drift-navigation",
    root(`${go}${rows}`),
    async (w, d) => {
      const seen = outcomes(d);
      d.querySelector("#go").click();
      await waitFor(() => seen.length > 0, "the refetched page");
      return { seen, asked: w.asked };
    },
    {
      beforeRuntime: (w) => {
        w.asked = 0;
        w.fetch = async () => {
          w.asked += 1;
          return w.asked === 1 ? batch(w, drift(w)) : html(w, rows.replace(">Z<", ">healed<"));
        };
      },
    },
  );
  await observe(
    "answer-drift-place",
    root(`<a id="place" href="#text" data-hemx-boost>There</a>${rows}<p id="text">one</p>`),
    async (w, d) => {
      const seen = outcomes(d);
      w.hemx.applyBatch(drift(w).buffer, d.querySelector("main"));
      d.querySelector("#place").click();
      await pause(20);
      w.release(html(w, rows.replace(">Z<", ">healed<")));
      await waitFor(() => seen.length > 0, "the refetched page");
      return seen;
    },
    {
      beforeRuntime: (w) => {
        w.fetch = () =>
          new Promise((resolve) => {
            w.release = resolve;
          });
      },
    },
  );

  // A submission that was lost, and whose form has gone, is not sent again.
  await observe(
    "answer-lost-gone",
    root(ask + outlet),
    async (w, d) => {
      const seen = track(d);
      d.querySelector("#ask button").click(); // Its answer declares the ledger.
      await waitFor(
        () => w.asked === 1 && !d.querySelector("[aria-busy=true]"),
        "the first answer",
      );
      d.querySelector("#ask button").click();
      await waitFor(() => w.lose, "the request");
      d.querySelector("#ask").remove();
      w.lose(new w.TypeError("connection lost"));
      await waitFor(() => seen.length > 0, "the report");
      return { codes: seen.map(({ code }) => code), requests: w.asked };
    },
    {
      beforeRuntime: (w) => {
        w.asked = 0;
        w.fetch = () => {
          w.asked += 1;
          if (w.asked === 1) {
            return Promise.resolve(
              new w.Response(null, {
                status: 204,
                headers: { "X-Hemx-Fingerprint": "0", "X-Hemx-Ledger": "1" },
              }),
            );
          }
          return new Promise((_, reject) => {
            w.lose = reject;
          });
        };
      },
    },
  );

  // A list that is not here is a missing target like any other.
  await observe(
    "answer-missing-rows",
    root(ask + outlet),
    async (_w, d) => {
      const seen = track(d);
      d.querySelector("#ask button").click();
      await waitFor(() => seen.length > 0, "the report");
      return seen;
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async () => batch(w, drift(w));
      },
    },
  );

  // The page already shown is not loaded again for a mistake in its answer.
  await observe(
    "answer-unmatched-here",
    root(`<a id="go" data-hemx-boost>Again</a><input id="unsent">${outlet}`),
    async (w, d) => {
      const seen = track(d);
      const link = d.querySelector("#go");
      let unloading = false;
      w.addEventListener("beforeunload", () => {
        unloading = true;
      });
      link.href = w.location.pathname + w.location.search;
      d.querySelector("#unsent").value = "typed";
      link.click();
      await waitFor(() => seen.length > 0, "the report");
      await pause(50);
      return {
        codes: seen.map(({ code }) => code),
        unloading,
        unsent: d.querySelector("#unsent").value,
      };
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async () => html(w, twins);
      },
    },
  );

  // Who is told that the answer is in place may submit again at once.
  await observe(
    "answer-applied-again",
    root(ask + rows),
    async (w, d) => {
      d.addEventListener("hemx:applied", () => {
        if (w.asked < 2) {
          d.querySelector("#ask").requestSubmit();
        }
      });
      d.querySelector("#ask button").click();
      await waitFor(() => w.asked === 2, "the second submission");
      await pause(50);
      return { asked: w.asked };
    },
    {
      beforeRuntime: (w) => {
        w.asked = 0;
        w.fetch = async () => {
          w.asked += 1;
          return new w.Response(null, { status: 204, headers: { "X-Hemx-Fingerprint": "0" } });
        };
      },
    },
  );

  // Every answer that arrived says so once, with who asked: the counterpart of
  // `hemx:error`, for code that waits for its own answer or follows the page.
  await observe(
    "answer-applied",
    `<main data-hemx-root data-hemx-build="0" data-hemx-sse="/live">${go}${ask}<p id="text" data-hemx-resource="2">one</p></main>`,
    async (w, d) => {
      const seen = [];
      for (const name of ["hemx:applied", "hemx:navigated", "hemx:error"]) {
        d.addEventListener(name, (event) =>
          seen.push([
            name.slice(5),
            event.detail.source?.id ?? null,
            d.querySelector("#text").textContent,
            w.location.pathname,
          ]),
        );
      }
      const main = d.querySelector("main");
      const wire = (name) => new w.Uint8Array(cases.lifecycle.wire[name] ?? cases.wire[name]);
      const step = async (act, count) => {
        act();
        await waitFor(() => seen.length >= count, `event ${count}`);
      };
      w.reply = () =>
        new w.Response(wire("first"), {
          headers: { "Content-Type": "application/hemx", "X-Hemx-Fingerprint": "0" },
        });
      await step(() => d.querySelector("#ask button").click(), 1);
      w.reply = () => new w.Response(null, { status: 204 });
      await step(() => d.querySelector("#ask button").click(), 2);
      w.reply = () => new w.Response("no", { status: 500 });
      await step(() => d.querySelector("#ask button").click(), 3);
      await step(() => w.hemx.applyBatch(wire("second").buffer, main), 4);
      await step(
        () =>
          w.streams[0].dispatchEvent(
            new w.MessageEvent("hemx", { data: btoa(String.fromCharCode(...wire("third"))) }),
          ),
        5,
      );
      w.reply = () => html(w, `${go}<p id="text">page</p>`);
      await step(() => d.querySelector("#go").click(), 7);
      await pause(50);
      return seen;
    },
    {
      beforeRuntime: (w) => {
        fakeStreams(w);
        w.fetch = async () => w.reply();
      },
    },
  );

  // What a stream sent for one page is not shown on the page of another.
  await observe(
    "answer-stream-switch",
    `<main data-hemx-root data-hemx-build="0" data-hemx-sse="/one"><p id="text" data-hemx-resource="2">one</p></main>`,
    async (w, d) => {
      await waitFor(() => w.streams.length === 1, "the stream");
      const send = (stream) =>
        stream.dispatchEvent(
          new w.MessageEvent("hemx", {
            data: btoa(String.fromCharCode(...cases.lifecycle.wire.first)),
          }),
        );
      send(w.streams[0]);
      d.querySelector("main").setAttribute("data-hemx-sse", "/two");
      await waitFor(() => w.streams.length === 2, "the other stream");
      await pause(200); // The waiting batch would be drained in this window.
      const switched = d.querySelector("#text").textContent;
      send(w.streams[1]);
      await waitFor(
        () => d.querySelector("#text").textContent !== "one",
        "the other stream's batch",
      );
      return { switched };
    },
    {
      beforeRuntime: (w) => {
        fakeStreams(w);
      },
    },
  );

  // The end of a stream may still be on its way when the page is drawn again: it
  // was said for the drawing before, and this one still needs its stream.
  await observe(
    "answer-stream-late-end",
    `<main data-hemx-root data-hemx-build="0" data-hemx-sse="/live">${go}<p id="text">one</p></main>`,
    async (w, d) => {
      const seen = track(d);
      await waitFor(() => w.streams.length === 1, "the stream");
      d.querySelector("#go").click();
      await waitFor(() => seen.length > 0, "navigation");
      const kept = w.streams.length;
      w.streams[0].dispatchEvent(new w.Event("hemx-end"));
      await pause(50);
      const afterLateEnd = w.streams.length;
      w.streams.at(-1).dispatchEvent(new w.Event("hemx-end"));
      await pause(50); // Ended for this drawing too: no circle.
      return { kept, afterLateEnd, afterOwnEnd: w.streams.length };
    },
    {
      beforeRuntime: (w) => {
        fakeStreams(w);
        w.fetch = async () =>
          html(w, `${go}<p id="text">two</p>`, {
            attributes: 'data-hemx-build="0" data-hemx-sse="/live"',
          });
      },
    },
  );

  // A stream that ended stays closed, until a page says again that it has one.
  await observe(
    "answer-stream-again",
    `<main data-hemx-root data-hemx-build="0" data-hemx-sse="/live">${go}<p id="text">one</p></main>`,
    async (w, d) => {
      const seen = track(d);
      await waitFor(() => w.streams.length === 1, "the stream");
      w.streams[0].dispatchEvent(new w.Event("hemx-end"));
      const main = d.querySelector("main");
      main.removeAttribute("data-hemx-sse");
      await pause(20);
      main.setAttribute("data-hemx-sse", "/live");
      await pause(50); // A script's attribute is no new page: it would reopen here.
      const afterEnd = w.streams.length;
      d.querySelector("#go").click();
      await waitFor(() => seen.length > 0, "navigation");
      await pause(50);
      return {
        afterEnd,
        afterPage: w.streams.length,
        closed: w.streams.map((stream) => stream.closed),
        text: d.querySelector("#text").textContent,
      };
    },
    {
      beforeRuntime: (w) => {
        fakeStreams(w);
        w.fetch = async () =>
          html(w, `${go}<p id="text">two</p>`, {
            attributes: 'data-hemx-build="0" data-hemx-sse="/live"',
          });
      },
    },
  );
}
