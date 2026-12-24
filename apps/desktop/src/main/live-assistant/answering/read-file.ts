import {
  LIVE_FILE_TEXT_LIMIT,
  type LiveFile,
  type LiveFileInput,
} from "@nestor/contracts";
import { loadPdfJs } from "../../adapters/resume-document/pdf";

/**
 * The words of a file for the chat box, fast enough for a call. Resumes are
 * read elsewhere, with their layout, which takes seconds.
 */
export async function readFile({
  name,
  bytes,
}: LiveFileInput): Promise<LiveFile> {
  const text = tidy(await wordsOf(name, bytes));
  if (!text)
    throw new Error(
      `${name} has no text to read. If it is a scan, attach a picture of it.`,
    );
  const cut = text.length > LIVE_FILE_TEXT_LIMIT;
  return {
    name,
    text: cut ? text.slice(0, LIVE_FILE_TEXT_LIMIT) : text,
    ...(cut && { cut }),
  };
}

function wordsOf(name: string, bytes: Uint8Array) {
  if (begins(bytes, "%PDF")) return pdf(name, bytes);
  if (begins(bytes, "PK") && /\.docx$/i.test(name)) return word(name, bytes);
  return plain(name, bytes);
}
const begins = (bytes: Uint8Array, mark: string) =>
  Buffer.from(bytes.subarray(0, mark.length)).toString("latin1") === mark;

/** Any text file, whatever it is called. What isn't text has zero bytes in it. */
function plain(name: string, bytes: Uint8Array) {
  const [first, second] = bytes;
  const wide =
    first === 0xff && second === 0xfe
      ? "utf-16le"
      : first === 0xfe && second === 0xff
        ? "utf-16be"
        : "utf-8";
  // Older Windows programs, Excel among them, still save in its own letters.
  for (const letters of [wide, "windows-1252"])
    try {
      const text = new TextDecoder(letters, { fatal: true }).decode(bytes);
      if (!text.includes("\0")) return text;
    } catch {
      // Not in these.
    }
  throw new Error(
    `Nestor can’t read ${name}. Attach a picture (PNG, JPEG or WebP), a PDF, a Word file (.docx) or a text file.`,
  );
}

async function pdf(name: string, bytes: Uint8Array) {
  const pdfjs = await loadPdfJs();
  const opening = pdfjs.getDocument({
    // It takes the bytes over.
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  const document = await opening.promise.catch((error: unknown) => {
    const locked = error instanceof Error && error.name === "PasswordException";
    throw new Error(
      locked
        ? `${name} is locked with a password.`
        : `Nestor couldn’t open ${name}. The file may be damaged.`,
      { cause: error },
    );
  });
  try {
    let text = "";
    // One page more than fits is enough to know that it is cut.
    for (
      let at = 1;
      at <= document.numPages && text.length <= LIVE_FILE_TEXT_LIMIT;
      at++
    ) {
      const { items } = await (await document.getPage(at)).getTextContent();
      const pieces = items.map((item) =>
        "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "",
      );
      text += pieces.join("") + "\n\n";
    }
    return text;
  } finally {
    await document.destroy();
  }
}

async function word(name: string, bytes: Uint8Array) {
  const { extractRawText } = (await import("mammoth")).default;
  try {
    return (await extractRawText({ buffer: Buffer.from(bytes) })).value;
  } catch (cause) {
    throw new Error(`Nestor couldn’t open ${name}. The file may be damaged.`, {
      cause,
    });
  }
}

const tidy = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
