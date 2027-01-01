import type { ApplyFormObservation } from "../../apply/types";

/**
 * Entries of an array field: copy ranges of the base field's entries, or new
 * entries. A copy may name the entries' new refs, in order: the same element
 * drawn again by the page keeps its facts and gets a new handle.
 */
type ArrayPart =
  | { copy: [number, number]; refs?: string[] }
  | { values: unknown[] };

/** A text field as lines: copy ranges of the base field's lines, or new lines. */
type TextPart = { copy: [number, number] } | { lines: string[] };

export interface SearchObservationDelta {
  kind: "delta";
  observationId: string;
  baseObservationId: string;
  set: Record<string, unknown>;
  unset: string[];
  arrays: Record<string, ArrayPart[]>;
  texts?: Record<string, TextPart[]>;
}

/**
 * Copy ranges of `base` and new entries that rebuild `current` exactly.
 * A run is extended while the next entry follows in the base, so repeated
 * entries (two "Apply" links, blank lines) do not break a long copy.
 */
function sequenceDelta<T>(
  base: readonly T[],
  current: readonly T[],
  key: (value: T) => string,
): Array<{ copy: [number, number] } | { added: T[] }> {
  const positions = new Map<string, number[]>();
  const baseKeys = base.map(key);
  baseKeys.forEach((value, index) => {
    const list = positions.get(value);
    if (list) list.push(index);
    else positions.set(value, [index]);
  });
  const currentKeys = current.map(key);
  const parts: Array<{ copy: [number, number] } | { added: T[] }> = [];
  for (let index = 0; index < current.length; ) {
    const last = parts.at(-1);
    if (
      last &&
      "copy" in last &&
      baseKeys[last.copy[0] + last.copy[1]] === currentKeys[index]
    ) {
      last.copy[1]++;
      index++;
      continue;
    }
    // Start the copy that runs longest from here. Only the encoding's size
    // depends on how many places are tried; the result is always exact.
    let bestStart = -1;
    let bestLength = 0;
    const key = currentKeys[index] ?? "";
    const entry = current.slice(index, index + 1);
    for (const start of (positions.get(key) ?? []).slice(0, 64)) {
      let length = 1;
      while (
        index + length < current.length &&
        baseKeys[start + length] === currentKeys[index + length]
      )
        length++;
      if (length > bestLength) {
        bestStart = start;
        bestLength = length;
      }
      if (index + length >= current.length) break;
    }
    if (bestStart >= 0) {
      parts.push({ copy: [bestStart, bestLength] });
      index += bestLength;
    } else {
      if (last && "added" in last) last.added.push(...entry);
      else parts.push({ added: entry });
      index++;
    }
  }
  // A copy written out costs more than a short run of new entries. Entries
  // come from `current`: a copy matched by key may differ from its base.
  const merged: typeof parts = [];
  let position = 0;
  for (const part of parts) {
    const length = "copy" in part ? part.copy[1] : part.added.length;
    const asAdded = current.slice(position, position + length);
    position += length;
    const literal =
      "copy" in part &&
      JSON.stringify(asAdded).length <= JSON.stringify(part).length;
    const previous = merged.at(-1);
    if ("added" in part || literal) {
      if (previous && "added" in previous) previous.added.push(...asAdded);
      else merged.push({ added: [...asAdded] });
    } else merged.push(part);
  }
  return merged;
}

function refOf(value: unknown): string | undefined {
  return value && typeof value === "object" && "ref" in value
    ? String((value as { ref: unknown }).ref)
    : undefined;
}

function withoutRef(value: unknown): string {
  if (!value || typeof value !== "object" || !("ref" in value))
    return JSON.stringify(value);
  return JSON.stringify({ ...value, ref: undefined });
}

/** A copy range refers to entries of that field in the named FULL base view. */
function arrayDelta(base: unknown[], current: unknown[]): ArrayPart[] {
  let position = 0;
  return sequenceDelta(base, current, withoutRef).map((part) => {
    if ("added" in part) {
      position += part.added.length;
      return { values: part.added };
    }
    const [start, count] = part.copy;
    const refs = current.slice(position, position + count).map(refOf);
    position += count;
    const same = refs.every(
      (ref, offset) => ref === refOf(base[start + offset]),
    );
    return same ? part : { copy: part.copy, refs: refs.map(String) };
  });
}

function textDelta(base: string, current: string): TextPart[] {
  return sequenceDelta(
    base.split("\n"),
    current.split("\n"),
    (line) => line,
  ).map((part) => ("copy" in part ? part : { lines: part.added }));
}

export function searchObservationDelta(
  base: ApplyFormObservation,
  current: ApplyFormObservation,
  baseObservationId: string,
  observationId: string,
): SearchObservationDelta {
  const before = base as unknown as Record<string, unknown>;
  const after = current as unknown as Record<string, unknown>;
  const delta: SearchObservationDelta = {
    kind: "delta",
    observationId,
    baseObservationId,
    set: {},
    unset: [],
    arrays: {},
  };
  for (const key of Object.keys(before))
    if (!(key in after)) delta.unset.push(key);
  for (const [key, value] of Object.entries(after)) {
    const previous = before[key];
    if (JSON.stringify(previous) === JSON.stringify(value)) continue;
    if (Array.isArray(value) && Array.isArray(previous)) {
      const parts = arrayDelta(previous, value);
      if (JSON.stringify(parts).length < JSON.stringify(value).length) {
        delta.arrays[key] = parts;
        continue;
      }
    }
    if (typeof value === "string" && typeof previous === "string") {
      const parts = textDelta(previous, value);
      if (JSON.stringify(parts).length < JSON.stringify(value).length) {
        (delta.texts ??= {})[key] = parts;
        continue;
      }
    }
    delta.set[key] = value;
  }
  return delta;
}

/** Reconstructs the exact observation, including metadata, order and removals. */
export function applySearchObservationDelta(
  base: ApplyFormObservation,
  delta: SearchObservationDelta,
): ApplyFormObservation {
  const result: Record<string, unknown> = { ...base, ...delta.set };
  for (const key of delta.unset) delete result[key];
  for (const [key, parts] of Object.entries(delta.arrays)) {
    const values = (base as unknown as Record<string, unknown>)[key];
    if (!Array.isArray(values)) throw new Error(`Missing base array ${key}`);
    const baseValues: unknown[] = values;
    result[key] = parts.flatMap((part) => {
      if ("values" in part) return part.values;
      const copied = baseValues.slice(
        part.copy[0],
        part.copy[0] + part.copy[1],
      );
      return part.refs
        ? copied.map((value, offset) => ({
            ...(value as Record<string, unknown>),
            ref: part.refs![offset],
          }))
        : copied;
    });
  }
  for (const [key, parts] of Object.entries(delta.texts ?? {})) {
    const text = (base as unknown as Record<string, unknown>)[key];
    if (typeof text !== "string") throw new Error(`Missing base text ${key}`);
    const lines = text.split("\n");
    result[key] = parts
      .flatMap((part) =>
        "lines" in part
          ? part.lines
          : lines.slice(part.copy[0], part.copy[0] + part.copy[1]),
      )
      .join("\n");
  }
  return result as unknown as ApplyFormObservation;
}
