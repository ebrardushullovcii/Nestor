import type { LiveImageInput, LiveSessionRecord } from "@nestor/contracts";
import { inOrder, isInterview, spokenRow, type CallRow } from "./call-text";

export interface ReviewRow extends CallRow {
  /** A picture sent at this point, which the AI has not described yet. */
  readonly picture?: { readonly ref: string; readonly id: string };
}

/** The conversation with a number on every line, and the pictures where they were sent. */
export function reviewRows(record: LiveSessionRecord): ReviewRow[] {
  const interview = isInterview(record.session);
  const spoken = inOrder(record.lines).map((line, i) => {
    const row = spokenRow(line, interview);
    return {
      at: line.startedAt,
      row: { ...row, text: `#${i + 1} ${row.text}` },
    };
  });
  const pictures = (record.pictures ?? []).map((picture, i) => ({
    at: picture.createdAt,
    row: pictureRow(picture, "P" + (i + 1)),
  }));
  return [...spoken, ...pictures]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map(({ row }) => row);
}

function pictureRow(
  { id, shows, gone }: NonNullable<LiveSessionRecord["pictures"]>[number],
  ref: string,
): ReviewRow {
  const text = `(Picture ${ref} was on screen here${shows ? ": " + shows : ""})`;
  return {
    speaker: "them",
    text,
    ...(shows || gone ? {} : { picture: { ref, id } }),
  };
}

/** The line the AI named by its number. */
export function lineOf(record: LiveSessionRecord, number: number | null) {
  return (number && inOrder(record.lines)[number - 1]?.id) || null;
}

/** More than this, and some companies refuse the whole request. The others get their turn when it is asked for again. */
const MOST = { pictures: 20, bytes: 16 * 1024 * 1024 };

export function picturesIn(
  rows: readonly ReviewRow[],
  read: (id: string) => LiveImageInput | null,
) {
  const attached: { ref: string; id: string; image: LiveImageInput }[] = [];
  let bytes = 0;
  for (const { picture } of rows) {
    if (!picture || attached.length === MOST.pictures) continue;
    const image = read(picture.id);
    if (!image || bytes + image.bytes.byteLength > MOST.bytes) continue;
    bytes += image.bytes.byteLength;
    attached.push({ ...picture, image });
  }
  return attached;
}
