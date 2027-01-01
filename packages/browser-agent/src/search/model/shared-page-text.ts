/**
 * Links present on every page of a batch, in the first page's order, and
 * each page's remaining links. Site navigation then appears once per request
 * instead of once per page; a link on only some pages stays with them.
 */
export function splitLinksOnEveryPage<
  Link extends { label: string; url: string },
>(pages: readonly (readonly Link[])[]): { shared: Link[]; own: Link[][] } {
  const key = (link: Link) => `${link.label}\n${link.url}`;
  if (pages.length < 2)
    return { shared: [], own: pages.map((page) => [...page]) };
  const onEvery = pages.slice(1).reduce(
    (common, page) => {
      const present = new Set(page.map(key));
      return new Set([...common].filter((link) => present.has(link)));
    },
    new Set((pages.at(0) ?? []).map(key)),
  );
  const shared = (pages.at(0) ?? []).filter((link) => onEvery.has(key(link)));
  return {
    shared,
    own: pages.map((page) => page.filter((link) => !onEvery.has(key(link)))),
  };
}

/**
 * Filter a pinned source-level shared link list to links present on every page
 * of a batch, preserving the pinned order. Returns null when any pinned link is
 * absent from a page in the batch so callers never assert a link that was not
 * on every page.
 */
export function splitLinksWithShared<
  Link extends { label: string; url: string },
>(
  pages: readonly (readonly Link[])[],
  shared: readonly Link[],
): { shared: Link[]; own: Link[][] } | null {
  if (!pages.length || !shared.length) return null;
  const key = (link: Link) => `${link.label}\n${link.url}`;
  const pageKeySets = pages.map((page) => new Set(page.map(key)));
  const sharedKeys = new Set<string>();
  for (const link of shared) {
    const linkKey = key(link);
    if (!pageKeySets.every((present) => present.has(linkKey))) return null;
    sharedKeys.add(linkKey);
  }
  return {
    shared: [...shared],
    own: pages.map((page) => page.filter((link) => !sharedKeys.has(key(link)))),
  };
}

/**
 * Intersect a pinned shared link list with the links present on every page of a
 * batch, preserving the pinned order.
 */
export function intersectSharedLinks<
  Link extends { label: string; url: string },
>(pages: readonly (readonly Link[])[], shared: readonly Link[]): Link[] {
  if (!pages.length || !shared.length) return [];
  const key = (link: Link) => `${link.label}\n${link.url}`;
  const pageKeySets = pages.map((page) => new Set(page.map(key)));
  return shared.filter((link) => {
    const linkKey = key(link);
    return pageKeySets.every((present) => present.has(linkKey));
  });
}

function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
}

/**
 * Encode one page's text against a pinned shared-block dictionary without
 * altering the dictionary. Unmatched blocks stay unused; joining string pieces
 * and referenced blocks reproduces `text` verbatim.
 */
export function encodePageTextWithShared(
  text: string,
  shared: readonly string[],
): string | Array<string | number> {
  if (!shared.length || !text) return text;
  const byFirstLine = new Map<
    string,
    Array<{ id: number; count: number; block: string }>
  >();
  for (const [id, block] of shared.entries()) {
    const blockLines = linesOf(block);
    const firstLine = blockLines[0];
    if (!firstLine) continue;
    const list = byFirstLine.get(firstLine) ?? [];
    list.push({ id, count: blockLines.length, block });
    byFirstLine.set(firstLine, list);
  }
  for (const list of byFirstLine.values()) {
    list.sort((a, b) => b.count - a.count);
  }
  const lines = linesOf(text);
  const parts: Array<string | number> = [];
  let start = 0;
  for (let index = 0; index < lines.length; ) {
    const candidates = byFirstLine.get(lines[index] ?? "");
    const matched = candidates?.find(
      (candidate) =>
        lines.slice(index, index + candidate.count).join("") ===
        candidate.block,
    );
    if (!matched) {
      index++;
      continue;
    }
    if (index > start) parts.push(lines.slice(start, index).join(""));
    parts.push(matched.id);
    index += matched.count;
    start = index;
  }
  if (!parts.length) return text;
  if (start < lines.length) parts.push(lines.slice(start).join(""));
  return parts;
}

/** Store verbatim runs of lines present on every page once, in page order. */
export function sharePageText(texts: readonly string[]): {
  shared: string[];
  pages: Array<string | Array<string | number>>;
} {
  const [first, ...rest] = texts;
  if (first === undefined || !rest.length)
    return { shared: [], pages: [...texts] };
  const leader = linesOf(first);
  const others = rest.map((text) => {
    const lines = linesOf(text);
    const positions = new Map<string, number[]>();
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      const found = positions.get(line);
      if (found) found.push(index);
      else positions.set(line, [index]);
    }
    return { lines, positions };
  });
  const shared: string[] = [];
  const byFirstLine = new Map<string, { id: number; count: number }>();
  for (let start = 0; start < leader.length; ) {
    const line = leader[start] ?? "";
    let count = leader.length - start;
    for (const { lines, positions } of others) {
      let longest = 0;
      for (const position of positions.get(line) ?? []) {
        let matched = 0;
        while (
          matched < count &&
          lines[position + matched] === leader[start + matched]
        )
          matched++;
        longest = Math.max(longest, matched);
      }
      count = longest;
      if (count < 2) break;
    }
    if (count < 2 || byFirstLine.has(line)) {
      start++;
      continue;
    }
    byFirstLine.set(line, { id: shared.length, count });
    shared.push(leader.slice(start, start + count).join(""));
    start += count;
  }
  const encode = (text: string) => {
    const lines = linesOf(text);
    const parts: Array<string | number> = [];
    let start = 0;
    for (let index = 0; index < lines.length; ) {
      const block = byFirstLine.get(lines[index] ?? "");
      if (
        !block ||
        lines.slice(index, index + block.count).join("") !== shared[block.id]
      ) {
        index++;
        continue;
      }
      if (index > start) parts.push(lines.slice(start, index).join(""));
      parts.push(block.id);
      index += block.count;
      start = index;
    }
    if (!parts.length) return text;
    if (start < lines.length) parts.push(lines.slice(start).join(""));
    return parts;
  };
  return { shared, pages: texts.map(encode) };
}
