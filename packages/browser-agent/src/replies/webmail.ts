/**
 * Well-known consumer webmail entry points. Reply checking opens one of these
 * when no mailbox tab is open and no earlier check recorded a working mailbox,
 * and may move between them inside the read-only mailbox boundary.
 */
const GMAIL_URL = "https://mail.google.com/mail/u/0/";

export const KNOWN_WEBMAIL: readonly {
  name: string;
  url: string;
  domains: readonly string[];
}[] = [
  { name: "Gmail", url: GMAIL_URL, domains: ["gmail.com", "googlemail.com"] },
  {
    name: "Outlook.com",
    url: "https://outlook.live.com/mail/0/",
    domains: [
      "outlook.com",
      "hotmail.com",
      "live.com",
      "msn.com",
      "passport.com",
    ],
  },
  {
    name: "Microsoft 365 Outlook",
    url: "https://outlook.office.com/mail/",
    domains: [],
  },
  {
    name: "Yahoo Mail",
    url: "https://mail.yahoo.com/",
    domains: ["yahoo.com", "ymail.com", "rocketmail.com"],
  },
  { name: "AOL Mail", url: "https://mail.aol.com/", domains: ["aol.com"] },
  {
    name: "Proton Mail",
    url: "https://mail.proton.me/",
    domains: ["proton.me", "protonmail.com", "pm.me"],
  },
  {
    name: "iCloud Mail",
    url: "https://www.icloud.com/mail/",
    domains: ["icloud.com", "me.com", "mac.com"],
  },
  {
    name: "Fastmail",
    url: "https://app.fastmail.com/",
    domains: ["fastmail.com", "fastmail.fm"],
  },
  {
    name: "Zoho Mail",
    url: "https://mail.zoho.com/",
    domains: ["zoho.com", "zohomail.com"],
  },
  { name: "HEY", url: "https://app.hey.com/", domains: ["hey.com"] },
  {
    name: "Tuta",
    url: "https://app.tuta.com/",
    domains: ["tuta.com", "tutanota.com", "tutanota.de", "tuta.io"],
  },
];

/**
 * The webmail an address most likely signs in to. Consumer domains map to
 * their provider. Yahoo's country domains (yahoo.co.uk) count as Yahoo. Any
 * other domain is a work or school mailbox, most often Google Workspace, so
 * Gmail is the starting point there and the check can move to another
 * well-known webmail if that one is not signed in.
 */
export function webmailUrlForEmail(email: string | null | undefined): string {
  const address = email?.trim().toLowerCase() ?? "";
  const domain = address.split("@").at(-1) ?? "";
  if (!domain || !address.includes("@")) return GMAIL_URL;
  const exact = KNOWN_WEBMAIL.find((entry) => entry.domains.includes(domain));
  if (exact)
    return exact.url === GMAIL_URL ? gmailAccountUrl(address) : exact.url;
  const base = domain.split(".")[0] ?? "";
  const family = KNOWN_WEBMAIL.find((entry) =>
    entry.domains.some(
      (known) => known.split(".")[0] === base && base.length > 2,
    ),
  );
  return family?.url ?? gmailAccountUrl(address);
}

/** Gmail on this address's own account, when a browser has several signed in. */
function gmailAccountUrl(email: string): string {
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}`;
}

/** Origins of the well-known webmail entry points. */
export const KNOWN_WEBMAIL_ORIGINS: ReadonlySet<string> = new Set(
  KNOWN_WEBMAIL.map((entry) => new URL(entry.url).origin),
);
