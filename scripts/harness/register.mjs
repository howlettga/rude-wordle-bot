// Loader registration: `node --import ./scripts/harness/register.mjs ...` makes src/ importable under plain Node.
import { register } from "node:module";
register("./hooks.mjs", import.meta.url);
