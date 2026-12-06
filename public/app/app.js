// The General Store Mini App page (see docs/store-mini-app-plan.md, package D). Plain browser JS, no build step.
//
// Telegram opens this over the group chat from the /store card's "🛒 Open store" link. Everything comes from the
// same-origin HTTP API (src/webapp/api.ts), authenticated with the Mini App's signed initData:
//   GET  /app/api/state            the player's balance, bucket (with quotes), gear, and goods
//   GET  /app/api/museum          the Museum place's data, fetched the first time it opens (the state only says it's there)
//   POST /app/api/sell { fishId }  sell one fish
//   POST /app/api/buy  { item }    buy the next rod, boat, or license tier, or a goods item (worms, chart, medicine, ...)
//   POST /app/api/bottle { text, distance }  pay for a message in a bottle and throw it out to sea
//   POST /app/api/fund { amount }  chip in to the pet fund (see docs/pet-fund-plan.md, package P)
//   POST /app/api/donate { fishId } or { junkId } or { produceId }  give it to the museum (see docs/museum-plan.md)
//   GET  /app/api/garden          the Garden place's data (Our Garden, personal plot or null, seeds shop, pantry), fetched the first time it opens
//   POST /app/api/garden/buy { plant, count } or { plot: true }  buy seeds, or the next plot size
//   POST /app/api/garden/plant { idx, plant }  /water { idxs }  /harvest { idx }  /clear { idx }  /sell { produceId }  /share {}
//        each answers { text, garden, trophies }, and the page redraws from that garden (see docs/garden-execution.md)
//   POST /app/api/garden/community/plant { row, col, plant }  /water { tiles? }  /harvest { row, col }  /pull { row, col }
//        /compost { row, col, produceId }  Our Garden's shared work, answering the same way (docs/community-garden-execution.md)
//   POST /app/api/feed { produceId, petId }  feed a pantry item to a pet, like a fish
//   POST /app/api/flair { awardId }  pin a trophy next to your name ({ awardId: null } unpins)
//   POST /app/api/junk { junkId }  sell a piece of junk (once the museum's Junk Drawer is done)
//   POST /app/api/fence { fishId }  fence one Stash fish at the 🕶️ Black Market: one visit, one warden roll
//   POST /app/api/feed { fishId, petId }  feed a bucket fish or a Stash fish to a pet
//   POST /app/api/lace { fishId }  ☠️ lace a Stash fish with a dose of rat poison
//   POST /app/api/buy  { item: "worms" | "chart" | "medicine" | "mustache" | "rat_poison" }  a goods row (state.items)
//   POST /app/api/medicine { petId }  💊 cure a sick pet (the state's pets[].sick, and items for the price)
//   POST /app/api/tip  { userId }  call the warden with a tip on someone from the leaderboard (one a fishing day)
// The page is a set of places (see PLACES): the 🏪 General Store, the 🏛️ Museum, the 🕶️ Black Market (only for a viewer
// who has unlocked it: no pill, nothing, for anyone else), and the 🌱 Garden (a pill when the chat has the garden).
// The top bar (who you are) and a row of place pills are the same everywhere; each place has its own header and body
// (your beans are in the store's). Only the places a chat has are shown, and with just one there are no pills. The Museum has
// trophies (tap one to pin it), collections (tap a case to donate to it), the junk drawer, the leaderboard, the record
// wall, and the field guide. Any purchase or donation can come back with trophies, which the notice mentions.
// Tapping a row selects it, and Telegram's bottom button (MainButton) does the action. Typing a bottle note (or picking
// how far to throw it) makes the bottle the selection instead, and picking a pet fund amount makes that the selection.
// After every sale or purchase the page re-fetches state, so it always shows what the server has.
//
// /app/?mock=1 runs on built-in fixture data with faked sell and buy responses, for reviewing the page in a normal
// browser, and draws a stand-in for the bottom button (MainButton only renders inside Telegram). Extra mock switches:
// &cooler=0..3 (the cooler tier; the bucket's marks follow it), &fishing=0 (fishing off), &empty=1 (empty bucket), &error=LINK_EXPIRED (or any error code: the state request fails),
// &balance=3 (start with that many beans), &bottlelimit=1 (start with too many bottles out there). The 3rd bottle thrown
// in a mock session is refused with a littering quip, the way the real API answers a player's 4th bottle in the water.
// The pet fund starts at 🫘40 of 🫘100 and chipping in moves it for real (crossing a goal unlocks a slot); &fund=full
// starts with every slot unlocked, &fund=almost with 🫘10 left in the whole fund (so bigger amounts are refused), and
// &fund=off hides it, as with the pet feature off. The tide chart starts active with 5 days left; &chart=N starts with N days left (&chart=off or 0: none)
// and buying (or extending) it works. &worms=N starts with N worms (max 5), &med=N with N medicine doses (max 3). &sale=1 makes it a sale day: 25% off everything you can buy (rods, boats,
// worms, the tide chart, bottles), with the faked purchases charging the sale price. The museum starts with a few cases
// filled and a few trophies earned; &museum=off hides it (the museum feature off), &place=museum opens on it, and
// &junkperk=1 starts with the Junk Drawer done, so junk sells. The 📜 license starts as the Basic license with its one cast
// used; &license=0..3 picks the tier and &used=N how many of today's legal casts are used (there's no mock cast).
// The warden (docs/poaching-execution.md, slice 3): &hot=1 puts the hot line in place of the sunrise line, &nudge=1 adds the cast-again nudge under the license row,
// &suspended=1 suspends the license (1 cast a day, until Fri, with a status line), &feedban=1 shows the feed-ban status line, &impound=71 puts the gear in the impound lot
// (a release fee of that many beans: the status line, the 🚚 Impound lot row, every gear row as "Impounded"; paying it works, and a gear buy is refused IMPOUNDED), and &notice=trail_lost|intro|tip_paid|false_report|false_report_broke|recovered (or
// several, comma-separated) gives one-time notices, which the first state load hands over and later loads don't.
// The Black Market (slice 4): &bm=1 (or &market=1) unlocks it, with three Stash fish, two pets to feed, and the "eager"
// line; &eager=0 drops that line, &stash=0 empties the Stash, &sick=1 makes Bluey sick (medicine works once), &mustache=3 starts with that many mustache messages left,
// &poison=2 starts with that many rat poison doses (a ☠️ Lace it chip on a Stash fish; buying more is refused until Dec 8), &laced=1 starts with the first Stash fish laced, and &place=black_market opens on it. Fencing works like the real thing: one visit prices each fish at the demand after
// the ones before it, the demand drops for the next visit (which brings the "paying less" line), and every third visit ends with the warden waiting at the fence. A pet that ate once this session is too full
// to eat again (COOLDOWN), and with &fund=off there are no pets. &stolen=1 adds a fish stolen off the dock: with &hot=1 the fence
// holds it ("Too hot to move", no Fence chip, and a visit with it in is refused HELD), without it, it's fenced like the rest.
// The 📞 tip line (slice 5) is open by default, with four people from the leaderboard to pick (&tip=1 says so outright);
// &tip=used starts having already called today, &tip=nofish as someone not on the leaderboard yet, &tip=alone with nobody
// else on it, and &tip=off hides it, as with poaching off. A mock tip always gets the same answer, then the line is used.
// Notices for what comes of a tip later are &notice=tip_paid, &notice=false_report and &notice=false_report_broke.
// The museum's lawless side (slice 6): &bm=1 also adds the 🦹 Lawless trophies (only a viewer with the Black Market gets
// them), a 🚨 Crime blotter and a 🗄️ Evidence room. &lawless=1 adds the trophies without the market, &lawless=locked with
// none earned yet, and &lawless=0 leaves them out; &blotter=1|0 and &evidence=1|0 do the same for the Crime blotter and the
// Evidence room (both public, so a viewer without the market sees them too; 0 is their empty state, which hides them).
// &mostwanted=1 holds the 🦹 Most Wanted title, which pins like any title. Lawless trophies pin too (a brag).
// The Museum has three tabs (Trophies, Leaderboard, Collections); &mtab=leaderboard|collections opens on one.
// The Garden (docs/community-garden-execution.md, package 5): &place=garden opens on it (so does &origin=garden, as a link from the
// 🌻 garden card does), and &gtab=community|seeds|pantry|plot on a tab. &garden=off hides it, as with the garden switch off.
// Our Garden (the chat's shared plot) has tiles from several planters in every state and soil band, plants that belong to the
// garden (🌍), a first-dibs window (Ann's lettuce, your own tomato), a regrowing apple ready to chop and drop, and a rotten
// lettuce in the pantry to compost. &land=4|6|8 sets its size (default 6; 8 also opens personal plots, and your third plant puts you at the cap of 3), &plots=1 opens
// 🏡 My plot at any size, and &can=0..3 sets how many waterings are in the shared can (default 2; each used one comes back
// after 30 minutes, so &can=0 shows "the can is resting"). Planting, watering, harvesting, pulling and composting follow the
// real rules (first dibs, the 3-plant cap, chop and drop only on an established plant, a wilted plant anyone can pull) and
// answer with the contract's error codes; a mock plant never ages. The page never gets a soil number, only a band.
// &season=winter|spring|summer|fall picks the season (default winter, which is also what's in season: out-of-season seeds
// can't be bought or planted), &seeds=0 starts with no seeds, &pantry=0 with an empty pantry. My plot (&plots=1 or &land=8)
// is the personal editor: &plot=0..3 the plot tier (3x3 to 6x6) and &garden=empty with a bare plot. Its starting plot has a
// tile in each state (growing, ripe, thirsty, wilted, dead, dormant); watering, planting, harvesting, clearing, buying,
// selling, feeding, donating and sharing all work on it for real. Without it the personal endpoints answer PLOTS_CLOSED.
// &shared=1 starts with today's share used. Buying seeds or plots follows &sale=1 too. The Harvest Basket collection in the
// museum fills by donating produce.
// &origin=pet pretends the page was opened from a pet card's 🛒 Pick a fish button: it opens on the General Store, scrolled
// to your fish. (From the /store card, the default, it opens at the top.)
//
// On a sale day the state has sale: { discount } and every purchasable price is already today's price, with the normal
// one alongside as fullPrice. The page only shows the markdown; the server charges it.
//
// All text from the API goes into the page with textContent, never innerHTML.
"use strict";

(function () {
  const BEAN = "🫘";
  // A fish's mark in the bucket and the Stash, from the server's band. No numbers: the page never says how fast they go off.
  const FRESH_MARKS = { fresh: "🟢 fresh", ripe: "🟡 ripe", rotten: "🤢 rotten" };
  const freshMark = (fish) => FRESH_MARKS[fish.fresh] || "";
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
  // The Museum place's own data (GET /app/api/museum), fetched the first time it opens and kept for the session. While it's
  // loaded, state.museum is this plus the state's canDonate (see mergeMuseum); before that it's just { canDonate }.
  let museumData = null;
  let museumLoad = "idle"; // "idle" | "loading" | "error"
  let museumError = ""; // the message of the last failed fetch
  let museumStale = false; // a state refresh happened without the museum place open, so what it shows may be out of date
  // { kind: "fish", id, how } (how: "sell", or a pet id to feed it to) | { kind: "gear", line } | { kind: "bottle" } | { kind: "fund", amount }
  // | { kind: "trophy", id } | { kind: "case", item } | { kind: "junk", id }
  // | { kind: "stash", id, how } (how: "fence", or a pet id to feed it to)
  // | { kind: "item", id, how } (a goods row; for medicine, how is the sick pet's id to give it to, or "buy" to buy one)
  // | { kind: "tip", id } (a tip line candidate's user id)
  let selected = null;
  let place = "store"; // a PLACES id; start() sets it from the link
  let openedOnGarden = false; // a link from the garden card opens on the Garden once, then the player moves freely
  let bottleDistance = null; // the picked distance id for the bottle note; kept while something else is selected
  let busy = false;
  let noticeTimer = 0;
  // The warden's one-time notices ("🌅 The warden lost your trail."). The server marks them seen when it sends them, so
  // they're kept here for as long as the page is open, and each state adds any new ones.
  let wardenNotices = [];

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

  // Sets a node's text (as text nodes, never HTML), keeping each "🫘12" on one line: a line can break between an emoji
  // and a digit, which strands the bean at the end of a line.
  function setTextKeepingBeans(node, text) {
    node.replaceChildren(
      ...text.split(/(🫘[\d,]+)/).filter(Boolean).map((part) => (part.startsWith(BEAN) ? el("span", "nowrap", part) : document.createTextNode(part)))
    );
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
    if (selected.kind === "stash") return blackMarketAction();
    if (selected.kind === "item") return itemAction();
    if (GARDEN_SELECTIONS.has(selected.kind)) return gardenAction();
    if (!state.fishing) return null;
    if (selected.kind === "fish") {
      const fish = state.bucket.find((f) => f.id === selected.id);
      if (!fish) return null;
      const what = fish.emoji + " " + pounds(fish.weight) + " " + fish.species;
      const pet = state.pets.find((p) => p.id === selected.how);
      if (pet) return feedAction(fish, pet);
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
    if (selected.kind === "impound") {
      const lot = state.impound;
      if (!lot) return null;
      if (state.balance < lot.fee) return { label: "Not enough beans", active: false };
      return {
        label: "Get your gear back for " + beans(lot.fee),
        active: true,
        path: "/app/api/impound",
        body: {},
        clear: true,
        done(result) {
          return typeof result.text === "string" && result.text ? result.text : "🔓 Your gear is back.";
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
    if (selected.kind === "tip") {
      const tips = state.tipLine;
      const person = tips && tips.open ? tips.candidates.find((c) => c.id === selected.id) : null;
      if (!person) return null;
      return {
        label: "Call in a tip on " + person.name,
        active: true,
        path: "/app/api/tip",
        body: { userId: person.id },
        clear: true,
        // Closed until the re-fetch says otherwise, so a failed re-fetch can't leave the chips up for a second call.
        after() {
          if (state.tipLine) state.tipLine = { ...state.tipLine, open: false, reason: "TIPPED_TODAY" };
        },
        // The server's answer, word for word: it's the same whoever you picked, and the page never adds to it.
        done(result) {
          return typeof result.message === "string" && result.message ? result.message : "The warden will look into it.";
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
    // A step before the real request (the garden's "really clear a living plant?").
    if (action.confirm) {
      action.confirm();
      return;
    }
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
      if (action.after) action.after(result);
      await refresh();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      haptic("error");
      if (FATAL.has(err.code)) {
        showFatal(err);
        return;
      }
      showNotice(err.message, true);
      if (place === "garden") gardenStale = true; // OCCUPIED, NOT_RIPE and friends: the plot changed under us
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
    if (!museumLoaded()) return null;
    const museum = state.museum;
    if (selected.kind === "trophy") {
      const trophy = museum.trophies.find((t) => t.id === selected.id);
      if (!trophy) return null;
      if (!trophy.earned) {
        // A title (👑 and friends) moves to whoever holds it now; a chat-first stays with whoever got there first.
        if (trophy.title) return { label: trophy.takenBy ? trophy.takenBy + " holds it" : "Nobody holds it yet", active: false };
        return { label: trophy.takenBy ? trophy.takenBy + " got there first" : "Not earned yet", active: false };
      }
      // A lawless trophy is private unless you pin it: the pinned emoji next to your name is the one way anyone else sees it.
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
        if (shown.kind === "produce") return { label: shown.filled ? "The museum has one" : "Harvest one to donate", active: false };
        return { label: shown.filled ? "Bring a bigger one" : "Catch one to donate", active: false };
      }
      if (shown.kind === "fish") {
        // The museum's pick may be a Stash fish (the curator doesn't ask questions), donated like any other.
        const fish = state.bucket.find((f) => f.id === shown.wanted) || (state.blackMarket ? state.blackMarket.stash.find((f) => f.id === shown.wanted) : null);
        const what = fish ? fish.emoji + " " + pounds(fish.weight) + " " + fish.species : shown.emoji + " " + shown.label;
        return donateAction(what, { fishId: shown.wanted });
      }
      if (shown.kind === "produce") return { ...donateAction(shown.emoji + " " + shown.label, { produceId: shown.wanted }), after: () => (gardenStale = true) };
      return donateAction(shown.emoji + " " + shown.label, { junkId: shown.wanted }, museum.junkReward);
    }
    const junk = museum.junk.find((j) => j.id === selected.id);
    if (!junk) return null;
    const what = junk.emoji + " " + junk.label;
    if (junk.wanted && museum.canDonate) return donateAction(what, { junkId: junk.id }, museum.junkReward);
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

  // reward: the beans the donation pays (a new piece of junk), shown on the button; null for a fish.
  function donateAction(what, body, reward) {
    return {
      label: "Donate " + what + (reward ? " for " + beans(reward) : ""),
      active: true,
      path: "/app/api/donate",
      body,
      clear: true,
      done(result) {
        const label = typeof result.label === "string" ? result.label : what;
        let text = "🏛️ Donated " + label + (result.replaced ? ". It replaced a smaller one." : ".");
        if (typeof result.beans === "number") text += " The curator tips you " + beans(result.beans) + ".";
        if (typeof result.completed === "string") text += " That finished " + result.completed + "!";
        return text;
      },
    };
  }

  // Feeding a fish (a bucket fish or a Stash fish) to a pet: the one action for both places' feed chips.
  function feedAction(fish, pet) {
    return {
      label: "Feed " + fish.emoji + " " + pounds(fish.weight) + " " + fish.species + " to " + pet.name,
      active: true,
      path: "/app/api/feed",
      body: { fishId: fish.id, petId: pet.id },
      clear: true,
      done(result) {
        return typeof result.text === "string" && result.text ? result.text : "🍽️ " + pet.name + " ate it.";
      },
    };
  }

  // The goods rows' half of currentAction (state.items): every item is bought (POST /app/api/buy { item }), and medicine
  // can also be given to the picked sick pet (POST /app/api/medicine, which spends a held dose first, else buys one).
  function itemAction() {
    const item = state.items.find((i) => i.id === selected.id);
    if (!item || (item.place === "black_market" && !state.blackMarket)) return null;
    const name = item.name.toLowerCase();
    const pet = item.id === "medicine" ? state.pets.find((p) => p.id === selected.how && p.sick) : null;
    if (pet) {
      const held = item.held !== null;
      if (!held && state.balance < item.price) return { label: "Not enough beans", active: false };
      return {
        label: "Give " + name + " to " + pet.name + (held ? "" : " for " + beans(item.price)),
        active: true,
        path: "/app/api/medicine",
        body: { petId: pet.id },
        clear: true,
        done(result) {
          return typeof result.text === "string" && result.text ? result.text : item.emoji + " " + pet.name + " is feeling better.";
        },
      };
    }
    if (item.nextAt) return { label: "Next " + name + " on " + item.nextAt, active: false };
    if (item.full) return { label: "You can't hold any more " + name, active: false };
    if (state.balance < item.price) return { label: "Not enough beans", active: false };
    return {
      label: "Buy " + name + " for " + beans(item.price),
      active: true,
      path: "/app/api/buy",
      body: { item: item.id },
      clear: item.id !== "worms" && item.id !== "medicine", // keep worms and medicine selected, so buying a few is a few taps
      done(result) {
        const price = typeof result.price === "number" ? result.price : item.price;
        const left = typeof result.mustache === "number" ? result.mustache : null;
        return item.emoji + " Bought " + name + " for " + beans(price) + "." + (left !== null && item.id === "mustache" ? " " + unnoticed(left) + "." : "");
      },
    };
  }

  // The Black Market's half of currentAction: fencing a Stash fish (or all of them, in one visit) or feeding one to a pet.
  function blackMarketAction() {
    const market = state.blackMarket;
    if (!market) return null;
    const fish = market.stash.find((f) => f.id === selected.id);
    if (!fish) return null;
    const what = fish.emoji + " " + pounds(fish.weight) + " " + fish.species;
    if (selected.how === "lace") {
      if (fish.laced || !poisonDoses()) return { label: "Nothing to lace it with", active: false };
      return {
        label: "Lace " + what,
        active: true,
        path: "/app/api/lace",
        body: { fishId: fish.id },
        clear: true,
        done(result) {
          return typeof result.text === "string" && result.text ? result.text : "☠️ Laced " + what + ".";
        },
      };
    }
    if (selected.how === "fence") {
      // A laced fish can't be fenced; neither can stolen goods while the warden is looking for you (the server says so too).
      if (fish.laced) return { label: "Laced: not for sale", active: false };
      if (fish.held) return { label: HELD_NOTE, active: false };
      return {
        label: "Fence " + what + " for " + beans(fish.quote),
        active: true,
        path: "/app/api/fence",
        body: { fishId: fish.id },
        clear: true,
        done: fenced,
      };
    }
    const pet = state.pets.find((p) => p.id === selected.how);
    return pet ? feedAction(fish, pet) : null;
  }

  // Rat poison doses held (0 with none, or with the item not in state.items).
  function poisonDoses() {
    const item = state.items.find((i) => i.id === "rat_poison");
    return item && item.held ? item.held : 0;
  }

  // The Stash's private note on a fish the fence won't move right now (the server's FENCE_LINES.heldFish).
  const HELD_NOTE = "Too hot to move";

  // Whether the museum is open for donations, so a Stash fish it would take can be marked "Wanted".
  function canDonateFish() {
    return !!(state && state.museum && state.museum.canDonate);
  }

  // "Your next 5 messages go unnoticed", or "Your next message goes unnoticed".
  function unnoticed(messages) {
    return messages === 1 ? "Your next message goes unnoticed" : "Your next " + messages.toLocaleString("en-US") + " messages go unnoticed";
  }

  // "Fenced 🐟 141.6 lb tuna for 🫘410. You have 🫘550.", after the warden's note when the visit ended in an arrest.
  function fenced(result) {
    const sold = result.fish && typeof result.fish.species === "string" ? result.fish : null;
    const what = sold ? sold.emoji + " " + pounds(sold.weight) + " " + sold.species : "a fish";
    const note = typeof result.note === "string" && result.note ? result.note + " " : "";
    return note + "Fenced " + what + " for " + beans(result.amount) + ". You have " + beans(result.balance) + ".";
  }

  // " 🏅 Trophy: 🦴 Living Fossil" after a notice, when the response earned any.
  function trophyNote(result) {
    const trophies = Array.isArray(result.trophies) ? result.trophies.filter((t) => t && typeof t.name === "string") : [];
    if (!trophies.length) return "";
    return " 🏅 " + (trophies.length === 1 ? "Trophy: " : "Trophies: ") + trophies.map((t) => t.emoji + " " + t.name).join(", ");
  }

  // The case with this item id, and the collection it's in.
  function findCase(item) {
    if (!museumLoaded()) return null;
    for (const collection of state.museum.collections) {
      const shown = collection.cases.find((c) => c.item === item);
      if (shown) return { collection, shown };
    }
    return null;
  }

  // ---- Places ----

  // Every place the page can show, in pill order. visible: whether this viewer gets it, from the state (a place that
  // isn't visible has no pill). render: draws its body. A new place is an entry here, a <div class="place" id="place-<id>">
  // in index.html, and its block in the state.
  const PLACES = [
    { id: "store", emoji: "🏪", name: "Store", title: "General Store", visible: () => true, render: () => renderStore() },
    { id: "museum", emoji: "🏛️", name: "Museum", title: "Museum", visible: (s) => !!s.museum, render: () => renderMuseum() },
    { id: "garden", emoji: "🌱", name: "Garden", title: "Garden", visible: (s) => !!s.garden, render: () => renderGarden() },
    // Only for a viewer who has unlocked it (the state's blackMarket is null for everyone else).
    {
      id: "black_market",
      emoji: "🕶️",
      name: "Black Market",
      title: "Black Market",
      visible: (s) => !!s.blackMarket,
      render: () => renderBlackMarket(),
    },
  ];
  const placeById = (id) => PLACES.find((p) => p.id === id);

  // The place to open on: &place=museum in mock mode. Anything else is the store (links no longer name a place).
  function initialPlace() {
    return MOCK && placeById(params.get("place")) ? params.get("place") : "store";
  }

  function goTo(id) {
    if (busy) return;
    // Tapping the Museum pill again after a failed load tries again.
    if (id === place && !((id === "museum" && museumLoad === "error") || (id === "garden" && gardenLoad === "error"))) return;
    if (id === "garden" && gardenLoad === "error") gardenLoad = "idle"; // opening it again tries again
    place = id;
    selected = null;
    haptic("select");
    render();
    window.scrollTo(0, 0);
  }

  // One pill per place this chat has; none at all when that's only the store.
  function renderPlaces() {
    const shown = PLACES.filter((p) => p.visible(state));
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
    // Once there are more places than fit across, the row scrolls sideways; keep the current one in view. Only the row
    // scrolls: scrollIntoView would also scroll the page up to the pills on every re-render (after any sale or tip).
    const active = nav.hidden ? null : nav.querySelector(".active");
    if (active) {
      const pill = active.getBoundingClientRect();
      const row = nav.getBoundingClientRect();
      if (pill.left < row.left) nav.scrollLeft -= row.left - pill.left;
      else if (pill.right > row.right) nav.scrollLeft += pill.right - row.right;
    }
  }

  // ---- Loading state ----

  async function refresh() {
    try {
      // The Museum's data comes with it only while the Museum is open (so counts stay right); otherwise it's marked stale.
      const withMuseum = place === "museum" && museumLoad !== "loading";
      if (!withMuseum && museumData) museumStale = true;
      if (place !== "garden" && gardenData) gardenStale = true; // a sale or feed elsewhere changes the pantry and the beans
      const [data] = await Promise.all([api("GET", "/app/api/state"), withMuseum ? loadMuseum() : null]);
      state = normalize(data);
      if (!openedOnGarden) {
        openedOnGarden = true;
        if (state.openOn === "garden" && placeById("garden").visible(state)) place = "garden";
      }
      mergeMuseum();
      wardenNotices = wardenNotices.concat(state.notices);
      render();
      scrollToFishOnce();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (FATAL.has(err.code)) showFatal(err);
      else if (state) showNotice(err.message, true);
      else showMessage(err.message, true);
    }
  }

  // Opened from a pet card, the page starts at your fish (the section with the Feed Pet buttons), once: later refreshes
  // after a sale or a feed leave the scroll where it is.
  let scrolledToFish = false;
  function scrollToFishOnce() {
    if (scrolledToFish) return;
    scrolledToFish = true;
    if (state.origin === "pet" && state.fishing && place === "store") $("bucket-heading").scrollIntoView();
  }

  // Fetches the Museum's data (never throws: a failure is museumLoad "error", which the Museum place shows with a retry).
  async function loadMuseum() {
    museumLoad = "loading";
    try {
      museumData = normalizeMuseum(await api("GET", "/app/api/museum"));
      museumStale = false;
      museumLoad = "idle";
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      museumLoad = "error";
      museumError = err.message;
      if (FATAL.has(err.code)) showFatal(err);
    }
  }

  // Puts the Museum's data (when it's loaded) into the state under state.museum, which the Museum place reads.
  function mergeMuseum() {
    if (state && state.museum && museumData) state.museum = { ...museumData, canDonate: state.museum.canDonate };
  }

  // Whether state.museum has the Museum place's data, not just the flag.
  const museumLoaded = () => !!(state && state.museum && Array.isArray(state.museum.trophies));

  // A fish row's fresh band: "fresh", "ripe" or "rotten", else "" (no mark).
  function withFresh(fish) {
    return fish && typeof fish === "object" ? { ...fish, fresh: FRESH_MARKS[fish.fresh] ? fish.fresh : "" } : fish;
  }

  // Defensive copies, so a missing list can't break rendering. Heaviest fish first, as the API also sends them.
  function normalize(data) {
    const bucket = Array.isArray(data.bucket) ? data.bucket.map(withFresh) : [];
    bucket.sort((a, b) => b.weight - a.weight);
    const gear = Array.isArray(data.gear) ? data.gear : [];
    return {
      // Which card the page was opened from: "pet" (a pet card's Pick a fish) or "store". Pet feeds and medicine show on that card.
      origin: data.origin === "pet" ? "pet" : "store",
      // "garden" when the link came from the 🌻 garden card: the page opens on the Garden place.
      openOn: data.openOn === "garden" ? "garden" : null,
      firstName: typeof data.firstName === "string" ? data.firstName : "",
      balance: typeof data.balance === "number" ? data.balance : 0,
      fishing: data.fishing === true,
      price: data.price && typeof data.price.perLb === "number" ? data.price : null,
      demand: data.demand && typeof data.demand.species === "string" && typeof data.demand.emoji === "string" ? data.demand : null,
      sale: data.sale && typeof data.sale.discount === "number" && data.sale.discount > 0 ? { discount: data.sale.discount } : null,
      bucket,
      gear: gear.map((g) => (g && g.next ? { ...g, next: { ...g.next, fullPrice: fullPriceOf(g.next) } } : g)),
      // The impound lot, while this viewer's gear is towed: the fee and the row's words (the server's).
      impound:
        data.impound && typeof data.impound.fee === "number" && data.impound.fee > 0
          ? { fee: data.impound.fee, emoji: String(data.impound.emoji || "🚚"), title: String(data.impound.title || ""), sub: String(data.impound.sub || "") }
          : null,
      bottles: normalizeBottles(data.bottles),
      petFund: normalizePetFund(data.petFund),
      tideChart: normalizeTideChart(data.tideChart),
      // Only the flag: the Museum's own data is fetched when it opens (see loadMuseum).
      museum: data.museum && typeof data.museum === "object" ? { canDonate: data.museum.canDonate === true } : null,
      // Only the flag: the Garden's own data is fetched when it opens (see loadGarden).
      garden: data.garden && typeof data.garden === "object" ? {} : null,
      license: normalizeLicense(data.license),
      day: data.day && typeof data.day.nextAt === "number" ? { nextAt: data.day.nextAt, castToday: data.day.castToday === true } : null,
      // The warden: each is null, empty, or 0 with poaching off. warden is only there while this viewer is being watched,
      // and its line (the server's words) replaces the sunrise line. Nothing here says how hot, how likely, or how long.
      status: Array.isArray(data.status) ? data.status.filter((t) => typeof t === "string" && t) : [],
      warden: data.warden && typeof data.warden.line === "string" && data.warden.line ? { line: data.warden.line } : null,
      notices: Array.isArray(data.notices) ? data.notices.filter((n) => typeof n === "string" && n) : [],
      nudge: typeof data.nudge === "string" && data.nudge ? data.nudge : null,
      blackMarket: normalizeBlackMarket(data.blackMarket),
      items: normalizeItems(data.items),
      pets: normalizePets(data.pets),
      tipLine: normalizeTipLine(data.tipLine),
    };
  }

  // null (no tip line section) unless the state has a tipLine block: it's there for everyone while crime is on. open:
  // you can call one in now; reason: why not, when it's closed ("TIPPED_TODAY" or "NOT_ON_LEADERBOARD", else null);
  // candidates: the people on the leaderboard but you, by name, with fishedToday (they cast this fishing day: public in the
  // chat already), the fished-today ones first. Nothing else in it says anything about them.
  function normalizeTipLine(tips) {
    if (!tips || typeof tips !== "object") return null;
    const seen = new Set();
    const candidates = (Array.isArray(tips.candidates) ? tips.candidates : [])
      .filter((c) => c && typeof c === "object" && typeof c.id === "number" && typeof c.name === "string" && c.name)
      .filter((c) => !seen.has(c.id) && seen.add(c.id))
      .map((c) => ({ id: c.id, name: c.name, fishedToday: c.fishedToday === true }));
    const reason = tips.reason === "TIPPED_TODAY" || tips.reason === "NOT_ON_LEADERBOARD" ? tips.reason : null;
    return { open: tips.open === true, reason, candidates };
  }

  // The living pets a fish can be fed to, for the General Store's bucket and the Black Market's Stash: [] with the pet
  // feature off.
  function normalizePets(pets) {
    return (Array.isArray(pets) ? pets : [])
      .filter((p) => p && typeof p === "object" && typeof p.id === "number" && typeof p.name === "string" && p.name)
      .map((p) => ({ id: p.id, name: p.name, emoji: typeof p.emoji === "string" && p.emoji ? p.emoji : "🐾", sick: p.sick === true }));
  }

  // The goods list (the server's ITEMS for this viewer): [] when missing. place is "store" or "black_market"; delivery is
  // "inventory", "effect" or "pass"; held is how many are held (else null) and heldLine the server's words for it
  // ("3 held", "5 held · full"); full means the holding cap is reached; fullPrice is there only on sale.
  function normalizeItems(items) {
    return (Array.isArray(items) ? items : [])
      .filter((i) => i && typeof i === "object" && typeof i.id === "string" && typeof i.name === "string" && typeof i.price === "number")
      .filter((i) => i.place === "store" || i.place === "black_market")
      .map((i) => ({
        id: i.id,
        emoji: typeof i.emoji === "string" && i.emoji ? i.emoji : "🧳",
        name: i.name,
        blurb: typeof i.blurb === "string" ? i.blurb : "",
        place: i.place,
        price: i.price,
        fullPrice: typeof i.fullPrice === "number" ? i.fullPrice : null,
        delivery: i.delivery === "pass" || i.delivery === "effect" ? i.delivery : "inventory",
        held: typeof i.held === "number" && i.held > 0 ? Math.floor(i.held) : null,
        heldLine: typeof i.heldLine === "string" && i.heldLine ? i.heldLine : null,
        nextAt: typeof i.nextAt === "string" && i.nextAt ? i.nextAt : null,
        full: i.full === true,
      }));
  }

  // null (no Black Market place, no pill) unless the state has a blackMarket block: it's only there for a viewer who has
  // unlocked it. The Stash is the viewer's poached fish with the fence's quotes, heaviest first; lines are the server's
  // vague words about the fence ("The fence is eager to move these.").
  function normalizeBlackMarket(market) {
    if (!market || typeof market !== "object") return null;
    const list = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);
    const stash = list(market.stash)
      .filter((f) => typeof f.id === "number" && typeof f.species === "string" && typeof f.weight === "number" && (typeof f.quote === "number" || f.laced === true))
      .map((f) => ({ id: f.id, species: f.species, emoji: typeof f.emoji === "string" ? f.emoji : "🐟", weight: f.weight, quote: typeof f.quote === "number" ? f.quote : 0, wanted: f.wanted === true && f.laced !== true, held: f.held === true, laced: f.laced === true, fresh: FRESH_MARKS[f.fresh] ? f.fresh : "" }));
    stash.sort((a, b) => b.weight - a.weight);
    return {
      stash,
      lines: Array.isArray(market.lines) ? market.lines.filter((line) => typeof line === "string" && line) : [],
    };
  }

  // The crime blotter (null unless it's all there): totals for this month and all time, the hottest tier's name, and last
  // month's Public Enemy as { month: "2026-10", crimes, poached, stolen, arrests }, with the month's name worked out here.
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  function normalizeBlotter(blotter) {
    if (!blotter || typeof blotter !== "object") return null;
    const KEYS = ["poached", "stolen", "arrests", "getaways", "tips", "fines", "poisoned"];
    const totals = (value) => {
      const out = {};
      for (const key of KEYS) out[key] = value && Number.isFinite(value[key]) ? value[key] : 0;
      return out;
    };
    const enemy = blotter.publicEnemy;
    const named = enemy && typeof enemy.month === "string" ? MONTH_NAMES[Number(enemy.month.split("-")[1]) - 1] : null;
    const number = (n) => (Number.isFinite(n) ? n : 0);
    return {
      month: totals(blotter.month),
      allTime: totals(blotter.allTime),
      hottestTier: typeof blotter.hottestTier === "string" && blotter.hottestTier ? blotter.hottestTier : null,
      publicEnemy: named
        ? { monthName: named, crimes: number(enemy.crimes), poached: number(enemy.poached), stolen: number(enemy.stolen), arrests: number(enemy.arrests) }
        : null,
    };
  }

  // null unless the response is an object. state.museum is just { canDonate } (null with the museum feature off, so no Museum
  // place and no pills); this is GET /app/api/museum's body, merged in once the Museum place has been opened.
  // Each trophy has a group (AwardGroup, or "title", "champion", "badge"; null if missing). The "lawless" ones come only
  // to a viewer who has unlocked the Black Market, private ones among them, and any of them can be pinned (a brag). The
  // 🚨 Crime blotter (anonymous totals; null with poaching off) and the 🗄️ Evidence room (seized fish, newest first, with who
  // they were seized from) are public.
  function normalizeMuseum(museum) {
    if (!museum || typeof museum !== "object") return null;
    const list = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);
    const when = (at) => (typeof at === "number" && at > 0 ? at : null);
    const fishEmoji = (emoji) => (typeof emoji === "string" && emoji ? emoji : "🐟");
    return {
      canDonate: museum.canDonate === true,
      trophies: list(museum.trophies)
        .filter((t) => typeof t.id === "string" && typeof t.name === "string")
        .map((t) => ({ ...t, group: typeof t.group === "string" ? t.group : null })),
      blotter: normalizeBlotter(museum.blotter),
      evidence: list(museum.evidence)
        .filter((e) => typeof e.species === "string" && typeof e.weight === "number" && typeof e.from === "string" && e.from)
        .map((e) => ({ species: e.species, emoji: fishEmoji(e.emoji), weight: e.weight, from: e.from, at: when(e.at) })),
      pinned: typeof museum.pinned === "string" ? museum.pinned : null,
      collections: list(museum.collections)
        .filter((c) => typeof c.id === "string")
        .map((c) => ({ ...c, cases: list(c.cases).filter((shown) => typeof shown.item === "string") })),
      records: list(museum.records).filter((r) => typeof r.species === "string" && typeof r.weight === "number"),
      guide: list(museum.guide),
      leaderboard: museum.leaderboard && Array.isArray(museum.leaderboard.entries) ? museum.leaderboard : null,
      junk: list(museum.junk).filter((j) => typeof j.id === "number"),
      // What donating a new piece of junk pays (null: nothing, so the button doesn't say).
      junkReward: typeof museum.junkReward === "number" && museum.junkReward > 0 ? museum.junkReward : null,
      // What the Hall of Legends case holder collects a day, and the Rare Finds holders' extra on sales (null: not shown).
      legendRoyalty: typeof museum.legendRoyalty === "number" && museum.legendRoyalty > 0 ? museum.legendRoyalty : null,
      holderBonusPercent: typeof museum.holderBonusPercent === "number" && museum.holderBonusPercent > 0 ? museum.holderBonusPercent : null,
    };
  }

  // null (the license row shows no "casts used today") unless the state has a license block; it's null with fishing off.
  // casts is today's legal casts (1 while suspended), and used how many of them are gone.
  function normalizeLicense(license) {
    if (!license || typeof license !== "object" || typeof license.casts !== "number" || !(license.casts >= 1)) return null;
    const casts = Math.floor(license.casts);
    const used = typeof license.used === "number" && license.used > 0 ? Math.min(Math.floor(license.used), casts) : 0;
    return { casts, used };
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
    if (!placeById(place) || !placeById(place).visible(state)) place = "store";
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
    renderWardenNotices();
    renderStatusLines();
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
    renderGoods();
    renderFund();
    renderBottle();
    renderTipLine();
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
  // time zone. While the warden is watching you, the server's hot line takes its place, with no times at all.
  function renderDawn() {
    const day = state.day;
    const line = $("dawn");
    const hot = state.fishing && state.warden ? state.warden.line : null;
    line.classList.toggle("hot", !!hot);
    if (hot) {
      line.hidden = false;
      line.textContent = hot;
      return;
    }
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

  // The warden's one-time notices, as quiet lines at the top of the store, oldest first.
  function renderWardenNotices() {
    const list = $("warden-notices");
    list.hidden = wardenNotices.length === 0;
    list.replaceChildren(
      ...wardenNotices.map((text) => {
        const item = el("li", "warden-notice");
        setTextKeepingBeans(item, text);
        return item;
      })
    );
  }

  // The server's private status lines (a suspended license, a feed ban), as quiet lines at the top of the store.
  function renderStatusLines() {
    const list = $("status-lines");
    const lines = state.fishing ? state.status : [];
    list.hidden = lines.length === 0;
    list.replaceChildren(...lines.map((text) => el("li", "status-line", text)));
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
  function row({ key, emoji, title, sub, sub2, subClass, price, fullPrice, priceClass, dim, label }) {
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
    // A second sub line (what you hold), under the blurb.
    if (sub2) main.append(el("span", "row-sub row-held", sub2));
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
    list.replaceChildren(
      ...bucket.map((fish) => {
        return row({
          key: "fish:" + fish.id,
          emoji: fish.emoji,
          title: fish.species,
          // The museum would take it (see the Museum): it fills a case, or beats the fish on display.
          sub: pounds(fish.weight) + (freshMark(fish) ? " · " + freshMark(fish) : "") + (fish.wanted === true && state.museum ? " · 🏛️ Wanted" : ""),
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
    // The license row reads like the other gear, with today's casts on a second line: "1 of 2 casts used today". A
    // suspension is the status line's business at the top of the store, not this row's.
    const license = state.license;
    const used = license ? license.used.toLocaleString("en-US") + " of " + license.casts.toLocaleString("en-US") + " casts used today" : "";
    // Impounded: the Impound lot row comes first (tap it, and the bottom button pays the fee), and each gear row names the tier
    // it owns with the server's sub ("Impounded") and no upgrade.
    const lot = state.impound;
    const lotRow = lot
      ? [
          row({
            key: "impound",
            emoji: lot.emoji,
            title: lot.title,
            sub: lot.sub,
            price: beans(lot.fee),
            dim: state.balance < lot.fee,
            label: lot.title + ": get your gear back for " + beans(lot.fee),
          }),
        ]
      : [];
    $("gear").replaceChildren(
      ...lotRow,
      ...state.gear.flatMap((gear) => {
        const isLicense = gear.line === "license";
        const sub2 = isLicense ? used : "";
        let item;
        if (!gear.next) {
          item = row({ emoji: gear.emoji, title: gear.current, sub: typeof gear.sub === "string" && gear.sub ? gear.sub : "Top of the line", sub2 });
        } else {
          item = row({
            key: "gear:" + gear.line,
            emoji: gear.emoji,
            title: gear.current,
            sub: "Upgrade to " + gear.next.name + ": " + gear.next.pitch,
            sub2,
            price: beans(gear.next.price),
            fullPrice: gear.next.fullPrice,
            dim: state.balance < gear.next.price,
            label: "Upgrade to " + gear.next.name + " for " + beans(gear.next.price) + saleLabel(gear.next.fullPrice),
          });
        }
        // The cast-again nudge, on the day you got one, as a quiet line under the license row.
        return isLicense && state.nudge ? [item, el("li", "row-note", state.nudge)] : [item];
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

  // The tip line: a dropdown of names while it's open ("Fished today", then "Everyone else"), or the reason it's closed.
  // Picking a name selects it like tapping a row (see select); the placeholder clears it. What a tip leads to, if anything,
  // comes later as a notice at the top of the store.
  function renderTipLine() {
    const tips = state.tipLine;
    $("tip-section").hidden = !tips;
    const open = !!tips && tips.open && tips.candidates.length > 0;
    if (!open && selected && selected.kind === "tip") selected = null;
    if (!tips) return;
    let closed = null;
    if (!tips.open) {
      if (tips.reason === "TIPPED_TODAY") closed = "You already called today.";
      else if (tips.reason === "NOT_ON_LEADERBOARD") closed = "Catch a fish to use the tip line.";
      else closed = "The line's quiet right now.";
    } else if (!tips.candidates.length) {
      closed = "Nobody else is on the leaderboard yet.";
    }
    $("tip-closed").hidden = !closed;
    $("tip-closed").textContent = closed || "";
    const menu = $("tip-candidates");
    menu.hidden = !open;
    const placeholder = el("option", null, "Pick someone…");
    placeholder.value = "";
    const groups = [];
    for (const [label, fished] of [["Fished today", true], ["Everyone else", false]]) {
      const people = (open ? tips.candidates : []).filter((person) => person.fishedToday === fished);
      if (!people.length) continue;
      const group = document.createElement("optgroup");
      group.label = label;
      for (const person of people) {
        const option = el("option", null, person.name);
        option.value = String(person.id);
        group.append(option);
      }
      groups.push(group);
    }
    menu.replaceChildren(placeholder, ...groups);
    menu.value = selected && selected.kind === "tip" ? String(selected.id) : "";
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
    if (selected.kind === "impound") return "impound";
    if (selected.kind === "bottle") return "bottle";
    if (selected.kind === "fund") return "fund:" + selected.amount;
    if (selected.kind === "trophy") return "trophy:" + selected.id;
    if (selected.kind === "case") return "case:" + selected.item;
    if (selected.kind === "junk") return "junk:" + selected.id;
    if (selected.kind === "stash") return "stash:" + selected.id;
    if (selected.kind === "item") return "item:" + selected.id;
    if (selected.kind === "tip") return "tip:" + selected.id;
    if (selected.kind === "gplot") return "gplot";
    if (selected.kind === "cplot") return "cplot";
    if (selected.kind === "plot") return "plot:" + selected.how;
    if (selected.kind === "seed") return "seed:" + selected.plant;
    if (selected.kind === "produce") return "produce:" + selected.id;
    return null;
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
    $("tip-candidates").value = key && key.startsWith("tip:") ? key.slice(4) : "";
    $("tip-box").classList.toggle("selected", !!key && key.startsWith("tip:"));
    syncFishChips();
    syncMedicineChips();
    markGarden();
  }

  // Tapping a row selects it; tapping it again deselects it.
  function select(key) {
    if (busy) return;
    if (key === selectionKey()) {
      selected = null;
    } else if (key.startsWith("fish:")) {
      selected = { kind: "fish", id: Number(key.slice(5)), how: "sell" };
    } else if (key.startsWith("gear:")) {
      selected = { kind: "gear", line: key.slice(5) };
    } else if (key === "impound") {
      selected = { kind: "impound" };
    } else if (key.startsWith("fund:")) {
      selected = { kind: "fund", amount: Number(key.slice(5)) };
    } else if (key.startsWith("trophy:")) {
      selected = { kind: "trophy", id: key.slice(7) };
    } else if (key.startsWith("case:")) {
      selected = { kind: "case", item: key.slice(5) };
    } else if (key.startsWith("junk:")) {
      selected = { kind: "junk", id: Number(key.slice(5)) };
    } else if (key.startsWith("stash:")) {
      selected = { kind: "stash", id: Number(key.slice(6)), how: "fence" };
    } else if (key.startsWith("item:")) {
      const id = key.slice(5);
      const item = state.items.find((i) => i.id === id);
      const sick = item && item.id === "medicine" ? state.pets.find((p) => p.sick) : null;
      selected = { kind: "item", id, how: sick ? sick.id : null };
    } else if (key.startsWith("tip:")) {
      selected = { kind: "tip", id: Number(key.slice(4)) };
    } else if (key.startsWith("plot:")) {
      selected = { kind: "plot", how: key.slice(5) };
    } else if (key.startsWith("seed:")) {
      selected = { kind: "seed", plant: key.slice(5) };
    } else if (key.startsWith("produce:")) {
      selected = { kind: "produce", id: Number(key.slice(8)), how: "sell" };
    } else {
      return;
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
  // The lawless trophies and the Evidence room each expand on their own, the same way.
  const expanded = { lawless: false, evidence: false };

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

  // The titles row: every public title is always here (👑 Most Decorated and friends), so you can see what's worth winning.
  // One you hold is tappable to pin; one you don't is dimmed like an unearned trophy, with who holds it now under it
  // ("Unclaimed" when nobody does), and tapping it shows how to win it. 🦹 Most Wanted never names its holder: the server
  // sends "Someone" as the name. Hidden when there are no titles at all.
  function renderTitles() {
    const museum = state.museum;
    const titles = museum.trophies.filter((t) => t.title);
    $("titles-section").hidden = titles.length === 0;
    $("titles").replaceChildren(
      ...titles.map((t) =>
        tile({
          key: "trophy:" + t.id,
          emoji: t.emoji,
          label: t.name,
          note: t.earned ? "" : t.takenBy || "Unclaimed",
          className: (t.earned ? "" : "locked") + (museum.pinned === t.id ? " pinned" : ""),
          aria: t.name + (t.earned ? (museum.pinned === t.id ? ", pinned" : "") : ", " + (t.takenBy ? "held by " + t.takenBy : "nobody holds it yet")),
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

  // The Museum's tabs: each one's sections, in order. Each section hides itself when it has nothing to show (no lawless
  // trophies, an empty Evidence room). The first tab is the default, and a reload goes back to it. A place with its own tabs
  // (a future garden) is a list like this, a <div id="<place>-tab-<id>"> around each tab's sections in index.html, a
  // <div id="<place>-tabs"> for the control, and a call to renderTabbedPlace.
  const MUSEUM_TABS = [
    { id: "trophies", label: "🏅 Trophies", sections: [renderTitles, renderTrophies, renderLawless] },
    { id: "leaderboard", label: "🎣 Leaderboard", sections: [renderLeaderboard, renderRecords, renderBlotter, renderEvidence] },
    { id: "collections", label: "🏛️ Collections", sections: [renderCollections, renderJunk, renderGuide] },
  ];
  // The Garden's tabs, the same way (renderCommunity, renderSeeds, renderPantry and renderPlot are in the Garden section).
  // 🏡 My plot is only there while personal plots are open (see gardenTabs).
  const GARDEN_TABS = [
    { id: "community", label: "🌻 Our Garden", sections: [renderCommunity] },
    { id: "seeds", label: "🛒 Seeds", sections: [renderSeeds] },
    { id: "pantry", label: "🧺 Pantry", sections: [renderPantry] },
    { id: "plot", label: "🏡 My plot", sections: [renderPlot] },
  ];
  const gardenTabs = () => GARDEN_TABS.filter((t) => t.id !== "plot" || !!(gardenData && gardenData.personal));
  // The selected tab of each place that has tabs, kept for the session.
  const subTab = {
    museum: MOCK && MUSEUM_TABS.some((t) => t.id === params.get("mtab")) ? params.get("mtab") : MUSEUM_TABS[0].id,
    garden: MOCK && GARDEN_TABS.some((t) => t.id === params.get("gtab")) ? params.get("gtab") : GARDEN_TABS[0].id,
  };

  // A small segmented control: one button per tab, the selected one filled. onSelect(id) runs when a different one is
  // tapped. Redrawn from scratch each time, like the place pills.
  function renderSubTabs(container, tabs, selectedId, onSelect) {
    container.setAttribute("role", "tablist");
    container.replaceChildren(
      ...tabs.map((t) => {
        const on = t.id === selectedId;
        const tab = el("button", "subtab" + (on ? " active" : ""), t.label);
        tab.type = "button";
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.addEventListener("click", () => {
          if (!on) onSelect(t.id);
        });
        return tab;
      })
    );
  }

  // The tab control, then only the selected tab's panel and sections.
  function renderTabbedPlace(placeId, tabs) {
    const current = tabs.find((t) => t.id === subTab[placeId]) || tabs[0];
    renderSubTabs($(placeId + "-tabs"), tabs, current.id, (id) => goToTab(placeId, id));
    for (const t of tabs) $(placeId + "-tab-" + t.id).hidden = t !== current;
    for (const draw of current.sections) draw();
  }

  function goToTab(placeId, id) {
    if (busy) return;
    subTab[placeId] = id;
    // Whatever was picked may now be off-screen, and the bottom button would act on it.
    selected = null;
    haptic("select");
    render();
  }

  // The Museum's data is fetched the first time it's opened: a quiet "Loading…" until then, or the error with a way to retry.
  // Opening it again after the page has been busy elsewhere shows what it had, and quietly freshens it.
  function renderMuseum() {
    const loaded = museumLoaded();
    const note = $("museum-loading");
    note.hidden = loaded; // a failed refresh of what's already showing keeps showing it
    note.textContent = museumLoad === "error" ? museumError + " Tap 🏛️ Museum to try again." : "Loading…";
    note.classList.toggle("error", museumLoad === "error");
    $("museum-tabs").hidden = !loaded;
    for (const t of MUSEUM_TABS) if (!loaded) $("museum-tab-" + t.id).hidden = true;
    if (museumLoad === "idle" && (!loaded || museumStale)) {
      loadMuseum().then(() => {
        mergeMuseum();
        if (state && place === "museum") render();
      });
    }
    if (!loaded) return;
    renderTabbedPlace("museum", MUSEUM_TABS);
    renderDetails();
  }

  const isLawless = (t) => t.group === "lawless";

  // Earned first, in the server's order, then the ones still to earn: the first TROPHIES_SHOWN, then a button for the
  // rest. The pinned one wears a pin. The lawless ones have their own grid below.
  function renderTrophies() {
    const trophies = state.museum.trophies.filter((t) => !t.title && !isLawless(t));
    renderTrophyGrid(trophies, trophiesExpanded, "trophies");
  }

  // 🦹 Lawless: their own group after the rest, only when the state has them (the server sends them only to a viewer
  // who has unlocked the Black Market, so they're always the viewer's own). They don't pin.
  function renderLawless() {
    const trophies = state.museum.trophies.filter((t) => !t.title && isLawless(t));
    $("lawless-section").hidden = trophies.length === 0;
    renderTrophyGrid(trophies, expanded.lawless, "lawless");
  }

  // One trophy grid, its "· 3 of 18" count, and its "Show all" button: ids are <id>, <id>-count and <id>-more.
  function renderTrophyGrid(trophies, open, id) {
    const pinned = state.museum.pinned;
    const earned = trophies.filter((t) => t.earned);
    const locked = trophies.filter((t) => !t.earned);
    $(id + "-count").textContent = "· " + earned.length.toLocaleString("en-US") + " of " + trophies.length.toLocaleString("en-US");
    const ordered = earned.concat(locked);
    const extra = ordered.length - TROPHIES_SHOWN;
    const shown = open || extra <= 0 ? ordered : ordered.slice(0, TROPHIES_SHOWN);
    const more = $(id + "-more");
    more.hidden = extra <= 0;
    more.textContent = open ? "Show fewer" : "Show all " + ordered.length.toLocaleString("en-US");
    more.setAttribute("aria-expanded", open ? "true" : "false");
    $(id).replaceChildren(
      ...shown.map((t) =>
        tile({
          key: "trophy:" + t.id,
          emoji: t.emoji,
          label: t.name,
          className: (t.earned ? "" : "locked") + (pinned === t.id ? " pinned" : ""),
          aria: t.name + (t.earned ? ", earned" : ", not earned yet") + (pinned === t.id ? ", pinned" : ""),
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
            const known = shown.filled || shown.kind === "junk" || shown.kind === "produce" || discovered.has(shown.item) || shown.wanted !== null;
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

  // 🚨 The Crime blotter, after the record wall: anonymous chat-wide totals for this month and all time, the hottest anyone
  // got this month (a tier name, never a person), and last month's Public Enemy as a line that names nobody. Hidden when
  // there's nothing to report (and it's always null with poaching off).
  function renderBlotter() {
    const blotter = state.museum.blotter;
    const sums = blotter ? Object.values(blotter.month).concat(Object.values(blotter.allTime)) : [];
    $("blotter-section").hidden = !blotter || (!blotter.publicEnemy && !blotter.hottestTier && sums.every((n) => n === 0));
    if (!blotter) return;
    const count = (n, key) => (key === "fines" ? beans(n) : n.toLocaleString("en-US"));
    const rows = [
      ["🌙", "Fish poached", "poached"],
      ["🫳", "Fish stolen", "stolen"],
      ["🚔", "Arrests", "arrests"],
      ["🏃", "Getaways", "getaways"],
      ["📞", "Tips called in", "tips"],
      ["💰", "Collected in fines", "fines"],
      ["☠️", "Pets poisoned", "poisoned"],
    ].map(([emoji, title, key]) =>
      row({ emoji, title, sub: "This month " + count(blotter.month[key], key) + " · All time " + count(blotter.allTime[key], key) })
    );
    if (blotter.hottestTier) rows.push(row({ emoji: "🔥", title: "Hottest this month", sub: blotter.hottestTier }));
    $("blotter").replaceChildren(...rows);
    const enemy = blotter.publicEnemy;
    $("blotter-enemy").hidden = !enemy;
    if (!enemy) return;
    const parts = [];
    if (enemy.poached > 0) parts.push(enemy.poached.toLocaleString("en-US") + " fish poached");
    if (enemy.stolen > 0) parts.push(enemy.stolen.toLocaleString("en-US") + " stolen");
    if (enemy.arrests > 0) parts.push(plural(enemy.arrests, "arrest"));
    if (!parts.length) parts.push(plural(enemy.crimes, "crime"));
    $("blotter-enemy").textContent = enemy.monthName + "'s Public Enemy: " + parts.join(", ") + ". You know who you are.";
  }

  // 🗄️ The Evidence room, after that: fish the warden seized, newest first, with who they were seized from.
  function renderEvidence() {
    renderLedger("evidence", state.museum.evidence, (entry) =>
      row({
        emoji: entry.emoji,
        title: pounds(entry.weight) + " " + entry.species,
        sub: "Seized from " + entry.from + (entry.at ? ", " + monthDay(entry.at) : ""),
      })
    );
  }

  // A list section like the record wall: hidden when empty, a count, the first RECORDS_SHOWN, then a "Show all" button.
  // ids are <id>-section, <id>-count, <id> (the list) and <id>-more; expanded[id] says whether it's open.
  function renderLedger(id, entries, toRow) {
    $(id + "-section").hidden = entries.length === 0;
    $(id + "-count").textContent = entries.length ? "· " + entries.length.toLocaleString("en-US") : "";
    const extra = entries.length - RECORDS_SHOWN;
    const shown = expanded[id] || extra <= 0 ? entries : entries.slice(0, RECORDS_SHOWN);
    $(id).replaceChildren(...shown.map(toRow));
    const more = $(id + "-more");
    more.hidden = extra <= 0;
    more.textContent = expanded[id] ? "Show fewer" : "Show all " + entries.length.toLocaleString("en-US");
    more.setAttribute("aria-expanded", expanded[id] ? "true" : "false");
  }

  // The "Show all" buttons of the lawless trophies and the Evidence room. Collapsing brings the section's
  // top back into view.
  function toggleExpanded(id) {
    expanded[id] = !expanded[id];
    haptic("select");
    if (id === "lawless") {
      renderLawless();
      markSelection();
    } else {
      renderEvidence();
    }
    if (!expanded[id]) $(id + "-section").scrollIntoView({ block: "start" });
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
    if (!museumLoaded()) return;
    const picked = selected && selected.kind === "trophy" ? state.museum.trophies.find((t) => t.id === selected.id) : null;
    // A picked title explains itself under Titles, a picked trophy under Your trophies (or 🦹 Lawless, for a lawless
    // one); otherwise each shows its hint.
    const titleLine = $("title-detail");
    const trophyLine = $("trophy-detail");
    const lawlessLine = $("lawless-detail");
    const pickedTitle = picked && picked.title ? picked : null;
    const pickedTrophy = picked && !picked.title && !isLawless(picked) ? picked : null;
    const pickedLawless = picked && !picked.title && isLawless(picked) ? picked : null;
    titleLine.classList.toggle("active", !!pickedTitle);
    trophyLine.classList.toggle("active", !!pickedTrophy);
    lawlessLine.classList.toggle("active", !!pickedLawless);
    titleLine.textContent = pickedTitle ? describeTrophy(pickedTitle) : "Yours only while you hold it. Tap one to pin it.";
    trophyLine.textContent = pickedTrophy ? describeTrophy(pickedTrophy) : "Tap a trophy to see how it's earned.";
    lawlessLine.textContent = pickedLawless ? describeTrophy(pickedLawless) : "Only you can see these, unless you pin one.";
    const found = selected && selected.kind === "case" ? findCase(selected.item) : null;
    for (const detail of document.querySelectorAll(".detail[data-collection]")) {
      const mine = !!found && found.collection.id === detail.dataset.collection;
      detail.hidden = !mine;
      if (!mine) continue;
      const shown = found.shown;
      const known = shown.filled || shown.kind === "junk" || shown.kind === "produce" || discoveredSpecies().has(shown.item) || shown.wanted !== null;
      const name = known ? shown.emoji + " " + shown.label : "❔ Undiscovered";
      if (!shown.filled) {
        detail.textContent = name + ": empty" + (shown.wanted !== null ? ". You have one." : ".");
      } else if (shown.kind === "fish") {
        const caught = shown.caughtBy && shown.caughtBy !== shown.donor ? ", caught by " + shown.caughtBy : "";
        // The holder of a Hall of Legends case collects the royalty; a finished Rare Finds' holders sell for more.
        const perk =
          found.collection.id === "legends" && state.museum.legendRoyalty !== null
            ? " " + shown.donor + " collects " + beans(state.museum.legendRoyalty) + " a day."
            : found.collection.id === "rare_finds" && found.collection.completed && state.museum.holderBonusPercent !== null
              ? " They sell fish for " + state.museum.holderBonusPercent + "% more."
              : "";
        detail.textContent = name + ": " + pounds(shown.weight || 0) + caught + ", donated by " + shown.donor + (shown.wanted !== null ? ". Yours is bigger." : ".") + perk;
      } else {
        detail.textContent = name + ", donated by " + shown.donor + ".";
      }
    }
  }

  // ---- The Black Market ----

  // The header (your beans, the hot line, and the server's lines about the fence), the 🌙 Stash, and Goods.
  // Nothing here says how hot you are or what the odds are: the server sends none of it.
  function renderBlackMarket() {
    const market = state.blackMarket;
    $("market-balance").textContent = beans(state.balance);
    const hot = $("market-hot");
    hot.hidden = !state.warden;
    hot.textContent = state.warden ? state.warden.line : "";
    const lines = $("market-lines");
    lines.hidden = market.lines.length === 0;
    lines.replaceChildren(
      ...market.lines.map((text) => {
        const item = el("li", "warden-notice");
        setTextKeepingBeans(item, text);
        return item;
      })
    );
    renderStash();
    renderGoods();
  }

  // Rows like the bucket's, with the fence's quotes. Selecting one opens its chips under it (see syncFishChips).
  function renderStash() {
    const stash = state.blackMarket.stash;
    const list = $("stash");
    $("stash-count").textContent = stash.length ? "· " + stash.length.toLocaleString("en-US") : "";
    $("stash-empty").hidden = stash.length > 0;
    list.hidden = stash.length === 0;
    list.replaceChildren(
      ...stash.map((fish) =>
        row({
          key: "stash:" + fish.id,
          emoji: fish.emoji,
          title: fish.species,
          // The museum would take it, like a bucket fish: it never asks where it came from.
          sub: pounds(fish.weight) + (freshMark(fish) ? " · " + freshMark(fish) : "") + (fish.laced ? " · ☠️ Laced" : fish.held ? " · " + HELD_NOTE : "") + (fish.wanted && !fish.laced && canDonateFish() ? " · 🏛️ Wanted" : ""),
          price: fish.held || fish.laced ? "" : beans(fish.quote),
          label: pounds(fish.weight) + " " + fish.species + (fish.laced ? ", laced" : fish.held ? ", " + HELD_NOTE.toLowerCase() : ", the fence pays " + beans(fish.quote)),
        })
      )
    );
  }

  // The chips under a selected fish, in the bucket (💰 Sell it, the default) or the Stash (💰 Fence it, the default), then
  // 🍽️ Feed <name> for each living pet. One set of code for both lists. The bottom button does whichever is picked. With
  // no pets there's only the default, so no chips.
  let fishChips = null;

  function buildFishChips(key, defaultOption, pets, extra = []) {
    // defaultOption is null for a held Stash fish: no Fence chip, only Feed.
    const options = [...(defaultOption ? [defaultOption] : []), ...extra, ...pets.map((pet) => ({ how: pet.id, emoji: "🍽️", label: "Feed " + pet.name }))];
    return buildChips(key, options, "What to do with it", pickHow);
  }

  // The shared chips row: one chip per { how, emoji, label }, each calling onPick(how). Used under fish and under Medicine.
  function buildChips(key, options, ariaLabel, onPick) {
    const item = el("li", "fish-chips");
    item.dataset.key = key;
    const group = el("div", "chips");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", ariaLabel);
    group.append(
      ...options.map((option) => {
        const chip = el("button", "chip");
        chip.type = "button";
        chip.dataset.how = String(option.how);
        chip.setAttribute("aria-pressed", "false");
        chip.append(el("span", "chip-emoji", option.emoji), el("span", "chip-label", option.label));
        chip.addEventListener("click", () => onPick(option.how));
        return chip;
      })
    );
    item.append(group);
    return item;
  }

  // Puts the chips under the selected bucket or Stash fish's row (or takes them away), and marks the picked one. A pick
  // that no longer makes sense (a pet that's gone) falls back to selling or fencing it.
  function syncFishChips() {
    let target = null;
    if (state && selected) {
      if (selected.kind === "fish" && place === "store" && state.fishing && state.pets.length > 0) {
        target = { list: $("bucket"), key: "fish:" + selected.id, fallback: { how: "sell", emoji: "💰", label: "Sell it" } };
      } else if (selected.kind === "produce" && place === "garden" && gardenLoaded()) {
        // A pantry item: sell it, feed it to a pet (not when pets won't eat it), or donate it to the museum.
        const item = gardenData.pantry.find((i) => i.id === selected.id);
        const pets = item && item.food > 0 ? state.pets : [];
        const donate = canDonateFish() ? [{ how: "donate", emoji: "🏛️", label: "Donate it" }] : [];
        // Rotten produce can feed Our Garden's soil instead of selling for a bean.
        const compost = item && item.fresh === "rotten" ? [{ how: "compost", emoji: "🍂", label: "Compost it" }] : [];
        if (item && (pets.length > 0 || donate.length > 0 || compost.length > 0)) {
          target = { list: $("pantry"), key: "produce:" + selected.id, fallback: { how: "sell", emoji: "💰", label: "Sell it" }, extra: [...donate, ...compost], pets };
        }
      } else if (selected.kind === "stash" && place === "black_market" && state.blackMarket) {
        const fish = state.blackMarket.stash.find((f) => f.id === selected.id);
        const canLace = !!fish && !fish.laced && poisonDoses() > 0;
        if (fish && (state.pets.length > 0 || canLace)) {
          target = {
            list: $("stash"),
            key: "stash:" + selected.id,
            fallback: fish.held || fish.laced ? null : { how: "fence", emoji: "💰", label: "Fence it" },
            extra: canLace ? [{ how: "lace", emoji: "☠️", label: "Lace it" }] : [],
          };
        }
      }
    }
    const rowNode = target ? target.list.querySelector('.row[data-key="' + target.key + '"]') : null;
    if (!target || !rowNode) {
      if (fishChips) fishChips.remove();
      fishChips = null;
      return;
    }
    const extra = target.extra || [];
    const pets = target.pets || state.pets;
    if (selected.how !== (target.fallback && target.fallback.how) && !extra.some((o) => o.how === selected.how) && !pets.some((p) => p.id === selected.how)) {
      selected.how = target.fallback ? target.fallback.how : pets.length ? pets[0].id : extra.length ? extra[0].how : selected.how;
    }
    const host = rowNode.parentElement;
    if (!fishChips || !fishChips.isConnected || fishChips.dataset.key !== target.key || fishChips.dataset.held !== (target.fallback ? "" : "1") + (extra.length ? "L" : "") || fishChips.previousElementSibling !== host) {
      if (fishChips) fishChips.remove();
      fishChips = buildFishChips(target.key, target.fallback, pets, extra);
      fishChips.dataset.held = (target.fallback ? "" : "1") + (extra.length ? "L" : "");
      host.after(fishChips);
    }
    for (const chip of fishChips.querySelectorAll(".chip[data-how]")) {
      const on = chip.dataset.how === String(selected.how);
      chip.classList.toggle("selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  // Picking a chip keeps the fish selected and changes what the bottom button does with it.
  function pickHow(how) {
    if (busy || !selected || (selected.kind !== "stash" && selected.kind !== "fish" && selected.kind !== "produce")) return;
    selected = { ...selected, how };
    haptic("select");
    markSelection();
    updateBottom();
  }

  // One row per state.items entry, in its place: the General Store's under the gear, the Black Market's where the mustache
  // was. The blurb is the sub line and what you hold (the server's heldLine, plus "Next on ..." for a limited item) is its
  // own line under it. A full row (holding cap reached) is dimmed and can't be bought. Selecting one sets { kind: "item", id };
  // see itemAction.
  function renderGoods() {
    for (const [where, listId, sectionId] of [["store", "store-goods", "store-goods-section"], ["black_market", "goods", "goods-section"]]) {
      const items = state.items.filter((i) => i.place === where && (where === "store" || state.blackMarket));
      $(sectionId).hidden = items.length === 0;
      $(listId).replaceChildren(
        ...items.map((item) => {
          const held = [item.heldLine, item.nextAt ? "Next on " + item.nextAt : null].filter(Boolean).join(" · ");
          return row({
            key: "item:" + item.id,
            emoji: item.emoji,
            title: item.name,
            sub: item.blurb,
            sub2: held,
            price: beans(item.price),
            fullPrice: item.fullPrice !== null ? item.fullPrice : undefined,
            dim: item.full || !!item.nextAt || state.balance < item.price,
            label: "Buy " + item.name.toLowerCase() + " for " + beans(item.price) + (held ? ", " + held : ""),
          });
        })
      );
    }
    if (selected && selected.kind === "item" && !state.items.some((i) => i.id === selected.id)) selected = null;
  }

  // The chips under a selected Medicine row: "💊 Bluey" for each sick pet (give it), then "🛒 Buy one". Like the fish
  // chips, picking one keeps the row selected and changes what the bottom button does. With nobody sick there are no
  // chips: the button just buys.
  let medicineChips = null;

  function syncMedicineChips() {
    const item = state && selected && selected.kind === "item" && selected.id === "medicine" ? state.items.find((i) => i.id === "medicine") : null;
    const sickPets = item ? state.pets.filter((p) => p.sick) : [];
    const rowNode = sickPets.length ? document.querySelector('#store-goods .row[data-key="item:medicine"]') : null;
    if (!rowNode) {
      if (medicineChips) medicineChips.remove();
      medicineChips = null;
      if (item && selected.how !== "buy") selected.how = "buy";
      return;
    }
    if (selected.how !== "buy" && !sickPets.some((p) => p.id === selected.how)) selected.how = sickPets[0].id;
    const host = rowNode.parentElement;
    const sig = sickPets.map((p) => p.id).join(",");
    if (!medicineChips || !medicineChips.isConnected || medicineChips.dataset.sig !== sig || medicineChips.previousElementSibling !== host) {
      if (medicineChips) medicineChips.remove();
      medicineChips = buildChips(
        "item:medicine",
        [...sickPets.map((pet) => ({ how: pet.id, emoji: "💊", label: pet.name })), { how: "buy", emoji: "🛒", label: "Buy one" }],
        "Give it to a pet, or buy one",
        pickMedicine
      );
      medicineChips.dataset.sig = sig;
      host.after(medicineChips);
    }
    for (const chip of medicineChips.querySelectorAll(".chip[data-how]")) {
      const on = chip.dataset.how === String(selected.how);
      chip.classList.toggle("selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  function pickMedicine(how) {
    if (busy || !selected || selected.kind !== "item") return;
    selected = { ...selected, how };
    haptic("select");
    markSelection();
    updateBottom();
  }

  // ---- The Garden ----

  // The Garden place (docs/garden-plan.md, docs/community-garden-execution.md package 5): four tabs. 🌻 Our Garden is the chat's
  // shared plot, a grid of tiles and a row of modes (plant, water, harvest, pull, compost); tapping tiles picks them and
  // Telegram's bottom button does the mode's action. 🛒 Seeds is the shop, 🧺 Pantry holds what's been picked, and 🏡 My plot is
  // the personal editor (plant, water, harvest, clear), there only while personal plots are open. Its data (GET /app/api/garden)
  // is fetched the first time it opens and kept; every garden POST answers with the whole garden again, so the page redraws
  // from one response. The server sends the words (moods, status lines, errors); the page only has static labels.
  const SEASON_LABELS = { winter: "❄️ Winter", spring: "🌸 Spring", summer: "☀️ Summer", fall: "🍂 Fall" };
  const TILE_STATES = new Set(["growing", "thirsty", "wilted", "dead", "ripe", "dormant"]);
  // A tile's corner mark by state; growing and dead have none (the emoji says it).
  const TILE_BADGES = { thirsty: "💧", wilted: "💧", ripe: "✨", dormant: "💤" };
  const TILE_WORDS = { growing: "growing", thirsty: "thirsty", wilted: "wilted", dead: "dead", ripe: "ripe", dormant: "dormant" };
  const GARDEN_MODES = {
    plant: "Pick a seed, then tap an empty tile.",
    water: "Tap the plants to water, then press the button.",
    harvest: "Tap a ripe ✨ plant, then press the button.",
    clear: "Tap a tile to clear, then press the button.",
  };
  // Our Garden's modes, in the same words. The soil band is the tile's colour: near-black loam down to grey sand.
  const COMMUNITY_MODES = {
    look: "Tap any tile to see what's growing there. Pick a job above to lend a hand, and tap it again to go back to looking.",
    plant: "Pick a seed, then tap an empty tile. An established plant can be chopped and dropped to feed the soil.",
    water: "Tap plants to water (up to what's in the rain barrel), then press the button.",
    harvest: "Tap a ripe ✨ plant you can pick, then press the button.",
    pull: "Tap a plant to pull. Your own, or any that has wilted.",
    compost: "Pick something rotten from your pantry or bucket, then tap a tile to feed.",
  };
  const SOIL_WORDS = { rich: "rich soil", good: "good soil", neutral: "ordinary soil", tired: "tired soil", depleted: "worn-out soil" };
  const SOIL_COLORS = {
    rich: "hsl(22 34% 13%)",
    good: "hsl(24 36% 23%)",
    neutral: "hsl(27 34% 34%)",
    tired: "hsl(34 40% 56%)",
    depleted: "hsl(46 9% 67%)",
  };
  const GARDEN_SELECTIONS = new Set(["gplot", "cplot", "plot", "seed", "produce"]);
  // Mirrors GARDEN_CONFIG.SEED_MAX_HELD (the page can't import server code); the server has the final say.
  const SEED_MAX_HELD = 20;

  let gardenData = null; // the last GET /app/api/garden (or a POST's garden), normalized
  let gardenLoad = "idle"; // "idle" | "loading" | "error"
  let gardenError = "";
  let gardenStale = false; // something outside the garden's own actions changed it (a feed, a donation), so reload it
  let gardenMode = "plant";
  let gardenSeed = null; // the plant id picked in the seed tray
  const gardenPicks = new Set(); // the picked tile indexes (one for plant, harvest and clear; any number for water)
  let gardenClearOk = -1; // the index of a living plant the player has confirmed clearing
  // Our Garden: the mode (null is just looking: a tap shows the tile and picks nothing), the picked tiles ("row,col"), the tile
  // whose second press is confirmed (chop and drop, pull), the tile last tapped (its detail line), the pantry item picked to
  // compost, and "water the thirstiest" instead of tiles.
  let cMode = null;
  const cPicks = new Set();
  let cConfirm = null;
  let cLook = null;
  let compostItem = null; // the rotten thing picked to compost, by its rottenItems key ("p:3" produce, "f:12" a fish)
  let cThirstiest = false;
  let seedCount = 1; // how many seeds the bottom button buys
  // After watering: tile index -> its soil colour before, so the tile can fade to the new one; cleared once it has played.
  const waterFrom = new Map();

  const gardenLoaded = () => !!gardenData;
  const tileAt = (idx) => (gardenData && gardenData.personal ? gardenData.personal.tiles.find((t) => t.idx === idx) || null : null);
  const cTileAt = (key) => (gardenData ? gardenData.community.tiles.find((t) => t.key === key) || null : null);
  const needsWater = (t) => t.state === "thirsty" || t.state === "wilted";
  // The water bar (GARDEN_CONFIG.WATER_STEP / WATER_MAX on the server): a watering adds half a bar, from empty for a thirsty plant,
  // and the bar holds up to one and a half. Past full the plant is waterlogged and takes no more until it drains back.
  const WATER_STEP = 0.5;
  const WATER_MAX = 1.5;
  const waterlogged = (t) => t.state !== "empty" && t.state !== "dead" && t.moisture > 1 + 1e-6;
  const waterable = (t) => t.state !== "empty" && t.state !== "dead" && t.state !== "dormant" && !waterlogged(t);

  // A tile's water bar: the track runs to WATER_MAX with a notch at full, the fill turns the problem colour past it, and a ghost
  // shows what one more watering would add (seen only on a picked tile in water mode, see the CSS).
  function waterBar(t) {
    const bar = el("span", "plot-water");
    const pct = (m) => (Math.min(WATER_MAX, Math.max(0, m)) / WATER_MAX) * 100;
    const after = Math.min(WATER_MAX, t.moisture + WATER_STEP);
    const ghost = el("b", after > 1 + 1e-6 ? "over" : "");
    ghost.style.left = pct(t.moisture) + "%";
    ghost.style.width = pct(after) - pct(t.moisture) + "%";
    const fill = el("i", waterlogged(t) ? "over" : "");
    fill.style.width = pct(t.moisture) + "%";
    bar.append(ghost, fill, el("u"));
    return bar;
  }

  // Fetches the Garden's data (never throws: a failure is gardenLoad "error", shown with a retry).
  async function loadGarden() {
    gardenLoad = "loading";
    try {
      gardenData = normalizeGarden(await api("GET", "/app/api/garden"));
      if (gardenData) state.balance = gardenData.balance;
      gardenStale = false;
      gardenLoad = "idle";
      if (!gardenData) {
        gardenLoad = "error";
        gardenError = "The garden sent something odd back.";
      }
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      gardenLoad = "error";
      gardenError = err.message;
      if (FATAL.has(err.code)) showFatal(err);
    }
  }

  const SOIL_BANDS = new Set(Object.keys(SOIL_WORDS));

  // Our Garden's block of GET /app/api/garden. Soil arrives as a band and stays one: there's no number to read.
  function normalizeCommunity(c) {
    if (!c || typeof c !== "object" || typeof c.size !== "number") return null;
    const list = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);
    const unit = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
    const water = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.min(WATER_MAX, Math.max(0, value)) : 0);
    const count = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
    const when = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    const str = (value) => (typeof value === "string" ? value : "");
    const can = c.can && typeof c.can === "object" ? c.can : {};
    const counts = c.counts && typeof c.counts === "object" ? c.counts : {};
    return {
      size: Math.min(8, Math.max(1, Math.floor(c.size))),
      moodLine: str(c.moodLine),
      statusLine: str(c.statusLine),
      lastLine: str(c.lastLine),
      counts: { thirsty: count(counts.thirsty), ripe: count(counts.ripe), wilting: count(counts.wilting), dead: count(counts.dead) },
      can: { available: count(can.available), size: count(can.size) || 3, nextAt: when(can.nextAt) },
      myPlants: count(c.myPlants),
      maxPlants: count(c.maxPlants) || 3,
      tiles: list(c.tiles)
        .filter((t) => Number.isInteger(t.row) && Number.isInteger(t.col))
        .map((t) => {
          const plant = str(t.plant);
          return {
            key: t.row + "," + t.col,
            row: t.row,
            col: t.col,
            plant,
            name: str(t.name) || plant || "Plant",
            emoji: plant ? str(t.emoji) || "🌱" : "",
            state: plant ? (TILE_STATES.has(t.state) ? t.state : "growing") : "empty",
            moisture: water(t.moisture),
            progress: unit(t.progress),
            soil: SOIL_BANDS.has(t.soil) ? t.soil : "neutral",
            planterId: typeof t.planterId === "number" ? t.planterId : null,
            planterName: str(t.planterName),
            garden: t.garden === true,
            graceEndsAt: when(t.graceEndsAt),
            establishedAt: when(t.establishedAt),
            canHarvest: t.canHarvest === true,
            canPull: t.canPull === true,
            canPlantOver: t.canPlantOver === true,
          };
        }),
    };
  }

  function normalizeGarden(data) {
    if (!data || typeof data !== "object") return null;
    const community = normalizeCommunity(data.community);
    if (!community) return null;
    const list = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);
    const unit = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
    const water = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.min(WATER_MAX, Math.max(0, value)) : 0);
    const text = (value, fallback) => (typeof value === "string" && value ? value : fallback);
    // The personal plot, only while personal plots are open (the server sends null otherwise).
    const mine = data.personal && typeof data.personal === "object" && typeof data.personal.size === "number" ? data.personal : null;
    const next = mine && mine.nextPlot && typeof mine.nextPlot.size === "number" && typeof mine.nextPlot.price === "number" ? mine.nextPlot : null;
    return {
      community,
      plotsOpen: data.plotsOpen === true,
      personal: mine
        ? {
            tier: typeof mine.tier === "number" ? mine.tier : 0,
            size: Math.min(8, Math.max(1, Math.floor(mine.size))),
            nextPlot: next ? { size: next.size, price: next.price, fullPrice: fullPriceOf(next) } : null,
            canShare: mine.canShare === true,
            tiles: list(mine.tiles)
              .filter((t) => Number.isInteger(t.idx))
              .map((t) => ({
                idx: t.idx,
                plant: text(t.plant, ""),
                name: text(t.name, text(t.plant, "Plant")),
                emoji: text(t.emoji, "🌱"),
                state: TILE_STATES.has(t.state) ? t.state : "growing",
                stage: typeof t.stage === "number" ? t.stage : 0,
                moisture: water(t.moisture),
                progress: unit(t.progress),
              })),
          }
        : null,
      season: SEASON_LABELS[data.season] ? data.season : "winter",
      onSale: data.onSale === true,
      balance: typeof data.balance === "number" ? data.balance : 0,
      seeds: list(data.seeds)
        .filter((s) => typeof s.plant === "string" && typeof s.count === "number" && s.count > 0)
        .map((s) => ({ plant: s.plant, name: text(s.name, s.plant), emoji: text(s.emoji, "🌱"), count: s.count })),
      shop: list(data.shop)
        .filter((p) => typeof p.plant === "string" && typeof p.price === "number")
        .map((p) => ({
          ...p,
          name: text(p.name, p.plant),
          emoji: text(p.emoji, "🌱"),
          fullPrice: fullPriceOf(p),
          inSeason: p.inSeason === true,
          decorative: p.decorative === true,
          held: typeof p.held === "number" ? p.held : 0,
          holiday: typeof p.holiday === "string" && p.holiday ? p.holiday : null,
          harvest: typeof p.harvest === "string" && p.harvest ? p.harvest : null,
        })),
      pantry: list(data.pantry)
        .filter((i) => Number.isInteger(i.id))
        .map((i) => ({
          id: i.id,
          plant: text(i.plant, ""),
          name: text(i.name, text(i.plant, "Produce")),
          emoji: text(i.emoji, "🧺"),
          fresh: FRESH_MARKS[i.band] ? i.band : "",
          price: typeof i.price === "number" ? i.price : 0,
          food: typeof i.food === "number" ? i.food : 0,
        })),
    };
  }

  // The Garden's body: a quiet "Loading…" until the data arrives (or the error with a way to retry), then the tabs. Opening
  // it again after something else changed the pantry or the beans shows what it had, and quietly freshens it.
  function renderGarden() {
    const loaded = gardenLoaded();
    const note = $("garden-loading");
    note.hidden = loaded;
    note.textContent = gardenLoad === "error" ? gardenError + " Tap 🌱 Garden to try again." : "Loading…";
    note.classList.toggle("error", gardenLoad === "error");
    $("garden-tabs").hidden = !loaded;
    $("garden-stats").hidden = !loaded;
    $("garden-sale").hidden = !(loaded && gardenData.onSale);
    // Plots are only named once they're open: until then nobody knows they exist.
    $("garden-sale-what").textContent = loaded && gardenData.personal ? "seeds and plots are" : "seeds are";
    for (const t of GARDEN_TABS) if (!loaded) $("garden-tab-" + t.id).hidden = true;
    if (gardenLoad === "idle" && (!loaded || gardenStale)) {
      loadGarden().then(() => {
        if (state && place === "garden") render();
      });
    }
    if (!loaded) return;
    $("garden-balance").textContent = beans(state.balance);
    $("garden-season").textContent = SEASON_LABELS[gardenData.season];
    $("garden-size").textContent = "Our garden " + gardenData.community.size + "×" + gardenData.community.size;
    for (const t of GARDEN_TABS) $("garden-tab-" + t.id).hidden = true;
    renderTabbedPlace("garden", gardenTabs());
  }

  // The soil behind a tile is its moisture meter: dark brown just watered, lighter as it dries, pale tan when thirsty, grey
  // when wilted (and darker grey when dead, cool grey while dormant).
  function soilColor(t) {
    if (!t) return "hsl(28 24% 38%)";
    if (t.state === "dead") return "hsl(30 8% 27%)";
    if (t.state === "wilted") return "hsl(45 6% 52%)";
    if (t.state === "dormant") return "hsl(210 14% 58%)";
    if (t.state === "thirsty") return "hsl(38 48% 74%)";
    return "hsl(26 " + Math.round(40 - (1 - t.moisture) * 6) + "% " + Math.round(22 + (1 - t.moisture) * 30) + "%)";
  }

  function renderPlot() {
    const g = gardenData.personal;
    if (!g) return;
    const thirsty = g.tiles.filter(needsWater).length;
    $("plot-thirst").textContent = thirsty ? "· " + (thirsty === 1 ? "1 needs water" : thirsty + " need water") : "";
    const grid = $("plot");
    grid.style.setProperty("--size", String(g.size));
    grid.className = "plot mode-" + gardenMode;
    const byIdx = new Map(g.tiles.map((t) => [t.idx, t]));
    const nodes = [];
    for (let idx = 0; idx < g.size * g.size; idx++) nodes.push(plotTile(idx, byIdx.get(idx) || null));
    grid.replaceChildren(...nodes);
    // The tray of held seeds, only while planting.
    const tray = $("garden-tray");
    tray.hidden = gardenMode !== "plant";
    if (gardenSeed && !gardenData.seeds.some((s) => s.plant === gardenSeed)) gardenSeed = null;
    tray.replaceChildren(
      ...(gardenData.seeds.length
        ? gardenData.seeds.map((seed) => {
            const chip = el("button", "chip seed-chip");
            chip.type = "button";
            chip.dataset.plant = seed.plant;
            chip.setAttribute("aria-pressed", "false");
            chip.append(el("span", "chip-emoji", seed.emoji), el("span", "chip-label", seed.name + " ×" + seed.count));
            chip.addEventListener("click", () => pickSeed(seed.plant));
            return chip;
          })
        : [el("p", "tray-empty", "No seeds. Buy some in 🛒 Seeds.")])
    );
    $("garden-hint").textContent = GARDEN_MODES[gardenMode];
    $("garden-all-thirsty").hidden = !(gardenMode === "water" && thirsty > 0);
    // The plot's rows: the next size (a gear-style buy) and the share.
    const rows = [];
    if (g.nextPlot) {
      rows.push(
        row({
          key: "plot:expand",
          emoji: "🧱",
          title: "Expand to " + g.nextPlot.size + "×" + g.nextPlot.size,
          sub: "A bigger plot, room for more plants",
          price: beans(g.nextPlot.price),
          fullPrice: g.nextPlot.fullPrice === null ? undefined : g.nextPlot.fullPrice,
          dim: state.balance < g.nextPlot.price,
          label: "Expand to " + g.nextPlot.size + "×" + g.nextPlot.size + " for " + beans(g.nextPlot.price) + saleLabel(g.nextPlot.fullPrice),
        })
      );
    }
    rows.push(
      row({
        key: "plot:share",
        emoji: "📣",
        title: "Share your garden",
        sub: g.canShare ? "Post a picture of it to the chat" : "You already shared today. Try again tomorrow",
        dim: !g.canShare,
      })
    );
    $("garden-plot-rows").replaceChildren(...rows);
  }

  // ---- Our Garden (the chat's shared plot) ----

  // "3:00pm", from epoch seconds.
  function clockTime(sec) {
    return new Date(sec * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s?([AP])M/, (_, half) => half.toLowerCase() + "m");
  }

  const minutesUntil = (sec) => Math.max(1, Math.ceil((sec * 1000 - Date.now()) / 60000));
  const inGrace = (t) => t.graceEndsAt !== null && t.graceEndsAt * 1000 > Date.now();
  // What can go in the compost: rotten pantry produce, rotten bucket fish, then rotten Stash fish (only there for an unlocked
  // viewer; never a laced one). Each has a key ("p:3", "f:12", "s:40"), its chip words, and what the compost request sends.
  const rottenItems = () => [
    ...(gardenLoaded() ? gardenData.pantry.filter((i) => i.fresh === "rotten") : []).map((i) => ({ key: "p:" + i.id, emoji: i.emoji, name: i.name, body: { produceId: i.id } })),
    ...(state && state.fishing ? state.bucket.filter((f) => f.fresh === "rotten") : []).map((f) => ({ key: "f:" + f.id, emoji: f.emoji, name: f.species, body: { fishId: f.id } })),
    ...(state && state.fishing && state.blackMarket ? state.blackMarket.stash.filter((f) => f.fresh === "rotten" && !f.laced) : []).map((f) => ({ key: "s:" + f.id, emoji: f.emoji, name: f.species, body: { fishId: f.id } })),
  ];

  // "Ann's carrot", or "the garden's carrot" for a plant that belongs to the garden.
  function ownedName(t) {
    const who = t.garden || !t.planterName ? "the garden's" : t.planterName + "'s";
    return who + " " + t.name.toLowerCase();
  }

  // The tapped tile's line: "Ann's tomato · ripe · Ann has first dibs until 3:00pm · rich soil", or "empty · tired soil".
  function cTileWords(t) {
    if (t.state === "empty") return "Empty · " + SOIL_WORDS[t.soil];
    const parts = [capitalize(ownedName(t)), TILE_WORDS[t.state]];
    if (waterlogged(t)) parts.push("waterlogged");
    if ((t.state === "ripe" || t.state === "thirsty") && t.graceEndsAt && !t.garden && inGrace(t)) {
      parts.push(t.canHarvest ? "you have first dibs until " + clockTime(t.graceEndsAt) : (t.planterName || "the planter") + " has first dibs until " + clockTime(t.graceEndsAt));
    }
    if (t.garden && t.planterName) parts.push("planted by " + t.planterName + ", now the garden's");
    parts.push(SOIL_WORDS[t.soil]);
    return parts.join(" · ");
  }

  // Whether a tile can be picked in the current mode (plant ignores the seed and compost the item: those are asked for by
  // cProblem when it's tapped).
  function cUsable(t) {
    if (cMode === "plant") return t.state === "empty" || t.state === "dead" || t.canPlantOver;
    if (cMode === "water") return waterable(t);
    if (cMode === "harvest") return t.canHarvest;
    if (cMode === "pull") return t.canPull;
    return true;
  }

  // Why a tapped tile can't be picked (in kind words), or null when it can.
  function cProblem(t) {
    const can = gardenData.community.can;
    if (cMode === "plant") {
      if (!cUsable(t)) return "Something is growing there, and it isn't ready to be planted over yet.";
      if (!gardenSeed) return "Pick a seed first.";
    } else if (cMode === "water") {
      if (t.state === "empty") return "Nothing is planted there.";
      if (t.state === "dead") return "That one is past saving. Plant something new there.";
      if (t.state === "dormant") return "That one is resting for the season.";
      if (!cUsable(t)) return "That one can't hold any more water. 💧";
      if (can.available <= 0) return "The rain barrel is empty. " + (can.nextAt ? "The next watering is ready at " + clockTime(can.nextAt) + "." : "");
      if (!cPicks.has(t.key) && cPicks.size >= can.available) return "The rain barrel has " + plural(can.available, "watering") + " ready right now.";
    } else if (cMode === "harvest") {
      if (t.state === "empty") return "There's nothing to pick there.";
      if (t.state === "ripe" && !t.canHarvest) return (t.planterName || "The planter") + " has first dibs" + (t.graceEndsAt ? " until " + clockTime(t.graceEndsAt) : "") + ". 🌻";
      if (!cUsable(t)) return "Not ripe yet.";
    } else if (cMode === "pull") {
      if (t.state === "empty") return "That's already bare soil.";
      if (!cUsable(t)) return (t.garden || !t.planterName ? "The garden" : t.planterName) + " looks after a healthy plant. If it wilts, anyone can pull it.";
    } else if (compostItem === null) {
      return "Pick something rotten first.";
    }
    return null;
  }

  function renderCommunity() {
    const c = gardenData.community;
    // What was picked may have changed under us (a refresh): keep only what still exists.
    for (const key of [...cPicks]) if (!cTileAt(key)) cPicks.delete(key);
    if (cLook && !cTileAt(cLook)) cLook = null;
    if (cConfirm && !cTileAt(cConfirm)) cConfirm = null;
    if (compostItem !== null && !rottenItems().some((i) => i.key === compostItem)) compostItem = null;
    const thirsty = c.counts.thirsty + c.counts.wilting;
    $("c-thirst").textContent = thirsty ? "· " + (thirsty === 1 ? "1 needs water" : thirsty + " need water") : "";
    $("c-mood").textContent = c.moodLine;
    $("c-mood").hidden = !c.moodLine;
    $("c-status").textContent = c.statusLine;
    $("c-status").hidden = !c.statusLine;
    $("c-plants").textContent = "Your plants: " + c.myPlants + " of " + c.maxPlants;
    $("c-can").textContent = "🌧️ Rain barrel: " + plural(c.can.available, "watering") + " ready";
    const grid = $("c-plot");
    grid.style.setProperty("--size", String(c.size));
    grid.className = "plot community mode-" + (cMode || "look");
    const byKey = new Map(c.tiles.map((t) => [t.key, t]));
    const nodes = [];
    for (let row = 0; row < c.size; row++) {
      for (let col = 0; col < c.size; col++) {
        const t = byKey.get(row + "," + col);
        if (t) nodes.push(communityTile(t));
      }
    }
    grid.replaceChildren(...nodes);
    // The tray: held seeds to plant, or the rotten pantry items to compost.
    const tray = $("c-tray");
    tray.hidden = cMode !== "plant" && cMode !== "compost";
    if (gardenSeed && !gardenData.seeds.some((s) => s.plant === gardenSeed)) gardenSeed = null;
    if (cMode === "plant") {
      tray.replaceChildren(
        ...(gardenData.seeds.length
          ? gardenData.seeds.map((seed) => {
              const chip = el("button", "chip seed-chip");
              chip.type = "button";
              chip.dataset.plant = seed.plant;
              chip.setAttribute("aria-pressed", "false");
              chip.append(el("span", "chip-emoji", seed.emoji), el("span", "chip-label", seed.name + " ×" + seed.count));
              chip.addEventListener("click", () => pickSeed(seed.plant));
              return chip;
            })
          : [el("p", "tray-empty", "No seeds. Buy some in 🛒 Seeds.")])
      );
    } else if (cMode === "compost") {
      const rotten = rottenItems();
      tray.replaceChildren(
        ...(rotten.length
          ? rotten.map((item) => {
              const chip = el("button", "chip seed-chip");
              chip.type = "button";
              chip.dataset.compost = item.key;
              chip.setAttribute("aria-pressed", "false");
              chip.append(el("span", "chip-emoji", item.emoji), el("span", "chip-label", item.name));
              chip.addEventListener("click", () => pickCompost(item.key));
              return chip;
            })
          : [el("p", "tray-empty", "Nothing rotten in your pantry or bucket. Things that have gone off can feed the soil here.")])
      );
    }
    renderCommunityNotes();
  }

  // The line under the grid (the tapped tile), the mode's hint, and "Water the thirstiest".
  function renderCommunityNotes() {
    const c = gardenData.community;
    const look = cLook ? cTileAt(cLook) : null;
    $("c-detail").textContent = look ? cTileWords(look) : "";
    $("c-detail").hidden = !look;
    let hint = COMMUNITY_MODES[cMode || "look"];
    if (cMode === "water" && c.can.available <= 0) {
      hint = "The rain barrel is empty." + (c.can.nextAt ? " The next watering is ready at " + clockTime(c.can.nextAt) + " (in " + minutesUntil(c.can.nextAt) + " min)." : "");
    }
    // "Water the thirstiest" only waters plants at half a bar or less (one watering can't waterlog them), like the server.
    const dry = c.tiles.some((t) => waterable(t) && t.moisture <= 1 - WATER_STEP + 1e-6);
    if (cMode === "water" && c.can.available > 0 && !dry) hint = "Everything has had a drink. 🌼";
    $("c-hint").textContent = hint;
    $("c-thirstiest").hidden = !(cMode === "water" && c.can.available > 0 && dry);
  }

  function communityTile(t) {
    const node = el("button", "plot-tile " + t.state);
    node.type = "button";
    node.dataset.cell = t.key;
    node.setAttribute("aria-pressed", "false");
    node.setAttribute("aria-label", cTileWords(t));
    node.style.setProperty("--soil", SOIL_COLORS[t.soil]);
    if (cMode !== "compost" && !cUsable(t)) node.classList.add("off");
    node.append(el("span", "plot-emoji", t.emoji));
    if (TILE_BADGES[t.state]) node.append(el("span", "plot-badge", TILE_BADGES[t.state]));
    if (t.garden && t.state !== "empty" && t.state !== "dead") node.append(el("span", "plot-badge own", "🌍"));
    if (t.state !== "empty" && t.state !== "dead") node.append(waterBar(t));
    node.addEventListener("click", () => cTap(t.key));
    return node;
  }

  // Tapping the lit mode turns it off, back to just looking.
  function pickCMode(mode) {
    if (busy) return;
    cMode = mode === cMode ? null : mode;
    cPicks.clear();
    cConfirm = null;
    cThirstiest = false;
    if (selected && selected.kind === "cplot") selected = null;
    haptic("select");
    render();
  }

  function pickCompost(id) {
    if (busy) return;
    compostItem = compostItem === id ? null : id;
    cConfirm = null;
    haptic("select");
    markSelection();
    updateBottom();
  }

  // Tapping a tile shows its line, and picks it when the mode can use it (or says why not, kindly). With no mode it only looks.
  function cTap(key) {
    if (busy || !gardenLoaded()) return;
    const t = cTileAt(key);
    if (!t) return;
    cLook = key;
    if (!cMode) {
      renderCommunityNotes();
      haptic("select");
      markSelection();
      return;
    }
    const problem = cProblem(t);
    if (problem) {
      renderCommunityNotes();
      showNotice(problem, false);
      return;
    }
    cThirstiest = false;
    cConfirm = null;
    if (cMode === "water") {
      if (cPicks.has(key)) cPicks.delete(key);
      else cPicks.add(key);
    } else if (cPicks.has(key)) {
      cPicks.clear();
    } else {
      cPicks.clear();
      cPicks.add(key);
    }
    selected = cPicks.size ? { kind: "cplot" } : null;
    renderCommunityNotes();
    haptic("select");
    markSelection();
    updateBottom();
  }

  // "Water the thirstiest": the server picks the plants (what's in the can, thirstiest first), so no tiles are sent.
  function pickThirstiest() {
    if (busy || !gardenLoaded()) return;
    cPicks.clear();
    cConfirm = null;
    cThirstiest = !cThirstiest;
    selected = cThirstiest ? { kind: "cplot" } : null;
    haptic("select");
    markSelection();
    updateBottom();
  }

  // The bottom button for Our Garden's picks. A living plant (chop and drop, pull) takes a second press.
  function communityAction(done) {
    const g = gardenData;
    const c = g.community;
    const base = { clear: true, after: gardenAfter };
    if (!cMode) return null;
    if (cMode === "water") {
      if (c.can.available <= 0) return { label: "The rain barrel is empty", active: false };
      if (cThirstiest) {
        return {
          ...base,
          label: "Water the thirstiest",
          active: true,
          path: "/app/api/garden/community/water",
          body: {},
          done: (result) => done(result, "💧 Thank you for watering!"),
        };
      }
      const tiles = [...cPicks].map(cTileAt).filter((t) => t && waterable(t));
      if (!tiles.length) return null;
      if (tiles.length > c.can.available) return { label: "The rain barrel has " + plural(c.can.available, "watering"), active: false };
      return {
        ...base,
        label: "Water " + tiles.length,
        active: true,
        path: "/app/api/garden/community/water",
        body: { tiles: tiles.map((t) => ({ row: t.row, col: t.col })) },
        done: (result) => done(result, "💧 Thank you for watering!"),
      };
    }
    const t = [...cPicks].map(cTileAt).filter(Boolean)[0];
    if (!t) return null;
    const cell = { row: t.row, col: t.col };
    const living = t.state !== "empty" && t.state !== "dead";
    if (cMode === "plant") {
      const seed = g.seeds.find((s) => s.plant === gardenSeed);
      if (!seed) return { label: "Pick a seed first", active: false };
      if (!cUsable(t)) return null;
      const request = {
        ...base,
        path: "/app/api/garden/community/plant",
        body: { ...cell, plant: seed.plant },
        done: (result) => done(result, "🌱 Thank you for planting!"),
      };
      if (living && cConfirm !== t.key) {
        return {
          label: "Plant " + seed.emoji + " " + seed.name + " over " + ownedName(t),
          active: true,
          confirm() {
            cConfirm = t.key;
            haptic("select");
            showNotice("Chop and drop " + ownedName(t) + "? It'll feed the soil.", false);
            updateBottom();
          },
        };
      }
      return { ...request, label: living ? "Tap again to chop and drop, then plant " + seed.emoji : "Plant " + seed.emoji + " " + seed.name, active: true };
    }
    if (cMode === "harvest") {
      if (!t.canHarvest) return { label: "Not yours to pick yet", active: false };
      return {
        ...base,
        label: "Harvest " + t.emoji + " " + ownedName(t),
        active: true,
        path: "/app/api/garden/community/harvest",
        body: cell,
        done: (result) => done(result, "🧺 Thank you for harvesting!"),
      };
    }
    if (cMode === "pull") {
      if (!t.canPull) return { label: "That's not yours to pull", active: false };
      const request = {
        ...base,
        path: "/app/api/garden/community/pull",
        body: cell,
        done: (result) => done(result, "🧹 Pulled it."),
      };
      if (living && cConfirm !== t.key) {
        return {
          label: "Pull " + t.emoji + " " + ownedName(t) + " (it's alive)",
          active: true,
          confirm() {
            cConfirm = t.key;
            haptic("select");
            showNotice("Pulling a living plant disturbs the soil.", false);
            updateBottom();
          },
        };
      }
      return { ...request, label: living ? "Tap again to pull it for good" : "Pull " + t.emoji + " " + ownedName(t), active: true };
    }
    // Compost: the picked rotten piece goes onto the tile.
    const item = rottenItems().find((i) => i.key === compostItem);
    if (!item) return { label: "Pick something rotten first", active: false };
    return {
      ...base,
      label: "Compost " + item.emoji + " " + item.name + " here",
      active: true,
      path: "/app/api/garden/community/compost",
      body: { ...cell, ...item.body },
      done: (result) => done(result, "🍂 Thank you for feeding the soil!"),
    };
  }

  function plotTile(idx, t) {
    const node = el("button", "plot-tile " + (t ? t.state : "empty"));
    node.type = "button";
    node.dataset.idx = String(idx);
    node.setAttribute("aria-pressed", "false");
    node.setAttribute("aria-label", t ? t.name + ", " + TILE_WORDS[t.state] + (waterlogged(t) ? ", waterlogged" : "") : "Empty soil");
    node.style.setProperty("--soil", soilColor(t));
    if (waterFrom.has(idx)) {
      node.style.setProperty("--soil-from", waterFrom.get(idx));
      node.classList.add("splash");
    }
    node.append(el("span", "plot-emoji", t ? t.emoji : "🟫"));
    if (t && TILE_BADGES[t.state]) node.append(el("span", "plot-badge", TILE_BADGES[t.state]));
    if (t && t.state !== "dead") node.append(waterBar(t));
    node.addEventListener("click", () => gardenTap(idx));
    return node;
  }

  // Marks what's picked in the garden (tiles, the mode row, the seed tray, the buy-count chips). Called with every
  // markSelection. A pick means nothing once something else is selected, so it's dropped here.
  function markGarden() {
    if (!selected || selected.kind !== "gplot") {
      gardenPicks.clear();
      gardenClearOk = -1;
    }
    if (!selected || selected.kind !== "cplot") {
      cPicks.clear();
      cConfirm = null;
      cThirstiest = false;
    }
    for (const node of document.querySelectorAll(".plot-tile")) {
      // Just looking, the tile being looked at is lit instead.
      const cell = node.dataset.cell;
      const on = cell ? cPicks.has(cell) || (!cMode && cell === cLook) : gardenPicks.has(Number(node.dataset.idx));
      node.classList.toggle("selected", on);
      node.setAttribute("aria-pressed", on ? "true" : "false");
    }
    for (const chip of document.querySelectorAll(".chip[data-cmode]")) {
      const on = chip.dataset.cmode === cMode;
      chip.classList.toggle("selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
    for (const chip of document.querySelectorAll(".chip[data-compost]")) {
      const on = chip.dataset.compost === compostItem;
      chip.classList.toggle("selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
    $("c-thirstiest").setAttribute("aria-pressed", cThirstiest ? "true" : "false");
    for (const chip of document.querySelectorAll(".chip[data-mode]")) {
      const on = chip.dataset.mode === gardenMode;
      chip.classList.toggle("selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
    for (const chip of document.querySelectorAll(".chip[data-plant]")) {
      const on = chip.dataset.plant === gardenSeed;
      chip.classList.toggle("selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
    $("seed-counts").hidden = !(selected && selected.kind === "seed");
    for (const chip of document.querySelectorAll(".chip[data-count]")) {
      const on = Number(chip.dataset.count) === seedCount;
      chip.classList.toggle("selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  function pickMode(mode) {
    if (busy || mode === gardenMode) return;
    gardenMode = mode;
    gardenPicks.clear();
    gardenClearOk = -1;
    if (selected && selected.kind === "gplot") selected = null;
    haptic("select");
    render();
  }

  function pickSeed(plant) {
    if (busy) return;
    gardenSeed = gardenSeed === plant ? null : plant;
    // A tile already picked to plant in stays picked, so the button follows the seed.
    haptic("select");
    markSelection();
    updateBottom();
  }

  function pickSeedCount(n) {
    if (busy || n === seedCount) return;
    seedCount = n;
    haptic("select");
    markSelection();
    updateBottom();
  }

  // Tapping a tile does what the mode says: picks it (or says why it can't be).
  function gardenTap(idx) {
    if (busy || !gardenLoaded()) return;
    const t = tileAt(idx);
    if (gardenMode === "plant") {
      if (t) return showNotice("Something's already growing there.", true);
      if (!gardenSeed) return showNotice("Pick a seed first.", true);
    } else if (!t) {
      return showNotice(gardenMode === "water" ? "There's nothing planted there." : gardenMode === "harvest" ? "Nothing to harvest there." : "That's already bare soil.", true);
    } else if (gardenMode === "water" && t.state === "dead") {
      return showNotice("That one's past saving. Clear it.", true);
    } else if (gardenMode === "water" && !waterable(t)) {
      return showNotice(t.state === "dormant" ? "That one is resting for the season." : "That one can't hold any more water. 💧", true);
    } else if (gardenMode === "harvest" && t.state !== "ripe") {
      return showNotice(t.state === "dead" ? "That one's dead." : "Not ripe yet.", true);
    }
    if (gardenMode === "water") {
      if (gardenPicks.has(idx)) gardenPicks.delete(idx);
      else gardenPicks.add(idx);
    } else if (gardenPicks.has(idx)) {
      gardenPicks.clear();
    } else {
      gardenPicks.clear();
      gardenPicks.add(idx);
    }
    gardenClearOk = -1;
    selected = gardenPicks.size ? { kind: "gplot" } : null;
    haptic("select");
    markSelection();
    updateBottom();
  }

  function pickAllThirsty() {
    if (busy || !gardenLoaded() || !gardenData.personal) return;
    gardenPicks.clear();
    for (const t of gardenData.personal.tiles) if (needsWater(t)) gardenPicks.add(t.idx);
    selected = gardenPicks.size ? { kind: "gplot" } : null;
    haptic("select");
    markSelection();
    updateBottom();
  }

  // What happens after a garden POST: the response's garden replaces ours (with none, the garden is reloaded), and the
  // picks are done. A watered tile fades from its old soil colour to the new one (see .splash in the CSS).
  function gardenAfter(result) {
    if (result && result.garden) {
      const next = normalizeGarden(result.garden);
      if (next) {
        gardenData = next;
        gardenStale = false;
        state.balance = next.balance;
      } else {
        gardenStale = true;
      }
    } else {
      gardenStale = true;
    }
    gardenPicks.clear();
    gardenClearOk = -1;
    cPicks.clear();
    cConfirm = null;
    cThirstiest = false;
  }

  // The bottom button for whatever the Garden has selected: a plot action, the next plot or a share, seeds, or produce.
  function gardenAction() {
    if (!gardenLoaded()) return null;
    const g = gardenData;
    const done = (result, fallback) => (typeof result.text === "string" && result.text ? result.text : fallback);
    if (selected.kind === "cplot") return communityAction(done);
    if ((selected.kind === "gplot" || selected.kind === "plot") && !g.personal) return null;
    if (selected.kind === "gplot") {
      const idxs = [...gardenPicks];
      const tiles = idxs.map(tileAt).filter(Boolean);
      if (gardenMode === "plant") {
        const seed = g.seeds.find((s) => s.plant === gardenSeed);
        if (!seed) return { label: "Pick a seed first", active: false };
        if (idxs.length !== 1 || tiles.length) return null;
        return {
          label: "Plant " + seed.emoji + " " + seed.name,
          active: true,
          path: "/app/api/garden/plant",
          body: { idx: idxs[0], plant: seed.plant },
          clear: true,
          after: gardenAfter,
          done: (result) => done(result, "🌱 Planted " + seed.name + "."),
        };
      }
      if (!tiles.length) return null;
      if (gardenMode === "water") {
        const living = tiles.filter(waterable);
        if (!living.length) return null;
        const watered = living.map((t) => t.idx);
        return {
          label: "Water " + living.length,
          active: true,
          path: "/app/api/garden/water",
          body: { idxs: watered },
          clear: true,
          after(result) {
            for (const idx of watered) waterFrom.set(idx, soilColor(tileAt(idx)));
            window.setTimeout(() => waterFrom.clear(), 1500);
            gardenAfter(result);
          },
          done: (result) => done(result, "💧 Watered " + plural(living.length, "plant") + "."),
        };
      }
      const t = tiles[0];
      const what = t.emoji + " " + t.name;
      if (gardenMode === "harvest") {
        if (t.state !== "ripe") return { label: "Not ripe yet", active: false };
        return {
          label: "Harvest " + what,
          active: true,
          path: "/app/api/garden/harvest",
          body: { idx: t.idx },
          clear: true,
          after: gardenAfter,
          done: (result) => done(result, "🧺 Harvested " + t.name + "."),
        };
      }
      // Clearing a living plant takes a second press (a dead one just goes).
      const alive = t.state !== "dead";
      const request = {
        path: "/app/api/garden/clear",
        body: { idx: t.idx },
        clear: true,
        after: gardenAfter,
        done: (result) => done(result, "🧹 Cleared " + t.name + "."),
      };
      if (alive && gardenClearOk !== t.idx) {
        return {
          label: "Clear " + what + " (it's alive)",
          active: true,
          confirm() {
            gardenClearOk = t.idx;
            haptic("select");
            updateBottom();
          },
        };
      }
      return { ...request, label: alive ? "Tap again to clear " + t.name + " for good" : "Clear " + what, active: true };
    }
    if (selected.kind === "plot") {
      const mine = g.personal;
      if (selected.how === "share") {
        if (!mine.canShare) return { label: "Already shared today", active: false };
        return {
          label: "Share your garden to the chat",
          active: true,
          path: "/app/api/garden/share",
          body: {},
          clear: true,
          after: gardenAfter,
          done: (result) => done(result, "📣 Shared your garden."),
        };
      }
      const next = mine.nextPlot;
      if (!next) return { label: "Your plot is as big as it gets", active: false };
      if (state.balance < next.price) return { label: "Not enough beans", active: false };
      return {
        label: "Expand to " + next.size + "×" + next.size + " for " + beans(next.price),
        active: true,
        path: "/app/api/garden/buy",
        body: { plot: true },
        clear: true,
        after: gardenAfter,
        done: (result) => done(result, "🧱 Your plot is " + next.size + "×" + next.size + " now."),
      };
    }
    if (selected.kind === "seed") {
      const shop = g.shop.find((p) => p.plant === selected.plant);
      if (!shop) return null;
      if (!shop.inSeason) return { label: "Out of season", active: false };
      if (shop.held + seedCount > SEED_MAX_HELD) return { label: "You can hold " + SEED_MAX_HELD + " at most", active: false };
      const cost = shop.price * seedCount;
      if (state.balance < cost) return { label: "Not enough beans", active: false };
      return {
        label: "Buy " + seedCount + " " + shop.name + " " + (seedCount === 1 ? "seed" : "seeds") + " for " + beans(cost),
        active: true,
        path: "/app/api/garden/buy",
        body: { plant: shop.plant, count: seedCount },
        clear: false, // stays selected, so buying a few is a few taps
        after: gardenAfter,
        done: (result) => done(result, shop.emoji + " Bought " + seedCount + " " + shop.name + " seeds."),
      };
    }
    // Produce from the pantry: sell it, feed it to a pet, or donate it.
    const item = g.pantry.find((i) => i.id === selected.id);
    if (!item) return null;
    const what = item.emoji + " " + item.name;
    const pet = item.food > 0 ? state.pets.find((p) => p.id === selected.how) : null;
    if (pet) {
      return {
        label: "Feed " + what + " to " + pet.name,
        active: true,
        path: "/app/api/feed",
        body: { produceId: item.id, petId: pet.id },
        clear: true,
        after: () => (gardenStale = true),
        done: (result) => done(result, "🍽️ " + pet.name + " ate it."),
      };
    }
    if (selected.how === "donate" && canDonateFish()) {
      return { ...donateAction(what, { produceId: item.id }), after: () => (gardenStale = true) };
    }
    // Compost: on to Our Garden in compost mode with this piece picked, where a tile takes it.
    if (selected.how === "compost" && item.fresh === "rotten") {
      return {
        label: "Compost " + what + " in Our Garden",
        active: true,
        confirm() {
          subTab.garden = "community";
          cMode = "compost";
          compostItem = "p:" + item.id;
          cPicks.clear();
          selected = null;
          haptic("select");
          render();
          window.scrollTo(0, 0);
        },
      };
    }
    return {
      label: "Sell " + what + " for " + beans(item.price),
      active: true,
      path: "/app/api/garden/sell",
      body: { produceId: item.id },
      clear: true,
      after: gardenAfter,
      done: (result) => done(result, "Sold " + what + " for " + beans(item.price) + "."),
    };
  }

  // The shop: only what's in season, in catalog order. The rest turn up when their season (or holiday) comes round.
  function renderSeeds() {
    const inSeason = gardenData.shop.filter((p) => p.inSeason);
    $("seed-shop").replaceChildren(
      ...(inSeason.length
        ? inSeason.map((p) =>
            row({
              key: "seed:" + p.plant,
              emoji: p.emoji,
              title: p.name,
              sub: "Grows in " + plural(p.growDays, "day") + " · " + (p.harvest || "Decorative · hardy"),
              sub2: p.held > 0 ? "You have " + p.held : undefined,
              price: beans(p.price),
              fullPrice: p.fullPrice === null ? undefined : p.fullPrice,
              dim: state.balance < p.price,
              label: p.name + " seeds for " + beans(p.price) + saleLabel(p.fullPrice),
            })
          )
        : [el("li", "empty", "Nothing is in season right now. Check back soon. 🌱")])
    );
  }

  // The pantry: what's been picked, oldest first, with the same freshness marks as the bucket.
  function renderPantry() {
    const pantry = gardenData.pantry;
    $("pantry-count").textContent = pantry.length ? "· " + pantry.length.toLocaleString("en-US") : "";
    $("pantry-empty").hidden = pantry.length > 0;
    $("pantry").hidden = pantry.length === 0;
    $("pantry").replaceChildren(
      ...pantry.map((item) =>
        row({
          key: "produce:" + item.id,
          emoji: item.emoji,
          title: item.name,
          sub: freshMark(item) ? freshMark(item) : undefined,
          price: beans(item.price),
          label: "Sell " + item.name + " for " + beans(item.price),
        })
      )
    );
  }

  // ---- The notice (confirmations and errors) ----

  function showNotice(text, isError) {
    const notice = $("notice");
    setTextKeepingBeans(notice, text);
    notice.classList.toggle("error", isError);
    notice.setAttribute("role", isError ? "alert" : "status");
    notice.hidden = false;
    window.clearTimeout(noticeTimer);
    // A long confirmation (a sale that also paid down a fine) stays up long enough to read, too.
    const ms = Math.max(isError ? ERROR_NOTICE_MS : NOTICE_MS, 1500 + text.length * NOTICE_MS_PER_CHAR);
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
    cooler: {
      emoji: "🧊",
      pitch: "fish keep longer",
      tiers: [
        { name: "Bucket", price: 0, rate: 1, pitch: "fish spoil at the usual speed" },
        { name: "Cooler", price: 50, rate: 0.5, pitch: "fish spoil half as fast" },
        { name: "Ice chest", price: 200, rate: 0.25, pitch: "fish spoil a quarter as fast" },
        { name: "Deep freezer", price: 600, rate: 0, pitch: "fish never spoil" },
      ],
    },
    // effect: legal casts a day. Each tier has its own pitch, which the state sends as next.pitch.
    license: {
      emoji: "📜",
      pitch: "more casts a day",
      tiers: [
        { name: "Basic license", price: 0, effect: 1, pitch: "1 cast a day" },
        { name: "Fishing license", price: 250, effect: 2, pitch: "2 casts a day" },
        { name: "Angler's license", price: 1000, effect: 3, pitch: "3 casts a day" },
        { name: "Master angler's license", price: 3000, effect: 4, pitch: "4 casts a day" },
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
  const MOCK_WORM_MAX = 5;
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
      items: [["minnow", "🐟", "under 1 lb"], ["sunfish", "🐠", "under 1 lb"], ["perch", "🐟", "under 1 lb"], ["trout", "🐟", "1-5 lb"], ["bass", "🐟", "1-5 lb"], ["walleye", "🐟", "1-5 lb"], ["flounder", "🐟", "1-5 lb"]],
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
      reward: "Rare fish turn up more often",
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
      reward: "Case holders sell fish for 10% more",
      kind: "fish",
      items: [["goldfish", "🐠", "under 5 lb"], ["blobfish", "🫠", "1-5 lb"], ["koi", "🎏", "5-15 lb"], ["electric eel", "⚡", "15-40 lb"], ["alligator gar", "🐊", "40-100 lb"], ["coelacanth", "🦴", "100-300 lb"]],
    },
    { id: "legends", emoji: "🦈", name: "Hall of Legends", reward: "The holder collects 🫘25 a day, and the store gets their name", kind: "fish", items: [["megalodon", "🦈", "40+ lb"]] },
    {
      id: "junk_drawer",
      emoji: "🗑️",
      name: "Junk Drawer",
      reward: "The store buys junk for 🫘5",
      kind: "junk",
      items: [
        ["an old boot", "🥾"], ["a soggy sock", "🧦"], ["a bald tire", "🛞"], ["someone's dentures", "🦷"], ["a single AirPod", "🎧"],
        ["a shopping cart", "🛒"], ["a Bluetooth speaker, still playing Nickelback", "🔊"], ["a parking ticket with your name on it", "🎫"], ["a Live Laugh Love sign", "🪧"],
        ["a dead vape", "💨"], ["an unopened can of Natty Light", "🍺"], ["a Blockbuster membership card", "📼"], ["a rubber duck", "🦆"],
        ["a clump of seaweed", "🌿"], ["a traffic cone", "🚧"],
      ],
    },
    // Donated by handing over a piece of produce from the pantry (kind "produce": the item is the plant id).
    {
      id: "harvest_basket",
      emoji: "🧺",
      name: "Harvest Basket",
      reward: "Seeds cost 🫘1 less",
      kind: "produce",
      items: [
        ["lettuce", "🥬"], ["carrot", "🥕"], ["potato", "🥔"], ["onion", "🧅"], ["garlic", "🧄"], ["herbs", "🌿"], ["tulip", "🌷"], ["rose", "🌹"],
        ["broccoli", "🥦"], ["strawberry", "🍓"], ["peas", "🫛"], ["tomato", "🍅"], ["corn", "🌽"], ["pepper", "🌶️"], ["watermelon", "🍉"],
        ["sunflower", "🌻"], ["pumpkin", "🎃"], ["apple", "🍎"],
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

  // A cross-section of src/awards.ts: the one title Galen holds and the other public ones he doesn't (Sam holds one, nobody
  // the other), some trophies earned and some not, a chat-first someone else holds, and two secrets.
  const MOCK_TROPHIES = [
    { id: "title:most_decorated", emoji: "👑", name: "Most Decorated", blurb: "Have more trophies than anyone in the chat. Yours only while you lead", title: true, takenBy: "Sam", group: "title" },
    { id: "title:head_curator", emoji: "🏛️", name: "Head Curator", blurb: "Have the most museum cases credited to you. Yours only while you lead", title: true, group: "title" },
    { id: "title:top_gardener", emoji: "🧑‍🌾", name: "Top Gardener", blurb: "Harvest the most this month. Yours only while you lead", title: true, takenBy: "Kyle", group: "title" },
    { id: "title:pets_favorite", emoji: "🐾", name: "Pet's Favorite", blurb: "Feed the pets the most this month. Yours only while you lead", title: true, earned: true, group: "title" },
    { id: "title:most_wanted", emoji: "🦹", name: "Most Wanted", blurb: "Have the highest heat in the chat. Yours only while it lasts", title: true, takenBy: "Someone", group: "title" },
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
    { id: "green_thumb", emoji: "🌱", name: "Green Thumb", blurb: "Harvest your first crop", group: "garden" },
    { id: "bumper_crop", emoji: "🧺", name: "Bumper Crop", blurb: "Harvest 100 crops", group: "garden" },
    { id: "brown_thumb", emoji: "🍂", name: "Brown Thumb", blurb: "Lose a plant to neglect", group: "garden", earned: true, earnedAt: 1763600000 },
    { id: "deck_the_halls", emoji: "🎄", name: "Deck the Halls", blurb: "Plant a holiday plant", group: "garden" },
    { id: "designated_driver", emoji: "❔", name: "???", blurb: "A secret", secret: true },
    { id: "self_incriminating", emoji: "❔", name: "???", blurb: "A secret", secret: true },
    { id: "nurse", emoji: "💊", name: "Nurse", blurb: "Cure a sick pet", group: "pet", earned: true, earnedAt: 1763800000 },
    { id: "paramedic", emoji: "🚑", name: "Paramedic", blurb: "Cure a poisoned pet", group: "pet" },
    { id: "food_critic", emoji: "❔", name: "???", blurb: "A secret", secret: true, group: "pet" },
    { id: "patron_of_the_arts", emoji: "🎟️", name: "Patron of the Arts", blurb: "Donate to the museum" },
    { id: "curator", emoji: "🖼️", name: "Curator", blurb: "Fill or upgrade 10 museum cases" },
  ];

  const MOCK_LEADERBOARD = [
    { name: "Kyle", flair: "🏆", species: "pike", emoji: "🐟", weight: 38.2 },
    { name: "Sam", flair: null, species: "salmon", emoji: "🐟", weight: 14.1 },
    { name: "Galen", flair: "🎣", species: "catfish", emoji: "🐟", weight: 11.0, me: true },
  ];

  // The museum's lawless side (src/awards.ts, slice 6). 🦹 Most Wanted is live, like any title (&mostwanted=1). The
  // lawless trophies (&lawless=1, or with &bm=1): a few earned, a secret earned and two still secret, the two private ones
  // (one earned), and the first-arrest honor someone else got first. &lawless=locked has none earned yet.
  const MOCK_MOST_WANTED = {
    id: "title:most_wanted", emoji: "🦹", name: "Most Wanted", blurb: "Have the highest heat in the chat. Yours only while it lasts", title: true, earned: true, group: "title",
  };
  const MOCK_LAWLESS = [
    { id: "moonlighter", emoji: "🌙", name: "Moonlighter", blurb: "Fish past your license", earned: true, earnedAt: mockNow - 9 * DAY },
    { id: "lying_low", emoji: "🤫", name: "Lying Low", blurb: "Poach and stay quiet until the warden loses your trail" },
    { id: "ghost", emoji: "🫥", name: "Ghost", blurb: "Lose the warden's trail 10 times" },
    { id: "plain_sight", emoji: "🕶️", name: "Hiding in Plain Sight", blurb: "Send 20 messages while hot and never get caught" },
    { id: "contraband", emoji: "🐟", name: "Contraband", blurb: "Poach a fish of 100 lb or more", earned: true, earnedAt: mockNow - 2 * DAY, detail: "a 141.6 lb tuna" },
    { id: "hot_goods", emoji: "🧥", name: "Hot Goods", blurb: "Fence a fish while hot and get away with it", earned: true, earnedAt: mockNow - 2 * DAY },
    { id: "destroy_evidence", emoji: "🍽️", name: "Destroy the Evidence", blurb: "Feed a poached fish to a pet" },
    { id: "loose_lips", emoji: "🗣️", name: "Loose Lips", blurb: "Get arrested for talking about fish", secret: true },
    { id: "couldnt_help_it", emoji: "💬", name: "Couldn't Help It", blurb: "Get arrested within 10 minutes of poaching", secret: true, earned: true, earnedAt: mockNow - 5 * DAY },
    { id: "clean_getaway", emoji: "🏃", name: "Clean Getaway", blurb: "Run from the warden and make it", earned: true, earnedAt: mockNow - 5 * DAY },
    { id: "fugitive", emoji: "🚨", name: "Fugitive", blurb: "Get caught again while on the run", secret: true },
    { id: "paid_in_full", emoji: "🧾", name: "Paid in Full", blurb: "Pay off a fine through your sales" },
    { id: "usual_suspect", emoji: "🚔", name: "Usual Suspect", blurb: "Get busted 3 times" },
    { id: "rap_sheet", emoji: "📇", name: "Rap Sheet", blurb: "Get busted 10 times" },
    { id: "reformed", emoji: "😇", name: "Reformed", blurb: "Go 30 fishing days clean after a bust" },
    { id: "snitch", emoji: "🐀", name: "Snitch", blurb: "A tip of yours led to an arrest", earned: true, earnedAt: mockNow - 1 * DAY },
    { id: "prank_caller", emoji: "📟", name: "Prank Caller", blurb: "File 3 false reports" },
    { id: "long_arm", emoji: "🥇", name: "The Long Arm of the Law", blurb: "Be the chat's first arrest", takenBy: "Dan" },
    { id: "cold_blooded", emoji: "☠️", name: "Cold Blooded", blurb: "A pet you poisoned died", earned: true, earnedAt: mockNow - 3 * DAY },
    { id: "pulled_through", emoji: "🩺", name: "Pulled Through", blurb: "A pet you poisoned survived" },
  ];
  // The 🚨 Crime blotter (anonymous totals, as GET /app/api/museum sends them) and the 🗄️ Evidence room (seized fish, newest
  // first, with who they were seized from).
  const MOCK_BLOTTER = {
    month: { poached: 14, stolen: 3, arrests: 4, getaways: 1, tips: 6, fines: 380, poisoned: 1 },
    allTime: { poached: 52, stolen: 9, arrests: 15, getaways: 4, tips: 21, fines: 1_240, poisoned: 3 },
    hottestTier: "Most wanted",
    publicEnemy: { month: "2026-10", crimes: 17, poached: 11, stolen: 2, arrests: 3 },
  };
  const MOCK_EVIDENCE = [
    { species: "pike", emoji: "🐟", weight: 32.1, from: "Dan", at: mockNow - 1 * DAY },
    { species: "tuna", emoji: "🐟", weight: 141.6, from: "Dan", at: mockNow - 1 * DAY },
    { species: "koi", emoji: "🎏", weight: 9.4, from: "Marguerite-Anne", at: mockNow - 6 * DAY },
    { species: "catfish", emoji: "🐟", weight: 12.8, from: "Kyle", at: mockNow - 13 * DAY },
  ];
  // &blotter and &evidence: on with &bm=1 unless 0, or on their own with 1.
  const mockPublicLawless = (name) => params.get(name) === "1" || (MOCK_BM && params.get(name) !== "0");

  // The lawless group as the server sends it: an unearned secret is "???", and with "locked" nothing is earned yet.
  function mockLawlessTrophies() {
    const lawless = params.get("lawless");
    const mode = lawless === "locked" ? "locked" : lawless === "1" || (MOCK_BM && lawless !== "0") ? "earned" : "off";
    if (mode === "off") return [];
    return MOCK_LAWLESS.map((t) => {
      const earned = mode === "earned" && t.earned === true;
      const hidden = t.secret === true && !earned;
      return {
        ...t,
        emoji: hidden ? "❔" : t.emoji,
        name: hidden ? "???" : t.name,
        blurb: hidden ? "A secret" : t.blurb,
        earned,
        earnedAt: earned ? t.earnedAt : null,
        detail: earned ? t.detail || null : null,
        group: "lawless",
      };
    });
  }

  // The warden's words, as the server sends them in the state (HOT_LINE, NOTICE_LINES and NUDGE_LINES in
  // src/warden-lines.ts, with {amount} filled in). The page never makes these up itself.
  const MOCK_HOT_LINE = "🚨 The game warden is looking for you.";
  const MOCK_NOTICES = {
    intro: "🕶️ The shopkeeper leans in: \"That last one was past your license. Nobody saw. This time. I know a guy.\"",
    trail_lost: "🌅 The warden lost your trail.",
    tip_paid: "📞 Your tip checked out. The warden sends 🫘50.",
    false_report: "📞 The warden found nothing. Filing a false report cost you 🫘10.",
    false_report_broke: "📞 The warden found nothing. You'd owe 🫘10, but your pockets are empty.",
    recovered: "🎣 The warden got your 32.1 lb pike back.",
  };
  const MOCK_NUDGE = "🎣 The fish are still biting.";

  // The Black Market (&bm=1). Each Stash fish carries the General Store's price for it (store), and the fence pays that
  // times a heat factor and today's demand, rounded, at least 🫘1, like fencePrice in src/warden-math.ts. The page never
  // sees heat, so the mock just uses one factor while "eager" and another without. FENCE_LINES, FEED_LINES and
  // MUSTACHE_ITEM are the server's (src/warden-lines.ts, src/gear.ts).
  const MOCK_BM = params.get("bm") === "1" || params.get("market") === "1";
  const MOCK_FENCE = { HEAT_EAGER: 1.35, HEAT_CALM: 1.1, DEMAND_STEP: 0.1, DEMAND_FLOOR: 0.7 };
  const MOCK_FENCE_LINES = {
    eager: "The fence is eager to move these.",
    slow: "The fence is paying less today. Somebody's been selling.",
    caught: "🚔 The warden was waiting at the fence.",
    held: "The fence won't touch what you stole while the warden is looking for you. Take those out and try again.",
  };
  const MOCK_FEED_LINE = "🍽️ {pet} ate the evidence.";
  const MOCK_MUSTACHE = { price: 15, messages: 5 };
  const MOCK_MEDICINE = { price: 50, max: 3 };
  const MOCK_POISON = { price: 30 };
  const MOCK_STASH = [
    { id: 41, species: "tuna", emoji: "🐟", weight: 141.6, store: 54, daysHeld: 0.2 },
    { id: 43, species: "pike", emoji: "🐟", weight: 32.1, store: 12, daysHeld: 1.1 },
    { id: 47, species: "koi", emoji: "🎏", weight: 9.4, store: 10, daysHeld: 0.4 },
  ];
  // &stolen=1: one more, taken off someone's dock. The fence holds it while the viewer is hot (&hot=1).
  const MOCK_STOLEN = { id: 49, species: "bass", emoji: "🐟", weight: 14.2, store: 9, daysHeld: 0.1, stolen: true };
  // &sick=1 makes Bluey sick (a 💊 chip on the Medicine row); medicine clears it, once.
  const MOCK_PETS = [
    { id: 3, name: "Bluey", emoji: "🐶" },
    { id: 5, name: "Mochi", emoji: "🐱" },
  ];

  // The tip line (&tip=1|used|nofish|alone|off): the people on the leaderboard but the viewer, fished-today ones first, and TIP_ANSWER from
  // src/warden-lines.ts, the one answer the server ever gives a tip. One long name, to check the dropdown copes.
  const MOCK_TIP_CANDIDATES = [
    { id: 101, name: "Kyle", fishedToday: true },
    { id: 104, name: "Marguerite-Anne", fishedToday: true },
    { id: 105, name: "Priya", fishedToday: true },
    { id: 106, name: "Tomasz", fishedToday: true },
    { id: 102, name: "Sam", fishedToday: false },
    { id: 103, name: "Dan", fishedToday: false },
    { id: 107, name: "Wren", fishedToday: false },
    { id: 108, name: "Odalys", fishedToday: false },
    { id: 109, name: "Beau", fishedToday: false },
    { id: 110, name: "Ines", fishedToday: false },
    { id: 111, name: "Hollis", fishedToday: false },
    { id: 112, name: "Zed", fishedToday: false },
  ];
  const MOCK_TIP_ANSWER = "The warden will look into it.";
  const MOCK_TIP_SELF = 100; // the viewer's own id, for the SELF error
  const MOCK_TIP_START = { used: "used", nofish: "nofish", alone: "alone", off: "off", 0: "off" };

  // ---- Mock garden ----

  // The plant catalog from src/garden-plants.ts, trimmed to what the faked garden needs (the page can't import server code):
  // [id, name, kind, stages, seed price, grow days, seasons ("all" or a list), thirst days, harvest or null, value, keep days, pet food].
  // A harvest is [emoji, min, max, regrow days or null, max harvests or null]. holiday is the window text, active in the mock when set.
  const MOCK_PLANT_ROWS = [
    ["lettuce", "Lettuce", "vegetable", ["🌱", "🥬"], 2, 2, "all", 7, ["🥬", 1, 1, null, null], 4, [2, 5], 6],
    ["carrot", "Carrot", "vegetable", ["🌱", "🌿", "🥕"], 3, 3, "all", 7, ["🥕", 1, 2, null, null], 4, [5, 14], 10],
    ["potato", "Potato", "vegetable", ["🌱", "🌿", "🥔"], 4, 5, "all", 7, ["🥔", 2, 3, null, null], 3, [7, 21], 12],
    ["onion", "Onion", "vegetable", ["🌱", "🌿", "🧅"], 4, 6, "all", 7, ["🧅", 1, 2, null, null], 5, [7, 21], 0],
    ["garlic", "Garlic", "vegetable", ["🌱", "🌿", "🧄"], 5, 8, "all", 7, ["🧄", 2, 4, null, null], 4, [7, 21], 0],
    ["herbs", "Herbs", "herb", ["🌱", "🌿"], 8, 4, "all", 7, ["🌿", 1, 1, 3, 10], 3, [2, 5], 4],
    ["tulip", "Tulip", "flower", ["🌱", "🌿", "🌷"], 4, 5, "all", 7, ["🌷", 1, 1, null, null], 8, [3, 7], 0],
    ["rose", "Rose", "flower", ["🌱", "🌿", "🌹"], 12, 10, "all", 7, ["🌹", 1, 1, 5, 8], 8, [3, 7], 0],
    ["daisy", "Daisy", "flower", ["🌱", "🌿", "🌼"], 2, 4, "all", 14, null, 0, [0, 0], 0],
    ["cactus", "Cactus", "tree", ["🌱", "🌵"], 10, 14, "all", 28, null, 0, [0, 0], 0],
    ["tree", "Tree", "tree", ["🌱", "🌿", "🌳"], 20, 21, "all", 21, null, 0, [0, 0], 0],
    ["broccoli", "Broccoli", "vegetable", ["🌱", "🌿", "🥦"], 5, 6, ["winter"], 7, ["🥦", 1, 1, null, null], 9, [4, 10], 10],
    ["evergreen", "Evergreen", "tree", ["🌱", "🌿", "🌲"], 15, 14, ["winter"], 21, null, 0, [0, 0], 0],
    ["strawberry", "Strawberry", "fruit", ["🌱", "🌿", "🍓"], 15, 8, ["spring"], 7, ["🍓", 2, 3, 4, 8], 3, [2, 5], 6],
    ["peas", "Peas", "vegetable", ["🌱", "🌿", "🫛"], 10, 6, ["spring"], 7, ["🫛", 2, 2, 3, 6], 3, [3, 7], 6],
    ["cherry_blossom", "Cherry blossom", "tree", ["🌱", "🌿", "🌸"], 20, 21, ["spring"], 21, null, 0, [0, 0], 0],
    ["tomato", "Tomato", "fruit", ["🌱", "🌿", "🍅"], 15, 8, ["summer"], 7, ["🍅", 2, 2, 4, 8], 4, [3, 8], 8],
    ["corn", "Corn", "vegetable", ["🌱", "🌿", "🌽"], 6, 9, ["summer"], 7, ["🌽", 1, 2, null, null], 8, [4, 10], 12],
    ["pepper", "Pepper", "vegetable", ["🌱", "🌿", "🌶️"], 12, 8, ["summer"], 7, ["🌶️", 1, 2, 4, 8], 5, [5, 12], 0],
    ["watermelon", "Watermelon", "fruit", ["🌱", "🌿", "🍉"], 25, 14, ["summer"], 7, ["🍉", 1, 1, null, null], 50, [7, 21], 25],
    ["sunflower", "Sunflower", "flower", ["🌱", "🌿", "🌻"], 6, 10, ["summer"], 7, ["🌻", 1, 1, null, null], 15, [4, 10], 0],
    ["pumpkin", "Pumpkin", "vegetable", ["🌱", "🌿", "🎃"], 20, 14, ["fall"], 7, ["🎃", 1, 1, null, null], 45, [14, 45], 25],
    ["apple", "Apple tree", "fruit", ["🌱", "🌿", "🌳", "🍎"], 40, 21, ["fall"], 7, ["🍎", 3, 5, 7, 10], 4, [7, 21], 10],
    ["holiday_tree", "Holiday tree", "tree", ["🌱", "🎄"], 15, 7, [], 14, null, 0, [0, 0], 0, "Dec 1–31", true],
    ["shamrock", "Shamrock", "flower", ["🌱", "☘️"], 5, 3, [], 14, null, 0, [0, 0], 0, "Mar 1–17", false],
  ];
  const MOCK_PLANTS = MOCK_PLANT_ROWS.map(([id, name, kind, stages, seed, grow, seasons, thirst, harvest, value, keep, petFood, holiday, holidayOn]) => ({
    id, name, kind, stages, seed, grow, seasons, thirst, value, keep, petFood,
    harvest: harvest ? { produce: harvest[0], min: harvest[1], max: harvest[2], regrow: harvest[3], maxHarvests: harvest[4] } : null,
    holiday: holiday || null,
    holidayOn: holidayOn === true,
  }));
  const mockPlant = (id) => MOCK_PLANTS.find((p) => p.id === id);
  const MOCK_SEASONS = ["winter", "spring", "summer", "fall"];
  const MOCK_PLOTS = [
    { size: 3, price: 0 },
    { size: 4, price: 150 },
    { size: 5, price: 600 },
    { size: 6, price: 2000 },
  ];

  // Whether a plant can be bought and planted in the mock's season.
  function mockInSeason(plant) {
    if (plant.holiday) return plant.holidayOn;
    return plant.seasons === "all" || plant.seasons.includes(mock.garden.season);
  }

  // "🥕 ×1–2" or "🌿 ×1 every 3 days", as the shop's harvest summary.
  function mockHarvestText(plant) {
    const h = plant.harvest;
    if (!h) return null;
    const count = h.min === h.max ? "×" + h.min : "×" + h.min + "–" + h.max;
    return h.produce + " " + count + (h.regrow ? " every " + h.regrow + " days" : "");
  }

  // A tile as the API sends it. A tile in the mock keeps { plant, state, moisture, progress }; the stage follows them.
  function mockTileView(idx, tile) {
    const plant = mockPlant(tile.plant);
    const last = plant.stages.length - 1;
    const ripe = tile.state === "ripe" || (tile.mature && tile.state === "growing");
    const stage = ripe ? last : Math.min(last - 1, Math.floor(tile.progress * last));
    const emoji = tile.state === "dead" ? "🍂" : tile.state === "wilted" ? "🥀" : plant.stages[stage];
    return { idx, plant: plant.id, name: plant.name, emoji, state: tile.state, stage, moisture: tile.moisture, progress: tile.progress };
  }

  // A pantry item's band by age: fresh, ripe or rotten (one flag of the mock row), and what it sells for and feeds. Community
  // produce sells for three times the plant's value (COMMUNITY.VALUE_MULTIPLIER), a personal plot's at the value.
  function mockPantryView(item) {
    const plant = mockPlant(item.plant);
    const value = plant.value * (item.personal ? 1 : 3);
    const price = item.band === "fresh" ? value : item.band === "ripe" ? Math.max(1, Math.floor(value * 0.6)) : 1;
    const food = plant.petFood === 0 ? 0 : item.band === "fresh" ? plant.petFood : item.band === "ripe" ? Math.max(1, Math.ceil(plant.petFood * 0.6)) : 1;
    return { id: item.id, plant: plant.id, name: plant.name, emoji: plant.harvest.produce, band: item.band, price, food };
  }

  // The garden's mock state, from the switches. Tiles are by index on a size x size grid.
  function mockGardenStart() {
    const tier = mockCount("plot", 0, MOCK_PLOTS.length - 1);
    const season = MOCK_SEASONS.includes(params.get("season")) ? params.get("season") : "winter";
    const bare = params.get("garden") === "empty";
    const tiles = bare
      ? {}
      : {
          0: { plant: "carrot", state: "growing", moisture: 0.8, progress: 0.5 },
          1: { plant: "lettuce", state: "ripe", moisture: 0.35, progress: 1 },
          2: { plant: "tulip", state: "thirsty", moisture: 0, progress: 0.6 },
          3: { plant: "broccoli", state: "growing", moisture: 1, progress: 0.15 },
          4: { plant: "rose", state: "wilted", moisture: 0, progress: 0.5 },
          5: { plant: "daisy", state: "dead", moisture: 0, progress: 0.3 },
          6: { plant: "tomato", state: "dormant", moisture: 0.5, progress: 0.4 },
          7: { plant: "holiday_tree", state: "growing", moisture: 0.9, progress: 1, mature: true },
        };
    const noSeeds = params.get("seeds") === "0";
    const noPantry = params.get("pantry") === "0";
    return {
      on: params.get("garden") !== "off",
      tier,
      season,
      tiles,
      seeds: noSeeds ? {} : { carrot: 3, lettuce: 2, tulip: 1 },
      pantry: noPantry
        ? []
        : [
            { id: 1, plant: "lettuce", band: "rotten" },
            { id: 2, plant: "potato", band: "ripe" },
            { id: 3, plant: "carrot", band: "fresh" },
            { id: 4, plant: "garlic", band: "fresh" },
            { id: 5, plant: "carrot", band: "fresh" },
          ],
      nextId: 100,
      shared: params.get("shared") === "1",
      plotsOpen: Number(params.get("land")) === 8 || params.get("plots") === "1",
      community: mockCommunityStart(),
    };
  }

  // ---- Mock Our Garden ----

  const MOCK_BANDS = ["depleted", "tired", "neutral", "good", "rich"];
  const MOCK_BAND_SCORE = { rich: 85, good: 66, neutral: 50, tired: 33, depleted: 12 };
  const mockBump = (band, by) => MOCK_BANDS[Math.min(MOCK_BANDS.length - 1, Math.max(0, MOCK_BANDS.indexOf(band) + by))];
  const MOCK_MY_ID = 1;
  const MOCK_CAN_SIZE = 3;
  const MOCK_CAN_SECONDS = 30 * 60;
  // Plants of your own at once, by the land's size (PLANTS_BY_SIZE on the server).
  const mockMaxPlants = (size) => (size >= 8 ? 4 : 3);
  const MOCK_MOODS = {
    thriving: "🌱 Our garden is thriving",
    healthy: "🌿 Our garden is healthy",
    needs_love: "🌾 Our garden could use some love",
    struggling: "🥀 Our garden is struggling. A little care will bring it back",
  };

  // Our Garden's fixture: 8x8 cells (&land=4|6|8 shows the top-left 4, 6 or 8 square), several planters, every state and every
  // soil band, plants that belong to the garden (🌍), a grace window (Ann's lettuce, and your own tomato) and one past it
  // (Bob's carrot), and a can with &can=0..3 waterings in it (2 by default; the ones used come back after 30 minutes).
  // Soil stays a band here, as on the server. A mock plant never ages.
  function mockCommunityStart() {
    const now = Math.floor(Date.now() / 1000);
    const hour = 3600;
    const land = Number(params.get("land"));
    const ann = { planterId: 11, planterName: "Ann" };
    const bob = { planterId: 12, planterName: "Bob" };
    const me = { planterId: MOCK_MY_ID, planterName: "Galen" };
    const wild = { planterId: null, planterName: "" };
    const cells = {};
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) cells[row + "," + col] = mockEmptyCell(MOCK_BANDS[(row * 2 + col * 3 + 1) % 5]);
    }
    const put = (key, plant, state, moisture, progress, soil, owner, extra) => {
      Object.assign(cells[key], { plant, state, moisture, progress, soil, graceEndsAt: null, established: false, garden: false, harvests: 0 }, owner, extra);
    };
    put("0,0", "carrot", "growing", 0.8, 0.5, "rich", ann);
    put("0,1", "lettuce", "ripe", 0.35, 1, "good", ann, { graceEndsAt: now + 3 * hour });
    put("0,2", "tomato", "ripe", 0.6, 1, "neutral", me, { graceEndsAt: now + 5 * hour });
    put("0,3", "tulip", "thirsty", 0, 0.6, "tired", bob);
    put("1,0", "rose", "wilted", 0, 0.5, "depleted", bob);
    put("1,1", "daisy", "dead", 0, 0.3, "tired", ann);
    put("1,2", "lettuce", "ripe", 0.5, 1, "rich", ann, { garden: true, established: true });
    put("1,3", "herbs", "growing", 0.9, 0.3, "good", wild, { garden: true, established: true });
    put("2,0", "broccoli", "growing", 1.3, 0.15, "neutral", me);
    put("2,1", "tomato", "dormant", 0.5, 0.4, "good", ann);
    put("2,2", "apple", "growing", 0.7, 0.6, "rich", bob, { established: true });
    put("4,1", "carrot", "ripe", 0.4, 1, "tired", bob, { graceEndsAt: now - 2 * hour });
    put("4,3", "potato", "thirsty", 0, 0.5, "neutral", bob);
    put("6,6", "onion", "growing", 0.7, 0.4, "good", me);
    put("5,2", "garlic", "growing", 0.8, 0.3, "good", wild, { garden: true, established: true });
    cells["2,3"].soil = "tired";
    cells["3,0"].soil = "depleted";
    cells["3,1"].soil = "neutral";
    cells["3,2"].soil = "good";
    cells["3,3"].soil = "rich";
    // The can: each use comes back 30 minutes after it was made.
    const used = [now - 18 * 60, now - 5 * 60, now - 60].slice(0, MOCK_CAN_SIZE - mockCount("can", 2, MOCK_CAN_SIZE));
    return { size: [4, 6, 8].includes(land) ? land : 6, cells, usedAt: used, lastLine: "Ann watered the garden. Thank you! 💧" };
  }

  function mockEmptyCell(soil) {
    return { plant: null, state: "empty", moisture: 0, progress: 0, soil, planterId: null, planterName: "", garden: false, graceEndsAt: null, established: false, harvests: 0 };
  }

  function mockCanState(usedAt, now) {
    const active = usedAt.filter((t) => t + MOCK_CAN_SECONDS > now);
    return { available: MOCK_CAN_SIZE - active.length, size: MOCK_CAN_SIZE, nextAt: active.length ? Math.min(...active) + MOCK_CAN_SECONDS : null };
  }

  // A tile as the API sends it, from the viewer's side (they're user MOCK_MY_ID).
  function mockCommunityTileView(row, col, cell, now) {
    if (!cell.plant) {
      return { row, col, plant: null, name: null, emoji: "🟫", state: "empty", stage: 0, moisture: 0, progress: 0, soil: cell.soil, planterId: null, planterName: null, garden: false, graceEndsAt: null, establishedAt: null, canHarvest: false, canPull: false, canPlantOver: false };
    }
    const view = mockTileView(0, cell);
    delete view.idx;
    const grace = !cell.garden && cell.graceEndsAt ? cell.graceEndsAt : null;
    const mine = cell.planterId === MOCK_MY_ID;
    const living = cell.state !== "dead";
    return {
      ...view,
      row,
      col,
      soil: cell.soil,
      planterId: cell.planterId,
      planterName: cell.planterName || null,
      garden: cell.garden,
      graceEndsAt: grace,
      establishedAt: cell.established ? now - 3 * 86400 : now + 4 * 86400,
      canHarvest: cell.state === "ripe" && (cell.garden || mine || !grace || grace <= now),
      canPull: mine || cell.state === "wilted" || cell.state === "dead",
      canPlantOver: living && cell.established && !(grace && grace > now),
    };
  }

  // The community block of GET /app/api/garden.
  function mockCommunity() {
    const cm = mock.garden.community;
    const now = Math.floor(Date.now() / 1000);
    const tiles = [];
    for (let row = 0; row < cm.size; row++) {
      for (let col = 0; col < cm.size; col++) tiles.push(mockCommunityTileView(row, col, cm.cells[row + "," + col], now));
    }
    const count = (state) => tiles.filter((t) => t.state === state).length;
    const counts = { thirsty: count("thirsty"), ripe: count("ripe"), wilting: count("wilted"), dead: count("dead") };
    const can = mockCanState(cm.usedAt, now);
    const average = tiles.reduce((sum, t) => sum + MOCK_BAND_SCORE[t.soil], 0) / tiles.length;
    const mood = average >= 62 ? "thriving" : average >= 50 ? "healthy" : average >= 38 ? "needs_love" : "struggling";
    const parts = [];
    if (counts.thirsty) parts.push("💧 " + counts.thirsty + " thirsty");
    if (counts.ripe) parts.push("✨ " + counts.ripe + " ripe");
    if (counts.wilting) parts.push("🥀 " + counts.wilting + " wilting");
    if (!parts.length) parts.push("🌼 All is well");
    const mine = tiles.filter((t) => t.planterId === MOCK_MY_ID && !t.garden && t.state !== "dead").length;
    return { size: cm.size, mood, moodLine: MOCK_MOODS[mood], statusLine: parts.join(" · "), tiles, counts, can, myPlants: mine, maxPlants: mockMaxPlants(cm.size), lastLine: cm.lastLine };
  }

  // GET /app/api/garden, and what each garden POST answers as garden.
  function mockGarden() {
    const g = mock.garden;
    const plot = MOCK_PLOTS[g.tier];
    const next = MOCK_PLOTS[g.tier + 1];
    return JSON.parse(
      JSON.stringify({
        community: mockCommunity(),
        personal: g.plotsOpen
          ? {
              tier: g.tier,
              size: plot.size,
              nextPlot: next ? { size: next.size, ...mockPriceFields(next.price) } : null,
              canShare: !g.shared,
              tiles: Object.keys(g.tiles).map((idx) => mockTileView(Number(idx), g.tiles[idx])),
            }
          : null,
        plotsOpen: g.plotsOpen,
        season: g.season,
        onSale: !!MOCK_SALE,
        seeds: Object.keys(g.seeds)
          .filter((id) => g.seeds[id] > 0)
          .map((id) => ({ plant: id, name: mockPlant(id).name, emoji: mockPlant(id).stages[mockPlant(id).stages.length - 1], count: g.seeds[id] })),
        shop: MOCK_PLANTS.map((p) => ({
          plant: p.id,
          name: p.name,
          emoji: p.stages[p.stages.length - 1],
          kind: p.kind,
          ...mockPriceFields(p.seed),
          inSeason: mockInSeason(p),
          decorative: !p.harvest,
          growDays: p.grow,
          thirstDays: p.thirst,
          seasons: p.seasons,
          holiday: p.holiday,
          harvest: mockHarvestText(p),
          held: g.seeds[p.id] || 0,
        })),
        pantry: g.pantry.map(mockPantryView),
        balance: mock.balance,
      })
    );
  }

  // The answer to a garden POST: the text, the garden after, and any trophies.
  function mockGardenReply(text, trophies) {
    return { text, garden: mockGarden(), trophies: trophies || [] };
  }

  // The garden endpoints, with the real rules (the errors are the contract's codes). Returns undefined for any other route.
  function mockGardenApi(method, path, body) {
    const fail = (status, code, message) => {
      throw new ApiError(status, code, message);
    };
    if (!mock.garden.on) {
      if (path === "/app/api/garden" || path.startsWith("/app/api/garden/")) fail(409, "GARDEN_OFF", "The garden is closed in this chat.");
      return undefined;
    }
    const g = mock.garden;
    const size = MOCK_PLOTS[g.tier].size;
    const tileFor = (idx) => (Number.isInteger(idx) ? g.tiles[idx] : undefined);
    if (method === "GET" && path === "/app/api/garden") return mockGarden();

    // Produce for a pet or the museum: take it from the pantry, and give it back if the other side refuses.
    if (method === "POST" && (path === "/app/api/feed" || path === "/app/api/donate") && body && body.produceId !== undefined) {
      const item = g.pantry.find((i) => i.id === body.produceId);
      if (!item) fail(409, "GONE", "That's already gone.");
      const view = mockPantryView(item);
      if (path === "/app/api/feed") {
        if (!mock.pets) fail(409, "PET_OFF", "Pets are off in this chat.");
        const pet = MOCK_PETS.find((p) => p.id === body.petId);
        if (!pet) fail(409, "STALE", "That pet isn't around anymore.");
        if (view.food === 0) fail(409, "WONT_EAT", pet.name + " sniffs it and walks away.");
        if (mock.fedPets.includes(pet.id)) fail(409, "COOLDOWN", pet.emoji + " " + pet.name + " is still full. Try again in 2h 40m.");
        mock.fedPets.push(pet.id);
        g.pantry.splice(g.pantry.indexOf(item), 1);
        return { text: item.band === "rotten" ? "🤢 " + pet.name + " ate it and now feels sick." : "🍖 You fed " + pet.name + " a " + view.name.toLowerCase() + "!", trophies: [] };
      }
      if (!mock.museum) fail(409, "MUSEUM_OFF", "The museum is closed in this chat.");
      if (mock.cases[item.plant]) fail(409, "HAVE_ONE", "The museum already has one of those.");
      g.pantry.splice(g.pantry.indexOf(item), 1);
      mock.cases[item.plant] = { weight: null, caughtBy: mock.firstName, donor: mock.firstName };
      const collection = MOCK_COLLECTIONS.find((c) => c.items.some(([i]) => i === item.plant));
      const completed = collection && collection.items.every(([i]) => mock.cases[i]) ? collection.name : null;
      return { label: view.emoji + " " + view.name, replaced: false, completed, beans: null, balance: null, trophies: [] };
    }
    if (method !== "POST" || !path.startsWith("/app/api/garden/")) return undefined;
    const action = path.slice("/app/api/garden/".length);
    if (action.startsWith("community/")) return mockCommunityApi(action.slice("community/".length), body);
    // Personal plots answer PLOTS_CLOSED until the community garden is at 8x8.
    if (!g.plotsOpen && (["plant", "water", "harvest", "clear", "share"].includes(action) || (action === "buy" && body && body.plot === true))) {
      fail(409, "PLOTS_CLOSED", "Personal plots open when Our Community Garden reaches 8×8.");
    }

    if (action === "buy") {
      if (body && body.plot === true) {
        const next = MOCK_PLOTS[g.tier + 1];
        if (!next) fail(409, "NOT_NEXT", "Your plot is as big as it gets.");
        const price = mockPrice(next.price);
        if (mock.balance < price) fail(409, "CANT_AFFORD", "A " + next.size + "×" + next.size + " plot costs " + beans(price) + ". You have " + beans(mock.balance) + ".");
        mock.balance -= price;
        // The same rows and columns, on the bigger grid.
        const moved = {};
        for (const idx of Object.keys(g.tiles)) moved[Math.floor(idx / size) * next.size + (idx % size)] = g.tiles[idx];
        g.tiles = moved;
        g.tier += 1;
        return mockGardenReply("🧱 Your plot is " + next.size + "×" + next.size + " now, for " + beans(price) + ".");
      }
      const plant = body ? mockPlant(body.plant) : null;
      const count = body ? body.count : 0;
      if (!plant || !Number.isInteger(count) || count < 1 || count > 5) fail(400, "BAD_REQUEST", "Pick a seed and how many (1 to 5).");
      if (!mockInSeason(plant)) fail(409, "OUT_OF_SEASON", plant.name + " isn't in season, so there's no point buying the seeds.");
      if ((g.seeds[plant.id] || 0) + count > 20) fail(409, "TOO_MANY", "You can only hold 20 " + plant.name.toLowerCase() + " seeds.");
      const price = mockPrice(plant.seed) * count;
      if (mock.balance < price) fail(409, "CANT_AFFORD", count + " seeds cost " + beans(price) + ". You have " + beans(mock.balance) + ".");
      mock.balance -= price;
      g.seeds[plant.id] = (g.seeds[plant.id] || 0) + count;
      return mockGardenReply("🌱 Bought " + count + " " + plant.name.toLowerCase() + (count === 1 ? " seed" : " seeds") + " for " + beans(price) + ". You have " + beans(mock.balance) + ".");
    }

    if (action === "plant") {
      const plant = body ? mockPlant(body.plant) : null;
      if (!plant) fail(400, "BAD_REQUEST", "Pick a seed to plant.");
      if (!Number.isInteger(body.idx) || body.idx < 0 || body.idx >= size * size) fail(409, "OFF_PLOT", "That's not on your plot.");
      if (g.tiles[body.idx]) fail(409, "OCCUPIED", "Something's already growing there.");
      if (!(g.seeds[plant.id] > 0)) fail(409, "NO_SEED", "You don't have any " + plant.name.toLowerCase() + " seeds.");
      if (!mockInSeason(plant)) fail(409, "OUT_OF_SEASON", plant.name + " can't be planted this time of year.");
      g.seeds[plant.id] -= 1;
      // A mock plant never ages, so it stays a seedling until it's cleared.
      g.tiles[body.idx] = { plant: plant.id, state: "growing", moisture: 1, progress: 0 };
      return mockGardenReply("🌱 Planted " + plant.name.toLowerCase() + ".", plant.holiday ? mockEarn("deck_the_halls") : []);
    }

    if (action === "water") {
      const idxs = body && Array.isArray(body.idxs) ? body.idxs.filter((i) => tileFor(i) && tileFor(i).state !== "dead") : [];
      if (!body || !Array.isArray(body.idxs) || body.idxs.length < 1 || body.idxs.length > 36) fail(400, "BAD_REQUEST", "Pick some plants to water.");
      for (const idx of idxs) {
        const tile = g.tiles[idx];
        if (tile.state === "dormant" || tile.moisture > 1) continue;
        // A wilted plant loses a quarter of its growth; a thirsty one just wakes up. Half a bar, from empty, up to WATER_MAX.
        if (tile.state === "wilted") tile.progress = Math.round(tile.progress * 75) / 100;
        if (tile.state !== "ripe") tile.state = "growing";
        tile.moisture = Math.min(WATER_MAX, tile.moisture + WATER_STEP);
      }
      return mockGardenReply(idxs.length ? "💧 Watered " + plural(idxs.length, "plant") + "." : "💧 Nothing there to water.");
    }

    if (action === "harvest") {
      const tile = tileFor(body && body.idx);
      if (!tile) fail(409, "EMPTY", "There's nothing planted there.");
      const plant = mockPlant(tile.plant);
      if (tile.state !== "ripe" || !plant.harvest) fail(409, "NOT_RIPE", "That isn't ripe yet.");
      const h = plant.harvest;
      const count = h.min + Math.floor(Math.random() * (h.max - h.min + 1));
      for (let n = 0; n < count; n++) g.pantry.push({ id: g.nextId++, plant: plant.id, band: "fresh", personal: true });
      tile.harvests = (tile.harvests || 0) + 1;
      if (h.regrow && tile.harvests < h.maxHarvests) {
        tile.state = "growing";
        tile.progress = (plant.grow - h.regrow) / plant.grow;
      } else {
        delete g.tiles[body.idx];
      }
      return mockGardenReply("🧺 Harvested " + count + " " + h.produce + " " + plant.name.toLowerCase() + ".", mockEarn("green_thumb"));
    }

    if (action === "clear") {
      const tile = tileFor(body && body.idx);
      if (!tile) fail(409, "EMPTY", "There's nothing planted there.");
      delete g.tiles[body.idx];
      return mockGardenReply("🧹 Cleared the " + mockPlant(tile.plant).name.toLowerCase() + ".");
    }

    if (action === "sell") {
      const item = g.pantry.find((i) => i.id === (body && body.produceId));
      if (!item) fail(409, "GONE", "That's already gone.");
      const view = mockPantryView(item);
      g.pantry.splice(g.pantry.indexOf(item), 1);
      mockPayout(view.price);
      return mockGardenReply("Sold " + view.emoji + " " + view.name + " for " + beans(view.price) + ". You have " + beans(mock.balance) + ".");
    }

    if (action === "share") {
      if (g.shared) fail(409, "TOO_SOON", "You already shared your garden today.");
      g.shared = true;
      return mockGardenReply("📣 Shared your garden with the chat.");
    }
    return undefined;
  }

  // The community POSTs, with the real rules and the contract's error codes (see docs/community-garden-execution.md).
  function mockCommunityApi(action, body) {
    const fail = (status, code, message) => {
      throw new ApiError(status, code, message);
    };
    const g = mock.garden;
    const cm = g.community;
    const b = body || {};
    const now = Math.floor(Date.now() / 1000);
    const cellAt = (row, col) => (Number.isInteger(row) && Number.isInteger(col) && row >= 0 && col >= 0 && row < cm.size && col < cm.size ? cm.cells[row + "," + col] : null);
    const viewOf = (cell, row, col) => mockCommunityTileView(row, col, cell, now);
    const reply = (text, line, trophies) => {
      cm.lastLine = line;
      return mockGardenReply(text, trophies);
    };
    const clear = (cell) => {
      Object.assign(cell, mockEmptyCell(cell.soil));
    };
    const whose = (cell) => (cell.garden || !cell.planterName ? "the garden's" : cell.planterName + "'s") + " " + mockPlant(cell.plant).name.toLowerCase();
    const me = mock.firstName;
    const canTake = (cell) => !!cell.plant && cell.state !== "dead" && cell.state !== "dormant" && cell.moisture <= 1;

    if (action === "plant") {
      const cell = cellAt(b.row, b.col);
      if (!cell) fail(409, "OFF_PLOT", "That's not part of our garden.");
      const plant = mockPlant(b.plant);
      if (!plant) fail(400, "BAD_REQUEST", "Pick a seed to plant.");
      const view = viewOf(cell, b.row, b.col);
      let chopped = null;
      if (cell.plant && cell.state !== "dead") {
        if (!cell.established) fail(409, "NOT_ESTABLISHED", "That plant is still settling in. Once it's established, anyone can plant over it. 🌱");
        if (!view.canPlantOver) fail(409, "IN_GRACE", (cell.planterName || "The planter") + " still has first dibs on that plant. 🌻");
        chopped = whose(cell);
      }
      if (!(g.seeds[plant.id] > 0)) fail(409, "NO_SEED", "You don't have any " + plant.name.toLowerCase() + " seeds.");
      if (!mockInSeason(plant)) fail(409, "OUT_OF_SEASON", plant.name + " can't be planted this time of year.");
      const mineNow = Object.keys(cm.cells).filter((key) => {
        const other = cm.cells[key];
        const [row, col] = key.split(",").map(Number);
        return row < cm.size && col < cm.size && other !== cell && other.plant && other.planterId === MOCK_MY_ID && !other.garden && other.state !== "dead";
      }).length;
      if (mineNow >= mockMaxPlants(cm.size)) fail(409, "TOO_MANY_PLANTS", "You have " + mockMaxPlants(cm.size) + " plants growing already. Let one settle in, and the garden will help look after it. 🌱");
      g.seeds[plant.id] -= 1;
      if (chopped) cell.soil = mockBump(cell.soil, 1);
      Object.assign(cell, { plant: plant.id, state: "growing", moisture: 1, progress: 0, harvests: 0, planterId: MOCK_MY_ID, planterName: me, garden: false, graceEndsAt: null, established: false });
      delete cell.mature;
      const line = chopped ? me + " chopped and dropped " + chopped + ". It feeds the soil. 🌱" : me + " planted " + plant.name.toLowerCase() + ". Thank you! 🌱";
      return reply(chopped ? "🌱 Chopped and dropped " + chopped + ", and planted " + plant.name.toLowerCase() + ". Thank you!" : "🌱 Planted " + plant.name.toLowerCase() + ". Thank you!", line, plant.holiday ? mockEarn("deck_the_halls") : []);
    }

    if (action === "water") {
      const can = mockCanState(cm.usedAt, now);
      if (can.available <= 0) fail(409, "CAN_RESTING", "The rain barrel is empty. The next watering is ready in " + minutesUntil(can.nextAt) + " minutes. 💧");
      let targets = [];
      if (Array.isArray(b.tiles) && b.tiles.length) {
        if (b.tiles.length > MOCK_CAN_SIZE) fail(400, "BAD_REQUEST", "The rain barrel holds " + MOCK_CAN_SIZE + " waterings.");
        const seen = new Set();
        for (const t of b.tiles) {
          const cell = t ? cellAt(t.row, t.col) : null;
          if (cell && canTake(cell) && !seen.has(t.row + "," + t.col)) {
            seen.add(t.row + "," + t.col);
            targets.push(cell);
          }
        }
      } else {
        for (let row = 0; row < cm.size; row++) {
          for (let col = 0; col < cm.size; col++) {
            const cell = cm.cells[row + "," + col];
            if (canTake(cell) && cell.moisture <= 1 - WATER_STEP) targets.push(cell);
          }
        }
        targets.sort((a, c) => (a.state === "wilted" ? 0 : 1) - (c.state === "wilted" ? 0 : 1) || a.moisture - c.moisture);
        if (!targets.length) fail(409, "NOTHING_THIRSTY", "Nothing is thirsty right now. Our garden is well looked after. 🌼");
      }
      if (!targets.length) fail(409, "FULL", "That one can't hold any more water. 💧");
      targets = targets.slice(0, can.available);
      for (const cell of targets) {
        // A wilted plant loses a quarter of its growth; a thirsty one just wakes up.
        if (cell.state === "wilted") cell.progress = Math.round(cell.progress * 75) / 100;
        if (cell.state !== "ripe") cell.state = "growing";
        cell.moisture = Math.min(WATER_MAX, cell.moisture + WATER_STEP);
        cm.usedAt.push(now);
      }
      const others = targets.filter((cell) => cell.planterId !== MOCK_MY_ID).length;
      return reply("💧 Thank you for watering " + plural(targets.length, "plant") + (others ? ", " + others + " of them your neighbours'" : "") + "!", me + " watered the garden. Thank you! 💧");
    }

    if (action === "harvest") {
      const cell = cellAt(b.row, b.col);
      if (!cell || !cell.plant) fail(409, "EMPTY", "There's nothing planted there.");
      const plant = mockPlant(cell.plant);
      if (cell.state !== "ripe" || !plant.harvest) fail(409, "NOT_RIPE", "That isn't ripe yet.");
      const view = viewOf(cell, b.row, b.col);
      if (!view.canHarvest) fail(409, "FIRST_DIBS", cell.planterName + " has first dibs until " + clockTime(cell.graceEndsAt) + ". 🌻");
      const h = plant.harvest;
      const count = h.min + Math.floor(Math.random() * (h.max - h.min + 1));
      for (let n = 0; n < count; n++) g.pantry.push({ id: g.nextId++, plant: plant.id, band: "fresh" });
      const from = cell.planterId !== MOCK_MY_ID && !cell.garden && cell.planterName ? cell.planterName : null;
      const what = count + " " + h.produce + " " + plant.name.toLowerCase();
      cell.harvests += 1;
      if (h.regrow && cell.harvests < h.maxHarvests) {
        cell.state = "growing";
        cell.progress = (plant.grow - h.regrow) / plant.grow;
        cell.graceEndsAt = null;
      } else {
        // A one-harvest plant clears its tile, and the soil pays for it.
        cell.soil = mockBump(cell.soil, -1);
        clear(cell);
      }
      return reply("🧺 Harvested " + what + (from ? " from " + from + "'s plant" : "") + ". Thank you!", me + " harvested " + what + ". 🧺", mockEarn("green_thumb"));
    }

    if (action === "pull") {
      const cell = cellAt(b.row, b.col);
      if (!cell || !cell.plant) fail(409, "EMPTY", "There's nothing planted there.");
      const view = viewOf(cell, b.row, b.col);
      if (!view.canPull) {
        const owner = cell.planterId && !cell.garden ? cell.planterName : null;
        fail(409, "NOT_ALLOWED", owner ? "Only " + owner + " can pull a healthy plant. If it wilts, anyone can. 🌱" : "A healthy plant stays put. If it wilts, anyone can pull it. 🌱");
      }
      const name = mockPlant(cell.plant).name.toLowerCase();
      const living = cell.state !== "dead";
      if (living) cell.soil = mockBump(cell.soil, -1);
      clear(cell);
      return reply(living ? "🧹 Pulled the " + name + ". The soil was disturbed." : "🧹 Cleared the " + name + ". Thank you!", me + " pulled a " + name + ". 🧹");
    }

    if (action === "compost") {
      const cell = cellAt(b.row, b.col);
      if (!cell) fail(409, "OFF_PLOT", "That's not part of our garden.");
      // A rotten bucket fish composts too.
      const fish = b.fishId !== undefined ? mock.bucket.find((f) => f.id === b.fishId) || (mock.bm ? mock.stash.find((f) => f.id === b.fishId && !f.laced) : null) : null;
      const item = fish ? null : g.pantry.find((i) => i.id === b.produceId);
      if (!fish && !item) fail(409, "GONE", "That's already gone.");
      if (fish ? mockFresh(fish) !== "rotten" : item.band !== "rotten") fail(409, "NOT_ROTTEN", "Only rotten things go in the compost. This one is still good to use. 🍂");
      if (fish) (mock.bucket.includes(fish) ? mock.bucket : mock.stash).splice((mock.bucket.includes(fish) ? mock.bucket : mock.stash).indexOf(fish), 1);
      else g.pantry.splice(g.pantry.indexOf(item), 1);
      cell.soil = mockBump(cell.soil, 1);
      return reply("🍂 Composted onto the soil. Thank you!", me + " composted something rotten. Thank you! 🍂");
    }
    return undefined;
  }

  const mockBalance = Number(params.get("balance"));
  const mockLicense = Number(params.get("license"));
  const mockUsed = Number(params.get("used"));
  const mockMustache = Number(params.get("mustache"));
  const mockPoison = Number(params.get("poison"));
  // A starting count from a switch: the default when it's missing or not a number, clamped to 0..max.
  function mockCount(name, fallback, max) {
    const n = Number(params.get(name));
    return params.has(name) && params.get(name) !== "" && Number.isFinite(n) ? Math.min(max, Math.max(0, Math.floor(n))) : fallback;
  }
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
    cooler: [0, 1, 2, 3].includes(Number(params.get("cooler"))) && params.get("cooler") !== "" ? Number(params.get("cooler")) : 0,
    license: params.has("license") && [0, 1, 2, 3].includes(mockLicense) ? mockLicense : 0,
    castsMine: params.has("used") && Number.isInteger(mockUsed) && mockUsed >= 0 ? mockUsed : 1, // this angler's casts today
    hot: params.get("hot") === "1",
    nudge: params.get("nudge") === "1",
    suspendedUntil: params.get("suspended") === "1" ? "Fri" : null,
    feedBan: params.get("feedban") === "1",
    impound: Number.isInteger(Number(params.get("impound"))) && Number(params.get("impound")) > 0 ? Number(params.get("impound")) : 0, // the release fee; 0 = gear is out
    // Unseen notices: the first state load hands them over, as the server marks them seen.
    notices: (params.get("notice") || "").split(",").filter((kind) => MOCK_NOTICES[kind]).map((kind) => MOCK_NOTICES[kind]),
    worms: mockCount("worms", 2, 5), // worms held (max 5)
    med: mockCount("med", 0, 3), // medicine doses held (max 3)
    bottleThrows: 0, // this session's throw attempts; the 3rd is refused as littering
    bottlesAtLimit: params.get("bottlelimit") === "1",
    pets: params.get("fund") !== "off", // the pet feature, which the fund needs
    fundSlots: mockFundStart.slots,
    fundRaised: mockFundStart.raised, // toward the next goal
    chartDaysLeft: params.get("chart") === "off" ? 0 : mockCount("chart", 5, 99), // 0 = no tide chart
    museum: params.get("museum") !== "off",
    garden: mockGardenStart(),
    junkPerk: params.get("junkperk") === "1",
    // The Black Market: unlocked or not, the eager line, the Stash, fish fenced in the chat today (the demand), how many
    // visits this session (every third ends with the warden there), the pets fed this session, and mustache messages left.
    bm: MOCK_BM,
    eager: params.get("eager") !== "0",
    stash: params.get("stash") === "0" ? [] : [...MOCK_STASH, ...(params.get("stolen") === "1" ? [MOCK_STOLEN] : [])].map((fish, i) => ({ ...fish, laced: params.get("laced") === "1" && i === 0 })),
    poison: params.has("poison") && Number.isInteger(mockPoison) && mockPoison > 0 ? mockPoison : 0, // rat poison doses held
    poisonNextAt: null,
    fencedToday: 0,
    fenceVisits: 0,
    fedPets: [],
    sick: params.get("sick") === "1" ? [3] : [], // the ids of the sick mock pets
    mustache: params.has("mustache") && Number.isInteger(mockMustache) && mockMustache > 0 ? mockMustache : 0,
    // The tip line: "open", "used" (called today), "nofish" (not on the leaderboard), "alone" (nobody else on it), "off".
    tipLine: MOCK_TIP_START[params.get("tip")] || "open",
    pinned: "record_breaker",
    trophies: (params.get("mostwanted") === "1" ? [MOCK_MOST_WANTED] : [])
      .concat(MOCK_TROPHIES, mockLawlessTrophies())
      .map((t) => ({ earned: false, earnedAt: null, detail: null, secret: false, takenBy: null, title: false, group: t.title ? "title" : null, ...t })),
    blotter: mockPublicLawless("blotter") ? MOCK_BLOTTER : null,
    evidence: mockPublicLawless("evidence") ? MOCK_EVIDENCE : [],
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
      potato: { weight: null, caughtBy: "Sam", donor: "Sam" },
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
    const gear = ["rod", "boat", "license", "cooler"].map((line) => {
      const spec = MOCK_GEAR[line];
      const tier = mock[line];
      const next = spec.tiers[tier + 1];
      if (mock.impound) return { line, emoji: spec.emoji, current: spec.tiers[tier].name, next: null, sub: "Impounded" };
      return {
        line,
        emoji: spec.emoji,
        current: spec.tiers[tier].name,
        next: next ? { name: next.name, ...mockPriceFields(next.price), pitch: next.pitch || spec.pitch } : null,
      };
    });
    // As the API works it out: used is capped at the license's casts (1 while suspended), and castToday means every legal
    // cast is used.
    const casts = mock.suspendedUntil || mock.impound ? 1 : MOCK_GEAR.license.tiers[mock.license].effect;
    const notices = mock.notices;
    mock.notices = [];
    return JSON.parse(
      JSON.stringify({
        origin: params.get("origin") === "pet" ? "pet" : "store",
        openOn: params.get("origin") === "garden" ? "garden" : null,
        firstName: mock.firstName,
        balance: mock.balance,
        fishing: mock.fishing,
        price: { perLb: mock.perLb, yesterdayPerLb: mock.yesterdayPerLb },
        demand: mock.demand,
        sale: MOCK_SALE,
        bucket: mock.fishing ? mock.bucket.map((fish) => ({ ...fish, fresh: mockFresh(fish), wanted: mock.museum && mockWantedFish(fish.species) === fish.id })) : [],
        gear,
        impound: mock.fishing && mock.impound ? { fee: mock.impound, emoji: "🚚", title: "Impound lot", sub: "All your gear works as basic until you pay" } : null,
        bottles: { ...mockPriceFields(MOCK_BOTTLE_PRICE), maxChars: 200, maxLines: 3, atLimit: mock.bottlesAtLimit, distances: MOCK_BOTTLE_DISTANCES },
        petFund: mockPetFund(),
        tideChart: mockTideChart(),
        museum: mock.museum ? { canDonate: mock.fishing } : null,
        garden: mock.garden.on ? {} : null,
        license: mock.fishing ? { casts, used: Math.min(mock.castsMine, casts) } : null,
        day: mock.fishing ? { nextAt: mockSunrise(), castToday: mock.castsMine >= casts } : null,
        status: mock.fishing
          ? [...(mock.suspendedUntil ? ["🚫 License suspended until " + mock.suspendedUntil + "."] : []), ...(mock.feedBan ? ["🚫 No feeding pets until Dec 8."] : []), ...(mock.impound ? ["🔒 Your gear is in the impound lot."] : [])]
          : [],
        warden: mock.fishing && mock.hot ? { line: MOCK_HOT_LINE } : null,
        notices: mock.fishing ? notices : [],
        nudge: mock.fishing && mock.nudge ? MOCK_NUDGE : null,
        blackMarket: mockBlackMarket(),
        items: mockItems(),
        pets: mock.pets ? MOCK_PETS.map((pet) => ({ ...pet, sick: mock.sick.includes(pet.id) })) : [],
        tipLine: mockTipLine(),
      })
    );
  }

  // Like the server: those who fished today first, then alphabetical by name (case-insensitive) within each group.
  function mockTipOrder() {
    return MOCK_TIP_CANDIDATES.slice().sort(
      (a, b) => Number(b.fishedToday) - Number(a.fishedToday) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
    );
  }

  // The state's tipLine block: null with poaching off (or fishing off, which turns it off too), else the same shape for
  // everyone, Black Market or not.
  function mockTipLine() {
    if (!mock.fishing || mock.tipLine === "off") return null;
    const reason = mock.tipLine === "used" ? "TIPPED_TODAY" : mock.tipLine === "nofish" ? "NOT_ON_LEADERBOARD" : null;
    return { open: reason === null, reason, candidates: mock.tipLine === "alone" ? [] : mockTipOrder() };
  }

  // What the fence pays for a fish the General Store would pay store for, after fenced fish today.
  function mockFencePrice(store, fenced) {
    const heat = mock.eager ? MOCK_FENCE.HEAT_EAGER : MOCK_FENCE.HEAT_CALM;
    const demand = Math.max(MOCK_FENCE.DEMAND_FLOOR, 1 - MOCK_FENCE.DEMAND_STEP * fenced);
    return Math.max(1, Math.round(store * heat * demand));
  }

  // The band the server would send: days held, slowed by the cooler (under 2 days fresh, under 6 ripe, then rotten).
  function mockFresh(fish) {
    const age = fish.daysHeld * MOCK_GEAR.cooler.tiers[mock.cooler].rate;
    return age < 2 ? "fresh" : age < 6 ? "ripe" : "rotten";
  }

  // "1 dose held" / "2 doses held", like the server's heldLine for medicine and rat poison.
  const dosesHeld = (n) => n + (n === 1 ? " dose" : " doses") + " held";

  // The state's items, as the server sends them (heldLine, full): worms, the tide chart and (with the pet feature on)
  // medicine in the General Store, rat poison and the mustache in the Black Market (unlocked).
  function mockItems() {
    if (!mock.fishing) return [];
    const wormsFull = mock.worms >= MOCK_WORM_MAX;
    const items = [
      { id: "worms", emoji: "🪱", name: "Worms", blurb: "Goes on your next cast", place: "store", ...mockPriceFields(MOCK_WORM_PRICE), delivery: "inventory", held: mock.worms || null, heldLine: mock.worms ? mock.worms + " held" + (wormsFull ? " · full" : "") : null, nextAt: null, ...(wormsFull ? { full: true } : {}) },
      { id: "chart", emoji: "🗺️", name: "Tide chart", blurb: mock.chartDaysLeft ? "Add " + MOCK_CHART.days + " more days of tides" : "This week's tides", place: "store", ...mockPriceFields(MOCK_CHART.price), delivery: "pass", held: mock.chartDaysLeft || null, heldLine: mock.chartDaysLeft ? plural(mock.chartDaysLeft, "day") + " left" : null, nextAt: null },
    ];
    if (mock.pets) {
      const full = mock.med >= MOCK_MEDICINE.max;
      items.push({ id: "medicine", emoji: "💊", name: "Medicine", blurb: "Cures a sick pet", place: "store", price: MOCK_MEDICINE.price, delivery: "inventory", held: mock.med || null, heldLine: mock.med ? dosesHeld(mock.med) + (full ? " · full" : "") : null, nextAt: null, ...(full ? { full: true } : {}) });
    }
    if (mock.bm) {
      items.push({ id: "rat_poison", emoji: "☠️", name: "Rat poison", blurb: "For the rats in your Stash", place: "black_market", price: MOCK_POISON.price, delivery: "inventory", held: mock.poison > 0 ? mock.poison : null, heldLine: mock.poison > 0 ? dosesHeld(mock.poison) : null, nextAt: mock.poisonNextAt });
      items.push({ id: "mustache", emoji: "🥸", name: "Fake mustache", blurb: "Your next " + MOCK_MUSTACHE.messages + " messages go unnoticed", place: "black_market", price: MOCK_MUSTACHE.price, delivery: "effect", held: mock.mustache > 0 ? mock.mustache : null, heldLine: mock.mustache > 0 ? plural(mock.mustache, "message") + " left" : null, nextAt: null });
    }
    return items;
  }

  // The state's blackMarket block: null unless unlocked (and with fishing off, which turns poaching off too).
  function mockBlackMarket() {
    if (!mock.bm || !mock.fishing) return null;
    const lines = [];
    if (mock.eager) lines.push(MOCK_FENCE_LINES.eager);
    if (mock.fencedToday > 0) lines.push(MOCK_FENCE_LINES.slow);
    return {
      stash: mock.stash.map(({ store, stolen, laced, ...fish }) =>
        laced === true
          ? { ...fish, held: false, fresh: mockFresh(fish), laced: true, wanted: false }
          : { ...fish, held: stolen === true && mock.hot, fresh: mockFresh(fish), quote: mockFencePrice(store, mock.fencedToday), wanted: mock.museum && mockWantedFish(fish.species) === fish.id, laced: false }
      ),
      lines,
    };
  }

  // The heaviest held fish of a species, if the museum would take it (an empty case, or a lighter one on display).
  function mockWantedFish(species) {
    let best = null;
    // The Stash counts too, for a viewer with the Black Market: the curator doesn't ask questions.
    for (const fish of [...mock.bucket, ...(mock.bm && mock.fishing ? mock.stash : [])]) {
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

  // The pantry item the museum would take for a produce case (the first one of that plant), or null.
  function mockWantedProduce(item) {
    if (mock.cases[item]) return null;
    const piece = mock.garden.pantry.find((i) => i.plant === item);
    return piece ? piece.id : null;
  }

  // The museum endpoint's body, worked out from the mock's cases, bucket, and junk, so donating changes it.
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
          label: fish ? item : collection.kind === "produce" ? mockPlant(item).name : capitalize(item),
          filled: !!shown,
          weight: shown ? shown.weight : null,
          caughtBy: shown ? shown.caughtBy : null,
          donor: shown ? shown.donor : null,
          wanted: fish ? mockWantedFish(item) : collection.kind === "produce" ? mockWantedProduce(item) : mockWantedJunk(item),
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
      blotter: mock.fishing ? mock.blotter : null,
      evidence: mock.fishing ? mock.evidence : [],
      guide,
      // The viewer's own flair follows what they've pinned, so pinning 🦹 shows on the board.
      leaderboard: mock.fishing
        ? { windowDays: null, entries: MOCK_LEADERBOARD.map((e) => ({ me: false, ...e, ...(e.me ? { flair: mockPinnedEmoji() } : {}) })) }
        : null,
      junk: mock.junk.map((piece) => ({
        id: piece.id,
        emoji: piece.emoji,
        label: capitalize(piece.item),
        wanted: mockWantedJunk(piece.item) === piece.id,
        sellPrice: mock.junkPerk ? 5 : null,
      })),
      junkReward: 1,
      legendRoyalty: 25,
      holderBonusPercent: 10,
    };
  }

  function mockPinnedEmoji() {
    const pinned = mock.trophies.find((t) => t.id === mock.pinned && t.earned);
    return pinned ? pinned.emoji : null;
  }

  // A mock sale's payout: the beans go straight in the wallet (there's no debt to the warden any more).
  function mockPayout(amount) {
    mock.balance += amount;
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
    if (method === "GET" && path === "/app/api/museum") {
      if (!mock.museum) fail(404, "NOT_FOUND", "There's nothing here.");
      return JSON.parse(JSON.stringify(mockMuseum()));
    }
    const gardenReply = mockGardenApi(method, path, body);
    if (gardenReply !== undefined) return gardenReply;
    if (method === "POST" && path === "/app/api/flair") {
      if (!mock.museum) fail(409, "MUSEUM_OFF", "The museum is closed in this chat.");
      const id = body.awardId;
      // Like Museum.setFlair: only what you've earned (or hold), a lawless trophy too.
      if (id !== null && !mock.trophies.some((t) => t.id === id && t.earned)) {
        fail(409, "NOT_EARNED", id.startsWith("title:") ? "You don't hold that title right now." : "You haven't earned that one.");
      }
      mock.pinned = id;
      return { pinned: id };
    }
    // The Black Market's endpoints answer anyone who hasn't unlocked it exactly like an unknown route.
    const market = mock.bm && mock.fishing;
    if (method === "POST" && path === "/app/api/fence") {
      if (!market) fail(404, "NOT_FOUND", "There's nothing here.");
      const fish = Number.isInteger(body && body.fishId) ? mock.stash.find((f) => f.id === body.fishId) : null;
      if (!Number.isInteger(body && body.fishId)) fail(400, "BAD_REQUEST", "Pick a fish to fence.");
      if (!fish) fail(409, "GONE", "That fish is already gone.");
      // Stolen goods while hot: refused.
      if (fish.laced === true) fail(409, "LACED", "That one isn't for sale.");
      if (fish.stolen === true && mock.hot) fail(409, "HELD", MOCK_FENCE_LINES.held);
      // One visit, one fish, at today's demand; the demand drops by one.
      const amount = mockFencePrice(fish.store, mock.fencedToday);
      mock.stash = mock.stash.filter((f) => f.id !== fish.id);
      mock.fencedToday += 1;
      mock.fenceVisits += 1;
      mockPayout(amount);
      return {
        amount,
        balance: mock.balance,
        fish: { species: fish.species, emoji: fish.emoji, weight: fish.weight },
        note: mock.fenceVisits % 3 === 0 ? MOCK_FENCE_LINES.caught : null,
        trophies: [],
      };
    }
    // A bucket fish (anyone) or a Stash fish (only with the market unlocked; a locked viewer gets the same GONE).
    if (method === "POST" && path === "/app/api/feed") {
      if (!mock.pets) fail(409, "PET_OFF", "Pets are off in this chat.");
      const pet = MOCK_PETS.find((p) => p.id === body.petId);
      if (!pet) fail(409, "STALE", "That pet isn't around anymore.");
      const legal = mock.fishing ? mock.bucket.find((f) => f.id === body.fishId) : null;
      const stash = market ? mock.stash.find((f) => f.id === body.fishId) : null;
      const fish = legal || stash;
      if (!fish) fail(409, "GONE", "That fish is already gone.");
      if (mock.fedPets.includes(pet.id)) fail(409, "COOLDOWN", pet.emoji + " " + pet.name + " is still full. Try again in 2h 40m.");
      mock.fedPets.push(pet.id);
      if (legal) {
        mock.bucket.splice(mock.bucket.indexOf(legal), 1);
        return { text: "🍖 You fed " + pet.name + "!", trophies: [] };
      }
      mock.stash.splice(mock.stash.indexOf(stash), 1);
      return { text: MOCK_FEED_LINE.replace("{pet}", pet.name), trophies: [] };
    }
    if (method === "POST" && path === "/app/api/lace") {
      if (!market) fail(404, "NOT_FOUND", "There's nothing here.");
      const fish = Number.isInteger(body && body.fishId) ? mock.stash.find((f) => f.id === body.fishId) : null;
      if (!fish) fail(409, "GONE", "That fish is already gone.");
      if (fish.laced === true) fail(409, "LACED", "That one's already laced.");
      if (mock.poison < 1) fail(409, "NO_POISON", "You don't have any rat poison.");
      mock.poison -= 1;
      fish.laced = true;
      return { text: "☠️ Laced. Don't eat it yourself.", doses: mock.poison };
    }
    if (method === "POST" && path === "/app/api/medicine") {
      if (!mock.pets) fail(409, "PET_OFF", "Pets are off in this chat.");
      const pet = MOCK_PETS.find((p) => p.id === (body && body.petId));
      if (!pet) fail(409, "STALE", "That pet isn't around anymore.");
      if (!mock.sick.includes(pet.id)) fail(409, "HEALTHY", pet.name + " doesn't need it.");
      if (mock.med > 0) {
        mock.med -= 1; // a held dose goes first
      } else {
        if (mock.balance < MOCK_MEDICINE.price) fail(409, "CANT_AFFORD", "Medicine costs " + beans(MOCK_MEDICINE.price) + ". You have " + beans(mock.balance) + ".");
        mock.balance -= MOCK_MEDICINE.price;
      }
      mock.sick = mock.sick.filter((id) => id !== pet.id);
      return { text: "💊 " + pet.name + " is feeling better.", balance: mock.balance, trophies: [] };
    }
    if (method === "POST" && path === "/app/api/buy" && body.item === "rat_poison") {
      if (!market) fail(404, "NOT_FOUND", "There's nothing here.");
      if (mock.poisonNextAt) fail(409, "LIMIT", "No more rat poison until " + mock.poisonNextAt + ".");
      if (mock.balance < MOCK_POISON.price) fail(409, "CANT_AFFORD", "Rat poison costs " + beans(MOCK_POISON.price) + ". You have " + beans(mock.balance) + ".");
      mock.balance -= MOCK_POISON.price;
      mock.poison += 1;
      mock.poisonNextAt = "Dec 8";
      return { name: "Rat poison", price: MOCK_POISON.price, balance: mock.balance, trophies: [] };
    }
    if (method === "POST" && path === "/app/api/buy" && body.item === "mustache") {
      if (!market) fail(404, "NOT_FOUND", "There's nothing here.");
      const price = MOCK_MUSTACHE.price; // never on sale
      if (mock.balance < price) fail(409, "CANT_AFFORD", "A fake mustache costs " + beans(price) + ". You have " + beans(mock.balance) + ".");
      mock.balance -= price;
      mock.mustache += MOCK_MUSTACHE.messages;
      return { name: "Fake mustache", price, balance: mock.balance, mustache: mock.mustache, trophies: [] };
    }
    // The tip line, like the real one: 404 with poaching off, and one answer for every tip that goes through, whoever it's
    // on. Nothing here (or in the state after) says whether it was right.
    if (method === "POST" && path === "/app/api/tip") {
      if (!mock.fishing || mock.tipLine === "off") fail(404, "NOT_FOUND", "There's nothing here.");
      const userId = body && body.userId;
      if (!Number.isInteger(userId)) fail(400, "BAD_REQUEST", "Pick someone to call in a tip on.");
      if (mock.tipLine === "nofish") fail(409, "NOT_ON_LEADERBOARD", "Catch a fish to use the tip line.");
      if (userId === MOCK_TIP_SELF) fail(409, "SELF", "You can't call in a tip on yourself.");
      if (mock.tipLine === "used") fail(409, "TIPPED_TODAY", "You already called today. Try again tomorrow.");
      if (!MOCK_TIP_CANDIDATES.some((c) => c.id === userId)) fail(409, "NOT_ON_LEADERBOARD", "They're not on the leaderboard.");
      mock.tipLine = "used";
      return { message: MOCK_TIP_ANSWER };
    }
    if (!mock.fishing) fail(409, "FISHING_OFF", "Fishing is off in this chat.");

    // The same steps as the real API: take it, offer it to the museum, and give it back if the museum says no.
    if (method === "POST" && path === "/app/api/donate") {
      if (!mock.museum) fail(409, "MUSEUM_OFF", "The museum is closed in this chat.");
      let item;
      let weight = null;
      let label;
      if (typeof body.fishId === "number") {
        // A bucket fish, or a Stash fish for a viewer with the Black Market (anyone else gets the same GONE).
        const legal = mock.bucket.find((f) => f.id === body.fishId);
        const fish = legal || (market ? mock.stash.find((f) => f.id === body.fishId) : null);
        if (!fish || fish.laced === true) fail(409, "GONE", "That fish is already gone.");
        const shown = mock.cases[fish.species];
        if (shown && fish.weight <= shown.weight) fail(409, "NOT_BIGGER", "The museum already has a bigger one (" + pounds(shown.weight) + ").");
        (legal ? mock.bucket : mock.stash).splice((legal ? mock.bucket : mock.stash).indexOf(fish), 1);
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
      // A new piece of junk pays 🫘1, like the real API.
      const reward = weight === null ? 1 : null;
      if (reward) mockPayout(reward);
      return { label, replaced, completed, beans: reward, balance: reward ? mock.balance : null, trophies: mockEarn("patron_of_the_arts") };
    }

    if (method === "POST" && path === "/app/api/junk") {
      const piece = mock.junk.find((j) => j.id === body.junkId);
      if (!piece) fail(409, "GONE", "That's already gone.");
      if (!mock.junkPerk) fail(409, "NOT_BUYING", "The store doesn't buy junk. Yet.");
      mock.junk.splice(mock.junk.indexOf(piece), 1);
      mockPayout(5);
      return { amount: 5, balance: mock.balance, label: piece.emoji + " " + piece.item };
    }

    if (method === "POST" && path === "/app/api/sell") {
      const index = mock.bucket.findIndex((fish) => fish.id === body.fishId);
      if (index < 0) fail(409, "GONE", "That fish isn't in your bucket anymore.");
      const [fish] = mock.bucket.splice(index, 1);
      mockPayout(fish.quote);
      return { amount: fish.quote, balance: mock.balance, fish: { species: fish.species, emoji: fish.emoji, weight: fish.weight } };
    }

    if (method === "POST" && path === "/app/api/buy") {
      if (body.item === "worms") {
        const price = mockPrice(MOCK_WORM_PRICE);
        if (mock.worms >= MOCK_WORM_MAX) fail(409, "FULL", "🪱 Your worm can is full (" + MOCK_WORM_MAX + "). Go use some.");
        if (mock.balance < price) fail(409, "CANT_AFFORD", "A worm costs " + beans(price) + ". You have " + beans(mock.balance) + ".");
        mock.balance -= price;
        mock.worms += 1;
        return { name: "Worms", price, balance: mock.balance, trophies: [] };
      }
      if (body.item === "chart") {
        const price = mockPrice(MOCK_CHART.price);
        if (mock.balance < price) fail(409, "CANT_AFFORD", "A tide chart costs " + beans(price) + ". You have " + beans(mock.balance) + ". Sell some fish.");
        mock.balance -= price;
        mock.chartDaysLeft += MOCK_CHART.days; // buying while one is active adds days to it
        return { name: "Tide chart", price, balance: mock.balance, trophies: [] };
      }
      if (body.item === "medicine") {
        if (!mock.pets) fail(409, "PET_OFF", "Pets are off in this chat.");
        if (mock.med >= MOCK_MEDICINE.max) fail(409, "FULL", "💊 You can't hold any more medicine.");
        if (mock.balance < MOCK_MEDICINE.price) fail(409, "CANT_AFFORD", "Medicine costs " + beans(MOCK_MEDICINE.price) + ". You have " + beans(mock.balance) + ".");
        mock.balance -= MOCK_MEDICINE.price;
        mock.med += 1;
        return { name: "Medicine", price: MOCK_MEDICINE.price, balance: mock.balance, trophies: [] };
      }
      const spec = MOCK_GEAR[body.item];
      if (!spec) fail(400, "BAD_REQUEST", "There's nothing like that for sale.");
      if (mock.impound) fail(409, "IMPOUNDED", "Your gear is in the impound lot. Get it back first.");
      const next = spec.tiers[mock[body.item] + 1];
      if (!next) fail(409, "MAXED", "You've already got the best there is.");
      const price = mockPrice(next.price);
      if (mock.balance < price) {
        fail(409, "CANT_AFFORD", "The " + next.name + " costs " + beans(price) + ". You have " + beans(mock.balance) + ".");
      }
      mock.balance -= price;
      mock[body.item] += 1;
      return { name: next.name, price, balance: mock.balance };
    }
    if (method === "POST" && path === "/app/api/impound") {
      if (!mock.impound) fail(409, "NOT_IMPOUNDED", "Your gear isn't in the impound lot.");
      if (mock.balance < mock.impound) fail(409, "CANT_AFFORD", "The impound lot wants " + beans(mock.impound) + ". You have " + beans(mock.balance) + ". Sell some fish.");
      const fee = mock.impound;
      mock.balance -= fee;
      mock.impound = 0;
      return { name: "Impound lot", price: fee, balance: mock.balance, text: "🔓 Your gear is back.", trophies: [] };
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
    for (const chip of document.querySelectorAll(".chip[data-mode]")) chip.addEventListener("click", () => pickMode(chip.dataset.mode));
    for (const chip of document.querySelectorAll(".chip[data-count]")) chip.addEventListener("click", () => pickSeedCount(Number(chip.dataset.count)));
    $("garden-all-thirsty").addEventListener("click", pickAllThirsty);
    $("c-thirstiest").addEventListener("click", pickThirstiest);
    for (const chip of document.querySelectorAll(".chip[data-cmode]")) chip.addEventListener("click", () => pickCMode(chip.dataset.cmode));
    for (const id of Object.keys(expanded)) $(id + "-more").addEventListener("click", () => toggleExpanded(id));
    window.setInterval(tickDawn, 30_000);
    showBuild();
    place = initialPlace();
    $("bottle-text").addEventListener("input", onNoteInput);
    $("bottle-text").addEventListener("focus", onNoteFocus);
    $("tip-candidates").addEventListener("change", (event) => {
      const value = event.target.value;
      if (value) {
        if (selectionKey() !== "tip:" + value) select("tip:" + value);
      } else if (selected && selected.kind === "tip") {
        selected = null;
        markSelection();
        updateBottom();
      }
    });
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
