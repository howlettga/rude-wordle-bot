// Per-chat feature switches, flipped by the owner with /features (see feature-control.ts). Each chat
// only stores the switches the owner has actually flipped (see the ChatPause DO) — everything else falls
// back to defaultEnabled here, so adding a feature is just a new entry below plus a gate() line in
// bot.ts. Keys are stored in the DB and typed into /features, so never rename one; retire it instead.
//
// Pure data on purpose: storage-service.ts and the cron jobs import this too, without pulling in any
// composer. Order here is display order in /features, not handler order (that's bot.ts's job).
//
// /features only ever shows the bare key (see feature-control.ts); label is only used in the "turned off
// in this chat" notice for stale buttons, which only the public features (wordle, market) have.
export const FEATURES = [
  // Rounds, score submissions, nightly reminders
  { key: "wordle", label: "Wordle Golf", defaultEnabled: true },
  // Every market command, price tracking, and the market's scheduled jobs
  { key: "market", label: "Stock market", defaultEnabled: true },
  // /fish once a day, /fishing leaderboard, everyone's bucket of caught fish (what the pet eats)
  { key: "fishing", label: "Fishing", defaultEnabled: true },
  // /store card (sell fish for beans, buy rod / boat upgrades and worms, check your wallet), the Sell
  // button on /fish replies, and gear counting on casts. Selling and gear need fishing on too.
  { key: "store", label: "General store", defaultEnabled: true },
  // Trophies, the museum (donating fish and junk, collections, the record wall, the field guide, and the leaderboard)
  // in the store page, /trophies, and pinned flair on /fishing. It keeps counting while switched off, so
  // turning it back on misses nothing; it just shows nothing until then
  { key: "museum", label: "Museum", defaultEnabled: true },
  // Crime: poaching (casting past your license: poached fish, the Stash), stealing, the game warden (heat, arrests from chat,
  // patrols, fines), the black market and the tip line. Needs fishing and the store on too (see crimeOn). With it off, a cast
  // past the license is refused as before and the warden never rolls
  { key: "crime", label: "Crime", defaultEnabled: true },
  // One shared pet per chat: /adopt, /pet, /graveyard, begging in /fish replies, plus scheduled dying
  // warnings and deaths
  { key: "pet", label: "Group pet", defaultEnabled: true },
  // The garden: buy seeds, plant, water and harvest in a personal plot on the store page, sell the produce, feed it to the
  // pet, donate it to the museum, and share the plot to the chat. Needs the store on too (see gardenOn)
  { key: "garden", label: "Garden", defaultEnabled: true },
  // Personal plots, kept for later: they open only while Our Community Garden is at its biggest size (Garden.personalOpen) and
  // this switch is on. Needs the garden on too (see gardenPlotsOn)
  { key: "garden_plots", label: "Personal plots", defaultEnabled: true },
  // Counts "been", posts the tally on "bean", reports the bean tally to a question replying to that post
  { key: "beans", label: "Been/bean counter", defaultEnabled: true },
  // Replies when someone names the bot, replies to one of its jokes, or says "galen"
  { key: "replies", label: "Talk-back", defaultEnabled: true },
  // Keyword jokes in normal conversation (gas, commute, raise, ...)
  { key: "eastereggs", label: "Easter eggs", defaultEnabled: true },
  // The spank chain, the butthole replies, and the crudest easter-egg lines
  { key: "spicy", label: "Spicy", defaultEnabled: true },
] as const;

export type FeatureKey = (typeof FEATURES)[number]["key"];

export interface FeatureState {
  enabled: boolean;
  // When the owner last flipped this switch (null if never — it's on its default). Epoch seconds via
  // SQLite's own strftime, never a JS parse of its space-separated UTC string. runDailyCleanup's ghost
  // purge grace period keys off market's.
  changedAtEpochSec: number | null;
}

export type FeatureFlags = Record<FeatureKey, FeatureState>;

export interface FeatureOverride {
  key: string;
  enabled: boolean;
  changedAtEpochSec: number;
}

export function isFeatureKey(key: string): key is FeatureKey {
  return FEATURES.some((feature) => feature.key === key);
}

// The one place that decides whether crime is live: its own switch, and fishing and the store it lives in. Every
// caller (the cast, the warden's hook and alarm, the page) uses this rather than the bare switch.
export function crimeOn(flags: FeatureFlags): boolean {
  return flags.crime.enabled && flags.fishing.enabled && flags.store.enabled;
}

// The one place that decides whether the garden is live: its own switch, and the store it lives in (money goes through it).
export function gardenOn(flags: FeatureFlags): boolean {
  return flags.garden.enabled && flags.store.enabled;
}

// Personal plots may open: their own switch, and the garden. The community garden must also be at its biggest size, which the
// Garden DO decides (personalOpen); callers need both.
export function gardenPlotsOn(flags: FeatureFlags): boolean {
  return flags.garden_plots.enabled && gardenOn(flags);
}

// Overrides for keys that no longer exist (a retired feature) are ignored.
export function resolveFeatures(overrides: FeatureOverride[]): FeatureFlags {
  const flags = Object.fromEntries(
    FEATURES.map((feature) => [feature.key, { enabled: feature.defaultEnabled, changedAtEpochSec: null }])
  ) as FeatureFlags;
  for (const override of overrides) {
    if (isFeatureKey(override.key)) {
      flags[override.key] = { enabled: override.enabled, changedAtEpochSec: override.changedAtEpochSec };
    }
  }
  return flags;
}
