// Refreshes the model catalog snapshot the app ships with (models.dev, the
// catalog OpenCode reads). The running app checks for a newer one every 5 minutes.
//   node scripts/update-model-catalog.mjs [path/to/api.json]
import { readFileSync, writeFileSync } from "node:fs";
import {
  MODELS_DEV_URL,
  readModelsDev,
} from "../packages/ai-providers/src/model-catalog/model-catalog.ts";

const source = process.argv[2];
const raw = source
  ? JSON.parse(readFileSync(source, "utf8"))
  : await (await fetch(MODELS_DEV_URL)).json();
const catalog = readModelsDev(raw, new Date().toISOString());
const target = new URL(
  "../packages/ai-providers/src/model-catalog/model-catalog-snapshot.json",
  import.meta.url,
);
writeFileSync(target, `${JSON.stringify(catalog)}\n`);
const listed = Object.values(catalog.providers).flat().length;
console.log(
  `${listed} provider models, ${Object.keys(catalog.byId).length} model ids`,
);
