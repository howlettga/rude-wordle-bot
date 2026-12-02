import { Composer } from "grammy";
import { type MyContext, replyInThread } from "./context.js";
import { type FeatureFlags, crimeOn } from "./features.js";

// /instructions: one overview of everything the bot does, built from this chat's feature switches so a switched-off
// feature never gets advertised. It's core (not behind any gate), like /start, so it still answers with most of the
// bot switched off. The market's long version stays on /marketrules.

interface Section {
  on: (flags: FeatureFlags) => boolean;
  text: (flags: FeatureFlags) => string;
}

const INTRO = `Here's everything I do for you ungrateful lot. Read it once, because I'm not repeating myself.`;

const OUTRO = `Now leave me alone.`;

const SECTIONS: Section[] = [
  {
    on: (f) => f.wordle.enabled,
    text: () =>
      `⛳ Wordle Golf
/wordle starts a round: pick how many holes (days) and how many mulligans (skip days) you need, because of course you do. Share your Wordle result here every day, the summary, not a screenshot of the words, you animal. Lowest score wins: 1 point per guess, 6.5 if you didn't finish, 7 if you didn't even play. /scorecard for this round, /leaderboard for the permanent record.`,
  },
  {
    on: (f) => f.market.enabled,
    text: () =>
      `📈 FriendStock
Post in the chat and you're listed on the market, like it or not. /setticker claims a ticker. /buy and /sell your friends (reply to their message, or /buy $TICKER 10), check /portfolio, /market and /value, and /options if you'd rather gamble. /marketrules for the long version.`,
  },
  {
    on: (f) => f.fishing.enabled,
    text: () =>
      `🎣 Fishing
/fish casts a line. The fishing day starts at sunrise. Resting your spot a few days makes for bigger fish, and the first few casts of the day do best, since the lake fishes out. Everything you catch goes in your bucket. /fishing is the leaderboard.`,
  },
  {
    on: (f) => f.store.enabled,
    text: (f) =>
      f.fishing.enabled
        ? `🛒 The General Store
/store sells your fish for beans and opens the store page: rods for bigger fish, boats to get away from the crowd, licenses for more casts a day, worms, tide charts, coolers, and messages in bottles. Fish spoil: fresh for 2 days, worth less every day after, rotten by day 6. ${f.pet.enabled ? "Sell them, feed them to the pet, or buy a cooler." : "Sell them or buy a cooler."}`
        : `🛒 The General Store
/store opens the store page and shows what's in your wallet.`,
  },
  {
    on: (f) => f.museum.enabled && f.store.enabled && f.fishing.enabled,
    text: () =>
      `🏛️ The Museum
It's a tab in the store page. Donate fish and junk to fill its cases, finish collections for perks the whole chat gets, and earn trophies (pin one next to your name on /fishing). /trophies shows yours, or reply to someone to see theirs. The month's biggest catch gets crowned Champion.`,
  },
  {
    on: crimeOn,
    text: () =>
      `🕶️ Crime
Cast past your license and you're poaching. Anyone can 🫳 Steal a fish left on the dock, so 🎒 Pack up yours before someone does. While you're hot, the game warden is listening, so watch your mouth, especially about fish. Get busted and you pay a fine, lose your Stash, and sit out the rest of the day. Do it again and you're suspended for days, and your gear gets towed until you pay to get it back at the store. Careful crime pays. Unload hot fish at the Black Market, or rat out your friends on the tip line for beans.`,
  },
  {
    on: (f) => f.pet.enabled,
    text: (f) =>
      `🐾 The Pet
/adopt a group pet, then keep it alive with /pet.${
        f.fishing.enabled ? ` It eats fish from your bucket, and a rotten one makes it sick (medicine from the store fixes that).` : ""
      } Ignore it and it dies. /graveyard has every pet you've let down.`,
  },
];

export function buildInstructions(flags: FeatureFlags): string {
  const sections = SECTIONS.filter((s) => s.on(flags)).map((s) => s.text(flags));
  return [INTRO, ...sections, OUTRO].join("\n\n");
}

export class InstructionsComposer extends Composer<MyContext> {
  constructor(features: (ctx: MyContext) => Promise<FeatureFlags>) {
    super();
    this.command("instructions", async (ctx) => replyInThread(ctx, buildInstructions(await features(ctx))));
  }
}
