import { LIVE_CONTEXT_LIMIT, NonEmptyStringSchema } from "@nestor/contracts";
import { net, shell } from "electron";
import { listInterviews } from "./job-context-port";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decode(text: string) {
  return text.replace(/&(#x?[\da-f]+|\w+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name.toLowerCase()] ?? whole;
    const hex = name[1]?.toLowerCase() === "x";
    const code = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function pageText(html: string) {
  const title = /<title[^>]*>([^<]*)</i.exec(html)?.[1] ?? "";
  const body = html
    .replace(
      /<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1>/gi,
      " ",
    )
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h\d|section|tr|ul|ol)>|<br\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decode(title + "\n" + body)
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\n ]*/g, "\n")
    .trim();
}

/** Reads the page behind a link the person pasted into their prep. */
export async function readLink(input: unknown) {
  const link = new URL(NonEmptyStringSchema.parse(input)).href;
  if (!/^https?:/.test(link)) throw new Error("Paste a web link.");
  const response = await net.fetch(link, {
    credentials: "omit",
    signal: AbortSignal.timeout(20_000),
  });
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !/^text\/(html|plain)/.test(type))
    throw new Error("Couldn’t read that page. Paste its text instead.");
  const source = await response.text();
  const text = type.startsWith("text/plain") ? source : pageText(source);
  // Pages that build themselves in the browser arrive nearly empty.
  if (text.length < 200)
    throw new Error("That page has no readable text. Paste its text instead.");
  return (link + "\n" + text).slice(0, LIVE_CONTEXT_LIMIT);
}

/** Opens a meeting link, but only one that is in the interview schedule. */
export async function openMeeting(input: unknown) {
  const url = NonEmptyStringSchema.parse(input);
  if (
    !listInterviews().some(({ place }) => place === url) ||
    !/^https?:$/.test(new URL(url).protocol)
  )
    throw new Error("This meeting is no longer in the schedule.");
  await shell.openExternal(url);
}
