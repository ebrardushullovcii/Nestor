import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import {
  BrowserVisualSnapshotRefSchema,
  BrowserVisualSnapshotRequestSchema,
  type BrowserVisualSnapshotRequest,
} from "@nestor/contracts";
import type { RuntimeState } from "../playwright-runtime-state";
import { pageTraceIsPrivate } from "../../page/page-trace/trace-privacy";
import { verificationInputMasks } from "../../page/page-trace/verification-inputs";
import { tracePage } from "../../page/page-trace/capture-trace";

function createVisualSnapshotId(): string {
  return `visual_snapshot_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
}

function createVisualSnapshotFileName(snapshotId: string): string {
  return `${snapshotId.replace(/[^a-zA-Z0-9_-]/g, "_")}.png`;
}

function createVisualSnapshotMetadataFileName(snapshotId: string): string {
  return `${snapshotId.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;
}

function getVisualSnapshotArtifactDir(userDataDir: string): string {
  return join(userDataDir, "visual-snapshots");
}

async function cleanupExpiredVisualSnapshots(input: {
  artifactDir: string;
  nowMs?: number;
  maxAgeMs?: number;
  maxFiles?: number;
}): Promise<void> {
  const nowMs = input.nowMs ?? Date.now();
  const maxAgeMs = input.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000;
  const maxFiles = input.maxFiles ?? 200;

  try {
    const entries = await readdir(input.artifactDir, { withFileTypes: true });
    const pngEntries = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".png"))
        .map(async (entry) => {
          const path = join(input.artifactDir, entry.name);
          const metadataPath = join(
            input.artifactDir,
            `${entry.name.slice(0, -4)}.json`,
          );
          try {
            const stats = await stat(path);
            const expiresAtMs = await readFile(metadataPath, "utf8")
              .then((content) => {
                const payload = JSON.parse(content) as { expiresAt?: unknown };
                return typeof payload.expiresAt === "string"
                  ? Date.parse(payload.expiresAt)
                  : Number.NaN;
              })
              .catch(() => Number.NaN);
            return { path, metadataPath, mtimeMs: stats.mtimeMs, expiresAtMs };
          } catch {
            return null;
          }
        }),
    );
    const files = pngEntries
      .filter(
        (
          entry,
        ): entry is {
          path: string;
          metadataPath: string;
          mtimeMs: number;
          expiresAtMs: number;
        } => entry !== null,
      )
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    const expired = files.filter((entry) => {
      if (Number.isFinite(entry.expiresAtMs)) {
        return entry.expiresAtMs <= nowMs;
      }

      return nowMs - entry.mtimeMs > maxAgeMs;
    });
    const overflow = files.slice(maxFiles);
    const pathsToDelete = new Set<string>();
    [...expired, ...overflow].forEach((entry) => {
      pathsToDelete.add(entry.path);
      pathsToDelete.add(entry.metadataPath);
    });

    await Promise.all(
      [...pathsToDelete].map((path) =>
        rm(path, { force: true }).catch(() => {}),
      ),
    );
  } catch {
    // Retention cleanup is best-effort and must never block browser work.
  }
}

async function safePageTitle(page: Page): Promise<string | null> {
  try {
    const title = await page.title();
    return title.trim() ? title.trim() : null;
  } catch {
    return null;
  }
}

function safePageUrl(page: Page): string | null {
  try {
    const url = page.url();
    if (!url || url === "about:blank") {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export async function captureVisualSnapshotForPage(
  runtime: RuntimeState,
  page: Page,
  request: BrowserVisualSnapshotRequest,
) {
  const normalizedRequest = BrowserVisualSnapshotRequestSchema.parse(request);
  const viewportSize = page.viewportSize();
  const masks = await verificationInputMasks(page);
  const screenshotBuffer = await page.screenshot({
    type: "png",
    animations: "disabled",
    ...(masks.length > 0 ? { mask: masks } : {}),
    timeout: 0,
    fullPage: normalizedRequest.mode === "full_page",
    ...(normalizedRequest.mode === "region" && normalizedRequest.region
      ? {
          clip: {
            x: normalizedRequest.region.x,
            y: normalizedRequest.region.y,
            width: normalizedRequest.region.width,
            height: normalizedRequest.region.height,
          },
        }
      : {}),
  });
  await tracePage(page, "visual_snapshot", screenshotBuffer);
  const capturedAt = new Date().toISOString();
  const dataUrl = `data:image/png;base64,${screenshotBuffer.toString("base64")}`;
  const snapshotId = createVisualSnapshotId();
  let storagePath: string | null = null;
  const warnings: string[] = [];

  if (
    normalizedRequest.retention.retention !== "temporary" &&
    !pageTraceIsPrivate(page)
  ) {
    try {
      const visualArtifactDir = getVisualSnapshotArtifactDir(
        runtime.options.userDataDir,
      );
      await mkdir(visualArtifactDir, { recursive: true });
      await cleanupExpiredVisualSnapshots({ artifactDir: visualArtifactDir });
      storagePath = join(
        visualArtifactDir,
        createVisualSnapshotFileName(snapshotId),
      );
      await writeFile(storagePath, screenshotBuffer);
      await writeFile(
        join(
          visualArtifactDir,
          createVisualSnapshotMetadataFileName(snapshotId),
        ),
        JSON.stringify(
          {
            snapshotId,
            capturedAt,
            purpose: normalizedRequest.purpose,
            mode: normalizedRequest.mode,
            retention: normalizedRequest.retention.retention,
            redactionLevel: normalizedRequest.retention.redactionLevel,
            expiresAt: normalizedRequest.retention.expiresAt,
          },
          null,
          2,
        ),
        "utf8",
      );
    } catch (error) {
      warnings.push(
        `Screenshot was captured in memory but could not be retained on disk: ${error instanceof Error ? error.message : "unknown storage error"}.`,
      );
    }
  }

  return BrowserVisualSnapshotRefSchema.parse({
    id: snapshotId,
    capturedAt,
    url: safePageUrl(page),
    pageTitle: await safePageTitle(page),
    mode: normalizedRequest.mode,
    purpose: normalizedRequest.purpose,
    label: normalizedRequest.label,
    region: normalizedRequest.region,
    viewport: viewportSize
      ? {
          x: 0,
          y: 0,
          width: viewportSize.width,
          height: viewportSize.height,
        }
      : null,
    mimeType: "image/png",
    dataUrl,
    storagePath,
    retention: normalizedRequest.retention,
    warnings,
  });
}
