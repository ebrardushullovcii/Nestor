/**
 * `@nestor/ai-providers/model-catalog`: the models.dev catalog and its shipped
 * snapshot without the rest of the package, so Job Finder's assistant status
 * can read it at startup without loading provider SDKs.
 */
export {
  catalogShrank,
  MODELS_DEV_URL,
  readModelsDev,
  type ModelCatalog,
} from "./model-catalog";

export { MODEL_CATALOG_SNAPSHOT } from "./model-catalog-snapshot";
