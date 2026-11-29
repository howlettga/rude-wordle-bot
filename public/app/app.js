// The General Store Mini App page (see docs/store-mini-app-plan.md, package D). Plain browser JS, no build step.
//
// Telegram opens this over the group chat from the /store card's "🛒 Open store" link. Everything comes from the
// same-origin HTTP API (src/webapp/api.ts), authenticated with the Mini App's signed initData:
//   GET  /app/api/state            the player's balance, bucket (with quotes), gear, and worms
//   POST /app/api/sell { fishId }  sell one fish
//   POST /app/api/buy  { item }    buy the next rod or boat tier, or one worm
//   POST /app/api/bottle { text, distance }  pay for a message in a bottle and throw it out to sea
//   POST /app/api/fund { amount }  chip in to the pet fund (see docs/pet-fund-plan.md, package P)
//   POST /app/api/chart            buy a 🗺️ tide chart, or add 7 days to one (see docs/tide-chart-plan.md, package P)
//   POST /app/api/donate { fishId } or { junkId }  give it to the museum (see docs/museum-plan.md)
//   POST /app/api/flair { awardId }  pin a trophy next to your name ({ awardId: null } unpins)
//   POST /app/api/junk { junkId }  sell a piece of junk (once the museum's Junk Drawer is done)
// The page is a set of places (see PLACES): the 🏪 General Store, the 🏛️ Museum, and later more (a garden, a back room).
// The top bar (who you are) and a row of place pills are the same everywhere; each place has its own header and body
// (your beans are in the store's). Only the places a chat has are shown, and with just one there are no pills. The Museum has
// trophies (tap one to pin it), collections (tap a case to donate to it), the junk drawer, the leaderboard, the record
// wall, and the field guide. A link can open on a place: /museum's start_param ends in "_m" plus the signature. Any
// purchase or donation can come back with trophies, which the notice mentions.
// Tapping a row selects it, and Telegram's bottom button (MainButton) does the action. Typing a bottle note (or picking
// how far to throw it) makes the bottle the selection instead, and picking a pet fund amount makes that the selection.
// After every sale or purchase the page re-fetches state, so it always shows what the server has.
//
// /app/?mock=1 runs on built-in fixture data with faked sell and buy responses, for reviewing the page in a normal
// browser, and draws a stand-in for the bottom button (MainButton only renders inside Telegram). Extra mock switches:
// &fishing=0 (fishing off), &empty=1 (empty bucket), &error=LINK_EXPIRED (or any error code: the state request fails),
// &balance=3 (start with that many beans), &bottlelimit=1 (start with too many bottles out there). The 3rd bottle thrown
// in a mock session is refused with a littering quip, the way the real API answers a player's 4th bottle in the water.
// The pet fund starts at 🫘40 of 🫘100 and chipping in moves it for real (crossing a goal unlocks a slot); &fund=full
// starts with every slot unlocked, &fund=almost with 🫘10 left in the whole fund (so bigger amounts are refused), and
// &fund=off hides it, as with the pet feature off. The tide chart starts active with 5 days left; &chart=off starts without
// one, and buying (or extending) it works. &sale=1 makes it a sale day: 25% off everything you can buy (rods, boats,
// worms, the tide chart, bottles), with the faked purchases charging the sale price. The museum starts with a few cases
// filled and a few trophies earned; &museum=off hides it (the museum feature off), &place=museum opens on it, and
// &junkperk=1 starts with the Junk Drawer done, so junk sells.
//
// On a sale day the state has sale: { discount } and every purchasable price is already today's price, with the normal
// one alongside as fullPrice. The page only shows the markdown; the server charges it.
//
// All text from the API goes into the page with textContent, never innerHTML.
"use strict";

(function () {
  const BEAN = "🫘";
  // Holding any fish this long shows a quiet note under the bucket (same threshold as the card's old Wallet pop-up hint
  // in src/store.ts). Fish don't spoil yet; it's a nudge ahead of a planned cooler.
  const OLD_FISH_DAYS = 7;
  const NOTICE_MS = 3500;
  const ERROR_NOTICE_MS = 6000;
  const NOTICE_MS_PER_CHAR = 55; // long errors (like the littering quip) stay up long enough to read in full
  // Errors that mean the page can't be used at all; anything else is shown as a notice and the page stays up.
  const FATAL = new Set(["BAD_SESSION", "SESSION_EXPIRED", "BAD_LINK", "LINK_EXPIRED", "NOT_A_MEMBER", "STORE_OFF"]);
  // The tide chart's words. Tide labels are short so seven columns fit across a phone.
  const TIDE_ICONS = { low: "🪨", normal: "〰️", high: "🌊", king: "👑" };
  const TIDE_LABELS = { low: "Low", normal: "Normal", high: "High", king: "King" };
  const SPOT_LABELS = {
    fished_out: "Fished out",
    overfished: "Overfished",
    recovering: "Recovering",
    almost: "Almost rested",
    rested: "Fully rested",
  };
  const SPOT_METER = { fished_out: 0, overfished: 1, recovering: 2, almost: 3, rested: 4 };
  const LAKE_LABELS = { fresh: "Fresh", calm: "Calm", busy: "Busy", crowded: "Crowded", fished_out: "Fished out" };

  const params = new URLSearchParams(window.location.search);
  const MOCK = params.get("mock") === "1";
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const initData = tg && typeof tg.initData === "string" ? tg.initData : "";

  const $ = (id) => document.getElementById(id);

  let state = null; // the last GET /app/api/state response
  // { kind: "fish", id } | { kind: "gear", line } | { kind: "worms" } | { kind: "bottle" } | { kind: "fund", amount }
  // | { kind: "chart" }
  // | { kind: "trophy", id } | { kind: "case", item } | { kind: "junk", id }
  let selected = null;
  let place = "store"; // a PLACES id; start() sets it from the link
  let bottleDistance = null; // the picked distance id for the bottle note; kept while something else is selected
  let busy = false;
  let noticeTimer = 0;

  // ---- Formatting ----

  function beans(amount) {
    return BEAN + amount.toLocaleString("en-US");
  }

  function beansPerLb(amount) {
    return BEAN + amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function pounds(weight) {
    return weight.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " lb";
  }

  function capitalize(text) {
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function plural(n, word) {
    return n.toLocaleString("en-US") + " " + word + (n === 1 ? "" : "s");
  }

  // A bottle note the way the server will see it: newlines normalized, control characters (other than newlines)
  // dropped, runs of blank lines collapsed to one, and trimmed. Only for the counter's warning and the bottom button;
  // the raw text is what gets sent, and the server's own cleaning has the final say.
  function cleanNote(raw) {
    return raw
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function noteLines(text) {
    return text ? text.split("\n").length : 0;
  }

  // A DOM element with an optional class and text (always textContent).
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ---- The API ----

  class ApiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  async function api(method, path, body) {
    if (MOCK) return mockApi(method, path, body);
    const init = { method, cache: "no-store", headers: { Authorization: "tma " + initData } };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(path, init);
    } catch {
      throw new ApiError(0, "NETWORK", "Couldn't reach the store. Check your connection and try again.");
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const code = data && typeof data.error === "string" ? data.error : "HTTP_" + response.status;
      const message = data && typeof data.message === "string" && data.message ? data.message : "Something went wrong. Try again.";
      throw new ApiError(response.status, code, message);
    }
    if (!data || typeof data !== "object") {
      throw new ApiError(response.status, "BAD_RESPONSE", "The store sent something odd back. Try again.");
    }
    return data;
  }

  // The text for an error that ends the session. Some codes have fixed wording; the rest use the API's message.
  function fatalText(err) {
    switch (err.code) {
      case "LINK_EXPIRED":
        return "This store link expired. Send /store in the chat for a fresh one.";
      case "SESSION_EXPIRED":
        return "Close and reopen the store.";
      default:
        return err.message || "Open this from the 🏪 store card in your Telegram group.";
    }
  }

  // ---- The bottom button: Telegram's MainButton, or the mock stand-in ----

  function telegramBottom() {
    const button = tg.MainButton;
    button.onClick(act);
    return {
      show(text, active) {
        const theme = tg.themeParams || {};
        const options = { text, is_active: active, is_visible: true };
        // Telegram doesn't grey out an inactive MainButton by itself, so use the theme's muted colors.
        const color = active ? theme.button_color : theme.secondary_bg_color;
        const textColor = active ? theme.button_text_color : theme.hint_color;
        if (color) options.color = color;
        if (textColor) options.text_color = textColor;
        button.setParams(options);
      },
      hide() {
        button.hide();
      },
      progress(on) {
        if (on) button.showProgress(false);
        else button.hideProgress();
      },
    };
  }

  function mockBottom() {
    const bar = $("mock-bar");
    const button = $("mock-main");
    button.addEventListener("click", act);
    return {
      show(text, active) {
        button.textContent = text;
        button.disabled = !active;
        bar.hidden = false;
      },
      hide() {
        bar.hidden = true;
      },
      progress(on) {
        button.classList.toggle("busy", on);
        button.setAttribute("aria-busy", on ? "true" : "false");
        if (on) {
          button.disabled = true;
          button.textContent = "Working…";
        }
      },
    };
  }

  const bottom = MOCK || !tg ? mockBottom() : telegramBottom();

  function haptic(type) {
    if (MOCK || !tg || !tg.HapticFeedback) return;
    try {
      if (type === "select") tg.HapticFeedback.selectionChanged();
      else tg.HapticFeedback.notificationOccurred(type);
    } catch {
      // Older clients without haptics.
    }
  }

  // ---- What the bottom button does for the current selection ----

  // { label, active, path, body, clear, done(result) }, or null when nothing (valid) is selected.
  function currentAction() {
    if (!state || !selected) return null;
    if (selected.kind === "trophy" || selected.kind === "case" || selected.kind === "junk") return museumAction();
    if (!state.fishing) return null;
    if (selected.kind === "fish") {
      const fish = state.bucket.find((f) => f.id === selected.id);
      if (!fish) return null;
      const what = fish.emoji + " " + pounds(fish.weight) + " " + fish.species;
      return {
        label: "Sell " + what + " for " + beans(fish.quote),
        active: true,
        path: "/app/api/sell",
        body: { fishId: fish.id },
        clear: true,
        done(result) {
          const sold = result.fish ? result.fish.emoji + " " + pounds(result.fish.weight) + " " + result.fish.species : what;
          return "Sold " + sold + " for " + beans(result.amount) + ". You have " + beans(result.balance) + ".";
        },
      };
    }
    if (selected.kind === "gear") {
      const gear = state.gear.find((g) => g.line === selected.line);
      if (!gear || !gear.next) return null;
      const next = gear.next;
      if (state.balance < next.price) return { label: "Not enough beans", active: false };
      return {
        label: "Buy " + next.name + " for " + beans(next.price),
        active: true,
        path: "/app/api/buy",
        body: { item: gear.line },
        clear: true,
        done(result) {
          return gear.emoji + " Bought " + result.name + " for " + beans(result.price) + ". You have " + beans(result.balance) + ".";
        },
      };
    }
    if (selected.kind === "bottle") {
      const bottles = state.bottles;
      if (!bottles) return null;
      const raw = $("bottle-text").value;
      const text = cleanNote(raw);
      if (!text && !bottleDistance) return null;
      if (bottles.atLimit) return { label: "Too many bottles out there", active: false };
      if (state.balance < bottles.price) return { label: "Not enough beans", active: false };
      if (!text) return { label: "Write your note first", active: false };
      if (noteLines(text) > bottles.maxLines) return { label: "Keep it to " + plural(bottles.maxLines, "line"), active: false };
      if (!bottleDistance) return { label: "Pick how far to throw it", active: false };
      return {
        label: "Throw it for " + beans(bottles.price),
        active: true,
        path: "/app/api/bottle",
        body: { text: raw, distance: bottleDistance },
        clear: true,
        after: clearBottle,
        done() {
          return "🍾 Off it goes. Someone will find it… eventually.";
        },
      };
    }
    if (selected.kind === "fund") {
      const fund = state.petFund;
      const amount = selected.amount;
      if (!fund || fund.goal === null || !fund.options.includes(amount)) return null;
      if (state.balance < amount) return { label: "Not enough beans", active: false };
      return {
        label: "Chip in " + beans(amount),
        active: true,
        path: "/app/api/fund",
        body: { amount },
        clear: true,
        done(result) {
          if (typeof result.unlocked === "number" && result.unlocked > 0) {
            return "🎉 You unlocked room for another pet! Use /adopt.";
          }
          return "🐾 Thanks for chipping in.";
        },
      };
    }
    if (selected.kind === "chart") {
      const chart = state.tideChart;
      if (!chart) return null;
      if (state.balance < chart.price) return { label: "Not enough beans", active: false };
      return {
        label: (chart.active ? "Add " + plural(chart.days, "day") : "Buy a tide chart") + " for " + beans(chart.price),
        active: true,
        path: "/app/api/chart",
        clear: true,
        done() {
          return "🗺️ Here's your chart.";
        },
      };
    }
    if (selected.kind === "worms") {
      const worms = state.worms;
      if (worms.count >= worms.max) return { label: "Your worm can is full", active: false };
      if (state.balance < worms.price) return { label: "Not enough beans", active: false };
      return {
        label: "Buy a worm for " + beans(worms.price),
        active: true,
        path: "/app/api/buy",
        body: { item: "worms" },
        clear: false, // keep it selected, so buying a few is a few taps
        done(result) {
          const count = typeof result.worms === "number" ? result.worms : worms.count + 1;
          return "🪱 Bought a worm for " + beans(result.price) + ". " + plural(count, "worm") + " in the can.";
        },
      };
    }
    return null;
  }

  function updateBottom() {
    const action = currentAction();
    if (!action) {
      if (selected) {
        selected = null;
        markSelection();
      }
      bottom.hide();
      return;
    }
    bottom.show(action.label, action.active);
  }

  async function act() {
    if (busy) return;
    const action = currentAction();
    if (!action || !action.active) return;
    busy = true;
    bottom.progress(true);
    const note = $("bottle-text");
    note.readOnly = true; // so the note can't change under a throw in flight
    note.blur(); // drops the on-screen keyboard, which would cover the notice
    try {
      const result = await api("POST", action.path, action.body);
      haptic("success");
      showNotice(action.done(result) + trophyNote(result), false);
      if (typeof result.balance === "number") state.balance = result.balance; // in case the re-fetch fails
      if (action.clear) selected = null;
      if (action.after) action.after();
      await refresh();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      haptic("error");
      if (FATAL.has(err.code)) {
        showFatal(err);
        return;
      }
      showNotice(err.message, true);
      await refresh(); // GONE, FISHING_OFF, CANT_AFFORD, etc.: show what the server has now
    } finally {
      busy = false;
      note.readOnly = false;
      bottom.progress(false);
      markSelection();
      updateBottom();
    }
  }

  // The museum's half of currentAction: pinning a trophy, or donating to a case, or donating or selling junk.
  function museumAction() {
    const museum = state.museum;
    if (!museum) return null;
    if (selected.kind === "trophy") {
      const trophy = museum.trophies.find((t) => t.id === selected.id);
      if (!trophy) return null;
      if (!trophy.earned) {
        // A title (👑 and friends) moves to whoever holds it now; a chat-first stays with whoever got there first.
        if (trophy.title) return { label: trophy.takenBy ? trophy.takenBy + " holds it" : "Nobody holds it yet", active: false };
        return { label: trophy.takenBy ? trophy.takenBy + " got there first" : "Not earned yet", active: false };
      }
      const pinned = museum.pinned === trophy.id;
      return {
        label: pinned ? "Unpin " + trophy.emoji + " from your name" : "Pin " + trophy.emoji + " next to your name",
        active: true,
        path: "/app/api/flair",
        body: { awardId: pinned ? null : trophy.id },
        clear: false,
        done() {
          return pinned ? "Unpinned." : "📌 " + trophy.emoji + " " + trophy.name + " is next to your name now.";
        },
      };
    }
    if (selected.kind === "case") {
      const found = findCase(selected.item);
      if (!found) return null;
      const shown = found.shown;
      if (!museum.canDonate) return { label: "Not taking donations", active: false };
      if (shown.wanted === null) {
        if (shown.kind === "junk") return { label: shown.filled ? "The museum has one" : "Reel one in to donate", active: false };
        return { label: shown.filled ? "Bring a bigger one" : "Catch one to donate", active: false };
      }
      if (shown.kind === "fish") {
        const fish = state.bucket.find((f) => f.id === shown.wanted);
        const what = fish ? fish.emoji + " " + pounds(fish.weight) + " " + fish.species : shown.emoji + " " + shown.label;
        return donateAction(what, { fishId: shown.wanted });
      }
      return donateAction(shown.emoji + " " + shown.label, { junkId: shown.wanted });
    }
    const junk = museum.junk.find((j) => j.id === selected.id);
    if (!junk) return null;
    const what = junk.emoji + " " + junk.label;
    if (junk.wanted && museum.canDonate) return donateAction(what, { junkId: junk.id });
    if (typeof junk.sellPrice === "number") {
      return {
        label: "Sell it for " + beans(junk.sellPrice),
        active: true,
        path: "/app/api/junk",
        body: { junkId: junk.id },
        clear: true,
        done(result) {
          return "Sold " + what + " for " + beans(result.amount) + ". You have " + beans(result.balance) + ".";
        },
      };
    }
    return { label: "The museum has one already", active: false };
  }

  function donateAction(what, body) {
    return {
      label: "Donate " + what,
      active: true,
      path: "/app/api/donate",
      body,
      clear: true,
      done(result) {
        const label = typeof result.label === "string" ? result.label : what;
        let text = "🏛️ Donated " + label + (result.replaced ? ". It replaced a smaller one." : ".");
        if (typeof result.completed === "string") text += " That finished " + result.completed + "!";
        return text;
      },
    };
  }

  // " 🏅 Trophy: 🦴 Living Fossil" after a notice, when the response earned any.
  function trophyNote(result) {
    const trophies = Array.isArray(result.trophies) ? result.trophies.filter((t) => t && typeof t.name === "string") : [];
    if (!trophies.length) return "";
    return " 🏅 " + (trophies.length === 1 ? "Trophy: " : "Trophies: ") + trophies.map((t) => t.emoji + " " + t.name).join(", ");
  }

  // The case with this item id, and the collection it's in.
  function findCase(item) {
    if (!state || !state.museum) return null;
    for (const collection of state.museum.collections) {
      const shown = collection.cases.find((c) => c.item === item);
      if (shown) return { collection, shown };
    }
    return null;
  }

  // ---- Places ----

  // Every place the page can show, in pill order. code: the letter a link uses to open on it (see AppPlace in
  // src/webapp/store-link.ts; the store is the default and has none). available: whether this chat has it, from the
  // state. render: draws its body. A new place is an entry here, a <div class="place" id="place-<id>"> in index.html,
  // and its block in the state.
  const PLACES = [
    { id: "store", emoji: "🏪", name: "Store", title: "General Store", code: null, available: () => true, render: () => renderStore() },
    { id: "museum", emoji: "🏛️", name: "Museum", title: "Museum", code: "m", available: (s) => !!s.museum, render: () => renderMuseum() },
  ];
  const placeById = (id) => PLACES.find((p) => p.id === id);

  // The place a link asks for (start_param ends "_" + its code + "_" + the 16-character signature), or &place=museum
  // in mock mode. Anything else is the store.
  function initialPlace() {
    if (MOCK) return placeById(params.get("place")) ? params.get("place") : "store";
    const param = tg && tg.initDataUnsafe && typeof tg.initDataUnsafe.start_param === "string" ? tg.initDataUnsafe.start_param : "";
    const match = /_([a-z])_.{16}$/.exec(param);
    const found = match && PLACES.find((p) => p.code === match[1]);
    return found ? found.id : "store";
  }

  function goTo(id) {
    if (busy || id === place) return;
    place = id;
    selected = null;
    haptic("select");
    render();
    window.scrollTo(0, 0);
  }

  // One pill per place this chat has; none at all when that's only the store.
  function renderPlaces() {
    const shown = PLACES.filter((p) => p.available(state));
    const nav = $("places");
    nav.hidden = shown.length < 2;
    nav.replaceChildren(
      ...shown.map((p) => {
        const on = p.id === place;
        const pill = el("button", "place-pill" + (on ? " active" : ""));
        pill.type = "button";
        pill.setAttribute("role", "tab");
        pill.setAttribute("aria-selected", on ? "true" : "false");
        pill.setAttribute("aria-controls", "place-" + p.id);
        pill.append(el("span", "place-emoji", p.emoji), el("span", "place-name", p.name));
        pill.addEventListener("click", () => goTo(p.id));
        return pill;
      })
    );
    // Once there are more places than fit across, the row scrolls sideways; keep the current one in view.
    const active = nav.hidden ? null : nav.querySelector(".active");
    if (active) active.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // ---- Loading state ----

  async function refresh() {
    try {
      state = normalize(await api("GET", "/app/api/state"));
      render();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (FATAL.has(err.code)) showFatal(err);
      else if (state) showNotice(err.message, true);
      else showMessage(err.message, true);
    }
  }

  // Defensive copies, so a missing list can't break rendering. Heaviest fish first, as the API also sends them.
  function normalize(data) {
    const bucket = Array.isArray(data.bucket) ? data.bucket.slice() : [];
    bucket.sort((a, b) => b.weight - a.weight);
    const worms = data.worms || { count: 0, max: 0, price: 0 };
    const gear = Array.isArray(data.gear) ? data.gear : [];
    return {
      firstName: typeof data.firstName === "string" ? data.firstName : "",
      balance: typeof data.balance === "number" ? data.balance : 0,
      fishing: data.fishing === true,
      price: data.price && typeof data.price.perLb === "number" ? data.price : null,
      demand: data.demand && typeof data.demand.species === "string" && typeof data.demand.emoji === "string" ? data.demand : null,
      sale: data.sale && typeof data.sale.discount === "number" && data.sale.discount > 0 ? { discount: data.sale.discount } : null,
      bucket,
      worms: { ...worms, fullPrice: fullPriceOf(worms) },
      gear: gear.map((g) => (g && g.next ? { ...g, next: { ...g.next, fullPrice: fullPriceOf(g.next) } } : g)),
      bottles: normalizeBottles(data.bottles),
      petFund: normalizePetFund(data.petFund),
      tideChart: normalizeTideChart(data.tideChart),
      museum: normalizeMuseum(data.museum),
      day: data.day && typeof data.day.nextAt === "number" ? { nextAt: data.day.nextAt, castToday: data.day.castToday === true } : null,
    };
  }

  // null (no Museum place, so no pills) unless the state has a museum block; it's null with the museum feature off.
  function normalizeMuseum(museum) {
    if (!museum || typeof museum !== "object") return null;
    const list = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);
    return {
      canDonate: museum.canDonate === true,
      trophies: list(museum.trophies).filter((t) => typeof t.id === "string" && typeof t.name === "string"),
      pinned: typeof museum.pinned === "string" ? museum.pinned : null,
      collections: list(museum.collections)
        .filter((c) => typeof c.id === "string")
        .map((c) => ({ ...c, cases: list(c.cases).filter((shown) => typeof shown.item === "string") })),
      records: list(museum.records).filter((r) => typeof r.species === "string" && typeof r.weight === "number"),
      guide: list(museum.guide),
      leaderboard: museum.leaderboard && Array.isArray(museum.leaderboard.entries) ? museum.leaderboard : null,
      junk: list(museum.junk).filter((j) => typeof j.id === "number"),
    };
  }

  // The normal price of something on sale today, or null when it isn't (fullPrice is absent, or equal to price).
  function fullPriceOf(item) {
    return item && typeof item.price === "number" && typeof item.fullPrice === "number" && item.fullPrice > item.price
      ? item.fullPrice
      : null;
  }

  // ", on sale from 🫘40" for a row's accessible label, or nothing.
  function saleLabel(fullPrice) {
    return fullPrice === null ? "" : ", on sale from " + beans(fullPrice);
  }

  // null (no buy row, no section) unless the state has a tideChart block; it's null with fishing off. The forecast,
  // spot, and lake are only there while the chart is active, and only active with a usable forecast shows the section.
  function normalizeTideChart(chart) {
    if (!chart || typeof chart !== "object" || typeof chart.price !== "number") return null;
    const days = typeof chart.days === "number" && chart.days > 0 ? chart.days : 7;
    const fullPrice = fullPriceOf(chart);
    if (chart.active !== true) {
      return { price: chart.price, fullPrice, days, active: false, daysLeft: 0, forecast: [], spot: null, lake: null };
    }
    const forecast = Array.isArray(chart.forecast)
      ? chart.forecast.filter((day) => day && typeof day.tide === "string" && TIDE_ICONS[day.tide])
      : [];
    const spot = chart.spot && typeof chart.spot === "object" && SPOT_LABELS[chart.spot.rest] ? chart.spot : null;
    return {
      price: chart.price,
      fullPrice,
      days,
      active: true,
      daysLeft: typeof chart.daysLeft === "number" && chart.daysLeft > 0 ? chart.daysLeft : 0,
      forecast,
      spot: spot && {
        rest: spot.rest,
        meter: typeof spot.meter === "number" ? Math.max(0, Math.min(4, spot.meter)) : SPOT_METER[spot.rest],
        restedOn: typeof spot.restedOn === "string" && spot.restedOn ? spot.restedOn : null,
      },
      lake: typeof chart.lake === "string" && LAKE_LABELS[chart.lake] ? chart.lake : null,
    };
  }

  // null (and the section stays hidden) unless the state has a petFund block. goal is null once every slot is unlocked.
  function normalizePetFund(fund) {
    if (!fund || typeof fund !== "object") return null;
    const count = (value, fallback) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback);
    const options = Array.isArray(fund.options) ? fund.options.filter((n) => typeof n === "number" && n > 0) : [];
    const slots = count(fund.slots, 1);
    return {
      raised: count(fund.raised, 0),
      goal: typeof fund.goal === "number" && fund.goal > 0 ? fund.goal : null,
      slots,
      maxSlots: Math.max(count(fund.maxSlots, slots), slots),
      livingPets: count(fund.livingPets, 0),
      options,
    };
  }

  // null (and the section stays hidden) unless the state has a usable bottles block.
  function normalizeBottles(bottles) {
    if (!bottles || typeof bottles !== "object" || typeof bottles.price !== "number") return null;
    const distances = Array.isArray(bottles.distances) ? bottles.distances.filter((d) => d && typeof d.id === "string") : [];
    if (!distances.length) return null;
    return {
      price: bottles.price,
      fullPrice: fullPriceOf(bottles),
      maxChars: typeof bottles.maxChars === "number" && bottles.maxChars > 0 ? bottles.maxChars : 200,
      maxLines: typeof bottles.maxLines === "number" && bottles.maxLines > 0 ? bottles.maxLines : 3,
      atLimit: bottles.atLimit === true,
      distances,
    };
  }

  // ---- Rendering ----

  // Loading and session errors: the message alone, with no place showing.
  function showMessage(text, retry) {
    $("message-text").textContent = text;
    $("retry").hidden = !retry;
    $("message").hidden = false;
    for (const p of PLACES) $("place-" + p.id).hidden = true;
  }

  function showFatal(err) {
    state = null;
    selected = null;
    $("topbar").hidden = true;
    $("places").hidden = true;
    bottom.hide();
    hideNotice();
    showMessage(fatalText(err), false);
  }

  // The frame (top bar and pills), then the current place, falling back to the store if this chat doesn't have it.
  function render() {
    if (!state) return;
    if (!placeById(place) || !placeById(place).available(state)) place = "store";
    const current = placeById(place);
    $("who").textContent = state.firstName;
    $("topbar").hidden = false;
    $("message").hidden = true;
    renderPlaces();
    for (const p of PLACES) $("place-" + p.id).hidden = p.id !== place;
    document.title = current.title;
    current.render();
    markSelection();
    updateBottom();
  }

  function renderStore() {
    renderStats();
    renderDawn();
    $("store-off").hidden = state.fishing;
    $("store").hidden = !state.fishing;
    if (!state.fishing) {
      selected = null;
      return;
    }
    renderSale();
    renderChart();
    renderBucket();
    renderGear();
    renderWorms();
    renderFund();
    renderBottle();
  }

  function renderStats() {
    $("balance").textContent = beans(state.balance);
    // The store's species of the day: shown, but never what it pays.
    const demand = $("demand");
    demand.hidden = !(state.fishing && state.demand);
    demand.textContent = state.demand ? "📈 Buying " + state.demand.emoji + " " + state.demand.species + " today" : "";
    const priceStat = $("price-stat");
    const note = $("price-change");
    note.textContent = "";
    note.className = "stat-note";
    if (!state.fishing || !state.price) {
      priceStat.hidden = true;
      return;
    }
    priceStat.hidden = false;
    const { perLb, yesterdayPerLb } = state.price;
    $("price").textContent = beansPerLb(perLb) + "/lb";
    if (typeof yesterdayPerLb !== "number") return;
    if (perLb === yesterdayPerLb) {
      note.textContent = "Same as yesterday";
      return;
    }
    const up = perLb > yesterdayPerLb;
    note.classList.add(up ? "up" : "down");
    note.append(el("span", "arrow", up ? "▲" : "▼"), document.createTextNode(" from " + beansPerLb(yesterdayPerLb) + " yesterday"));
  }

  // "🌅 Sunrise 7:03 AM · new day in 3h 12m", or "· next cast in 3h 12m" once you've cast today. The day turns over at
  // sunrise where the chat fishes, bringing a fresh cast, new prices, and a new tide. The time is in the viewer's own
  // time zone.
  function renderDawn() {
    const day = state.day;
    const line = $("dawn");
    line.hidden = !(state.fishing && day);
    if (line.hidden) return;
    const left = day.nextAt - Math.floor(Date.now() / 1000);
    const at = new Date(day.nextAt * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    line.textContent = "🌅 Sunrise " + at + " · " + (day.castToday ? "next cast " : "new day ") + countdown(left);
  }

  // "in 3h 12m", "in 12m", "any minute now".
  function countdown(seconds) {
    if (seconds < 60) return "any minute now";
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    return "in " + (hours > 0 ? hours + "h " : "") + (minutes % 60) + "m";
  }

  // Keeps the countdown current while the page is open, and once the new day has started, fetches the state again so
  // the prices, the species of the day, and the cast line all turn over too.
  function tickDawn() {
    if (!state || !state.day || busy) return;
    if (Date.now() / 1000 >= state.day.nextAt + 5) {
      refresh();
    } else if (place === "store") {
      renderDawn();
    }
  }

  function renderSale() {
    const sale = state.sale;
    $("sale-banner").hidden = !sale;
    $("sale-discount").textContent = sale ? sale.discount.toLocaleString("en-US") + "% off everything" : "";
  }

  // Today's price, then the normal price struck through when it's on sale (fullPrice is null otherwise).
  function salePrice(node, price, fullPrice) {
    node.append(el("span", "price-now", price), document.createTextNode(" "), el("s", "price-was", beans(fullPrice)));
  }

  // One row: emoji, title and subtitle, and a price on the right. A button when it can be selected. With fullPrice (a
  // number), the price is a sale price and the normal one shows struck through under it.
  function row({ key, emoji, title, sub, subClass, price, fullPrice, priceClass, dim, label }) {
    const item = el("li");
    const node = el(key ? "button" : "div", "row" + (dim ? " dim" : ""));
    if (key) {
      node.type = "button";
      node.dataset.key = key;
      node.setAttribute("aria-pressed", "false");
      if (label) node.setAttribute("aria-label", label);
      node.addEventListener("click", () => select(key));
    }
    const main = el("span", "row-main");
    main.append(el("span", "row-title", title));
    if (sub) main.append(el("span", "row-sub" + (subClass ? " " + subClass : ""), sub));
    node.append(el("span", "row-emoji", emoji), main);
    if (price) {
      const onSale = typeof fullPrice === "number";
      const tag = el("span", "row-price" + (priceClass ? " " + priceClass : "") + (onSale ? " on-sale" : ""), onSale ? undefined : price);
      if (onSale) salePrice(tag, price, fullPrice);
      node.append(tag);
    }
    item.append(node);
    return item;
  }

  function renderBucket() {
    const list = $("bucket");
    const bucket = state.bucket;
    $("bucket-count").textContent = bucket.length ? "· " + bucket.length.toLocaleString("en-US") : "";
    $("bucket-empty").hidden = bucket.length > 0;
    list.hidden = bucket.length === 0;
    $("bucket-old").hidden = !bucket.some((fish) => typeof fish.daysHeld === "number" && fish.daysHeld >= OLD_FISH_DAYS);
    list.replaceChildren(
      ...bucket.map((fish) => {
        return row({
          key: "fish:" + fish.id,
          emoji: fish.emoji,
          title: fish.species,
          // The museum would take it (see the Museum): it fills a case, or beats the fish on display.
          sub: pounds(fish.weight) + (fish.wanted === true && state.museum ? " · 🏛️ Wanted" : ""),
          price: beans(fish.quote),
          label: "Sell " + pounds(fish.weight) + " " + fish.species + " for " + beans(fish.quote),
        });
      })
    );
  }

  // The 7 day columns, the spot and the lake, and the days left. Predicted days get a "~" and softer colours, and the
  // best day to cast gets a ★ and a highlight.
  function renderChart() {
    const chart = state.tideChart;
    const show = !!chart && chart.active && chart.forecast.length > 0;
    $("chart-section").hidden = !show;
    if (!show) return;
    $("chart-days").replaceChildren(
      ...chart.forecast.map((day) => {
        const weekday = typeof day.weekday === "string" ? day.weekday : "";
        const exact = day.exact !== false;
        const best = day.best === true;
        const column = el("li", "tide" + (exact ? "" : " predicted") + (best ? " best" : ""));
        const label = TIDE_LABELS[day.tide];
        column.setAttribute(
          "aria-label",
          weekday + ": " + label.toLowerCase() + " tide" + (exact ? "" : ", predicted") + (best ? ", best day to cast" : "")
        );
        column.append(
          el("span", "tide-day", (best ? "★" : "") + weekday),
          el("span", "tide-icon", TIDE_ICONS[day.tide]),
          el("span", "tide-label", (exact ? "" : "~") + label)
        );
        return column;
      })
    );

    const spot = chart.spot;
    const meter = spot ? spot.meter : 0;
    $("spot-meter").setAttribute("aria-valuenow", String(meter));
    $("spot-meter").hidden = !spot;
    $("spot-meter")
      .querySelectorAll(".spot-square")
      .forEach((square, i) => square.classList.toggle("on", i < meter));
    $("spot-label").textContent = spot ? SPOT_LABELS[spot.rest] : "Unknown";
    $("spot-rested").textContent = spot && spot.restedOn ? "Fully rested by " + spot.restedOn : "";
    $("spot-rested").hidden = !(spot && spot.restedOn);
    $("lake-label").textContent = chart.lake ? LAKE_LABELS[chart.lake] : "Unknown";
    $("chart-left").textContent = chart.daysLeft ? "Good for " + plural(chart.daysLeft, "more day") : "";
    $("chart-left").hidden = !chart.daysLeft;
  }

  function renderGear() {
    // The tide chart goes after the rods and boats. Buying one while it's active adds days to it.
    const chart = state.tideChart;
    const extend = !!chart && chart.active && chart.daysLeft > 0;
    const chartRow = chart
      ? [
          row({
            key: "chart",
            emoji: "🗺️",
            title: "Tide chart",
            sub: extend ? plural(chart.daysLeft, "day") + " left · add " + chart.days + " more" : "This week's tides",
            price: beans(chart.price),
            fullPrice: chart.fullPrice,
            dim: state.balance < chart.price,
            label: (extend ? "Add " + plural(chart.days, "day") + " to your tide chart" : "Buy a tide chart") + " for " +
              beans(chart.price) + saleLabel(chart.fullPrice),
          }),
        ]
      : [];
    $("gear").replaceChildren(
      ...state.gear.map((gear) => {
        if (!gear.next) {
          return row({ emoji: gear.emoji, title: gear.current, sub: "Top of the line" });
        }
        return row({
          key: "gear:" + gear.line,
          emoji: gear.emoji,
          title: gear.current,
          sub: "Upgrade to " + gear.next.name + ": " + gear.next.pitch,
          price: beans(gear.next.price),
          fullPrice: gear.next.fullPrice,
          dim: state.balance < gear.next.price,
          label: "Upgrade to " + gear.next.name + " for " + beans(gear.next.price) + saleLabel(gear.next.fullPrice),
        });
      }),
      ...chartRow
    );
  }

  function renderWorms() {
    const worms = state.worms;
    const full = worms.count >= worms.max;
    $("worms-count").textContent = "· " + worms.count.toLocaleString("en-US") + "/" + worms.max.toLocaleString("en-US");
    $("worms").replaceChildren(
      row({
        key: "worms",
        emoji: "🪱",
        title: "Buy a worm",
        sub: full ? "Your worm can is full. Go use some." : "Goes on your next cast",
        price: beans(worms.price),
        fullPrice: worms.fullPrice,
        dim: full || state.balance < worms.price,
        label: "Buy a worm for " + beans(worms.price) + saleLabel(worms.fullPrice),
      })
    );
  }

  // The progress toward the next goal, the slot count, and one chip per preset amount. Picking a chip works like tapping
  // a row (see select), so it replaces any other selection and tapping it again deselects it.
  function renderFund() {
    const fund = state.petFund;
    $("fund-section").hidden = !fund;
    const open = !!fund && fund.goal !== null;
    if (!open && selected && selected.kind === "fund") selected = null;
    if (!fund) return;
    $("fund-open").hidden = !open;
    $("fund-done").hidden = open;
    if (!open) {
      $("fund-amounts").replaceChildren();
      return;
    }
    const raised = Math.min(fund.raised, fund.goal);
    const bar = $("fund-bar");
    bar.setAttribute("aria-valuemax", String(fund.goal));
    bar.setAttribute("aria-valuenow", String(raised));
    $("fund-fill").style.width = ((raised / fund.goal) * 100).toFixed(1) + "%";
    $("fund-progress").textContent = beans(fund.raised) + " / " + beans(fund.goal) + " toward room for another pet";
    $("fund-slots").textContent = "Pet slots: " + fund.slots.toLocaleString("en-US") + " of " + fund.maxSlots.toLocaleString("en-US");
    $("fund-amounts").replaceChildren(
      ...fund.options.map((amount) => {
        const chip = el("button", "chip" + (state.balance < amount ? " dim" : ""));
        chip.type = "button";
        chip.dataset.amount = String(amount);
        chip.setAttribute("aria-label", "Chip in " + beans(amount));
        chip.append(el("span", "chip-label", beans(amount)));
        chip.addEventListener("click", () => select("fund:" + amount));
        return chip;
      })
    );
  }

  // The note box keeps its text across re-renders; only the limits, the price, and the distance options are redrawn.
  function renderBottle() {
    const bottles = state.bottles;
    $("bottle-section").hidden = !bottles;
    if (!bottles) {
      if (selected && selected.kind === "bottle") selected = null;
      return;
    }
    const priceNote = $("bottle-price");
    if (bottles.fullPrice === null) {
      priceNote.textContent = "· " + beans(bottles.price) + " a bottle";
    } else {
      priceNote.replaceChildren(document.createTextNode("· "));
      salePrice(priceNote, beans(bottles.price), bottles.fullPrice);
      priceNote.append(document.createTextNode(" a bottle"));
    }
    $("bottle-limit").hidden = !bottles.atLimit;
    $("bottle-text").maxLength = bottles.maxChars;
    if (bottleDistance && !bottles.distances.some((d) => d.id === bottleDistance)) bottleDistance = null;
    $("bottle-distances").replaceChildren(
      ...bottles.distances.map((distance) => {
        const chip = el("button", "chip");
        chip.type = "button";
        chip.dataset.distance = distance.id;
        chip.setAttribute("aria-label", distance.label);
        chip.append(el("span", "chip-emoji", distance.emoji), el("span", "chip-label", distance.label));
        chip.addEventListener("click", () => pickDistance(distance.id));
        return chip;
      })
    );
    markDistances();
    updateMeter();
  }

  function markDistances() {
    for (const chip of document.querySelectorAll(".chip[data-distance]")) {
      const on = chip.dataset.distance === bottleDistance;
      chip.classList.toggle("selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  // The live "0/200" counter, and a warning once the note runs past the line limit.
  function updateMeter() {
    const bottles = state && state.bottles;
    if (!bottles) return;
    const raw = $("bottle-text").value;
    const over = noteLines(cleanNote(raw)) > bottles.maxLines;
    $("bottle-count").textContent = raw.length.toLocaleString("en-US") + "/" + bottles.maxChars.toLocaleString("en-US");
    $("bottle-lines").textContent = over ? "Keep it to " + plural(bottles.maxLines, "line") + "." : "";
    $("bottle-meter").classList.toggle("over", over);
  }

  function clearBottle() {
    $("bottle-text").value = "";
    bottleDistance = null;
    markDistances();
    updateMeter();
  }

  // Typing makes the bottle the selection (replacing any fish or gear), as does coming back to a note already written.
  function onNoteInput() {
    updateMeter();
    if (busy || !state || !state.bottles) return;
    if ($("bottle-text").value.trim()) selectBottle();
    updateBottom();
  }

  function onNoteFocus() {
    if (busy || !state || !state.bottles || !$("bottle-text").value.trim()) return;
    selectBottle();
    updateBottom();
  }

  function selectBottle() {
    if (selected && selected.kind === "bottle") return;
    selected = { kind: "bottle" };
    markSelection();
  }

  // Picking a distance also selects the bottle. Tapping the picked one again keeps it: a bottle needs a distance.
  function pickDistance(id) {
    if (busy) return;
    bottleDistance = id;
    haptic("select");
    markDistances();
    selected = { kind: "bottle" };
    markSelection();
    updateBottom();
  }

  function selectionKey() {
    if (!selected) return null;
    if (selected.kind === "fish") return "fish:" + selected.id;
    if (selected.kind === "gear") return "gear:" + selected.line;
    if (selected.kind === "bottle") return "bottle";
    if (selected.kind === "fund") return "fund:" + selected.amount;
    if (selected.kind === "chart") return "chart";
    if (selected.kind === "trophy") return "trophy:" + selected.id;
    if (selected.kind === "case") return "case:" + selected.item;
    if (selected.kind === "junk") return "junk:" + selected.id;
    return "worms";
  }

  function markSelection() {
    const key = selectionKey();
    for (const node of document.querySelectorAll(".row[data-key], .tile[data-key]")) {
      const on = node.dataset.key === key;
      node.classList.toggle("selected", on);
      node.setAttribute("aria-pressed", on ? "true" : "false");
    }
    $("bottle-compose").classList.toggle("selected", key === "bottle");
    for (const chip of document.querySelectorAll(".chip[data-amount]")) {
      const on = key === "fund:" + chip.dataset.amount;
      chip.classList.toggle("selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
    $("fund-box").classList.toggle("selected", !!key && key.startsWith("fund:"));
  }

  // Tapping a row selects it; tapping it again deselects it.
  function select(key) {
    if (busy) return;
    if (key === selectionKey()) {
      selected = null;
    } else if (key.startsWith("fish:")) {
      selected = { kind: "fish", id: Number(key.slice(5)) };
    } else if (key.startsWith("gear:")) {
      selected = { kind: "gear", line: key.slice(5) };
    } else if (key.startsWith("fund:")) {
      selected = { kind: "fund", amount: Number(key.slice(5)) };
    } else if (key === "chart") {
      selected = { kind: "chart" };
    } else if (key.startsWith("trophy:")) {
      selected = { kind: "trophy", id: key.slice(7) };
    } else if (key.startsWith("case:")) {
      selected = { kind: "case", item: key.slice(5) };
    } else if (key.startsWith("junk:")) {
      selected = { kind: "junk", id: Number(key.slice(5)) };
    } else {
      selected = { kind: "worms" };
    }
    haptic("select");
    markSelection();
    if (place === "museum") renderDetails();
    updateBottom();
  }

  // ---- The Museum ----

  const MEDAL_EMOJI = ["🥇", "🥈", "🥉"];
  // The record wall shows the latest this many records, and the trophy case this many trophies (three rows of four),
  // until each is expanded.
  const RECORDS_SHOWN = 12;
  const TROPHIES_SHOWN = 12;
  let recordsExpanded = false;
  let trophiesExpanded = false;

  // A square tile: an emoji over a short label, and an optional note under it. A button when key is set (it selects like
  // a row).
  function tile({ key, emoji, label, note, className, aria }) {
    const item = el("li");
    const node = el(key ? "button" : "div", "tile" + (className ? " " + className : ""));
    if (key) {
      node.type = "button";
      node.dataset.key = key;
      node.setAttribute("aria-pressed", "false");
      node.addEventListener("click", () => select(key));
    }
    if (aria) node.setAttribute("aria-label", aria);
    node.append(el("span", "tile-emoji", emoji), el("span", "tile-label", label));
    if (note) node.append(el("span", "tile-note", note));
    item.append(node);
    return item;
  }

  // The titles you hold right now (👑 Most Decorated and friends) get their own row; the server sends no others, so the
  // rest stay a mystery. Hidden when you hold none. Tapping one pins it.
  function renderTitles() {
    const museum = state.museum;
    const titles = museum.trophies.filter((t) => t.title && t.earned);
    $("titles-section").hidden = titles.length === 0;
    $("titles").replaceChildren(
      ...titles.map((t) =>
        tile({
          key: "trophy:" + t.id,
          emoji: t.emoji,
          label: t.name,
          className: museum.pinned === t.id ? "pinned" : "",
          aria: t.name + (museum.pinned === t.id ? ", pinned" : ""),
        })
      )
    );
  }

  // "Nov 12".
  function monthDay(epochSec) {
    return new Date(epochSec * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }

  function shortDate(epochSec) {
    return new Date(epochSec * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  function renderMuseum() {
    renderTitles();
    renderTrophies();
    renderCollections();
    renderJunk();
    renderLeaderboard();
    renderRecords();
    renderGuide();
    renderDetails();
  }

  // Earned first, in the server's order, then the ones still to earn: the first TROPHIES_SHOWN, then a button for the
  // rest. The pinned one wears a pin.
  function renderTrophies() {
    const museum = state.museum;
    const trophies = museum.trophies.filter((t) => !t.title);
    const earned = trophies.filter((t) => t.earned);
    const locked = trophies.filter((t) => !t.earned);
    $("trophies-count").textContent = "· " + earned.length.toLocaleString("en-US") + " of " + trophies.length.toLocaleString("en-US");
    const ordered = earned.concat(locked);
    const extra = ordered.length - TROPHIES_SHOWN;
    const shown = trophiesExpanded || extra <= 0 ? ordered : ordered.slice(0, TROPHIES_SHOWN);
    const more = $("trophies-more");
    more.hidden = extra <= 0;
    more.textContent = trophiesExpanded ? "Show fewer" : "Show all " + ordered.length.toLocaleString("en-US");
    more.setAttribute("aria-expanded", trophiesExpanded ? "true" : "false");
    $("trophies").replaceChildren(
      ...shown.map((t) =>
        tile({
          key: "trophy:" + t.id,
          emoji: t.emoji,
          label: t.name,
          className: (t.earned ? "" : "locked") + (museum.pinned === t.id ? " pinned" : ""),
          aria: t.name + (t.earned ? ", earned" : ", not earned yet") + (museum.pinned === t.id ? ", pinned" : ""),
        })
      )
    );
  }

  // Undiscovered species (nobody in the chat has caught one) keep their name and emoji hidden in empty cases, the same
  // as in the field guide, unless the player is holding one.
  function discoveredSpecies() {
    return new Set(state.museum.guide.filter((g) => g.discovered && typeof g.name === "string").map((g) => g.name));
  }

  function renderCollections() {
    const museum = state.museum;
    const discovered = discoveredSpecies();
    const done = museum.collections.filter((c) => c.completed).length;
    $("collections-count").textContent = "· " + done + " of " + museum.collections.length + " complete";
    $("donate-off").hidden = museum.canDonate;
    $("collections").replaceChildren(
      ...museum.collections.map((collection) => {
        const card = el("div", "collection" + (collection.completed ? " done" : ""));
        const head = el("div", "collection-head");
        head.append(
          el("span", "collection-name", collection.emoji + " " + collection.name),
          el("span", "collection-count", collection.filled + "/" + collection.total)
        );
        const bar = el("div", "bar");
        bar.setAttribute("role", "progressbar");
        bar.setAttribute("aria-label", collection.name + " progress");
        bar.setAttribute("aria-valuemin", "0");
        bar.setAttribute("aria-valuemax", String(collection.total));
        bar.setAttribute("aria-valuenow", String(collection.filled));
        const fill = el("div", "bar-fill");
        fill.style.width = (collection.total ? (collection.filled / collection.total) * 100 : 0).toFixed(1) + "%";
        bar.append(fill);
        const reward = el("p", "collection-reward", (collection.completed ? "✓ " : "Reward: ") + collection.reward);
        const cases = el("ul", "tiles cases");
        cases.replaceChildren(
          ...collection.cases.map((shown) => {
            const known = shown.filled || shown.kind === "junk" || discovered.has(shown.item) || shown.wanted !== null;
            const wanted = shown.wanted !== null && museum.canDonate;
            return tile({
              key: "case:" + shown.item,
              emoji: known ? shown.emoji : "❔",
              label: shown.filled && shown.kind === "fish" && typeof shown.weight === "number" ? pounds(shown.weight) : known ? shown.label : "???",
              className: (shown.filled ? "" : "locked") + (wanted ? " wanted" : ""),
              aria: (known ? shown.label : "Unknown species") + (shown.filled ? ", on display" : ", empty") + (wanted ? ", you can donate one" : ""),
            });
          })
        );
        const detail = el("p", "detail");
        detail.dataset.collection = collection.id;
        detail.hidden = true;
        card.append(head, bar, reward, cases, detail);
        return card;
      })
    );
  }

  function renderJunk() {
    const junk = state.museum.junk;
    $("junk-section").hidden = junk.length === 0;
    $("junk-count").textContent = junk.length ? "· " + junk.length.toLocaleString("en-US") : "";
    $("junk").replaceChildren(
      ...junk.map((piece) =>
        row({
          key: "junk:" + piece.id,
          emoji: piece.emoji,
          title: piece.label,
          sub: piece.wanted && state.museum.canDonate
            ? "🏛️ Wanted by the museum"
            : typeof piece.sellPrice === "number"
              ? "The store buys junk now"
              : "The museum has one already",
          price: typeof piece.sellPrice === "number" ? beans(piece.sellPrice) : undefined,
        })
      )
    );
  }

  function renderLeaderboard() {
    const board = state.museum.leaderboard;
    $("leaderboard-section").hidden = !board;
    if (!board) return;
    const days = typeof board.windowDays === "number" ? board.windowDays : null;
    $("leaderboard-window").textContent = days ? "· last " + plural(days, "day") : "";
    $("leaderboard-empty").hidden = board.entries.length > 0;
    $("leaderboard").hidden = board.entries.length === 0;
    $("leaderboard").replaceChildren(
      ...board.entries.map((entry, i) =>
        row({
          emoji: MEDAL_EMOJI[i] || i + 1 + ".",
          title: entry.name + (entry.flair ? " " + entry.flair : "") + (entry.me ? " (you)" : ""),
          sub: pounds(entry.weight) + " " + entry.species + " " + entry.emoji,
        })
      )
    );
  }

  // Newest record first (as the API sends them): the latest RECORDS_SHOWN, then a button for the rest.
  function renderRecords() {
    const records = state.museum.records;
    $("records-section").hidden = records.length === 0;
    $("records-count").textContent = records.length ? "· " + records.length.toLocaleString("en-US") : "";
    const extra = records.length - RECORDS_SHOWN;
    const shown = recordsExpanded || extra <= 0 ? records : records.slice(0, RECORDS_SHOWN);
    $("records").replaceChildren(
      ...shown.map((record) => {
        const when = typeof record.at === "number" && record.at > 0 ? " · " + monthDay(record.at) : "";
        return row({ emoji: record.emoji, title: record.species, sub: pounds(record.weight) + " · " + record.by + when });
      })
    );
    const more = $("records-more");
    more.hidden = extra <= 0;
    more.textContent = recordsExpanded ? "Show fewer" : "Show all " + records.length.toLocaleString("en-US");
    more.setAttribute("aria-expanded", recordsExpanded ? "true" : "false");
  }

  function toggleTrophies() {
    trophiesExpanded = !trophiesExpanded;
    haptic("select");
    renderTrophies();
    markSelection();
    if (!trophiesExpanded) $("trophies-heading").scrollIntoView({ block: "start" });
  }

  function toggleRecords() {
    recordsExpanded = !recordsExpanded;
    haptic("select");
    renderRecords();
    // Collapsing from far down the page would leave you staring at the field guide; bring the wall back into view.
    if (!recordsExpanded) $("records-section").scrollIntoView({ block: "start" });
  }

  function renderGuide() {
    const guide = state.museum.guide;
    $("guide-section").hidden = guide.length === 0;
    const found = guide.filter((g) => g.discovered).length;
    $("guide-count").textContent = "· " + found + " of " + guide.length + " discovered";
    $("guide").replaceChildren(
      ...guide.map((g) =>
        g.discovered
          ? tile({ emoji: g.emoji, label: g.name + " ×" + (g.caught || 0).toLocaleString("en-US"), aria: g.name + ", caught " + plural(g.caught || 0, "time") })
          : tile({ emoji: "❔", label: g.range || "???", className: "locked", aria: "Undiscovered, " + (g.range || "") })
      )
    );
  }

  // "🦈 Megalodon Hunter: Catch a megalodon. Earned Nov 2, 2026." for the detail line.
  function describeTrophy(trophy) {
    let text = trophy.emoji + " " + trophy.name + ": " + trophy.blurb;
    if (trophy.title) text += ". " + (trophy.earned ? "You hold it" : trophy.takenBy ? trophy.takenBy + " holds it now" : "Nobody holds it yet");
    else if (trophy.earned) text += ". " + (trophy.detail ? capitalize(trophy.detail) + ", earned" : "Earned") + (trophy.earnedAt ? " " + shortDate(trophy.earnedAt) : "");
    else if (trophy.takenBy) text += ". " + trophy.takenBy + " got there first";
    return text + ".";
  }

  // The lines under the titles, the trophies, or a collection, for whatever's selected there.
  function renderDetails() {
    if (!state || !state.museum) return;
    const picked = selected && selected.kind === "trophy" ? state.museum.trophies.find((t) => t.id === selected.id) : null;
    // A picked title explains itself under Titles, a picked trophy under Your trophies; otherwise each shows its hint.
    const titleLine = $("title-detail");
    const trophyLine = $("trophy-detail");
    const pickedTitle = picked && picked.title ? picked : null;
    const pickedTrophy = picked && !picked.title ? picked : null;
    titleLine.classList.toggle("active", !!pickedTitle);
    trophyLine.classList.toggle("active", !!pickedTrophy);
    titleLine.textContent = pickedTitle ? describeTrophy(pickedTitle) : "Yours only while you hold it. Tap one to pin it.";
    trophyLine.textContent = pickedTrophy ? describeTrophy(pickedTrophy) : "Tap a trophy to see how it's earned.";
    const found = selected && selected.kind === "case" ? findCase(selected.item) : null;
    for (const detail of document.querySelectorAll(".detail[data-collection]")) {
      const mine = !!found && found.collection.id === detail.dataset.collection;
      detail.hidden = !mine;
      if (!mine) continue;
      const shown = found.shown;
      const known = shown.filled || shown.kind === "junk" || discoveredSpecies().has(shown.item) || shown.wanted !== null;
      const name = known ? shown.emoji + " " + shown.label : "❔ Undiscovered";
      if (!shown.filled) {
        detail.textContent = name + ": empty" + (shown.wanted !== null ? ". You have one." : ".");
      } else if (shown.kind === "fish") {
        const caught = shown.caughtBy && shown.caughtBy !== shown.donor ? ", caught by " + shown.caughtBy : "";
        detail.textContent = name + ": " + pounds(shown.weight || 0) + caught + ", donated by " + shown.donor + (shown.wanted !== null ? ". Yours is bigger." : ".");
      } else {
        detail.textContent = name + ", donated by " + shown.donor + ".";
      }
    }
  }

  // ---- The notice (confirmations and errors) ----

  function showNotice(text, isError) {
    const notice = $("notice");
    notice.textContent = text;
    notice.classList.toggle("error", isError);
    notice.setAttribute("role", isError ? "alert" : "status");
    notice.hidden = false;
    window.clearTimeout(noticeTimer);
    const ms = isError ? Math.max(ERROR_NOTICE_MS, 1500 + text.length * NOTICE_MS_PER_CHAR) : NOTICE_MS;
    noticeTimer = window.setTimeout(hideNotice, ms);
  }

  function hideNotice() {
    window.clearTimeout(noticeTimer);
    $("notice").hidden = true;
  }

  // ---- Mock mode ----

  // Same tiers as src/gear.ts, for faking purchases.
  const MOCK_GEAR = {
    rod: {
      emoji: "🎣",
      pitch: "bigger fish on every cast",
      tiers: [
        { name: "Basic rod", price: 0 },
        { name: "Fiberglass rod", price: 40 },
        { name: "Carbon rod", price: 350 },
        { name: "Legendary rod", price: 1500 },
      ],
    },
    boat: {
      emoji: "🚣",
      pitch: "fish away from the crowd when the lake's busy",
      tiers: [
        { name: "Inner tube", price: 0 },
        { name: "Rowboat", price: 60 },
        { name: "Bass boat", price: 600 },
        { name: "Yacht", price: 2500 },
      ],
    },
  };

  // 140 beans: the Rowboat is affordable, the Carbon rod isn't. Quotes are weight * 0.38/lb * rarity (koi is rare: 3x).
  // Same as BOTTLE_DISTANCES in src/bottles.ts.
  const MOCK_BOTTLE_DISTANCES = [
    { id: "shore", emoji: "🏖️", label: "Close to shore" },
    { id: "buoys", emoji: "🛟", label: "Past the buoys" },
    { id: "sea", emoji: "🌊", label: "Out to sea" },
  ];

  // Stand-ins for LITTER_LINES in src/bottles.ts, so the refusal can be reviewed at full length.
  const MOCK_LITTER_LINES = [
    "🚯 You've already got 5 bottles bobbing around out there. The fish are drafting a lawsuit. Wait till someone finds one.",
    "🚯 5 bottles in the lake is littering. 6 is a Superfund site.",
  ];

  // Same as PET_FUND in src/pet-config.ts: the goals that unlock slots 2, 3, and 4, and the preset amounts.
  const MOCK_FUND_GOALS = [100, 2000, 6000];
  // Mirrors PET_FUND.DONATION_OPTIONS in src/pet-config.ts (the page can't import server code): one list per goal.
  const MOCK_FUND_OPTIONS = [
    [10, 25, 50, 100],
    [50, 100, 250, 500],
    [100, 250, 500, 1000],
  ];
  const mockFundOptions = () => MOCK_FUND_OPTIONS[mock.fundSlots - 1] || [];
  const MOCK_FUND_START = {
    full: { slots: 4, raised: 0 },
    almost: { slots: 3, raised: 5990 },
  };

  // The example from the tide chart contract (docs/tide-chart-plan.md): exact for 3 days, a predicted king tide on
  // Sunday as the best day, and a spot rested by then. Same price and length as TIDE_CHART_ITEM in src/gear.ts.
  const MOCK_CHART = { price: 40, days: 7 };
  const MOCK_FORECAST = [
    { weekday: "Thu", tide: "high", exact: true, best: false },
    { weekday: "Fri", tide: "normal", exact: true, best: false },
    { weekday: "Sat", tide: "normal", exact: true, best: false },
    { weekday: "Sun", tide: "king", exact: false, best: true },
    { weekday: "Mon", tide: "high", exact: false, best: false },
    { weekday: "Tue", tide: "normal", exact: false, best: false },
    { weekday: "Wed", tide: "low", exact: false, best: false },
  ];

  // Normal prices for the worm and the bottle (WORMS in src/gear.ts, BOTTLE_CONFIG.PRICE in src/bottles.ts).
  const MOCK_WORM_PRICE = 5;
  const MOCK_BOTTLE_PRICE = 10;
  // &sale=1: a sale day, with the server's markdown on every purchasable price (75% of it, rounded down, at least 1).
  const MOCK_SALE = params.get("sale") === "1" ? { discount: 25 } : null;

  function mockPrice(full) {
    return MOCK_SALE ? Math.max(1, Math.floor((full * (100 - MOCK_SALE.discount)) / 100)) : full;
  }

  // A state price field: today's price, plus fullPrice on a sale day.
  function mockPriceFields(full) {
    return MOCK_SALE ? { price: mockPrice(full), fullPrice: full } : { price: full };
  }

  // The museum's collections, as src/collections.ts builds them from the catalogue: [item, emoji, the field guide's range].
  const MOCK_COLLECTIONS = [
    {
      id: "pond_life",
      emoji: "🐟",
      name: "Pond Life",
      reward: "Worms cost 🫘2 less",
      kind: "fish",
      items: [["minnow", "🐟", "under 1 lb"], ["sunfish", "🐠", "under 1 lb"], ["perch", "🐟", "under 1 lb"], ["trout", "🐟", "1-5 lb"], ["bass", "🐟", "1-5 lb"], ["walleye", "🐟", "1-5 lb"]],
    },
    {
      id: "mid_water",
      emoji: "🎣",
      name: "Mid-Water",
      reward: "Tide charts 25% off",
      kind: "fish",
      items: [["salmon", "🐟", "5-15 lb"], ["catfish", "🐟", "5-15 lb"], ["carp", "🐟", "5-15 lb"], ["pike", "🐟", "15-40 lb"], ["striped bass", "🐟", "15-40 lb"], ["mahi-mahi", "🐠", "15-40 lb"]],
    },
    {
      id: "big_game",
      emoji: "🐋",
      name: "Big Game",
      reward: "Donors get a 🐋 badge to pin",
      kind: "fish",
      items: [
        ["muskie", "🐟", "40-100 lb"], ["halibut", "🐟", "40-100 lb"], ["tarpon", "🐡", "40-100 lb"], ["tuna", "🐟", "100-300 lb"],
        ["swordfish", "🗡️", "100-300 lb"], ["sturgeon", "🐟", "100-300 lb"], ["marlin", "🐟", "300+ lb"], ["great white shark", "🦈", "300+ lb"],
      ],
    },
    {
      id: "rare_finds",
      emoji: "✨",
      name: "Rare Finds",
      reward: "Donors get a ✨ badge to pin",
      kind: "fish",
      items: [["goldfish", "🐠", "under 5 lb"], ["blobfish", "🫠", "1-5 lb"], ["koi", "🎏", "5-15 lb"], ["electric eel", "⚡", "15-40 lb"], ["alligator gar", "🐊", "40-100 lb"], ["coelacanth", "🦴", "100-300 lb"]],
    },
    { id: "legends", emoji: "🦈", name: "Hall of Legends", reward: "A 🦈 on the store card, for good", kind: "fish", items: [["megalodon", "🦈", "40+ lb"]] },
    {
      id: "junk_drawer",
      emoji: "🗑️",
      name: "Junk Drawer",
      reward: "The store buys junk for 🫘1",
      kind: "junk",
      items: [
        ["an old boot", "🥾"], ["a soggy sock", "🧦"], ["a bald tire", "🛞"], ["someone's dentures", "🦷"], ["a single AirPod", "🎧"],
        ["a shopping cart", "🛒"], ["a Bluetooth speaker, still playing Nickelback", "🔊"], ["a parking ticket with your name on it", "🎫"], ["a Live Laugh Love sign", "🪧"],
        ["a dead vape", "💨"], ["an unopened can of Natty Light", "🍺"], ["a Blockbuster membership card", "📼"], ["a rubber duck", "🦆"],
        ["a clump of seaweed", "🌿"], ["a traffic cone", "🚧"],
      ],
    },
  ];

  // The record wall (every species anyone here has caught, which is also what the field guide has discovered), newest
  // record first like the API. 15 of them, so the wall's Show all button has something to do.
  const DAY = 86400;
  const mockNow = Math.floor(Date.now() / 1000);
  const MOCK_RECORDS = [
    { species: "tuna", emoji: "🐟", weight: 141.6, by: "Sam", caught: 1, at: mockNow - 1 * DAY },
    { species: "pike", emoji: "🐟", weight: 38.2, by: "Kyle", caught: 9, at: mockNow - 3 * DAY },
    { species: "koi", emoji: "🎏", weight: 12.9, by: "Kyle", caught: 3, at: mockNow - 5 * DAY },
    { species: "catfish", emoji: "🐟", weight: 11.0, by: "Galen", caught: 17, at: mockNow - 8 * DAY },
    { species: "mahi-mahi", emoji: "🐠", weight: 27.3, by: "Sam", caught: 4, at: mockNow - 11 * DAY },
    { species: "salmon", emoji: "🐟", weight: 14.1, by: "Sam", caught: 21, at: mockNow - 14 * DAY },
    { species: "carp", emoji: "🐟", weight: 13.2, by: "Galen", caught: 10, at: mockNow - 18 * DAY },
    { species: "muskie", emoji: "🐟", weight: 52.8, by: "Kyle", caught: 2, at: mockNow - 22 * DAY },
    { species: "trout", emoji: "🐟", weight: 4.1, by: "Galen", caught: 12, at: mockNow - 25 * DAY },
    { species: "bass", emoji: "🐟", weight: 3.9, by: "Sam", caught: 14, at: mockNow - 31 * DAY },
    { species: "walleye", emoji: "🐟", weight: 4.6, by: "Kyle", caught: 7, at: mockNow - 36 * DAY },
    { species: "perch", emoji: "🐟", weight: 0.9, by: "Galen", caught: 6, at: mockNow - 40 * DAY },
    { species: "minnow", emoji: "🐟", weight: 0.8, by: "Kyle", caught: 8, at: mockNow - 47 * DAY },
    { species: "goldfish", emoji: "🐠", weight: 0.7, by: "Kyle", caught: 1, at: mockNow - 55 * DAY },
    { species: "sunfish", emoji: "🐠", weight: 0.6, by: "Sam", caught: 5, at: mockNow - 63 * DAY },
  ];

  // A cross-section of src/awards.ts: the one title Galen holds (the server only sends titles you hold), some trophies
  // earned and some not, a chat-first someone else holds, and two secrets.
  const MOCK_TROPHIES = [
    { id: "title:pets_favorite", emoji: "🐾", name: "Pet's Favorite", blurb: "Feed the pets the most this month. Yours only while you lead", title: true, earned: true },
    { id: "wet_line", emoji: "🎣", name: "Wet Line", blurb: "Catch your first fish", earned: true, earnedAt: 1757000000 },
    { id: "bucket_list", emoji: "🪣", name: "Bucket List", blurb: "Catch 25 fish", earned: true, earnedAt: 1760000000 },
    { id: "centurion", emoji: "💯", name: "Centurion", blurb: "Catch 100 fish" },
    { id: "record_breaker", emoji: "🏆", name: "Record Breaker", blurb: "Set the chat record", earned: true, earnedAt: 1758000000 },
    { id: "heavyweight", emoji: "🐋", name: "Heavyweight", blurb: "Land a fish of 100 lb or more" },
    { id: "crumb", emoji: "🤏", name: "Is That a Crumb", blurb: "Catch a fish under half a pound", earned: true, earnedAt: 1759000000 },
    { id: "early_bird", emoji: "🐓", name: "Early Bird", blurb: "Land the chat's first catch of the day 10 times", earned: true, earnedAt: 1762000000 },
    { id: "flushed", emoji: "🐠", name: "Flushed", blurb: "Catch a goldfish", earned: true, earnedAt: 1761000000 },
    { id: "megalodon_hunter", emoji: "🦈", name: "Megalodon Hunter", blurb: "Catch a megalodon" },
    { id: "first_megalodon", emoji: "🥇", name: "First Megalodon", blurb: "Land the chat's first megalodon" },
    { id: "first_two_hundred", emoji: "🥇", name: "First Two Hundred", blurb: "Land the chat's first 200 lb fish", takenBy: "Sam" },
    { id: "open_for_business", emoji: "💵", name: "Open for Business", blurb: "Sell your first fish", earned: true, earnedAt: 1757100000 },
    { id: "bean_counter", emoji: "🫘", name: "Bean Counter", blurb: "Earn 🫘1,000 selling fish", earned: true, earnedAt: 1763000000 },
    { id: "cartographer", emoji: "🗺️", name: "Cartographer", blurb: "Buy a tide chart", earned: true, earnedAt: 1763500000 },
    { id: "adopter", emoji: "🍼", name: "Adopter", blurb: "Adopt a pet", earned: true, earnedAt: 1756000000 },
    { id: "designated_driver", emoji: "❔", name: "???", blurb: "A secret", secret: true },
    { id: "self_incriminating", emoji: "❔", name: "???", blurb: "A secret", secret: true },
    { id: "patron_of_the_arts", emoji: "🎟️", name: "Patron of the Arts", blurb: "Donate to the museum" },
    { id: "curator", emoji: "🖼️", name: "Curator", blurb: "Fill or upgrade 10 museum cases" },
  ];

  const MOCK_LEADERBOARD = [
    { name: "Kyle", flair: "🏆", species: "pike", emoji: "🐟", weight: 38.2 },
    { name: "Sam", flair: null, species: "salmon", emoji: "🐟", weight: 14.1 },
    { name: "Galen", flair: "🎣", species: "catfish", emoji: "🐟", weight: 11.0, me: true },
  ];

  const mockBalance = Number(params.get("balance"));
  const mockFundStart = MOCK_FUND_START[params.get("fund")] || { slots: 1, raised: 40 };

  const mock = {
    firstName: "Galen",
    balance: params.has("balance") && Number.isFinite(mockBalance) && mockBalance >= 0 ? Math.floor(mockBalance) : 140,
    fishing: params.get("fishing") !== "0",
    perLb: 1.84,
    yesterdayPerLb: 1.69,
    demand: params.get("demand") === "0" ? null : { species: "salmon", emoji: "🐟" },
    rod: 1,
    boat: 0,
    worms: 2,
    bottleThrows: 0, // this session's throw attempts; the 3rd is refused as littering
    bottlesAtLimit: params.get("bottlelimit") === "1",
    pets: params.get("fund") !== "off", // the pet feature, which the fund needs
    fundSlots: mockFundStart.slots,
    fundRaised: mockFundStart.raised, // toward the next goal
    chartDaysLeft: params.get("chart") === "off" ? 0 : 5, // 0 = no tide chart
    museum: params.get("museum") !== "off",
    junkPerk: params.get("junkperk") === "1",
    pinned: "record_breaker",
    trophies: MOCK_TROPHIES.map((t) => ({ earned: false, earnedAt: null, detail: null, secret: false, takenBy: null, title: false, ...t })),
    // What's on display: item -> { weight (null for junk), caughtBy, donor }.
    cases: {
      minnow: { weight: 0.8, caughtBy: "Kyle", donor: "Kyle" },
      sunfish: { weight: 0.6, caughtBy: "Sam", donor: "Sam" },
      perch: { weight: 0.9, caughtBy: "Galen", donor: "Galen" },
      trout: { weight: 4.1, caughtBy: "Galen", donor: "Galen" },
      bass: { weight: 3.2, caughtBy: "Kyle", donor: "Kyle" },
      salmon: { weight: 14.1, caughtBy: "Sam", donor: "Sam" },
      pike: { weight: 31.0, caughtBy: "Sam", donor: "Sam" },
      goldfish: { weight: 0.7, caughtBy: "Kyle", donor: "Kyle" },
      "an old boot": { weight: null, caughtBy: "Sam", donor: "Sam" },
      "a rubber duck": { weight: null, caughtBy: "Kyle", donor: "Kyle" },
    },
    junk: [
      { id: 3, item: "a soggy sock", emoji: "🧦" },
      { id: 5, item: "an old boot", emoji: "🥾" },
    ],
    bucket:
      params.get("empty") === "1"
        ? []
        : [
            { id: 12, species: "koi", emoji: "🎏", weight: 8.1, quote: 9, daysHeld: 2.4 },
            { id: 15, species: "salmon", emoji: "🐟", weight: 11.4, quote: 4, daysHeld: 0.3 },
            { id: 9, species: "catfish", emoji: "🐟", weight: 6.2, quote: 2, daysHeld: 4.1 },
            { id: 4, species: "bass", emoji: "🐟", weight: 3.7, quote: 1, daysHeld: 9.6 },
            { id: 17, species: "sunfish", emoji: "🐠", weight: 0.6, quote: 1, daysHeld: 0.1 },
          ],
  };

  const MOCK_ERRORS = {
    BAD_SESSION: [401, "Open this from the 🏪 store card in your Telegram group."],
    SESSION_EXPIRED: [401, "This store session expired."],
    BAD_LINK: [403, "That store link isn't valid. Send /store in the chat for a fresh one."],
    LINK_EXPIRED: [401, "This store link expired."],
    NOT_A_MEMBER: [403, "You need to be in this group to use its store."],
    STORE_OFF: [403, "The store is turned off in this chat."],
  };

  // The state's petFund block, and what POST /app/api/fund returns as fund.
  function mockPetFund() {
    if (!mock.pets) return null;
    const goal = MOCK_FUND_GOALS[mock.fundSlots - 1];
    return {
      raised: mock.fundRaised,
      goal: goal === undefined ? null : goal,
      slots: mock.fundSlots,
      maxSlots: 1 + MOCK_FUND_GOALS.length,
      livingPets: 1,
      options: mockFundOptions(),
    };
  }

  // The state's tideChart block: null with fishing off, just the price and length without a chart.
  function mockTideChart() {
    if (!mock.fishing) return null;
    if (!mock.chartDaysLeft) return { ...mockPriceFields(MOCK_CHART.price), days: MOCK_CHART.days, active: false };
    return {
      ...mockPriceFields(MOCK_CHART.price),
      days: MOCK_CHART.days,
      active: true,
      until: mockChartUntil(),
      daysLeft: mock.chartDaysLeft,
      forecast: MOCK_FORECAST,
      spot: { rest: "overfished", meter: 1, restedOn: "Sun" },
      lake: "busy",
    };
  }

  // The next 7:03 AM in the viewer's own time, standing in for the chat's next sunrise.
  function mockSunrise() {
    const next = new Date();
    next.setHours(7, 3, 0, 0);
    if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
    return Math.floor(next.getTime() / 1000);
  }

  function mockChartUntil() {
    return Math.floor(Date.now() / 1000) + mock.chartDaysLeft * 86400;
  }

  function mockState() {
    const gear = ["rod", "boat"].map((line) => {
      const spec = MOCK_GEAR[line];
      const tier = mock[line];
      const next = spec.tiers[tier + 1];
      return {
        line,
        emoji: spec.emoji,
        current: spec.tiers[tier].name,
        next: next ? { name: next.name, ...mockPriceFields(next.price), pitch: spec.pitch } : null,
      };
    });
    return JSON.parse(
      JSON.stringify({
        firstName: mock.firstName,
        balance: mock.balance,
        fishing: mock.fishing,
        price: { perLb: mock.perLb, yesterdayPerLb: mock.yesterdayPerLb },
        demand: mock.demand,
        sale: MOCK_SALE,
        bucket: mock.fishing ? mock.bucket.map((fish) => ({ ...fish, wanted: mock.museum && mockWantedFish(fish.species) === fish.id })) : [],
        worms: { count: mock.worms, max: 5, ...mockPriceFields(MOCK_WORM_PRICE) },
        gear,
        bottles: { ...mockPriceFields(MOCK_BOTTLE_PRICE), maxChars: 200, maxLines: 3, atLimit: mock.bottlesAtLimit, distances: MOCK_BOTTLE_DISTANCES },
        petFund: mockPetFund(),
        tideChart: mockTideChart(),
        museum: mockMuseum(),
        day: mock.fishing ? { nextAt: mockSunrise(), castToday: true } : null,
      })
    );
  }

  // The heaviest held fish of a species, if the museum would take it (an empty case, or a lighter one on display).
  function mockWantedFish(species) {
    let best = null;
    for (const fish of mock.bucket) {
      if (fish.species === species && (!best || fish.weight > best.weight)) best = fish;
    }
    if (!best) return null;
    const shown = mock.cases[species];
    return !shown || best.weight > shown.weight ? best.id : null;
  }

  function mockWantedJunk(item) {
    if (mock.cases[item]) return null;
    const piece = mock.junk.find((j) => j.item === item);
    return piece ? piece.id : null;
  }

  // The state's museum block, worked out from the mock's cases, bucket, and junk, so donating changes it.
  function mockMuseum() {
    if (!mock.museum) return null;
    const collections = MOCK_COLLECTIONS.map((collection) => {
      const cases = collection.items.map(([item, emoji]) => {
        const shown = mock.cases[item];
        const fish = collection.kind === "fish";
        return {
          item,
          kind: collection.kind,
          emoji,
          label: fish ? item : capitalize(item),
          filled: !!shown,
          weight: shown ? shown.weight : null,
          caughtBy: shown ? shown.caughtBy : null,
          donor: shown ? shown.donor : null,
          wanted: fish ? mockWantedFish(item) : mockWantedJunk(item),
        };
      });
      const filled = cases.filter((c) => c.filled).length;
      return { id: collection.id, emoji: collection.emoji, name: collection.name, reward: collection.reward, completed: filled === cases.length, filled, total: cases.length, cases };
    });
    const records = new Map(MOCK_RECORDS.map((r) => [r.species, r]));
    const guide = MOCK_COLLECTIONS.filter((c) => c.kind === "fish")
      .flatMap((c) => c.items)
      .map(([name, emoji, range]) =>
        records.has(name) ? { discovered: true, name, emoji, caught: records.get(name).caught, range } : { discovered: false, name: null, emoji: null, caught: 0, range }
      );
    return {
      canDonate: mock.fishing,
      trophies: mock.trophies,
      pinned: mock.pinned,
      collections,
      records: MOCK_RECORDS.map(({ species, emoji, weight, by, at }) => ({ species, emoji, weight, by, at })),
      guide,
      leaderboard: mock.fishing ? { windowDays: null, entries: MOCK_LEADERBOARD.map((e) => ({ me: false, ...e })) } : null,
      junk: mock.junk.map((piece) => ({
        id: piece.id,
        emoji: piece.emoji,
        label: capitalize(piece.item),
        wanted: mockWantedJunk(piece.item) === piece.id,
        sellPrice: mock.junkPerk ? 1 : null,
      })),
    };
  }

  // Earns a mock trophy, returning it for the response's trophies list (or nothing if it was already earned).
  function mockEarn(id) {
    const trophy = mock.trophies.find((t) => t.id === id);
    if (!trophy || trophy.earned) return [];
    trophy.earned = true;
    trophy.earnedAt = Math.floor(Date.now() / 1000);
    return [{ emoji: trophy.emoji, name: trophy.name }];
  }

  async function mockApi(method, path, body) {
    // A little latency, so the progress state shows; reads are quicker than writes.
    await new Promise((resolve) => window.setTimeout(resolve, method === "GET" ? 200 : 450));
    const fail = (status, code, message) => {
      throw new ApiError(status, code, message);
    };
    const forced = params.get("error");
    if (forced) {
      const [status, message] = MOCK_ERRORS[forced] || [500, "Something went wrong. Try again."];
      fail(status, forced, message);
    }
    if (method === "GET" && path === "/app/api/state") return mockState();
    if (method === "POST" && path === "/app/api/flair") {
      if (!mock.museum) fail(409, "MUSEUM_OFF", "The museum is closed in this chat.");
      const id = body.awardId;
      if (id !== null && !mock.trophies.some((t) => t.id === id && t.earned)) fail(409, "NOT_EARNED", "You haven't earned that one.");
      mock.pinned = id;
      return { pinned: id };
    }
    if (!mock.fishing) fail(409, "FISHING_OFF", "Fishing is off in this chat.");

    // The same steps as the real API: take it, offer it to the museum, and give it back if the museum says no.
    if (method === "POST" && path === "/app/api/donate") {
      if (!mock.museum) fail(409, "MUSEUM_OFF", "The museum is closed in this chat.");
      let item;
      let weight = null;
      let label;
      if (typeof body.fishId === "number") {
        const fish = mock.bucket.find((f) => f.id === body.fishId);
        if (!fish) fail(409, "GONE", "That fish is already gone.");
        const shown = mock.cases[fish.species];
        if (shown && fish.weight <= shown.weight) fail(409, "NOT_BIGGER", "The museum already has a bigger one (" + pounds(shown.weight) + ").");
        mock.bucket.splice(mock.bucket.indexOf(fish), 1);
        item = fish.species;
        weight = fish.weight;
        label = fish.emoji + " " + pounds(fish.weight) + " " + fish.species;
      } else {
        const piece = mock.junk.find((j) => j.id === body.junkId);
        if (!piece) fail(409, "GONE", "That's already gone.");
        if (mock.cases[piece.item]) fail(409, "HAVE_ONE", "The museum already has one of those.");
        mock.junk.splice(mock.junk.indexOf(piece), 1);
        item = piece.item;
        label = piece.emoji + " " + piece.item;
      }
      const replaced = !!mock.cases[item];
      mock.cases[item] = { weight, caughtBy: mock.firstName, donor: mock.firstName };
      const collection = MOCK_COLLECTIONS.find((c) => c.items.some(([i]) => i === item));
      const completed = collection && collection.items.every(([i]) => mock.cases[i]) ? collection.name : null;
      return { label, replaced, completed, trophies: mockEarn("patron_of_the_arts") };
    }

    if (method === "POST" && path === "/app/api/junk") {
      const piece = mock.junk.find((j) => j.id === body.junkId);
      if (!piece) fail(409, "GONE", "That's already gone.");
      if (!mock.junkPerk) fail(409, "NOT_BUYING", "The store doesn't buy junk. Yet.");
      mock.junk.splice(mock.junk.indexOf(piece), 1);
      mock.balance += 1;
      return { amount: 1, balance: mock.balance, label: piece.emoji + " " + piece.item };
    }

    if (method === "POST" && path === "/app/api/sell") {
      const index = mock.bucket.findIndex((fish) => fish.id === body.fishId);
      if (index < 0) fail(409, "GONE", "That fish isn't in your bucket anymore.");
      const [fish] = mock.bucket.splice(index, 1);
      mock.balance += fish.quote;
      return { amount: fish.quote, balance: mock.balance, fish: { species: fish.species, emoji: fish.emoji, weight: fish.weight } };
    }

    if (method === "POST" && path === "/app/api/buy") {
      if (body.item === "worms") {
        const price = mockPrice(MOCK_WORM_PRICE);
        if (mock.worms >= 5) fail(409, "FULL", "🪱 Your worm can is full (5). Go use some.");
        if (mock.balance < price) fail(409, "CANT_AFFORD", "A worm costs " + beans(price) + ". You have " + beans(mock.balance) + ".");
        mock.balance -= price;
        mock.worms += 1;
        return { name: "Worm", price, balance: mock.balance, worms: mock.worms };
      }
      const spec = MOCK_GEAR[body.item];
      if (!spec) fail(400, "BAD_REQUEST", "There's nothing like that for sale.");
      const next = spec.tiers[mock[body.item] + 1];
      if (!next) fail(409, "MAXED", "You've already got the best there is.");
      const price = mockPrice(next.price);
      if (mock.balance < price) {
        fail(409, "CANT_AFFORD", "The " + next.name + " costs " + beans(price) + ". You have " + beans(mock.balance) + ".");
      }
      mock.balance -= price;
      mock[body.item] += 1;
      return { name: next.name, price, balance: mock.balance, worms: mock.worms };
    }
    if (method === "POST" && path === "/app/api/bottle") {
      if (!MOCK_BOTTLE_DISTANCES.some((d) => d.id === body.distance)) fail(400, "BAD_REQUEST", "Pick how far to throw it.");
      const text = cleanNote(typeof body.text === "string" ? body.text : "");
      if (!text) fail(400, "BAD_REQUEST", "Write something first.");
      if (text.length > 200) fail(400, "BAD_REQUEST", "That's too long for a bottle (200 characters max).");
      if (noteLines(text) > 3) fail(400, "BAD_REQUEST", "Keep it to 3 lines.");
      const price = mockPrice(MOCK_BOTTLE_PRICE);
      if (mock.balance < price) {
        fail(409, "CANT_AFFORD", "A bottle costs " + beans(price) + ". You have " + beans(mock.balance) + ". Sell some fish.");
      }
      mock.bottleThrows += 1;
      // The real API charges first and refunds on LIMIT, so the balance ends up the same as never charging.
      if (mock.bottlesAtLimit || mock.bottleThrows >= 3) {
        mock.bottlesAtLimit = true;
        fail(409, "LIMIT", MOCK_LITTER_LINES[Math.floor(Math.random() * MOCK_LITTER_LINES.length)]);
      }
      mock.balance -= price;
      return { balance: mock.balance };
    }
    // The same steps as the real API: check the amount, the pet switch, and the balance, then donate. Anything past a
    // goal carries into the next one, and every goal crossed unlocks a slot.
    if (method === "POST" && path === "/app/api/fund") {
      const amount = body.amount;
      if (!mockFundOptions().includes(amount)) fail(400, "BAD_REQUEST", "Pick an amount.");
      if (!mock.pets) fail(409, "PET_OFF", "Pets are off in this chat.");
      if (mock.balance < amount) {
        fail(409, "CANT_AFFORD", "That's " + beans(amount) + ". You have " + beans(mock.balance) + ". Sell some fish.");
      }
      const goals = MOCK_FUND_GOALS.slice(mock.fundSlots - 1);
      if (!goals.length) fail(409, "MAXED", "Every pet slot is already unlocked.");
      const left = goals.reduce((sum, goal) => sum + goal, 0) - mock.fundRaised;
      if (amount > left) fail(409, "TOO_MUCH", "The fund only needs " + beans(left) + " more.");
      mock.balance -= amount;
      mock.fundRaised += amount;
      let unlocked = 0;
      for (let goal = MOCK_FUND_GOALS[mock.fundSlots - 1]; goal !== undefined && mock.fundRaised >= goal; ) {
        mock.fundRaised -= goal;
        mock.fundSlots += 1;
        unlocked += 1;
        goal = MOCK_FUND_GOALS[mock.fundSlots - 1];
      }
      return { balance: mock.balance, fund: mockPetFund(), unlocked };
    }
    // Buying while one is active adds 7 days to it.
    if (method === "POST" && path === "/app/api/chart") {
      const price = mockPrice(MOCK_CHART.price);
      if (mock.balance < price) {
        const message = "A tide chart costs " + beans(price) + ". You have " + beans(mock.balance) + ". Sell some fish.";
        fail(409, "CANT_AFFORD", message);
      }
      mock.balance -= price;
      mock.chartDaysLeft += MOCK_CHART.days;
      return { balance: mock.balance, until: mockChartUntil(), daysLeft: mock.chartDaysLeft };
    }
    return fail(404, "NOT_FOUND", "Not found.");
  }

  // The build stamp on this page's script link (app.js?v=…, see scripts/stamp-assets.mjs), shown small at the bottom so a
  // stale cached page is easy to spot.
  function showBuild() {
    const script = document.querySelector('script[src^="app.js"]');
    const match = script && /[?&]v=([0-9a-f]+)/.exec(script.getAttribute("src"));
    $("build").textContent = MOCK ? "build mock" : "build " + (match ? match[1].slice(0, 7) : "dev");
    $("build").hidden = false;
  }

  // ---- Start ----

  function start() {
    $("retry").addEventListener("click", () => {
      showMessage("Opening the store…", false);
      refresh();
    });
    $("notice").addEventListener("click", hideNotice);
    $("records-more").addEventListener("click", toggleRecords);
    $("trophies-more").addEventListener("click", toggleTrophies);
    window.setInterval(tickDawn, 30_000);
    showBuild();
    place = initialPlace();
    $("bottle-text").addEventListener("input", onNoteInput);
    $("bottle-text").addEventListener("focus", onNoteFocus);
    if (MOCK) {
      document.body.classList.add("mock");
      $("mock-tag").hidden = false;
    }
    if (tg) {
      try {
        tg.ready();
        tg.expand();
      } catch {
        // Not inside Telegram; the checks below handle it.
      }
    }
    if (!MOCK && !initData) {
      showMessage("Open this from the 🏪 store card in your Telegram group.", false);
      return;
    }
    showMessage("Opening the store…", false);
    refresh();
  }

  start();
})();
