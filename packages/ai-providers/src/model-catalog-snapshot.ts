import type { ModelCatalog } from "./model-catalog";
import snapshot from "./model-catalog-snapshot.json";

/** The catalog the app ships; `node scripts/update-model-catalog.mjs` refreshes it. */
export const MODEL_CATALOG_SNAPSHOT = snapshot as ModelCatalog;
