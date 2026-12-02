// Every line the game warden, the shopkeeper and the fence can say (see warden-math.ts and docs/poaching-plan.md). In the
// shape of fishing-lines.ts: plain sets, picked by the caller with rotatingLine, then filled with fillLine. Add or cut
// freely; each set just needs a few lines.
//
// The copy was agreed with the owner on 11-30. Public sets are arrays the caller picks from; private lines have exactly
// one version each. The warden stays vague: no line names a time, a chance or a heat level. Arrests are public, so an arrest
// line may say what gave you away, but nothing else about how the warden works.
//
// Placeholders: {name} (a first name), {quote} (the start of the message that gave you away), {amount} (beans, already
// formatted by the caller, "14"; the lines add the 🫘), {paid} (the same), {fish} (already formatted: "32.1 lb pike",
// "a 141.6 lb tuna and 2 more", "nothing"), {days} ("3 fishing days"), {pet}.
// Every pop-up line fits in 200 characters once filled.
import type { ArrestLineKey, OffenseId } from "./warden-math.js";

// Fills {placeholders} from vars. An unknown placeholder is left as it is, so a missing var shows up instead of vanishing.
export function fillLine(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);
}

// The arrest post, by offense and by what gave you away (see WARDEN_TRIGGERS). Every line names {name}; loose lips quotes
// the giveaway back. The footer (ARREST_FOOTER or ARREST_FOOTER_NO_RUN) goes under it. Every offense uses the same sets;
// victim_tip (a victim's tip on their own thief) reuses the anonymous tip lines (see ANONYMOUS_ARREST_LINES).
const POACHING_ARREST_LINES: Record<Exclude<ArrestLineKey, "victim_tip">, readonly string[]> = {
  // An ordinary message. It has nothing to do with fish, which is the joke.
  message: [
    "🚔 {name} poached all morning and couldn't shut up for one afternoon. The game warden thanks you for your service.",
    "🚔 Everyone, meet {name}, who thought \"lie low\" was a fishing knot.",
    "🚔 {name} had one job: be quiet. {name} is now under arrest.",
    "🚔 Chatty for someone with a cooler full of evidence, {name}.",
    "🚔 Breaking: local genius {name} poaches, then posts. The game warden is on scene.",
    "🚔 The game warden has been reading the chat, {name}. Mostly your parts. They're not good.",
    "🚔 Someone tipped off the warden about {name}. Or {name} just talks too much. Probably both.",
  ],
  // The arrest replies to the message reacted to.
  reaction: [
    "🚔 {name} couldn't even resist an emoji. The bar was on the floor and {name} tripped on it.",
    "🚔 A thumb is still a fingerprint, {name}.",
    "🚔 Arrested over a reaction. {name}, the chat will be talking about this one.",
    "🚔 {name} reacted. So did the game warden.",
    "🚔 Someone screenshotted {name}'s reaction and sent it to the warden. Trust nobody.",
  ],
  // Talking about fish. {quote} is the giveaway.
  loose_lips: [
    "🚔 \"{quote}\" — {name}, moments before being arrested.",
    "🚔 \"{quote}\" Chat, this is what's called evidence. Thanks, {name}.",
    "🚔 \"{quote}\" {name} has the right to remain silent. {name} has never once used it.",
    "🚔 \"{quote}\" Read that back slowly, {name}. Now say it to the game warden.",
    "🚔 \"{quote}\" Bold thing to put in writing, {name}. Dumb, but bold.",
  ],
  // A fishing command: /fish, /store, the museum.
  at_the_lake: [
    "🚔 {name} went back to the lake like the warden wouldn't check the lake. Genius.",
    "🚔 Criminals always return to the scene. {name} returned with a fishing rod.",
    "🚔 {name} cast again while hot. The game warden didn't even get out of the truck.",
    "🚔 Back at the dock already, {name}? The game warden was sitting on your cooler.",
    "🚔 A concerned neighbor spotted {name} back at the lake. The neighbor is in this chat.",
  ],
  // A black-market sale. A fresh post, not a reply.
  fence: [
    "🚔 {name} got caught in the alley behind the bait shop, haggling over a fish. The smell gave it away.",
    "🚔 Nobody walks into that alley for a good reason, {name}. The game warden knows that too.",
    "🚔 {name} was spotted handing a wet cooler to a guy in a trench coat. Real subtle.",
    "🚔 The warden pulled {name} out of the alley mid-haggle. The fish is evidence now. So is the dignity.",
    "🚔 Somebody watched {name} walk into that alley and made a call.",
  ],
  // A correct tip on someone hot. Never names or narrows down who called: "someone", "a little bird". The other sets mix in
  // a fake snitch line too, so an arrest from chatter sometimes blames a mystery informant.
  tip: [
    "🚔 Somebody in this chat called the warden on {name}. Look around. It could be anyone.",
    "🚔 An anonymous tip came in about {name}. The chat sends its regards.",
    "🚔 {name} was reported by a concerned citizen. The citizen is not that concerned.",
    "🚔 One of you snitched on {name}. Respect.",
    "🚔 Somebody saw {name} and couldn't keep it to themselves. Snitches get beans.",
    "🚔 A little bird told the warden about {name}. The bird is in this chat.",
    "🚔 {name} has a rat in their life. Could be anyone here. Could be everyone.",
    "🚔 Someone in this chat made a phone call about {name}. Hope it was worth it, whoever you are.",
  ],
  // The warden's hourly check on someone watched, however quiet they've been. A fresh post, so nothing assumes a message.
  patrol: [
    "🚔 {name} went quiet to lie low. The warden found {name} by following the smell.",
    "🚔 Nobody snitched on {name}. The warden just looked at {name} and knew.",
    "🚔 The warden keeps a list of usual suspects. {name} is the whole list.",
    "🚔 {name}'s plan: stay very quiet. The warden's plan: check {name}'s house. Only one of those was a plan.",
    "🚔 {name} hid behind a tree noticeably thinner than {name}.",
    "🚔 The warden asked a raccoon. The raccoon gave up {name} without even being offered a fish.",
  ],
  // A steal's roll on the spot, replying to the fish's dock message.
  red_handed: [
    "🚔 Caught red-handed. {name}, the fish was still flopping.",
    "🚔 {name} stole a fish in broad daylight, in front of the game warden. Bold. Stupid, but bold.",
    "🚔 The warden was standing right there, {name}. Right. There.",
    "🚔 {name} grabbed the fish. The warden grabbed {name}.",
    "🚔 {name} had a hand in someone else's cooler when the warden walked up.",
  ],
  // A tip on someone on the run: an automatic catch.
  tip_on_the_run: ["🚔 {name} was on the run until somebody in this chat sold them out. Caught again."],
  // Caught again after a good run, by any trigger, so these don't assume a message.
  on_the_run: [
    "🚔 {name} ran from the warden and came straight back to the chat. Fugitive of the year.",
    "🚔 {name} escaped, got bored, and wandered back. Caught again.",
    "🚔 The fugitive {name} has resurfaced to post. The game warden has resurfaced to arrest.",
    "🚔 Someone saw {name} on the run and pointed. Loudly.",
  ],
};
// A victim's tip on their own thief is an automatic arrest, but its post reads like any anonymous tip. The steal line
// already named whose fish it was, so a "the victim called it in" line would name the tipster. The chat can suspect the
// victim; nothing confirms it.
const ANONYMOUS_ARREST_LINES: Record<ArrestLineKey, readonly string[]> = {
  ...POACHING_ARREST_LINES,
  victim_tip: POACHING_ARREST_LINES.tip,
};
export const ARREST_LINES: Record<OffenseId, Record<ArrestLineKey, readonly string[]>> = {
  poaching: ANONYMOUS_ARREST_LINES,
  theft: ANONYMOUS_ARREST_LINES,
  poisoning: ANONYMOUS_ARREST_LINES, // the chat is never told it was poison
};

export const ARREST_FOOTER = "Pay, or try to run. No answer counts as paying.";
export const ARREST_FOOTER_NO_RUN = "You already ran once. Pay up. No answer counts as paying.";

// The arrest message, edited once it's settled. "default" is nobody tapping in time.
export const OUTCOME_LINES: Record<"pay" | "default" | "run_ok" | "run_fail", readonly string[]> = {
  pay: ["🧾 {name} paid up like a sensible coward.", "🧾 Crime doesn't pay, but {name} does.", "🧾 {name} came quietly. Character growth."],
  default: [
    "🧾 {name} ghosted the warden. The ticket got written anyway.",
    "🧾 {name} didn't answer. Silence is consent, and also a fine.",
    "🧾 {name} went quiet. A little late for that.",
  ],
  run_ok: [
    "🏃 {name} got away. Somehow. The warden is reconsidering his career.",
    "🏃 {name} vanished into the reeds like a coward with good cardio.",
    "🏃 {name} is gone. The warden will remember that face. It's not a hard face to forget, but still.",
  ],
  run_fail: [
    "🏃 {name} ran for four steps and then remembered they're {name}.",
    "🏃 {name} tripped over a cooler. The chat saw everything.",
    "🏃 {name} ran straight into the lake. Busted, and wet.",
  ],
};

// Under the outcome line for every outcome but a good run. {fish}: what was seized. {amount}: the fine.
export const PENALTY_LINE = "The warden took {fish} and 🫘{amount} off {name}. Suspended {days}.";
// The same, when the wallet couldn't cover the fine. {paid}: everything they had.
export const PENALTY_LINE_BROKE = "The warden took {fish} and every bean {name} had (🫘{paid}). Suspended {days}.";
// Public: the arrest is dropped (a fresh post, see the plan's /setfishingthread).
export const VOID_LINE = "🧾 The warden got bored and let {name} go.";

// The /fish reply, edited when someone steals the catch. {fish}: the catch.
export const STEAL_LINES: readonly string[] = [
  "🫳 Someone stole {name}'s {fish} while {name} was busy being proud of it.",
  "🫳 {name}'s {fish} walked off the dock. It had help.",
  "🫳 Gone. Somebody in this chat stole {name}'s {fish}.",
  "🫳 {name} turned around and the {fish} was gone. Classic.",
];

// The /fish reply, edited when the angler packs up.
export const PACK_LINES: readonly string[] = [
  "🎒 {name} packed up and went home. Coward.",
  "🎒 {name} is done for the day, clutching their {fish} like a baby.",
  "🎒 {name} packed up before anyone could touch it. Paranoid, but fair.",
];

// On a day's first cast, now and then, for people who've never offended (see shouldNudge). True for everyone, since
// anyone can cast again, legally or not.
export const NUDGE_LINES: readonly string[] = [
  "🎣 The lake's still open, if you've got nothing better to do. You don't.",
  "🐟 Plenty more fish out there. Statistically, some might even bite for you.",
  "🎣 The fish are still biting. Lower your expectations and try again.",
];

// /pardon's replies. {name} is whoever was pardoned.
export const PARDON_LINES: { done: string; nothing: string; notOwner: string } = {
  done: "🕊️ {name} is pardoned. Clean slate.",
  nothing: "Nothing to pardon.",
  notOwner: "Nice try.",
};

// /setfishingthread's replies to the owner.
export const FISHING_THREAD_LINES: { set: string; off: string; notOwner: string } = {
  set: "🎣 Fishing news goes here now.",
  off: "🎣 Fishing news goes back to the main chat.",
  notOwner: "Nice try.",
};

// ---- Private lines: exactly one version each. ----

// The shopkeeper after a first poach: the Pack up pop-up and the store page notice.
export const INTRO_LINE = "🕶️ The shopkeeper leans in: \"That last one was past your license. Nobody saw. This time. I know a guy.\"";
// The shopkeeper after a steal, if they've never heard INTRO_LINE: the same show-once word, worded for a thief (the Steal pop-up).
export const STEAL_INTRO_LINE = "🕶️ The shopkeeper leans in: \"Hot fish? I know a guy.\"";

// The page, in place of the sunrise line, while you're watched.
export const HOT_LINE = "🚨 The game warden is looking for you.";

// Things only you hear, once, on the store page.
export type WardenNoticeKind = "intro" | "trail_lost" | "tip_paid" | "false_report" | "false_report_broke" | "recovered";
export const NOTICE_LINES: Record<WardenNoticeKind, string> = {
  intro: INTRO_LINE,
  trail_lost: "🌅 The warden lost your trail.",
  tip_paid: "📞 Your tip checked out. The warden sends 🫘{amount}.",
  false_report: "📞 The warden found nothing. Filing a false report cost you 🫘{amount}.",
  false_report_broke: "📞 The warden found nothing. You'd owe 🫘{amount}, but your pockets are empty.",
  // A bust sent a stolen fish back to its angler. {fish}: "32.1 lb pike".
  recovered: "🎣 The warden got your {fish} back.",
};

// The tip line's only answer, right or wrong.
export const TIP_ANSWER = "The warden will look into it.";

// The private pop-up after tapping Pay (or a failed run). broke: the wallet couldn't cover the fine.
export const PAY_POPUP: { paid: string; broke: string } = {
  paid: "You paid the 🫘{amount} fine.",
  broke: "You paid 🫘{paid}. That's everything you had.",
};

// The private pop-up after tapping Steal or a Steal that can't happen.
export const STEAL_POPUP: { stolen: string; own: string; packed: string; late: string; limit: string; suspended: string; caught: string } = {
  stolen: "🫳 It's in your Stash. The warden will want a word.",
  own: "That's yours. Try Pack up.",
  packed: "Already packed up.",
  late: "Too late.",
  limit: "One steal a day. Have some dignity.",
  suspended: "You're suspended. Keep your hands where the warden can see them.",
  // The steal's roll on the spot hit: shown instead of `stolen` (the arrest post is the rest of the story).
  caught: "🚔 The warden saw that.",
};

// The Black Market's fence. eager: heat is pushing the price up (see fenceEager). slow: demand is down today. caught:
// the page notice after a fence sale ended in an arrest. held / heldFish: stolen goods the fence won't take while the thief is watched.
export const FENCE_LINES: { eager: string; slow: string; caught: string; held: string; heldFish: string; lacedFish: string; laced: string } = {
  eager: "The fence is eager to move these.",
  slow: "The fence is paying less today. Somebody's been selling.",
  caught: "🚔 The warden caught you in the alley.",
  // A visit with a stolen fish in it while its holder is watched: refused whole. heldFish: the Stash's note on that fish.
  held: "The fence won't touch what you stole while the warden is looking for you. Take those out and try again.",
  heldFish: "Too hot to move",
  // A laced fish can only be fed. lacedFish: the Stash row's note. laced: the 409 when one is in a fence visit.
  lacedFish: "Nobody will take that one",
  laced: "Nobody will take that.",
};

// Feeding a poached fish to a pet from the Stash. Private, on the page.
export const FEED_LINES = "🍽️ {pet} ate the evidence.";

// The store page's private status lines, at the top of the General Store while they apply. {day} is the license row's
// weekday ("Fri"); {date} is like "Dec 8".
export const SUSPENDED_LINE = "🚫 License suspended until {day}.";
export const FEED_BANNED_LINE = "🚫 No feeding pets until {date}.";

// A banned feeder (a bust for poisoning): the pop-up and the page error. {day} is like "Dec 8".
export const FEED_BAN_LINE = "The warden says no feeding pets until {day}.";

// Lacing a Stash fish with rat poison, and feeding it. Private, on the page. {pet} is filled by the caller.
export const POISON_LINES: { laced: string; none: string; already: string; dock: string; tooYoung: string; limit: string } = {
  laced: "☠️ Laced. It can only be fed now.",
  none: "You're out of rat poison.",
  already: "That one's already laced.",
  dock: "Pack up first. A fish on the dock can be stolen.",
  tooYoung: "{pet} is too young for that one.",
  limit: "Not yet. One dose a week, and the shopkeeper counts.", // until {day} is appended by the caller
};

// The impound lot (a bust tows all the person's gear until one fee is paid, see WARDEN.IMPOUND). Status: the store page's red line
// under the sunrise line. Row: the Gear section's first row while impounded ({fee} is on its price). Released: the page's pop-up.
export const IMPOUND_STATUS_LINE = "🔒 Your gear is in the impound lot.";
export const IMPOUND_ROW: { title: string; sub: string; gearSub: string } = {
  title: "Impound lot",
  sub: "All your gear works as basic until you pay",
  gearSub: "Impounded", // each gear row's sub, under its owned tier's name
};
export const IMPOUND_RELEASED_LINE = "🔓 Your gear is back.";
// The busted person's private pop-up gets the first ({fee}: the release fee); the arrest message's penalty line gets the second
// ({name}). Only when something was actually impounded.
export const IMPOUND_TOWED_POPUP = "🚚 Your gear got towed. Get it back at the store for 🫘{fee}.";
export const IMPOUND_TOWED_LINE = "🚚 {name}'s gear got towed.";
// The card's activity line text is in store.ts (renderStoreCard), with its peers.
// A refusal to buy or upgrade while impounded (the page's error and the card's pop-up).
export const IMPOUNDED_REFUSAL = "Your gear is in the impound lot. Get it back first.";
