// Titles are visible to everyone in their own case: the three public ones always show (unearned, with the holder's name or
// null, until you hold one), held ones are earned and pinnable, 🦹 Most Wanted shows only to its holder, an unheld title
// can't be pinned, and /trophies' public view still shows only held titles. Real Museum DO.
export const name = "public-titles";

export async function run(w) {
  const { ANN, BOB, CAL, check, log, call, museumJson, q, m } = w;
  const titlesOf = async (u) => (await museumJson(u)).trophies.filter((t) => t.title);
  const awardCount = () => q(m.db, `SELECT COUNT(*) AS n FROM awards`)[0].n;

  log("== 1. Nobody holds anything: the three public titles show unearned and unclaimed ==");
  let t = await titlesOf(CAL);
  check(
    JSON.stringify(t.map((x) => x.id)) === JSON.stringify(["title:most_decorated", "title:head_curator", "title:pets_favorite"]),
    `Cal sees the three public titles in order, no Most Wanted: ${t.map((x) => x.id)}`
  );
  check(t.every((x) => !x.earned && x.takenBy === null && x.title === true && x.blurb), "all unearned, takenBy null, with blurbs");
  const first = (await museumJson(CAL)).trophies[0];
  check(first.title === true, "titles come before trophies");

  log("== 2. Ann earns an award and holds 👑: Ann sees it earned, Cal sees Ann's name ==");
  m.db.prepare(`INSERT INTO people (user_id, first_name) VALUES (?, ?)`).run(ANN.id, ANN.first_name);
  m.db.prepare(`INSERT INTO awards (user_id, award_id, earned_at) VALUES (?, 'wet_line', 1757000000)`).run(ANN.id);
  const before = awardCount();
  t = await titlesOf(ANN);
  const annCrown = t.find((x) => x.id === "title:most_decorated");
  check(annCrown.earned && annCrown.takenBy === null, "Ann holds 👑: earned, takenBy null");
  check(t.length === 3 && !t.find((x) => x.id === "title:head_curator").earned, "her other two are shown unearned");
  t = await titlesOf(CAL);
  const calCrown = t.find((x) => x.id === "title:most_decorated");
  check(!calCrown.earned && calCrown.takenBy === "Ann", `Cal sees 👑 held by Ann: ${calCrown.takenBy}`);
  check(awardCount() === before, "showing titles added no awards rows");
  check(!(await titlesOf(BOB)).some((x) => x.id === "title:most_wanted"), "Most Wanted is not shown to a non-holder");

  log("== 3. Pinning ==");
  let pin = await call(CAL, "POST", "/app/api/flair", { awardId: "title:most_decorated" }, "store");
  check(pin.status === 409, `Cal can't pin a title he doesn't hold: ${pin.status}`);
  pin = await call(ANN, "POST", "/app/api/flair", { awardId: "title:most_decorated" }, "store");
  check(pin.status === 200, `Ann can pin the one she holds: ${pin.status}`);
}
