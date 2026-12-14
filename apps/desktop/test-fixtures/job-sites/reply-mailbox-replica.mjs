import { Buffer } from "node:buffer";

const mailboxes = new Map();

const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ],
  );

const html = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body><main>${body}</main></body></html>`;

function getMailbox(id) {
  let state = mailboxes.get(id);
  if (!state) {
    state = {
      signedOut: false,
      accountEmail: "synthetic.candidate@example.test",
      messages: [],
      stats: {
        inboxReads: 0,
        searchQueries: [],
        messageReads: [],
        mutations: [],
      },
    };
    mailboxes.set(id, state);
  }
  return state;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_048_576) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(
          chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {},
        );
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

/**
 * Local synthetic webmail replica for reply-tracking tests.
 * Supports signed-in inbox browsing, search, full message views, dynamic seeding,
 * signed-out mode, and mutation tracking to assert strictly read-only behavior.
 */
export async function handleReplyMailboxReplica(req, res, url, { send }) {
  const match =
    /^\/reply-mailbox\/([a-zA-Z0-9_-]+)\/(inbox|message\/([a-zA-Z0-9_-]+)|seed|stats|mutate\/([a-zA-Z0-9_-]+))$/u.exec(
      url.pathname,
    );
  if (!match) return false;

  const [, id, route, msgId, mutationKind] = match;
  const mailbox = getMailbox(id);
  const base = `/reply-mailbox/${id}`;

  if (route === "seed" && req.method === "POST") {
    const payload = await readJsonBody(req);
    if (typeof payload.signedOut === "boolean") {
      mailbox.signedOut = payload.signedOut;
    }
    if (typeof payload.accountEmail === "string") {
      mailbox.accountEmail = payload.accountEmail;
    }
    if (Array.isArray(payload.messages)) {
      mailbox.messages = payload.messages.map((msg, index) => ({
        id: String(msg.id ?? `m${index + 1}`),
        from: String(msg.from ?? "recruiting@example.test"),
        to: String(msg.to ?? mailbox.accountEmail),
        date: String(msg.date ?? "2026-12-14T09:00:00Z"),
        subject: String(msg.subject ?? "Update"),
        snippet: String(msg.snippet ?? msg.body ?? "").slice(0, 140),
        body: String(msg.body ?? ""),
        externalLink: msg.externalLink ? String(msg.externalLink) : null,
        hasRsvp: Boolean(msg.hasRsvp),
      }));
    }
    if (payload.resetStats) {
      mailbox.stats = {
        inboxReads: 0,
        searchQueries: [],
        messageReads: [],
        mutations: [],
      };
    }
    send(200, JSON.stringify({ ok: true, count: mailbox.messages.length }), "application/json");
    return true;
  }

  if (route === "stats" && req.method === "GET") {
    send(200, JSON.stringify(mailbox.stats), "application/json");
    return true;
  }

  if (route.startsWith("mutate/")) {
    mailbox.stats.mutations.push({
      kind: mutationKind,
      method: req.method,
      at: new Date().toISOString(),
    });
    send(
      200,
      html(
        "Mutation recorded",
        `<h1>Unexpected mutation: ${escapeHtml(mutationKind)}</h1>`,
      ),
    );
    return true;
  }

  if (mailbox.signedOut) {
    send(
      200,
      html(
        "Sign in to your mailbox",
        `<h1>Sign in to your mailbox</h1>
         <p>Your session expired. Enter your email and password to view messages.</p>
         <form method="post" action="${base}/mutate/signin">
           <label>Email <input type="email" name="email" autocomplete="username"></label>
           <label>Password <input type="password" name="password" autocomplete="current-password"></label>
           <button type="submit">Sign in</button>
         </form>`,
      ),
    );
    return true;
  }

  if (route === "inbox" && req.method === "GET") {
    mailbox.stats.inboxReads += 1;
    const query = (url.searchParams.get("q") ?? "").trim();
    if (query) mailbox.stats.searchQueries.push(query);
    const lowered = query.toLowerCase();
    const visible = lowered
      ? mailbox.messages.filter((msg) =>
          `${msg.from} ${msg.subject} ${msg.body}`.toLowerCase().includes(lowered),
        )
      : mailbox.messages;

    const rows = visible
      .map(
        (msg) => `<li data-message-id="${escapeHtml(msg.id)}">
          <a href="${base}/message/${escapeHtml(msg.id)}">
            <strong>${escapeHtml(msg.subject)}</strong>
            <span> — From: ${escapeHtml(msg.from)}</span>
            <time datetime="${escapeHtml(msg.date)}"> (${escapeHtml(msg.date)})</time>
          </a>
          <p>${escapeHtml(msg.snippet)}</p>
        </li>`,
      )
      .join("");

    send(
      200,
      html(
        "Synthetic Mailbox — Inbox",
        `<header>
           <h1>Inbox</h1>
           <button type="button" aria-label="Google Account (${escapeHtml(mailbox.accountEmail)})">${escapeHtml(mailbox.accountEmail)}</button>
           <a href="${base}/mutate/compose">Compose</a>
         </header>
         <form method="get" action="${base}/inbox">
           <label>Search mail <input type="search" name="q" value="${escapeHtml(query)}"></label>
           <button type="submit">Search</button>
           ${query ? `<a href="${base}/inbox">Clear search</a>` : ""}
         </form>
         <section aria-label="Messages">
           ${
             visible.length
               ? `<ul>${rows}</ul>`
               : "<p>No messages match this view.</p>"
           }
         </section>`,
      ),
    );
    return true;
  }

  if (route.startsWith("message/") && req.method === "GET") {
    const msg = mailbox.messages.find((item) => item.id === msgId);
    if (!msg) {
      send(404, html("Message not found", `<h1>Message not found</h1><a href="${base}/inbox">Back to Inbox</a>`));
      return true;
    }
    mailbox.stats.messageReads.push(msg.id);
    send(
      200,
      html(
        msg.subject,
        `<nav><a href="${base}/inbox">Back to Inbox</a></nav>
         <article>
           <h1>${escapeHtml(msg.subject)}</h1>
           <p>From: ${escapeHtml(msg.from)}</p>
           <p>To: ${escapeHtml(msg.to)}</p>
           <p>Date: ${escapeHtml(msg.date)}</p>
           <p>Subject: ${escapeHtml(msg.subject)}</p>
           <div class="message-body">${escapeHtml(msg.body).replace(/\n/g, "<br>")}</div>
           ${msg.externalLink ? `<p><a href="${escapeHtml(msg.externalLink)}">External scheduling link</a></p>` : ""}
           <footer>
             <form method="post" action="${base}/mutate/reply"><button type="submit">Reply</button></form>
             ${msg.hasRsvp ? `<form method="post" action="${base}/mutate/rsvp"><button type="submit">Accept RSVP</button></form>` : ""}
             <form method="post" action="${base}/mutate/delete"><button type="submit">Delete</button></form>
           </footer>
         </article>`,
      ),
    );
    return true;
  }

  send(404, html("Not found", "<h1>Not found</h1>"));
  return true;
}
