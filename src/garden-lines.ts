// Every line Our Community Garden says: the card's title, status and activity lines, the pop-ups and the few posts (see
// docs/garden-plan.md). The voice is the opposite of the rest of the bot: kind, warm and community-minded. It thanks people,
// celebrates together and never blames anyone. No line ever shows a soil or health number: the land speaks in moods and soil in
// words. Pure, no runtime imports, like warden-lines.ts, whose {placeholder} style it follows.
//
// Placeholders: {name} (a first name), {planter}, {picker}, {plant} (a plant's name), {emoji}, {count}, {minutes}, {until} (a time
// the caller already formatted, "3:00pm"), {max}, {size} (the side length). The caller escapes names for HTML.
// Every pop-up line fits in 200 characters once filled.
import type { LandMood, SoilBand } from "./garden-math.js";

// Fills {placeholders} from vars. An unknown placeholder is left as it is, so a missing var shows up instead of vanishing.
export function fillLine(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);
}

// One of a few variants, chosen with an injected random in [0, 1) so the caller (and the tests) control it.
function pick(lines: readonly string[], random: () => number): string {
  return lines[Math.min(lines.length - 1, Math.floor(random() * lines.length))]!;
}

export const CARD_TITLE = "🌻 Our Community Garden";

const LAND_LINES: Record<LandMood, string> = {
  thriving: "🌱 The land is thriving",
  healthy: "🌿 The land is healthy",
  needs_love: "🍂 The land could use some love",
  struggling: "🥀 The land is struggling. A little care will help",
};

// The card's line about the land.
export function landLine(mood: LandMood): string {
  return LAND_LINES[mood];
}

const MOOD_NOTES: Record<LandMood, string> = {
  thriving: "Our garden is thriving.",
  healthy: "Our garden is healthy.",
  needs_love: "Our garden needs some love.",
  struggling: "Our garden is struggling. A little care will bring it back.",
};

// The same mood as a sentence, for the page's header.
export function moodNote(mood: LandMood): string {
  return MOOD_NOTES[mood];
}

// "💧 4 thirsty · ✨ 2 ripe · 🥀 1 wilting". Zero counts are left out; when nothing needs doing it is 🌼 All is well.
export function statusLine(counts: { thirsty: number; ripe: number; wilting: number }): string {
  const parts: string[] = [];
  if (counts.thirsty > 0) parts.push(`💧 ${counts.thirsty} thirsty`);
  if (counts.ripe > 0) parts.push(`✨ ${counts.ripe} ripe`);
  if (counts.wilting > 0) parts.push(`🥀 ${counts.wilting} wilting`);
  if (parts.length === 0) return "🌼 All is well";
  return parts.join(" · ");
}

// The chat's shared rain barrel (the watering can in the code), on its own line under the status: "🌧️ Rain barrel: 2 waterings
// ready".
export function barrelLine(available: number): string {
  return `🌧️ Rain barrel: ${available} watering${available === 1 ? "" : "s"} ready`;
}

const SOIL_WORDS: Record<SoilBand, string> = {
  rich: "rich soil",
  good: "good soil",
  neutral: "ordinary soil",
  tired: "tired soil",
  depleted: "worn-out soil",
};

// A tile's soil in words, for the page's tile detail.
export function soilWords(band: SoilBand): string {
  return SOIL_WORDS[band];
}

// The card's last line: what just happened, said warmly.
const ACTIVITY_WATERED = [
  "{name} watered the garden. Thank you! 💧",
  "{name} gave the thirsty plants a drink. 💧",
  "A little water from {name} goes a long way. 💧",
];
const ACTIVITY_HARVESTED = [
  "{name} picked {count} {emoji}. Enjoy! 🧺",
  "{name} brought in {count} {emoji} from the garden. 🧺",
  "A fine harvest: {name} picked {count} {emoji}. 🧺",
];

export function activityWatered(name: string, random: () => number): string {
  return fillLine(pick(ACTIVITY_WATERED, random), { name });
}
export function activityHarvested(name: string, count: number, emoji: string, random: () => number): string {
  return fillLine(pick(ACTIVITY_HARVESTED, random), { name, count: String(count), emoji });
}
export function activityPlanted(name: string, plant: string): string {
  return `${name} planted ${plant}. Welcome to the garden! 🌱`;
}
export function activityChopped(name: string, plant: string): string {
  return `${name} chopped and dropped the old plant for ${plant}, and the soil says thank you. 🌿`;
}
export function activityPulled(name: string, plant: string): string {
  return `${name} tidied up a ${plant}. 🧹`;
}
export function activityComposted(name: string): string {
  return `${name} composted something rotten into the soil. Nothing wasted! 🍂`;
}
export function activityWentToSeed(emoji: string, plant: string): string {
  return `A ${plant} went to seed ${emoji}, and a little one sprouted nearby. 🌱`;
}

// Pop-ups (an answerCallbackQuery or a toast).
const POPUP_WATERED = [
  "Thank you for watering{count}! 💧",
  "The plants thank you{count}. 💧",
  "A cool drink for the garden{count}. Thank you! 💧",
];
const POPUP_HARVESTED = ["You picked {count} {emoji}. Enjoy! 🧺", "Into the basket: {count} {emoji}. 🧺", "A lovely harvest: {count} {emoji}. 🧺"];

// "{count}" here is already " (3 plants)" or "", so one plant reads plainly.
export function watered(count: number, random: () => number): string {
  const suffix = count > 1 ? ` (${count} plants)` : "";
  return fillLine(pick(POPUP_WATERED, random), { count: suffix });
}
export function harvested(count: number, emoji: string, random: () => number): string {
  return fillLine(pick(POPUP_HARVESTED, random), { count: String(count), emoji });
}

export function canResting(minutes: number): string {
  const m = Math.max(1, Math.ceil(minutes));
  return `The rain barrel is empty. The next watering is ready in ${m} minute${m === 1 ? "" : "s"}. 💧`;
}
export const nothingThirsty = "Nothing is thirsty right now. Our garden is well looked after. 🌼";
export const tooWet = "That one can't hold any more water. 💧";
export const nothingToHarvest = "Nothing is ready to pick just yet. Good things take time. 🌱";
export function firstDibs(planter: string, until: string): string {
  return `${planter} has first dibs on this one until ${until}. 🌱`;
}
export const planted = "Planted! Thank you for helping our garden grow. 🌱";
export function choppedAndDropped(plant: string): string {
  return `Chopped and dropped. The old ${plant} will feed the soil. 🌿`;
}
export const pulled = "Pulled and tidied up. 🧹";
export const composted = "Composted. The soil says thank you! 🍂";
export function tooManyPlants(max: number): string {
  return `You have ${max} plants growing already. Let one settle in, and the garden will help look after it. 🌱`;
}
export const occupied = "Something is growing here already. 🌱";
export function notEstablished(until: string): string {
  return `This plant is still settling in. It can be replaced after ${until}. 🌱`;
}
export function inGrace(planter: string, until: string): string {
  return `${planter} has first dibs on this crop until ${until}. 🌱`;
}
export const noSeed = "You don't have that seed yet. The seed shop has plenty. 🌱";
export const outOfSeason = "That one is resting out of season. Something else will grow happily right now. 🌱";
export const offPlot = "That spot is resting for now. It'll be back when our garden grows. 🌱";
export function notAllowedToPull(planter: string): string {
  return `${planter} is still looking after this one. 🌱`;
}
export const lacedCompost = "That one isn't safe for the soil. Let's keep it out of the garden. 🍂";
export const notRotten = "Only rotten things go in the compost. This one is still good to use. 🍂";

// Posts to the chat, rare and warm.
export function weekly(result: "grew" | "shrank" | "stayed", size: number): string {
  const s = `${size}×${size}`;
  if (result === "grew") return `🌳 Our garden grew to ${s} this week! Thank you, everyone.`;
  if (result === "shrank") return `🌱 Our garden is resting at ${s} this week. A little care will bring it back.`;
  return `🌿 Our garden is staying at ${s} this week. Thank you for looking after it.`;
}
export const plotsOpened = "🏡 Our garden is at its biggest, and personal plots are open! Thank you, everyone.";
export const plotsClosed = "🏡 Personal plots are resting while our garden is a little smaller. Their plants are safe and waiting.";
export const trouble = "Our garden is thirsty. A little water would mean a lot. 🥀";
export function bigCrop(picker: string, planter: string, emoji: string, plant: string): string {
  return `🧺 ${picker} picked a lovely ${plant} ${emoji} that ${planter} grew. Sharing the harvest keeps our garden happy!`;
}
// An activity line only, never a post of its own.
export function wentToSeed(emoji: string, plant: string): string {
  return activityWentToSeed(emoji, plant);
}
