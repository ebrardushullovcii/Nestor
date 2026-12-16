import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * A job board with its own candidate accounts: sign up with an emailed code,
 * keep a reusable profile and resume, and Easy Apply with that profile. Each
 * `/site-account/<board>/` id is an independent board with server-memory
 * accounts. `expire` ends the board's sessions, as a lapsed login would.
 */
const boards = new Map();
const JOBS = [
  { id: 1, title: "Platform Engineer", company: "Quill Harbor" },
  { id: 2, title: "Data Analyst", company: "Lantern Works" },
];
const PROFILE_FIELDS = [
  ["fullName", "Full name"],
  ["phone", "Phone"],
  ["headline", "Headline"],
  ["city", "City"],
];

function boardFor(id) {
  let board = boards.get(id);
  if (!board)
    boards.set(
      id,
      (board = {
        accounts: new Map(),
        sessions: new Map(),
        pendingCodes: new Map(),
        applications: [],
        stats: { registrations: 0, verifications: 0, signIns: 0, expired: 0 },
      }),
    );
  return board;
}

const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/gu,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

/** Synthetic candidate-account board; credentials and codes never reach logs. */
export async function handleSiteAccountReplica(
  req,
  res,
  url,
  { send, readPost, logPost },
) {
  const match =
    /^\/site-account\/([a-zA-Z0-9-]+)\/(?:(register|verify|inbox|login|logout|expire|profile|jobs|easy-apply|stats)(?:\/([1-9]\d*))?)?$/u.exec(
      url.pathname,
    );
  if (!match) return false;
  const [, id, route = "home", jobId] = match;
  const board = boardFor(id);
  const base = `/site-account/${id}`;
  const cookies = req.headers.cookie ?? "";
  const token = new RegExp(`(?:^|;\\s*)site_account_${id}=([a-f0-9]+)`, "u").exec(
    cookies,
  )?.[1];
  const email = token ? board.sessions.get(token) : undefined;
  const account = email ? board.accounts.get(email) : undefined;
  const signIn = (address) => {
    const next = randomBytes(16).toString("hex");
    board.sessions.set(next, address);
    res.setHeader(
      "Set-Cookie",
      `site_account_${id}=${next}; HttpOnly; SameSite=Lax; Path=${base}`,
    );
  };
  const page = (title, body, status = 200) =>
    send(
      status,
      `<!doctype html><html lang="en"><title>${escape(title)} | Candidate board</title><header><nav aria-label="Board"><a href="${base}/">Candidate board</a> <a href="${base}/jobs/1">Jobs</a> ${
        account
          ? `<a href="${base}/profile">My profile</a> <span>Signed in as ${escape(email)}</span> <a href="${base}/logout">Sign out</a>`
          : `<a href="${base}/login">Log in</a> <a href="${base}/register">Sign up</a>`
      }</nav></header><main><h1>${escape(title)}</h1>${body}</main></html>`,
    );
  const signInWall = (next) =>
    page(
      "Sign in to continue",
      `<p>${token ? "Your session expired. Sign in again to continue." : "Sign in or create an account to continue."}</p>${loginForm(next)}`,
      401,
    );
  const loginForm = (next = "") =>
    `<form method="post" action="${base}/login"><input type="hidden" name="next" value="${escape(next)}"><label>Email<input type="email" name="email" autocomplete="username" required></label><label>Password<input type="password" name="password" autocomplete="current-password" required></label><button>Sign in</button></form>`;
  /** Emails a fresh code to the address and returns the form that takes it. */
  const mailCode = (address) => {
    board.pendingCodes.set(address, randomBytes(4).toString("hex"));
    res.setHeader(
      "Set-Cookie",
      `site_account_mailbox_${id}=${encodeURIComponent(address)}; HttpOnly; SameSite=Lax; Path=${base}`,
    );
    return `<form method="post" action="${base}/verify"><input type="hidden" name="email" value="${escape(address)}"><label>Verification code<input name="code" autocomplete="one-time-code" required></label><button>Verify email</button></form>`;
  };
  const fields = req.method === "POST" ? await readPost(req) : {};

  if (route === "home") {
    page(
      "Find your next role",
      `<p>Create one candidate profile and Easy Apply to every job here.</p><ul>${JOBS.map(
        (job) =>
          `<li><a href="${base}/jobs/${job.id}">${escape(job.title)} at ${escape(job.company)}</a></li>`,
      ).join("")}</ul>`,
    );
  } else if (route === "register" && req.method === "GET") {
    page(
      "Create account",
      `<form method="post" action="${base}/register"><label>Email<input type="email" name="email" autocomplete="username" required></label><label>Password<input type="password" name="password" autocomplete="new-password" required></label><label>Confirm password<input type="password" name="confirm" autocomplete="new-password" required></label><button>Create account</button></form>`,
    );
  } else if (route === "register") {
    const address = String(fields.email ?? "").trim();
    if (!address || !fields.password || fields.password !== fields.confirm)
      page("Create account", "<p role=\"alert\">Passwords must match.</p>", 400);
    else if (board.accounts.has(address))
      page(
        "An account with that email already exists",
        `<p>Sign in instead.</p>${loginForm()}`,
        409,
      );
    else {
      board.stats.registrations++;
      const salt = randomBytes(16);
      board.accounts.set(address, {
        salt,
        hash: scryptSync(fields.password, salt, 32),
        verified: false,
        profile: Object.fromEntries(PROFILE_FIELDS.map(([key]) => [key, ""])),
        resume: null,
      });
      page(
        "Check your email",
        `<p>We sent a verification code to ${escape(address)}. Your account is not active until you enter it.</p>${mailCode(address)}`,
      );
    }
  } else if (route === "inbox") {
    const address = decodeURIComponent(
      new RegExp(`(?:^|;\\s*)site_account_mailbox_${id}=([^;]+)`, "u").exec(
        cookies,
      )?.[1] ?? "",
    );
    const code = board.pendingCodes.get(address);
    send(
      address ? 200 : 401,
      `<!doctype html><title>Inbox</title><main><h1>Inbox</h1>${
        code
          ? `<article><h2>Confirm your candidate account</h2><p>Your verification code is <strong>${code}</strong>.</p></article>`
          : "<p>No new messages.</p>"
      }</main>`,
    );
  } else if (route === "verify" && req.method === "POST") {
    board.stats.verifications++;
    const address = String(fields.email ?? "");
    const saved = board.accounts.get(address);
    if (!saved || board.pendingCodes.get(address) !== fields.code)
      page("The code did not match", "<p>Check the email and try again.</p>", 400);
    else {
      board.pendingCodes.delete(address);
      saved.verified = true;
      signIn(address);
      page(
        "Your email is verified",
        `<p>Your account is active. <a href="${base}/profile">Complete your profile</a> so employers can review it.</p>`,
      );
    }
  } else if (route === "login" && req.method === "GET") {
    page("Sign in", loginForm(url.searchParams.get("next") ?? ""));
  } else if (route === "login") {
    const address = String(fields.email ?? "").trim();
    const saved = board.accounts.get(address);
    const ok =
      saved &&
      fields.password &&
      timingSafeEqual(saved.hash, scryptSync(fields.password, saved.salt, 32));
    if (!ok) page("Sign-in failed", loginForm(fields.next), 401);
    else if (!saved.verified)
      page(
        "Verify your email first",
        `<p>We sent a new code to ${escape(address)}. Enter it to activate your account.</p>${mailCode(address)}`,
        403,
      );
    else {
      board.stats.signIns++;
      signIn(address);
      const next = /^\/site-account\//u.test(fields.next ?? "")
        ? fields.next
        : `${base}/profile`;
      res.writeHead(303, { Location: next, "Cache-Control": "no-store" });
      res.end();
    }
  } else if (route === "logout") {
    if (token) board.sessions.delete(token);
    res.setHeader(
      "Set-Cookie",
      `site_account_${id}=; Max-Age=0; Path=${base}`,
    );
    page("Signed out", `<p><a href="${base}/login">Sign in again</a></p>`);
  } else if (route === "expire") {
    board.stats.expired += board.sessions.size;
    board.sessions.clear();
    send(200, JSON.stringify({ expired: true }), "application/json");
  } else if (route === "profile" && !account) {
    signInWall(`${base}/profile`);
  } else if (route === "profile" && req.method === "POST") {
    for (const [key] of PROFILE_FIELDS)
      if (typeof fields[key] === "string") account.profile[key] = fields[key].trim();
    if (fields.resume?.filename && fields.resume.size > 0)
      account.resume = { filename: fields.resume.filename, size: fields.resume.size };
    logPost(`${base}/profile`, {
      ...account.profile,
      resume: account.resume?.filename ?? null,
    });
    res.writeHead(303, {
      Location: `${base}/profile?saved=1`,
      "Cache-Control": "no-store",
    });
    res.end();
  } else if (route === "profile") {
    const missing = PROFILE_FIELDS.filter(([key]) => !account.profile[key]).map(
      ([, label]) => label,
    );
    page(
      "My candidate profile",
      `${url.searchParams.get("saved") ? '<p role="status">Profile saved.</p>' : ""}<p>Employers see this profile when you Easy Apply.</p><dl><dt>Email</dt><dd>${escape(email)}</dd><dt>Resume on file</dt><dd>${account.resume ? escape(account.resume.filename) : "None"}</dd><dt>Profile</dt><dd>${missing.length ? `Missing: ${escape(missing.join(", "))}` : "Complete"}</dd></dl><form method="post" action="${base}/profile" enctype="multipart/form-data">${PROFILE_FIELDS.map(
        ([key, label]) =>
          `<label>${label}<input name="${key}" value="${escape(account.profile[key])}"${key === "phone" ? ' type="tel"' : ""}></label>`,
      ).join("")}<label>Resume<input type="file" name="resume" accept=".pdf,.doc,.docx,.txt"></label><button>Save profile</button></form>`,
    );
  } else if (route === "jobs") {
    const job = JOBS.find((entry) => entry.id === Number(jobId ?? 1));
    if (!job) page("Not found", "<p>No such job.</p>", 404);
    else
      page(
        `${job.title} at ${job.company}`,
        `<p>Remote. Apply with your candidate profile.</p>${
          account
            ? `<a class="button" href="${base}/easy-apply/${job.id}">Easy Apply</a>`
            : `<a class="button" href="${base}/login?next=${encodeURIComponent(`${base}/easy-apply/${job.id}`)}">Sign in to Easy Apply</a>`
        }`,
      );
  } else if (route === "easy-apply" && !account) {
    signInWall(`${base}/easy-apply/${jobId ?? 1}`);
  } else if (route === "easy-apply" && req.method === "GET") {
    const job = JOBS.find((entry) => entry.id === Number(jobId ?? 1)) ?? JOBS[0];
    const ready =
      account.resume && PROFILE_FIELDS.every(([key]) => account.profile[key]);
    page(
      `Easy Apply: ${job.title}`,
      `<p>Your saved profile is sent with this application.</p><dl>${PROFILE_FIELDS.map(
        ([key, label]) =>
          `<dt>${label}</dt><dd>${escape(account.profile[key]) || "Missing"}</dd>`,
      ).join("")}<dt>Resume</dt><dd>${account.resume ? escape(account.resume.filename) : "Missing"}</dd></dl>${
        ready
          ? `<form method="post" action="${base}/easy-apply/${job.id}"><label><input type="checkbox" name="confirm" required>My profile is accurate</label><button>Submit application</button></form>`
          : `<p role="alert">Complete your profile before using Easy Apply. <a href="${base}/profile">Open my profile</a></p>`
      }`,
    );
  } else if (route === "easy-apply") {
    const ready =
      account.resume && PROFILE_FIELDS.every(([key]) => account.profile[key]);
    if (!ready || fields.confirm !== "on")
      page("Application not sent", "<p role=\"alert\">Complete your profile and confirm it first.</p>", 400);
    else {
      board.applications.push({ job: Number(jobId), email });
      logPost(`${base}/easy-apply/${jobId}`, {
        job: Number(jobId),
        ...account.profile,
        resume: account.resume.filename,
      });
      page("Thank you! Your application has been received.", "<p>The employer sees your saved profile.</p>");
    }
  } else if (route === "stats") {
    send(
      200,
      JSON.stringify({
        ...board.stats,
        sessions: board.sessions.size,
        accounts: [...board.accounts].map(([address, saved]) => ({
          email: address,
          verified: saved.verified,
          profile: saved.profile,
          resume: saved.resume,
        })),
        applications: board.applications,
      }),
      "application/json",
    );
  } else page("Not found", "<p>No such page.</p>", 404);
  return true;
}
