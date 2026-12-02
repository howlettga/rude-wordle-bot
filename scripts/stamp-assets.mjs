// Stamps the store page's script and stylesheet links in public/app/index.html with a hash of each file's contents
// (app.js?v=1a2b3c4d5e), so a deploy that changes either one gives it a new URL. Telegram's in-app browser holds on to
// cached copies of the page's files even when the server says to revalidate, so without this, players keep seeing the
// old page after a deploy. Runs before every deploy (see package.json); only rewrites index.html when a hash changed.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const dir = new URL("../public/app/", import.meta.url);
const hash = (name) => createHash("sha256").update(readFileSync(new URL(name, dir))).digest("hex").slice(0, 10);

const page = new URL("index.html", dir);
const before = readFileSync(page, "utf8");
const after = before
  .replace(/href="app\.css(?:\?v=[0-9a-f]*)?"/, `href="app.css?v=${hash("app.css")}"`)
  .replace(/src="app\.js(?:\?v=[0-9a-f]*)?"/, `src="app.js?v=${hash("app.js")}"`);

if (!after.includes(`app.css?v=`) || !after.includes(`app.js?v=`)) {
  console.error("stamp-assets: couldn't find the app.css and app.js links in public/app/index.html");
  process.exit(1);
}
if (after !== before) {
  writeFileSync(page, after);
  console.log("stamp-assets: stamped app.css and app.js with new hashes");
} else {
  console.log("stamp-assets: hashes unchanged");
}
