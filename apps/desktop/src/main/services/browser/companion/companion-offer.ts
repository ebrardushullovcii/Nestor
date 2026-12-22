import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExternalBrowserFamily } from "@nestor/contracts";

/** What an unpaired extension needs to connect while pairing is open. */
export interface CompanionOffer {
  code: string;
  /** Only this kind of browser should take it. */
  browserFamily?: ExternalBrowserFamily;
}

const FILE = "pairing.json";

/**
 * Leaves the one-time code in the extension's own folder, so nobody has to
 * type it. Chrome shows that folder's files to this extension only, and any
 * program that can read it could already replace the extension there. The code
 * works once, for at most five minutes, and the file goes when it stops.
 */
export function placeOffer(folder: string, offer: CompanionOffer | null) {
  const path = join(folder, FILE);
  const temp = path + ".tmp";
  try {
    if (!offer) return rmSync(path, { force: true });
    writeFileSync(temp, JSON.stringify(offer), { mode: 0o600 });
    renameSync(temp, path);
  } catch {
    // Typing the code still works.
    rmSync(temp, { force: true });
  }
}
