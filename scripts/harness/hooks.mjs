// Module hooks: stub `cloudflare:workers`, and let src/*.js specifiers resolve to their .ts files.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
export async function resolve(spec, ctx, next) {
  if (spec === "cloudflare:workers") return { url: new URL("./cf-stub.mjs", import.meta.url).href, shortCircuit: true };
  if (spec.endsWith(".js") && ctx.parentURL?.includes("/src/")) {
    const ts = new URL(spec.replace(/\.js$/, ".ts"), ctx.parentURL);
    if (existsSync(fileURLToPath(ts))) return { url: ts.href, shortCircuit: true };
  }
  return next(spec, ctx);
}
