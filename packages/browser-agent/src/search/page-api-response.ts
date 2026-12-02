// Only the preview is abbreviated. The reader keeps the original response,
// including whitespace, key order and fields outside these samples.
const previewText = (text: string, length: number) =>
  text.length > length ? text.slice(0, length) + "…" : text;

function previewValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return previewText(value, 200);
  if (Array.isArray(value)) return { itemCount: value.length };
  if (!value || typeof value !== "object") return value;
  const keys = Object.keys(value).slice(0, 16);
  if (depth === 0) return { keys: keys.map((key) => previewText(key, 80)) };
  return Object.fromEntries(
    keys.map((key) => [
      previewText(key, 80),
      previewValue((value as Record<string, unknown>)[key], depth - 1),
    ]),
  );
}

function sample(value: unknown): unknown {
  const preview = previewValue(value, 2);
  const text = JSON.stringify(preview);
  return text.length > 1600 ? previewText(text, 1600) : preview;
}

const titleKeys = new Set(["title", "jobtitle", "positiontitle"]);
const postingDetailKeys = new Set([
  "url",
  "href",
  "canonicalurl",
  "joburl",
  "postingurl",
  "absoluteurl",
  "applicationurl",
  "applyurl",
  "description",
  "jobdescription",
  "descriptionhtml",
]);

function isPostingRecord(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const types = Array.isArray(record["@type"])
    ? record["@type"]
    : [record["@type"]];
  if (
    types.some(
      (type: unknown) =>
        type === "JobPosting" ||
        type === "https://schema.org/JobPosting" ||
        type === "http://schema.org/JobPosting",
    )
  )
    return true;
  const populatedKeys = Object.keys(record)
    .filter((key) => {
      const field = record[key];
      return typeof field === "string" && field.trim().length > 0;
    })
    .map((key) => key.toLowerCase().replace(/[_-]/gu, ""));
  return (
    populatedKeys.some((key) => titleKeys.has(key)) &&
    populatedKeys.some((key) => postingDetailKeys.has(key))
  );
}

/** Describe possible posting collections without filtering or transforming the response. */
export function findPostingCollections(
  parsed: unknown,
): { pointer: string; recordCount: number }[] {
  const collections: { pointer: string; recordCount: number }[] = [];
  const pending = [{ value: parsed, pointer: "" }];
  while (pending.length) {
    const { value, pointer } = pending.pop()!;
    if (!value || typeof value !== "object") continue;
    let recordCount = 0;
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [key, child] of entries.reverse()) {
      if (isPostingRecord(child)) recordCount++;
      else if (child && typeof child === "object") {
        const token = key.replace(/~/gu, "~0").replace(/\//gu, "~1");
        pending.push({ value: child, pointer: `${pointer}/${token}` });
      }
    }
    if (recordCount) collections.push({ pointer, recordCount });
  }
  return collections;
}

export function summarizeApiBody(body: string, parsed: unknown) {
  if (Array.isArray(parsed))
    return {
      itemCount: parsed.length,
      sampleItems: parsed.slice(0, 3).map(sample),
    };
  if (!parsed || typeof parsed !== "object")
    return { sampleText: previewText(body, 750) };
  const entries = Object.entries(parsed);
  // Describe collections alongside scalar metadata, including pagination
  // cursors and next links, without assuming a particular site's schema.
  const collection = entries.find(([, value]) => Array.isArray(value));
  return {
    keyCount: entries.length,
    keys: entries.slice(0, 32).map(([key]) => previewText(key, 80)),
    metadata: sample(
      Object.fromEntries(entries.filter(([, value]) => !Array.isArray(value))),
    ),
    ...(collection && Array.isArray(collection[1])
      ? {
          collection: previewText(collection[0], 80),
          itemCount: collection[1].length,
          sampleItems: collection[1].slice(0, 3).map(sample),
        }
      : {}),
  };
}

export function readJsonPointer(root: unknown, pointer: string): unknown {
  if (!pointer) return root;
  if (!pointer.startsWith("/")) return undefined;
  let value = root;
  for (const part of pointer.slice(1).split("/")) {
    const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key))
      return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
