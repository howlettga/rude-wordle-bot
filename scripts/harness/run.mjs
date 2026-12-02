// Runs every flow in scripts/harness/flows/ against a fresh in-memory world, prints ok / FAIL lines, and exits 1 on any
// failure. FLOW_VERBOSE=1 also prints each flow's narration and the recorded Telegram posts.
// npm run test:flows            (optionally: npm run test:flows -- crime, to run only flows whose file name matches)
import { readdirSync } from "node:fs";
import { createWorld } from "./setup.mjs";

const dir = new URL("./flows/", import.meta.url);
const only = process.argv[2];
const files = readdirSync(dir).filter((n) => n.endsWith(".mjs") && (!only || n.includes(only))).sort();
let failed = 0;
let total = 0;
for (const file of files) {
  const flow = await import(new URL(file, dir).href);
  console.log(`== ${flow.name ?? file} ==`);
  const w = await createWorld();
  try {
    await flow.run(w);
  } catch (e) {
    w.check(false, `flow threw: ${e?.stack ?? e}`);
  }
  for (const r of w.results) console.log(`  ${r.ok ? "ok  " : "FAIL"} ${r.label}`);
  total += w.results.length;
  failed += w.results.filter((r) => !r.ok).length;
}
console.log(failed ? `\n${failed} of ${total} flow checks FAILED` : `\nAll ${total} flow checks passed.`);
process.exit(failed ? 1 : 0);
