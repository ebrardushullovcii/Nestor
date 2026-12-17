import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createLiveAssistantStore } from "./live-assistant-store";
import { openLiveAssistantDatabase } from "./schema";

const startedAt = "2026-10-10T10:00:00.000Z";
const call = { id: "a", startedAt, status: "ended" };
const typed = {
  id: "type",
  source: "typed_question",
  text: "Private",
  startedAt,
};
const other = { ...call, id: "b" };
const folders: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const f of folders.splice(0))
    rmSync(f, { recursive: true, force: true });
});
function fixture() {
  const folder = mkdtempSync(path.join(os.tmpdir(), "old-live-"));
  folders.push(folder);
  const filePath = path.join(folder, "test.sqlite");
  const legacyFilePath = path.join(folder, "old.json");
  return {
    write: (...recentSessions: unknown[]) =>
      writeFileSync(legacyFilePath, JSON.stringify({ recentSessions })),
    open: () => createLiveAssistantStore({ filePath, legacyFilePath }),
    sql: () => openLiveAssistantDatabase(filePath),
  };
}
test("a bad or duplicate session leaves no partial import or receipt and retries on reopen", () => {
  const f = fixture();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const invalid of [{ id: "b" }, call]) {
    f.write(call, invalid);
    const store = f.open();
    expect(store.listSessions()).toHaveLength(0);
    store.close();
  }
  expect(warning).toHaveBeenCalledTimes(2);
  f.write(call, other);
  for (let i = 0; i < 2; i++) {
    const store = f.open();
    expect(store.listSessions()).toHaveLength(2);
    store.close();
  }
});
test("mirrored and standalone private prompts stay in chat, with note links preserved", () => {
  const f = fixture();
  const voice = {
    ...typed,
    id: "voice",
    source: "meeting_audio",
    text: "Remote",
  };
  f.write({
    ...call,
    transcriptSegments: [typed, voice, { ...typed, id: "again" }],
    transcriptAnnotations: [typed, voice].map((s) => ({
      body: s.text,
      createdAt: startedAt,
      transcriptSegmentId: s.id,
    })),
    chatConversation: {
      messages: [
        { id: "q", role: "user", content: typed.text, createdAt: startedAt },
        {
          id: "r",
          role: "assistant",
          content: "Answer",
          createdAt: startedAt,
          replyToMessageId: "q",
        },
      ],
    },
  });
  const store = f.open();
  const record = store.readRecord("a");
  store.close();
  expect(record?.lines).toMatchObject([{ text: "Remote", speaker: "them" }]);
  expect(record?.turns).toMatchObject([
    { question: "Private", answer: "Answer" },
    { question: "Private", answer: "" },
  ]);
  expect(record?.notes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ body: "Private", lineId: null }),
      expect.objectContaining({ body: "Remote", lineId: "a-l0" }),
    ]),
  );
});
test.each([true, false])(
  "v1 repair preserves existing answers and respects deletions (deleted %s)",
  (deleted) => {
    const f = fixture();
    f.write({
      ...call,
      transcriptSegments: [{ ...typed, source: "system_audio" }],
      chatConversation: {
        messages: [
          { id: "q", role: "user", content: typed.text, createdAt: startedAt },
        ],
      },
    });
    const store = f.open();
    if (deleted) store.deleteSession("a");
    store.close();
    const db = f.sql();
    db.exec(
      `UPDATE meta SET value='{"sessions":1}' WHERE key='legacy_import'; UPDATE turns SET answer='Saved';`,
    );
    db.close();
    f.write({ ...call, transcriptSegments: [typed] }, other);
    const reopened = f.open();
    const record = reopened.readRecord("a");
    expect(reopened.listSessions()).toHaveLength(deleted ? 0 : 2);
    reopened.close();
    if (!deleted) {
      expect(record?.lines).toEqual([]);
      expect(record?.turns).toMatchObject([{ id: "a-t0", answer: "Saved" }]);
    }
  },
);
