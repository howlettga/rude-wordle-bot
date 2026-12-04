// Every flavor line a /fish reply can carry. They're meant to hint at the hidden mechanics (see
// fishing-math.ts) without ever naming them: how busy the shared lake is, that you cast too recently, what
// the tide is doing. Add or cut freely; each set just needs at least one line.
//
// Rotation (see rotatingLine): every chat gets its own shuffled order of each set every day, and the day's
// casts walk through it one by one, so a line doesn't repeat within a day until its set runs out, and
// mornings don't always open the same way. Nothing is stored for it.
import type { CatchHint, LakeTier } from "./fishing-math.js";

// The refusals of a /fish with no cast left today (see FishingCastResult's ALREADY_FISHED reason). Packing up is public (its
// line is posted), so "packed" leaks nothing; "done" covers the license's legal casts and the daily cap.
export const ALREADY_FISHED_LINES = {
  packed: "You already brought your boat back to the dock today. Come back tomorrow.",
  done: "You already fished today. Come back tomorrow.",
} as const;

// The fallback flavor line when nothing more specific applies (see handleFish for which line wins), by how
// many casts the chat has already made today (see lakeTier).
export const LAKE_LINES: Record<LakeTier, string[]> = {
  fresh: [
    "The water's so still it's a little unsettling.",
    "No footprints on the dock. Just yours.",
    "The fish haven't had their coffee yet.",
    "Untouched water. Nobody's ruined it yet.",
    "A heron nods at you. Professional courtesy.",
    "Not even the regulars are up.",
    "The lake doesn't know your name yet.",
    "First one here. The lake seems almost happy to see you.",
  ],
  calm: [
    "Someone left a thermos on the dock. Still warm.",
    "There's a fresh hook in the dock post. Not yours.",
    "You hear a cooler lid shut somewhere across the water.",
    "Somebody's lawn chair is still warm.",
    "A boat wake rocks the dock. Polite company.",
    "The fish have seen a lure or two today. They're still curious.",
    "Fresh bait wrapper on the dock. You're not first.",
    "A ripple or two. Somebody beat you here.",
  ],
  busy: [
    "The dock is starting to smell like other people's sandwiches.",
    "Somebody's speaker is playing Margaritaville. The fish have opinions.",
    "There's a line forming at the bait shop.",
    "The fish are holding a meeting about you people.",
    "Too many hooks in the water. The fish are reading the reviews.",
    "The guy next to you won't stop talking about crypto.",
    "A fish surfaces, looks around at all of you, and leaves.",
    "The parking lot is full.",
  ],
  crowded: [
    "You cast and hooked someone else's line.",
    "There's a guy in waders standing exactly where you wanted to be.",
    "The fish have unionized.",
    "You can hear the fish laughing.",
    "Every fish in here already has a lip piercing from earlier today.",
    "The lake has the energy of a Costco on a Saturday.",
    "Someone's dog is swimming through your spot.",
    "You could walk across this lake on the fishing lines.",
  ],
  fished_out: [
    "The lake is mostly hooks now.",
    "One minnow is left, and it won't make eye contact.",
    "You're pretty sure that splash was a tear.",
    "The fish have filed a restraining order against the entire chat.",
    "The lake has gone to its happy place. You're not invited.",
    "There's nothing left in here but trauma and one boot.",
    "Even the seaweed looks tired.",
    "Come back tomorrow. The lake needs to sleep this off.",
  ],
};

// On a poor catch, what dragged it down (see hintFor). "spot" is the angler casting too often; the lake
// lines above are everyone's.
export const HINT_LINES: Record<CatchHint, string[]> = {
  spot: [
    "The fish here remember your face.",
    "That spot is still recovering from your last visit.",
    "The fish here have a group chat now. You're the main topic.",
    "Someone left a note in the water: \"not you again.\"",
    "The one that got away last time told everyone.",
    "Your spot needs some space. It's not you. It's definitely you.",
    "Your usual fish called in sick.",
    "You're loving this spot to death.",
  ],
  low_tide: [
    "The water's lower than your standards.",
    "You can see the bottom. The bottom can see you.",
    "The dock is a lot taller than usual today.",
    "Half the lake went somewhere. The fish went with it.",
    "The moon is not on your side today.",
    "Barnacles you've never seen before are out sunbathing.",
    "The water pulled back like it's avoiding you.",
    "The fish are deep today, and they're not coming up for you.",
  ],
};

// High (or king) tide. The 🌊 is the one consistent tell; king tides read the same, so they stay a surprise.
export const HIGH_TIDE_LINES = [
  "🌊 The water's up to the second step on the dock.",
  "🌊 The moon owes you one today.",
  "🌊 The lake is feeling generous. Don't make it weird.",
  "🌊 The tide came in like it had somewhere to be.",
  "🌊 The dock is wet in places it's never been wet.",
  "🌊 Big water today.",
];

// Under "You reeled in ___!" when the catch is junk.
export const JUNK_LINES = [
  "Worthless.",
  "Nobody wants this. Not even the lake.",
  "The lake thanks you for taking that off its hands.",
  "One fish's trash is still trash.",
  "Do not show this to the pet.",
  "You've been robbed, somehow.",
];

// A flounder's flavor line, in place of the lake, hint or tide line (a pet still beats it): a field note on flounder sex
// and spawning, in honor of a flounder researcher in the chat (FLOUNDER_HONOREE, a secret so the name stays out of git;
// see FLOUNDER_DAY). The prefix is a dedication, not her words: never put a quote in her mouth.
//
// Every note is a published finding, checked against its source before it went in, and reads on its own (a note never
// leans on another one). Southern flounder is Paralichthys lethostigma; Japanese flounder is P. olivaceus. Sources:
//   temperature, NC nursery sex ratios, the 35-65 mm window, the 50% ceiling: doi.org/10.1038/s41598-019-42944-x
//   tank color and dietary cortisol (southern): doi.org/10.1093/icb/ict093
//   cortisol and metyrapone (Japanese): doi.org/10.1210/en.2010-0228
//   fadrozole and estrogen rescue (Japanese): Kitano et al. 2000, Molecular Reproduction and Development 56
//   amhy and the amh receptor (Japanese): doi.org/10.3389/fgene.2022.1007548
//   size and age by sex: lsu.edu/seagrantfish/resources/factsheets/flounderdoormats.htm
//   legal-size fish are female: saltwaterfishing.sc.gov/pdf/FlounderSnapshot.pdf
//   spawning season, larval drift: doi.org/10.1080/19425120.2015.1079578; Onslow Bay: deq.nc.gov/flounder-symposium
//   gynogenesis, XX males, Galveston Bay: scientia.global/dr-todd-sink-farming-an-all-female-flounder-population
export function flounderNotePrefix(honoree: string | undefined): string {
  return honoree ? `🎓 In honor of ${honoree}:` : "🎓";
}
export const FLOUNDER_NOTES = [
  // How sex gets decided
  "Southern flounder sex isn't purely genetic. The water temperature a juvenile grows up in can turn a genetic female into a male.",
  "For southern flounder, about 23°C (73°F) is the best water temperature for making females. Rearing them at 18°C or 28°C pushes both toward males.",
  "A southern flounder's sex is settled when it's about 35 to 65 mm long, while it's still a juvenile in an estuary nursery.",
  "Temperature can turn a genetically female southern flounder into a male, but never the reverse, so at best a group of young southern flounder comes out about half female.",
  // Out in the wild
  "Juvenile southern flounder from North Carolina's warmest nurseries, averaging over 27°C, ran as high as 94% male. The cooler northern nurseries, near 23°C, made the most females.",
  "Southern flounder raised in the lab on temperatures copied from wild North Carolina nurseries came out with the same male-skewed sex ratios as the wild fish.",
  "The water temperatures that skew southern flounder male are within the range of ocean warming projected under climate change.",
  "One survey of southern flounder in Galveston Bay, Texas, found about 16 males for every female.",
  "Fishery models usually assume young southern flounder are half male and half female, because there's no practical way to sex juveniles in the wild.",
  // Stress and hormones
  "Young southern flounder raised in light blue tanks came out 75 to 95% male, compared with fish in black or gray tanks. The blue-tank fish also had higher cortisol.",
  "Southern flounder fed the stress hormone cortisol during sex determination turn male. In one study, untreated fish were nearly all female, but the highest cortisol dose left only 13% female.",
  "Japanese flounder raised at 27°C have more cortisol than ones raised at 18°C, and blocking cortisol production with the drug metyrapone stops warm water from turning genetic females into males.",
  "In Japanese flounder, cortisol turns genetic females male by shutting down aromatase, the enzyme that turns testosterone into the estrogen a developing ovary needs.",
  "Genetically female Japanese flounder fed fadrozole, a drug that blocks aromatase, grow up male. Adding estrogen to the same feed cancels the effect.",
  "Japanese flounder have XX/XY sex chromosomes, and the master switch for male development is a Y-linked copy of the amh gene, called amhy.",
  "Genetically female Japanese flounder without a working amh receptor stay female even in warm water that would normally turn them male.",
  // Size, age and the fishery
  "Female southern flounder grow far bigger than males. One Louisiana study found females over 30 inches long, while males stayed under 17.",
  "In one Louisiana study, male southern flounder lived at most 4 years, while females lived to 8.",
  "Male southern flounder rarely reach the minimum size limit, so almost every legal-size southern flounder anglers keep is female.",
  // Spawning and farming
  "Adult southern flounder leave the estuaries in fall to spawn offshore, roughly November through March. Their larvae drift back into the estuaries at 1 to 2 months old.",
  "Nobody knows exactly where southern flounder spawn. One North Carolina larval-drift model points to a likely hotspot in southern Onslow Bay.",
  "To breed all-female southern flounder, researchers fertilize eggs with UV-irradiated sperm that adds no DNA, then shock the eggs so they keep a full set of the mother's chromosomes.",
  "An XX southern flounder raised in warm water or fed a male hormone becomes a functional male. Bred with normal females, it sires offspring that are 100% genetic females.",
];
