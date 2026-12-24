// Observations only: Rust owns the expected outcomes. These cases are about
// how a page arrives after a partial navigation: where the window stands,
// what has the focus, and what a page being left may still hold on to.
export async function observeArrivalCases({ observe, root, waitFor, pause }) {
  const page = (w, body) =>
    new w.Response(`<!doctype html><main data-hemx-root data-hemx-build="0">${body}</main>`, {
      headers: { "Content-Type": "text/html", "X-Hemx-Fingerprint": "0" },
    });
  const tall = (px) => `<div style="height:${px}px"></div>`;
  const content = (body) => `<div data-hemx-slot="content">${body}</div>`;
  // Every page of these cases, by path: what the server renders for it now.
  function serve(w, pages, around = "") {
    w.served = [];
    w.fetch = async (url) => {
      const path = new URL(url, w.location.href).pathname;
      w.served.push(path);
      return page(w, around + content(pages[path] ?? pages["/frame"]));
    };
  }
  const shown = (d) => d.querySelector("#text")?.textContent;
  // A step is over once the root says that its navigation is done: its
  // content applied, its history entry in place, the window where it belongs.
  // A step answers with what had the focus at that very moment, which is the
  // runtime's doing alone: a browser gives the focus to an inserted autofocus
  // element by itself too, but only later, when it next draws the page.
  function steps(w, d) {
    let done = 0;
    let focused = null;
    d.addEventListener("hemx:navigated", () => {
      done += 1;
      focused = d.activeElement?.id || d.activeElement?.localName;
    });
    return async (act, path, text) => {
      const before = done;
      act();
      await waitFor(
        () => done > before && w.location.pathname === path && shown(d) === text,
        `${path} shown`,
      );
      return focused;
    };
  }
  // The runtime learns of a scroll as a page does, from its event.
  async function scrollTo(w, top) {
    let seen = false;
    w.addEventListener(
      "scroll",
      () => {
        seen = true;
      },
      { once: true },
    );
    w.scrollTo(0, top);
    await waitFor(() => seen, `a scroll to ${top}`);
  }
  // The window is where it should be once it has stood there for a moment:
  // browsers restore positions of their own around a traversal.
  const settled = async (w) => {
    await pause(120);
    return Math.round(w.scrollY);
  };

  // A page reached by a link shows from its top, as a loaded page does; one
  // reached again through history stands where it was left, also when the
  // page shown before it was too short to scroll that far.
  // A place on the page is an entry of the browser's own: back from it, the
  // page stands where it stood before, not where the place was.
  const one =
    `<p id="text">one</p><p id="mark">mark</p>${tall(3000)}<a id="go" href="/two" data-hemx-boost>Two</a>` +
    '<a id="again" href="/frame" data-hemx-boost>Again</a><a id="jump" href="#mark" data-hemx-boost>Mark</a>' +
    '<a id="lost" href="/two#nowhere" data-hemx-boost>Nowhere</a>';
  const two = `<p id="text">two</p>${tall(900)}`;
  await observe(
    "arrival-scroll",
    root(content(one)),
    async (w, d) => {
      const go = steps(w, d);
      await scrollTo(w, 2500);
      await go(() => d.querySelector("#again").click(), "/frame", "one");
      const samePage = await settled(w);
      await go(() => d.querySelector("#go").click(), "/two", "two");
      const byLink = await settled(w);
      await scrollTo(w, 400);
      await go(() => w.history.back(), "/frame", "one");
      const back = await settled(w);
      await go(() => w.history.forward(), "/two", "two");
      const forward = await settled(w);
      await go(() => w.history.back(), "/frame", "one");
      const backAgain = await settled(w);
      let moved = false;
      w.addEventListener(
        "scroll",
        () => {
          moved = true;
        },
        { once: true },
      );
      d.querySelector("#jump").click();
      await waitFor(() => w.location.hash === "#mark" && moved, "the place on the page");
      const atPlace = await settled(w);
      await go(() => w.history.back(), "/frame", "one");
      const backFromPlace = await settled(w);
      // A place that the next page does not have leaves it at its top.
      await go(() => d.querySelector("#lost").click(), "/two", "two");
      const noSuchPlace = await settled(w);
      return {
        samePage,
        byLink,
        back,
        forward,
        backAgain,
        placeIsNearTop: atPlace < 500,
        backFromPlace,
        noSuchPlace,
        diagnostics: w.observed.diagnostics,
      };
    },
    { beforeRuntime: (w) => serve(w, { "/frame": one, "/two": two }) },
  );

  // A list that goes on by itself as its end comes near: nobody left the page,
  // so the window stays where the person is reading and no field takes the focus.
  const more = (next) =>
    `<form id="more-${next}" action="/list" data-hemx-boost data-hemx-history="replace" data-hemx-revealed><input type="hidden" name="page" value="${next}"><p>more</p></form>`;
  const list = (pages) => `<p id="text">${pages}</p>${tall(3000 * pages)}`;
  const filter = '<input id="filter" autofocus>';
  await observe(
    "arrival-revealed",
    root(content(list(1) + more(2))),
    async (w, d) => {
      const go = steps(w, d);
      const entries = w.history.length;
      await go(() => w.scrollTo(0, d.documentElement.scrollHeight), "/list", "2");
      // A browser gives a new autofocus field the focus, and scrolls to it, only
      // once it draws the page: before that this would prove nothing.
      const top = await settled(w);
      return {
        stays: top > 2000,
        focused: d.activeElement.localName,
        marked: d.querySelector("#filter").hasAttribute("autofocus"),
        search: w.location.search,
        entries: w.history.length - entries,
        diagnostics: w.observed.diagnostics,
      };
    },
    { beforeRuntime: (w) => serve(w, { "/frame": list(1) + more(2), "/list": filter + list(2) }) },
  );

  // A page that arrives by navigation gives the focus to its autofocus
  // element, as a loaded page does: not when its URL names a place, not when
  // it is reached again through history, and never away from the form whose
  // own navigation it is, whose window stays where the form is at work.
  const start =
    '<p id="text">start</p><a id="go" href="/field" data-hemx-boost>Field</a><a id="place" href="/field#spot" data-hemx-boost>Place</a>' +
    `${tall(1200)}<form id="search" action="/found" data-hemx-boost><input id="q" name="q"><button id="find">Find</button></form>`;
  const shell = '<button id="shell" type="button">Shell</button>';
  const field =
    '<p id="text">field</p><input id="first" autofocus><input id="second" autofocus><p id="spot">spot</p><a id="home" href="/frame" data-hemx-boost>Home</a>';
  await observe(
    "arrival-autofocus",
    root(shell + content(start)),
    async (w, d) => {
      const go = steps(w, d);
      const asksForFocus = (id) => ["first", "second", "other"].includes(id);
      d.querySelector("#go").focus();
      const byLink = await go(() => d.querySelector("#go").click(), "/field", "field");
      await go(() => d.querySelector("#home").click(), "/frame", "start");
      d.querySelector("#shell").focus();
      const throughHistory = await go(() => w.history.back(), "/field", "field");
      await go(() => w.history.forward(), "/frame", "start");
      d.querySelector("#shell").focus();
      // Going to the place is the browser's step; it may take the focus from
      // the button, but the runtime gives it to no autofocus element.
      const atPlace = await go(() => d.querySelector("#place").click(), "/field", "field");
      await go(() => d.querySelector("#home").click(), "/frame", "start");
      await scrollTo(w, 700);
      d.querySelector("#q").focus({ preventScroll: true });
      d.querySelector("#q").value = "x";
      const ownForm = await go(() => d.querySelector("#find").click(), "/found", "found");
      // The window stays with the form; a browser may adjust it by what the
      // content above changed in height (scroll anchoring), never to the top.
      return {
        byLink,
        throughHistory,
        placeTakesNoAutofocus: !asksForFocus(atPlace),
        ownForm,
        ownFormStays: Math.abs(w.scrollY - 700) < 100,
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) =>
        serve(
          w,
          {
            "/frame": start,
            "/field": field,
            "/found": `<p id="text">found</p>${tall(1200)}<form id="search" action="/found" data-hemx-boost><input id="q" name="q" value="x"><button id="find">Find</button></form><input id="other" autofocus>`,
          },
          shell,
        ),
    },
  );

  // An island's inside is the island's. A press that activates nothing in it
  // is, for the browser, a press on the link or button around it, and so it
  // is for the runtime, unless the island's own code answered it. A press on
  // a control of the island, and everything else that happens in one (typing,
  // a drag), stays the island's.
  await observe(
    "island-in-link",
    root(
      '<a id="go" href="/two" data-hemx-boost><span id="picture" data-hemx-island="picture"><b id="inner">picture</b></span></a>' +
        '<a id="kept" href="/kept" data-hemx-boost><span id="own" data-hemx-island="own">own</span></a>' +
        '<button id="act" type="button" data-hemx-action="7"><i id="glyph" data-hemx-island="glyph">*</i></button>' +
        '<a id="guarded" href="/guarded" data-hemx-boost><span data-hemx-island="widget"><button id="control" type="button">control</button></span></a>' +
        '<form id="live" method="post" action="/live" data-hemx-action="8" data-hemx-on="input submit"><span data-hemx-island="slider"><input id="knob" name="knob"></span></form>' +
        '<ul data-hemx-resource="1" data-hemx-collection=""><li data-hemx-key="row"><span id="grip" data-hemx-island="grip" draggable="true">grip</span></li></ul>' +
        content('<p id="text">one</p>'),
    ),
    async (w, d) => {
      const go = steps(w, d);
      const prevented = {};
      // Runs after the root's listener; stops the browser from leaving the fixture.
      w.addEventListener("click", (event) => {
        prevented[event.target.id] = event.defaultPrevented;
        event.preventDefault();
      });
      d.querySelector("#own").addEventListener("click", (event) => event.preventDefault());
      d.querySelector("#glyph").click();
      await waitFor(() => w.posts.length === 1, "the trigger around an island").catch(() => {});
      d.querySelector("#own").click();
      d.querySelector("#control").click();
      d.querySelector("#knob").dispatchEvent(new w.Event("input", { bubbles: true }));
      const transfer = new w.DataTransfer();
      d.querySelector("#grip").dispatchEvent(
        new w.DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
      await pause(50); // A request for any of these would start in this window.
      const kept = {
        posts: [...w.posts],
        pages: [...w.served],
        dragged: transfer.getData("text/plain"),
      };
      await go(() => d.querySelector("#inner").click(), "/two", "two").catch(() => {});
      return {
        prevented,
        kept,
        posts: w.posts,
        pages: w.served,
        path: w.location.pathname,
        diagnostics: w.observed.diagnostics,
      };
    },
    {
      beforeRuntime: (w) => {
        w.posts = [];
        w.served = [];
        w.fetch = async (url, options = {}) => {
          const path = new URL(url, w.location.href).pathname;
          if (options.method === "POST") {
            w.posts.push(
              Array.from(options.body.entries())
                .filter(([name]) => name === "__h")
                .map(([, value]) => value)
                .join(),
            );
            return new w.Response(null, { status: 204 });
          }
          w.served.push(path);
          return page(w, content('<p id="text">two</p>'));
        };
      },
    },
  );

  // A page being left owes its nodes no state: where the browser cannot move
  // a node that holds the focus, the node is put in again without it, and
  // the next page arrives all the same.
  const before =
    '<p id="a">A</p><button id="b">B</button><a id="go" href="/two" data-hemx-boost>Two</a>';
  const after = '<button id="b">B2</button><p id="a">A2</p><p id="text">two</p>';
  for (const unavailable of [false, true]) {
    await observe(
      `leave-with-focus-${unavailable ? "unavailable" : "native"}`,
      root(content(before)),
      async (w, d) => {
        const go = steps(w, d);
        const button = d.querySelector("#b");
        button.focus();
        await go(
          () =>
            d
              .querySelector("#go")
              .dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true })),
          "/two",
          "two",
        ).catch(() => {});
        return {
          capability: typeof w.Element.prototype.moveBefore,
          path: w.location.pathname,
          order: Array.from(d.querySelector("[data-hemx-slot]").children, (node) => node.id),
          same: d.querySelector("#b") === button,
          text: d.querySelector("#b").textContent,
          focused: d.activeElement === button,
          diagnostics: w.observed.diagnostics,
        };
      },
      {
        beforeRuntime: (w) => {
          serve(w, { "/two": after });
          if (unavailable) {
            for (const prototype of [
              w.Element.prototype,
              w.DocumentFragment.prototype,
              w.Document.prototype,
            ]) {
              Object.defineProperty(prototype, "moveBefore", {
                value: undefined,
                configurable: true,
              });
            }
          }
        },
      },
    );
  }
}
