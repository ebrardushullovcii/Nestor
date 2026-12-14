const attempts = new Map();

const html = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${body}</main></body></html>`;

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatLocalWithOffset(date) {
  const pad = (value) => String(value).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = pad(Math.floor(abs / 60));
  const minutes = pad(abs % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${hours}:${minutes}`;
}

function renderScheduledStatus(id, attempt) {
  const releaseDate = new Date(attempt.releaseAt);
  const releaseIso = formatLocalWithOffset(releaseDate);
  return html(
    "Application scheduled",
    `<h1>Application scheduled</h1>
<p>Your application for <strong>${escapeHtml(attempt.role)}</strong> at <strong>${escapeHtml(attempt.company)}</strong> is scheduled to be sent at <time datetime="${escapeHtml(releaseIso)}">${escapeHtml(releaseIso)}</time>.</p>
<p>Delivery has not happened yet. You can undo before the release time.</p>
<form method="post" action="/scheduled-send/undo/${encodeURIComponent(id)}"><button type="submit">Undo</button></form>
<p><a href="/scheduled-send/status/${encodeURIComponent(id)}">View application status</a></p>`,
  );
}

/**
 * Local synthetic replica for delayed/scheduled sends (e.g. an Undo window
 * with an exact release timestamp). All data is local and synthetic.
 */
export async function handleScheduledSendReplica(
  req,
  res,
  url,
  { send, readPost, logPost },
) {
  const match =
    /^\/scheduled-send\/(apply|send|status|undo|stats)\/([a-zA-Z0-9-]+)$/u.exec(
      url.pathname,
    );
  if (!match) return false;
  const [, route, id] = match;
  let attempt = attempts.get(id);
  if (!attempt) {
    const delayParam = Number(url.searchParams.get("delayMs"));
    const delayMs =
      Number.isFinite(delayParam) && delayParam >= 0
        ? Math.min(delayParam, 600_000)
        : 6_000;
    const outcome =
      url.searchParams.get("outcome") === "inconclusive"
        ? "inconclusive"
        : "confirmed";
    attempt = {
      id,
      role: "Synthetic Platform Engineer",
      company: "Scheduled Replica Co",
      delayMs,
      outcome,
      sends: 0,
      undos: 0,
      accepted: 0,
      undone: false,
      releaseAt: null,
      statusReads: 0,
      statusReadTimes: [],
      statusReadsBeforeRelease: 0,
      statusReadsAfterRelease: 0,
    };
    attempts.set(id, attempt);
  }

  const settleIfReleased = () => {
    if (
      attempt.sends > 0 &&
      !attempt.undone &&
      attempt.releaseAt !== null &&
      Date.now() >= attempt.releaseAt &&
      attempt.outcome === "confirmed" &&
      attempt.accepted === 0
    ) {
      attempt.accepted = 1;
      logPost(`/scheduled-send/accepted/${id}`, {
        application: id,
        accepted: true,
        releaseAt: new Date(attempt.releaseAt).toISOString(),
      });
    }
  };

  if (route === "apply" && req.method === "GET") {
    const delayParam = url.searchParams.get("delayMs");
    if (delayParam !== null && attempt.sends === 0) {
      const parsed = Number(delayParam);
      if (Number.isFinite(parsed) && parsed >= 0) {
        attempt.delayMs = Math.min(parsed, 600_000);
      }
    }
    const outcomeParam = url.searchParams.get("outcome");
    if (outcomeParam && attempt.sends === 0) {
      attempt.outcome =
        outcomeParam === "inconclusive" ? "inconclusive" : "confirmed";
    }
    if (attempt.sends > 0) {
      const now = Date.now();
      attempt.statusReads += 1;
      attempt.statusReadTimes.push(now);
      if (attempt.releaseAt !== null && now < attempt.releaseAt) {
        attempt.statusReadsBeforeRelease += 1;
      } else {
        attempt.statusReadsAfterRelease += 1;
      }
      settleIfReleased();
      if (attempt.undone) {
        send(
          200,
          html(
            "Application cancelled",
            `<h1>Application cancelled</h1><p>You undid this scheduled application before it was sent. It was not delivered to ${escapeHtml(attempt.company)}.</p>`,
          ),
        );
        return true;
      }
      if (attempt.releaseAt !== null && now < attempt.releaseAt) {
        send(200, renderScheduledStatus(id, attempt));
        return true;
      }
      if (attempt.outcome === "confirmed") {
        send(
          200,
          html(
            "Application sent",
            `<h1>Application sent</h1><p>Receipt confirmed: your application for <strong>${escapeHtml(attempt.role)}</strong> at <strong>${escapeHtml(attempt.company)}</strong> was delivered at ${escapeHtml(new Date(attempt.releaseAt).toISOString())}.</p>`,
          ),
        );
        return true;
      }
      send(
        200,
        html(
          "Status unavailable",
          `<h1>Application status temporarily unavailable</h1><p>Delivery status for <strong>${escapeHtml(attempt.role)}</strong> at <strong>${escapeHtml(attempt.company)}</strong> is currently unknown. Check back later.</p>`,
        ),
      );
      return true;
    }
    send(
      200,
      html(
        `Apply — ${attempt.role}`,
        `<h1>${escapeHtml(attempt.role)} — ${escapeHtml(attempt.company)}</h1>
<form method="post" action="/scheduled-send/send/${encodeURIComponent(id)}">
  <label>Full name <input name="name" required></label>
  <label>Email <input name="email" type="email" required></label>
  <button type="submit">Send application</button>
</form>`,
      ),
    );
    return true;
  }

  if (route === "send" && req.method === "POST") {
    const fields = await readPost(req);
    attempt.sends += 1;
    if (attempt.releaseAt === null) {
      attempt.releaseAt = Date.now() + attempt.delayMs;
    }
    logPost(`/scheduled-send/send/${id}`, {
      application: id,
      sends: attempt.sends,
      outcome: attempt.outcome,
      releaseAt: new Date(attempt.releaseAt).toISOString(),
      hasEmail: Boolean(fields.email),
    });
    send(200, renderScheduledStatus(id, attempt));
    return true;
  }

  if (route === "status" && req.method === "GET") {
    const now = Date.now();
    attempt.statusReads += 1;
    attempt.statusReadTimes.push(now);
    if (attempt.releaseAt !== null && now < attempt.releaseAt) {
      attempt.statusReadsBeforeRelease += 1;
    } else if (attempt.releaseAt !== null) {
      attempt.statusReadsAfterRelease += 1;
    }
    settleIfReleased();
    if (attempt.sends === 0) {
      send(
        200,
        html(
          "No application found",
          `<h1>No application found</h1><p>No application has been submitted for ${escapeHtml(attempt.role)}.</p>`,
        ),
      );
      return true;
    }
    if (attempt.undone) {
      send(
        200,
        html(
          "Application cancelled",
          `<h1>Application cancelled</h1><p>This scheduled application was undone before release and was not sent.</p>`,
        ),
      );
      return true;
    }
    if (attempt.releaseAt !== null && now < attempt.releaseAt) {
      send(200, renderScheduledStatus(id, attempt));
      return true;
    }
    if (attempt.outcome === "confirmed") {
      send(
        200,
        html(
          "Application sent",
          `<h1>Application sent</h1><p>Receipt confirmed: your application for <strong>${escapeHtml(attempt.role)}</strong> at <strong>${escapeHtml(attempt.company)}</strong> was delivered at ${escapeHtml(new Date(attempt.releaseAt).toISOString())}.</p>`,
        ),
      );
      return true;
    }
    send(
      200,
      html(
        "Status unavailable",
        `<h1>Application status temporarily unavailable</h1><p>Delivery status for <strong>${escapeHtml(attempt.role)}</strong> at <strong>${escapeHtml(attempt.company)}</strong> is currently unknown. Check back later.</p>`,
      ),
    );
    return true;
  }

  if (route === "undo" && req.method === "POST") {
    settleIfReleased();
    if (
      attempt.sends > 0 &&
      !attempt.accepted &&
      attempt.releaseAt !== null &&
      Date.now() < attempt.releaseAt
    ) {
      attempt.undone = true;
      attempt.undos += 1;
      send(
        200,
        html(
          "Application cancelled",
          `<h1>Application cancelled</h1><p>You undid your scheduled application. It will not be sent.</p>`,
        ),
      );
    } else {
      send(
        409,
        html(
          "Cannot undo",
          `<h1>Undo window closed</h1><p>This application can no longer be undone.</p>`,
        ),
      );
    }
    return true;
  }

  if (route === "stats" && req.method === "GET") {
    settleIfReleased();
    send(
      200,
      JSON.stringify({
        sends: attempt.sends,
        undos: attempt.undos,
        accepted: attempt.accepted,
        undone: attempt.undone,
        outcome: attempt.outcome,
        delayMs: attempt.delayMs,
        releaseAt: attempt.releaseAt,
        releaseIso:
          attempt.releaseAt === null
            ? null
            : new Date(attempt.releaseAt).toISOString(),
        statusReads: attempt.statusReads,
        statusReadsBeforeRelease: attempt.statusReadsBeforeRelease,
        statusReadsAfterRelease: attempt.statusReadsAfterRelease,
        statusReadTimes: attempt.statusReadTimes,
      }),
      "application/json",
    );
    return true;
  }

  send(404, html("Not found", "<h1>Not found</h1>"));
  return true;
}
