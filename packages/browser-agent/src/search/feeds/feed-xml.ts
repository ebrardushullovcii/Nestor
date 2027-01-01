import { ErrorCodes, Tokenizer } from "parse5";
import { decodeHtmlEntities } from "../html/html-entities";

/** Direct children only, so a section's name can never become the job title. */
export class FeedElement {
  readonly children: FeedElement[] = [];
  text = "";

  constructor(readonly name: string) {}

  all(name: string) {
    return this.children.filter((child) => child.name === name);
  }

  child(name: string) {
    return this.children.find((child) => child.name === name);
  }

  value(name: string) {
    return decodeHtmlEntities(this.child(name)?.text.trim() ?? "");
  }

  metadata(...names: string[]) {
    return names.flatMap((name) => {
      const value = this.value(name);
      return value ? [{ name, value }] : [];
    });
  }
}

/**
 * Tokenize XML as foreign content for CDATA and entity support. HTML tree
 * construction would treat RSS <link> as void and implicitly close elements.
 * Never interpret an incomplete response as evidence a posting disappeared.
 */
export function parseFeedXml(xml: string): FeedElement {
  const document = new FeedElement("");
  const stack: FeedElement[] = [];
  let current = document;
  const invalid = (): never => {
    throw new Error("Malformed public provider XML feed.");
  };
  const append = ({ chars }: { chars: string }) => {
    current.text += chars;
  };
  const tokenizer = new Tokenizer(
    { sourceCodeLocationInfo: true },
    {
      onParseError(error) {
        // XML declarations look like bogus comments to the HTML tokenizer.
        if (
          error.code === ErrorCodes.unexpectedQuestionMarkInsteadOfTagName &&
          xml.startsWith("<?xml ", error.startOffset - 1)
        )
          return;
        invalid();
      },
      // parse5 folds tag names to lowercase. XML names are case sensitive.
      onStartTag({ tagName, location, selfClosing, attrs }) {
        if (
          !location ||
          tagName === "error" ||
          tagName === "errors" ||
          tagName.endsWith(":error")
        )
          return invalid();
        if (attrs.some(({ name, value }) => name === "rel" && value === "next"))
          throw new Error("The public XML catalog has another page.");
        const start = location.startOffset + 1;
        const child = new FeedElement(xml.slice(start, start + tagName.length));
        current.children.push(child);
        if (!selfClosing) {
          stack.push(current);
          current = child;
        }
      },
      onEndTag({ tagName, location }) {
        if (!location) return invalid();
        const start = location.startOffset + 2;
        if (current.name !== xml.slice(start, start + tagName.length))
          invalid();
        current = stack.pop() ?? invalid();
      },
      onCharacter: append,
      onWhitespaceCharacter: append,
      onNullCharacter: invalid,
      onDoctype: invalid,
      onComment() {},
      onEof() {},
    },
  );
  tokenizer.inForeignNode = true;
  tokenizer.write(xml, true);
  if (
    current !== document ||
    document.children.length !== 1 ||
    document.text.trim()
  )
    invalid();
  return document.children[0] ?? invalid();
}
