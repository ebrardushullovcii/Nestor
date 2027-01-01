const IDENTITY_TOKEN_WORDS = new Set([
  "id",
  "key",
  "url",
  "uri",
  "path",
  "location",
  "token",
  "handle",
  "uuid",
  "ref",
]);

const PENDING_UPLOAD_STATE_RE =
  /^(?:pending|queued|allocated|initiated|reserved|processing|in[-_\s]?progress|uploading|waiting|started|scheduled)$/iu;

function namesIdentityField(field: string): boolean {
  const leaf =
    field
      .split(/[_\-\s]+|(?<=[a-z\d])(?=[A-Z])/u)
      .at(-1)
      ?.toLowerCase() ?? "";
  return IDENTITY_TOKEN_WORDS.has(leaf);
}

function looksLikeUploadToken(text: string, field: string | null): boolean {
  if (text.length < 6 || text.length > 2_000 || /\s/u.test(text)) return false;
  if (/^\d{4}-\d{2}-\d{2}/u.test(text)) return false;
  if (
    /^(?:application|text|image|audio|video|font|model|multipart)\/[a-z0-9.+-]+$/iu.test(
      text,
    )
  )
    return false;
  return /\d/u.test(text) || (field !== null && namesIdentityField(field));
}

export function extractResponseTokens(
  value: unknown,
  into: string[] = [],
  depth = 0,
  field: string | null = null,
): string[] {
  if (depth > 8) return into;
  if (typeof value === "string") {
    const text = value.trim();
    if (looksLikeUploadToken(text, field)) {
      into.push(text.toLowerCase());
      const parsed = URL.parse(text);
      if (parsed && parsed.pathname.length >= 6) {
        into.push(parsed.pathname.toLowerCase());
      }
    }
  } else if (Array.isArray(value)) {
    for (const entry of value)
      extractResponseTokens(entry, into, depth + 1, field);
  } else if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      extractResponseTokens(entry, into, depth + 1, key);
    }
  }
  return into;
}

export function responseBodySaysPending(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((entry) => responseBodySaysPending(entry, depth + 1));
  }
  return Object.entries(value as Record<string, unknown>).some(
    ([name, item]) => {
      const key = name.replace(/[-_\s]/gu, "").toLowerCase();
      if (
        ["status", "state", "uploadstatus", "uploadstate", "phase"].includes(
          key,
        ) &&
        typeof item === "string" &&
        PENDING_UPLOAD_STATE_RE.test(item.trim())
      ) {
        return true;
      }
      if (
        (key === "complete" || key === "completed" || key === "done") &&
        item === false
      ) {
        return true;
      }
      return responseBodySaysPending(item, depth + 1);
    },
  );
}

export function parseOptionalJson(
  text: string,
): { ok: true; value: unknown } | { ok: false } {
  const stripped = text
    .trimStart()
    .replace(
      /^(?:\)\]\}'\r?\n|while\s*\(\s*1\s*\)\s*;\s*|for\s*\(\s*;\s*;\s*\)\s*;\s*)/u,
      "",
    )
    .trimStart();
  if (!stripped) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(stripped) };
  } catch {
    return { ok: false };
  }
}
