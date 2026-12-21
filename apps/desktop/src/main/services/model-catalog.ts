import {
  catalogShrank,
  MODEL_CATALOG_SNAPSHOT,
  MODELS_DEV_URL,
  readModelsDev,
  type ModelCatalog,
} from "@nestor/ai-providers/model-catalog";
import { app } from "electron";
import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveDesktopUserDataDirectory } from "../setup/user-data-directory";

/**
 * The models.dev catalog, kept current the way OpenCode keeps it: checked at
 * startup and every five minutes with the copy's ETag, so an unchanged
 * catalog costs an empty 304. A new catalog replaces the saved copy and
 * reaches listeners at once; the shipped snapshot covers first runs offline.
 */
const CHECK_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

interface Saved {
  readonly etag: string | null;
  readonly catalog: ModelCatalog;
}

let saved: Saved | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

const file = () =>
  path.join(resolveDesktopUserDataDirectory(app), "model-catalog.json");

const fetchedAt = (catalog: ModelCatalog) => Date.parse(catalog.fetchedAt);

function load(): Saved {
  try {
    const copy = JSON.parse(readFileSync(file(), "utf8")) as Saved;
    // A newer app release ships a newer snapshot than an old saved copy.
    if (fetchedAt(copy.catalog) > fetchedAt(MODEL_CATALOG_SNAPSHOT))
      return copy;
  } catch {
    // No saved copy yet, or an unreadable one.
  }
  return { etag: null, catalog: MODEL_CATALOG_SNAPSHOT };
}

const current = () => (saved ??= load());

/** Which models each provider serves, where, and how much each accepts. */
export function modelCatalog(): ModelCatalog {
  return current().catalog;
}

/** Called after a newer catalog replaces the current one. */
export function onModelCatalogChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const facts = (catalog: ModelCatalog) =>
  JSON.stringify([catalog.providers, catalog.byId]);

async function persist(next: Saved) {
  const target = file();
  await writeFile(`${target}.tmp`, JSON.stringify(next));
  await rename(`${target}.tmp`, target);
}

async function check() {
  const known = current();
  try {
    const response = await fetch(MODELS_DEV_URL, {
      headers: known.etag ? { "If-None-Match": known.etag } : {},
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 304 || !response.ok) return;
    const catalog = readModelsDev(
      await response.json(),
      new Date().toISOString(),
    );
    // A broken or truncated download must not replace a good catalog.
    if (catalogShrank(catalog, known.catalog)) return;
    const changed = facts(catalog) !== facts(known.catalog);
    saved = { etag: response.headers.get("etag"), catalog };
    await persist(saved);
    if (changed) for (const listener of listeners) listener();
  } catch {
    // Offline, or a catalog that fails to read: keep the current copy and try at the next check.
  }
}

/** Starts the checks once; `NESTOR_DISABLE_MODELS_FETCH=1` keeps the app on its saved copy. */
export function startModelCatalogChecks(): void {
  if (timer || process.env.NESTOR_DISABLE_MODELS_FETCH === "1") return;
  void check();
  timer = setInterval(() => void check(), CHECK_MS);
  timer.unref();
}
