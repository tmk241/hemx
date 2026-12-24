// Observations only: Rust owns the expected outcomes. These cases are about what a
// person opened: whether an update, another page or their own press closes it.
export async function observeFoldCases({ observe, root, cases, waitFor, pause }) {
  const respond = (w, body) =>
    new w.Response(`<!doctype html><main data-hemx-root data-hemx-build="0">${body}</main>`, {
      headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" },
    });
  const slot = (body) => `<div data-hemx-resource="1">${body}</div>`;
  const fold = (id, text, open = "", inside = "") =>
    `<details id="${id}"${open}><summary>${id}</summary><p>${text}</p>${inside}</details>`;
  const update = (w, d, body) => w.hemx.applyHtml(slot(body), d.querySelector("main"));
  const isOpen = (d, id) => d.querySelector(`#${id}`)?.open ?? null;
  const press = (d, id) => d.querySelector(`#${id} > summary`).click();
  const serve = (w, pages) => {
    w.asked = [];
    w.fetch = async (url, { method = "GET" } = {}) => {
      const { pathname } = new URL(url, w.location.href);
      w.asked.push(`${method} ${pathname}`);
      return respond(w, slot(pages[pathname]));
    };
  };

  // What a person opened or closed stays, however often the content around it is
  // drawn anew; what the server's own markup changes is the server's to say.
  await observe(
    "fold-person",
    root(slot(fold("a", "one") + fold("b", "one", " open") + fold("c", "one"))),
    async (w, d) => {
      press(d, "a");
      press(d, "b");
      const states = [];
      const draw = (body) => {
        update(w, d, body);
        states.push(["a", "b", "c"].map((id) => isOpen(d, id)));
      };
      let toggles = 0;
      await pause(50); // The presses' own toggle events are over.
      d.addEventListener("toggle", () => toggles++, true);
      draw(fold("a", "two") + fold("b", "two", " open") + fold("c", "two"));
      draw(fold("a", "three") + fold("b", "three", " open") + fold("c", "three"));
      await pause(50);
      const quiet = toggles;
      draw(fold("a", "four", " open") + fold("b", "four") + fold("c", "four", " open"));
      draw(fold("a", "five") + fold("b", "five") + fold("c", "five", " open"));
      return { states, quiet, text: d.querySelector("#a p").textContent };
    },
  );

  // A fold that an update brought is known by what the server said of it then.
  await observe("fold-brought", root(slot("")), async (w, d) => {
    update(w, d, fold("a", "one") + fold("b", "one", " open"));
    press(d, "a");
    press(d, "b");
    update(w, d, fold("a", "two") + fold("b", "two", " open"));
    return [isOpen(d, "a"), isOpen(d, "b")];
  });

  // Another page arrives as a loaded one: a menu does not stay open over it. A form
  // at work in a fold only goes on, also where the browser gave its control no focus.
  const menu = '<a id="go" href="/two" data-hemx-boost>Two</a>';
  const filter =
    '<form action="/found" data-hemx-boost data-hemx-on="change"><input id="kind" type="checkbox" name="kind"></form>';
  const tall = '<div style="height:3000px"></div>';
  const page = (text) => fold("menu", text, "", menu) + fold("filter", text, "", filter) + tall;
  await observe(
    "fold-page",
    root(slot(page("one"))),
    async (w, d) => {
      const shown = (text) => () => d.querySelector("#menu p").textContent === text;
      press(d, "filter");
      w.scrollTo(0, 40);
      const kind = d.querySelector("#kind");
      kind.checked = true;
      kind.dispatchEvent(new w.Event("change", { bubbles: true }));
      await waitFor(shown("found"), "the filtered page");
      await pause(50);
      const filtered = { open: isOpen(d, "filter"), top: w.scrollY, focus: d.activeElement.id };
      press(d, "menu");
      d.querySelector("#go").click();
      await waitFor(shown("two"), "the other page");
      return { filtered, menu: isOpen(d, "menu"), filter: isOpen(d, "filter"), asked: w.asked };
    },
    { beforeRuntime: (w) => serve(w, { "/found": page("found"), "/two": page("two") }) },
  );

  // Who presses something in a fold is done with it: the answer says whether it
  // stays open. Only the fold around the press is meant, and only for its answer.
  const ask = (id, extra = "") =>
    `<form id="${id}" method="post" action="/${id}" data-hemx-action="7"${extra}><button>${id}</button><input name="note"></form>`;
  const nested = (text) =>
    fold(
      "outer",
      text,
      "",
      fold("inner", text, "", ask("confirm")) + ask("live", ' data-hemx-on="input"'),
    );
  await observe(
    "fold-press",
    root(slot(nested("one"))),
    async (w, d) => {
      const shown = (text) => () => d.querySelector("#outer p").textContent === text;
      press(d, "outer");
      press(d, "inner");
      const note = d.querySelector("#live input");
      note.dispatchEvent(new w.Event("input", { bubbles: true }));
      await waitFor(shown("live"), "the answer while typing");
      const typing = [isOpen(d, "outer"), isOpen(d, "inner")];
      d.querySelector("#confirm button").click();
      await waitFor(shown("confirm"), "the answer to the press");
      return { typing, pressed: [isOpen(d, "outer"), isOpen(d, "inner")] };
    },
    { beforeRuntime: (w) => serve(w, { "/live": nested("live"), "/confirm": nested("confirm") }) },
  );

  // Pressing Enter in a search is no work in the menu that is open beside it.
  const search =
    '<form id="find" action="/two" data-hemx-boost><input id="q" name="q"><button>Find</button></form>';
  await observe(
    "fold-search",
    root(slot(fold("menu", "one", "", menu) + search)),
    async (_w, d) => {
      press(d, "menu");
      d.querySelector("#q").focus();
      d.querySelector("#find").requestSubmit();
      await waitFor(() => d.querySelector("#menu p").textContent === "two", "the found page");
      return { menu: isOpen(d, "menu"), focus: d.activeElement.id };
    },
    { beforeRuntime: (w) => serve(w, { "/two": fold("menu", "two", "", menu) + search }) },
  );

  // A key that sends is no press, and neither is the fold's own summary.
  // The same where the whole fold is the trigger, to load what it holds.
  const key = '<input id="key" data-hemx-action="7" data-hemx-on="keydown">';
  const loads = (text) =>
    `<details id="own"><summary data-hemx-action="8">own</summary><p>${text}</p>${key}</details>`;
  await observe(
    "fold-no-press",
    root(slot(loads("one"))),
    async (w, d) => {
      const states = [];
      const shown = (text) => () => d.querySelector("#own p").textContent === text;
      press(d, "own");
      await waitFor(shown("1"), "the answer to the summary");
      states.push(isOpen(d, "own"));
      d.querySelector("#key").dispatchEvent(new w.KeyboardEvent("keydown", { bubbles: true }));
      await waitFor(shown("2"), "the answer to the key");
      states.push(isOpen(d, "own"));
      return states;
    },
    {
      beforeRuntime: (w) => {
        let answers = 0;
        w.fetch = async () => respond(w, slot(loads(String(++answers))));
      },
    },
  );
  const lazy = (text) =>
    `<details id="lazy" data-hemx-action="8"><summary>lazy</summary><p>${text}</p></details>`;
  await observe(
    "fold-lazy",
    root(slot(lazy("…"))),
    async (_w, d) => {
      press(d, "lazy");
      await waitFor(() => d.querySelector("#lazy p").textContent === "loaded", "its content");
      return isOpen(d, "lazy");
    },
    {
      beforeRuntime: (w) => {
        w.fetch = async () => respond(w, slot(lazy("loaded")));
      },
    },
  );

  // Unmarked items correspond by position. Whatever comes, goes or changes places, an
  // open question must not become the question about another item; but a fold stays
  // open where only its surroundings, or some of what it offers, changed.
  const drop = (name) =>
    `<form method="post" action="/drop"><input type="hidden" name="item" value="${name}"><button>drop</button></form>`;
  const items = (names) =>
    `<ul>${names.map((name) => `<li><details><summary>Drop?</summary><p>${name}</p>${drop(name)}</details></li>`).join("")}</ul>`;
  const opened = (d) =>
    Array.from(d.querySelectorAll("details[open] p"), (el) => el.textContent).join();
  await observe("fold-items", root(slot("")), (w, d) => {
    const after = (from, to) => {
      update(w, d, "");
      update(w, d, from);
      d.querySelector("summary").click();
      update(w, d, to);
      return opened(d);
    };
    const parts = (names) =>
      `<div><details><summary>Season</summary><p>season</p>${names.map(drop).join("")}</details></div>`;
    return {
      same: after(items(["a", "b"]), items(["a", "b"])),
      came: after(items(["a", "b"]), items(["new", "a", "b"])),
      swapped: after(items(["a", "b"]), items(["b", "c"])),
      sorted: after(items(["a", "b"]), items(["b", "a"])),
      beside: after(items(["a"]), `${items(["a"])}<ul><li>more</li></ul>`),
      grown: after(items(["a", "b"]), items(["a", "b", "c"])),
      fewer: after(parts(["1", "2"]), `${parts(["2"])}<div>notice</div>`),
      none: after(parts(["1"]), parts([])),
    };
  });

  // Rows bring their folds, and keep what a person opened in them.
  await observe(
    "fold-rows",
    root('<ul data-hemx-resource="1" data-hemx-collection=""></ul>'),
    (w, d) => {
      const draw = (name) =>
        w.hemx.applyBatch(new w.Uint8Array(cases.wire[name]).buffer, d.querySelector("main"));
      draw("fold-rows-one");
      press(d, "closed");
      press(d, "opened");
      draw("fold-rows-two");
      return {
        closed: isOpen(d, "closed"),
        opened: isOpen(d, "opened"),
        text: d.querySelector("#closed p").textContent,
      };
    },
  );

  // Nobody opens what lies in a template: it is the server's.
  const stamp = (open) => `<template id="stamp"><details${open}>x</details></template>`;
  await observe("fold-template", root(slot(stamp(" open"))), (w, d) => {
    update(w, d, stamp(""));
    return d.querySelector("#stamp").content.firstChild.open;
  });

  // The press is over with its answer, also when the button has gone before it, when
  // the answer is a Visit to this page, and when drifted rows bring the page instead.
  const question = (text, button = ask("remove")) =>
    `<dialog id="ask"><p>${text}</p>${button}</dialog>`;
  const rows =
    '<ul data-hemx-resource="1" data-hemx-collection=""><li data-hemx-key="z">Z</li></ul>';
  for (const [name, batch] of /** @type {[string, string][]} */ ([
    ["stream", ""],
    ["visit", "visit-frame"],
    ["drift", "delta-move-last"],
  ])) {
    await observe(
      `dialog-answer-${name}`,
      root(rows + question("one")),
      async (w, d) => {
        const main = d.querySelector("main");
        d.querySelector("#ask").showModal();
        d.querySelector("#remove button").click();
        await waitFor(() => w.answer, "the request");
        if (!batch) {
          w.hemx.applyHtml(
            `<main data-hemx-root data-hemx-build="0">${rows}${question("gone", "")}</main>`,
            main,
          );
        }
        const before = d.querySelector("#ask").matches(":modal");
        w.answer();
        await waitFor(() => d.querySelector("#ask p").textContent === "done", "the answer");
        return [before, d.querySelector("#ask").matches(":modal")];
      },
      {
        beforeRuntime: (w) => {
          const done = () => respond(w, rows + question("done", ""));
          const effects = () =>
            new w.Response(new w.Uint8Array(cases.wire[batch]), {
              headers: { "Content-Type": "application/hemx", "X-Hemx-Fingerprint": "0" },
            });
          w.fetch = async (_url, { method = "GET" } = {}) => {
            if (method === "GET") {
              return done();
            }
            await new Promise((resolve) => {
              w.answer = resolve;
            });
            return batch ? effects() : done();
          };
        },
      },
    );
  }

  // A modal dialog that is only hidden would keep the whole page from being used.
  const dialog = (text) => `<dialog id="ask"><p>${text}</p>${ask("remove")}${menu}</dialog>`;
  const usable = (d) => {
    const outside = d.querySelector("#outside");
    outside.focus();
    return d.activeElement === outside;
  };
  const state = (d) => {
    const el = d.querySelector("#ask");
    return { open: el.open, modal: el.matches(":modal"), usable: usable(d) };
  };
  const around = (body) => `${slot(body)}<button id="outside" type="button">o</button>`;
  for (const [name, selector, path] of [
    ["press", "#remove button", "/remove"],
    ["page", "#go", "/two"],
  ]) {
    await observe(
      `dialog-${name}`,
      root(around(dialog("one"))),
      async (w, d) => {
        d.querySelector("#ask").showModal();
        update(w, d, dialog("updated"));
        const updated = { ...state(d), text: d.querySelector("#ask p").textContent };
        d.querySelector(selector).click();
        await waitFor(() => d.querySelector("#ask p").textContent === path, "the answer");
        return { updated, after: state(d), diagnostics: w.observed.diagnostics };
      },
      {
        beforeRuntime: (w) => {
          w.fetch = async () => respond(w, around(dialog(path)));
        },
      },
    );
  }
}
