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
