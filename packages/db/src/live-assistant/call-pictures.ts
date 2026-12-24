import type { LiveCallPicture } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";
import type { Row } from "./rows";

type NewCallPicture = Omit<LiveCallPicture, "kept" | "shows" | "gone">;

const toPicture = (row: Row): LiveCallPicture => ({
  id: String(row.id),
  sessionId: String(row.session_id),
  turnId: String(row.turn_id),
  name: String(row.name),
  mimeType: String(row.mime_type) as LiveCallPicture["mimeType"],
  byteSize: Number(row.byte_size),
  createdAt: String(row.created_at),
  kept: !!row.kept,
  shows: String(row.shows),
  gone: !!row.gone,
});

/** What is known about each saved picture. The pictures themselves are files. */
export function callPictures(
  db: DatabaseSync,
  /** For what can happen while another program holds the file. */
  write: (operation: () => void) => void,
) {
  const add = db.prepare(`INSERT INTO call_pictures
    (id,session_id,turn_id,name,mime_type,byte_size,created_at)
    SELECT ?,id,?,?,?,?,? FROM sessions WHERE id=?`);
  const one = db.prepare("SELECT * FROM call_pictures WHERE id=?");
  const ofCall = db.prepare(
    "SELECT * FROM call_pictures WHERE session_id=? ORDER BY created_at, rowid",
  );
  const describe = db.prepare("UPDATE call_pictures SET shows=? WHERE id=?");
  const keep = db.prepare("UPDATE call_pictures SET kept=? WHERE id=?");
  const gone = db.prepare(
    "UPDATE call_pictures SET gone=1, kept=0, byte_size=0 WHERE id=?",
  );
  const left = db.prepare("SELECT * FROM call_pictures WHERE gone=0");
  const older = db.prepare(`SELECT p.* FROM call_pictures p
    JOIN sessions s ON s.id=p.session_id
    WHERE p.gone=0 AND p.kept=0 AND s.ended_at IS NOT NULL AND s.ended_at<?`);
  const used = db.prepare(
    "SELECT count(*) AS count, coalesce(sum(byte_size),0) AS bytes FROM call_pictures WHERE gone=0",
  );
  const list = (rows: unknown[]) => (rows as Row[]).map(toPicture);
  return {
    add: (p: NewCallPicture) =>
      write(() =>
        add.run(
          p.id,
          p.turnId,
          p.name,
          p.mimeType,
          p.byteSize,
          p.createdAt,
          p.sessionId,
        ),
      ),
    get(id: string) {
      const row = one.get(id);
      return row ? toPicture(row) : null;
    },
    ofCall: (sessionId: string) => list(ofCall.all(sessionId)),
    /** Saved with a review, which must not fail because of it. */
    describe: (id: string, shows: string) =>
      write(() => describe.run(shows, id)),
    keep: (id: string, kept: boolean) => void keep.run(kept ? 1 : 0, id),
    /** Its file was deleted. What it showed stays. */
    gone: (id: string) => void gone.run(id),
    /** Every one that still has a file. */
    left: () => list(left.all()),
    /** Not kept, of calls that ended before then. */
    endedBefore: (at: string) => list(older.all(at)),
    used() {
      const row = used.get();
      return { count: Number(row?.count ?? 0), bytes: Number(row?.bytes ?? 0) };
    },
  };
}
