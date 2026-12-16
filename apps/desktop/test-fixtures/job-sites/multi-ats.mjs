// Synthetic applications only. The audit records the actual multipart payload,
// including repeated keys and unsuccessful attempts, independently of the UI.
// Start at /multi-ats/?run=<unique-id> and read /multi-ats/audit?run=<same-id>
// on the same fixture server. The per-run ledger lives until the server exits.
const countries = [
  "Germany",
  "India",
  "Kosovo",
  "United Kingdom",
  "United States",
];
const skills = [
  "Java",
  "JavaScript",
  "React",
  "React Native",
  "Ruby on Rails",
  "SQL",
  "PostgreSQL",
  "TypeScript",
];
const ranges = ["0–2", "3–5", "6+"];
const history = {
  experience: {
    title: "Job title",
    employer: "Company",
    city: "Location",
    description: "Responsibilities",
  },
  education: {
    degree: "Degree",
    school: "School",
    subject: "Field of study",
    description: "Summary",
  },
};
const roles = {
  pinpoint: [
    "Backend Engineer",
    "Birch Workshop",
    "Remote worldwide. Build and scale Rails services.",
  ],
  workable: [
    "Platform Engineer",
    "Cedar Harbor",
    "Remote worldwide. Operate our cloud infrastructure and mentor engineers.",
  ],
  workday: [
    "Web Engineer",
    "Iris Labs",
    "Remote worldwide. Build accessible applications with React and TypeScript.",
  ],
  compensation: [
    "Software Engineer",
    "Fern Systems",
    "Work remotely from your home country without relocating or move to Germany. We offer relocation assistance and visa sponsorship in Germany. No existing German work permit is required for the remote option.",
  ],
};

function picker(name, label, options, mode) {
  const dummy = mode === "fixed";
  const wd = mode === "multi" || mode === "country";
  const prefix = wd ? "wd" : "react-select";
  return `<div class="field" data-picker="${mode}" data-name="${name}">
    <label for="react-select-${name}-input">${label} *</label>
    <div class="${prefix}__control" data-control>
      <div class="${prefix}__value-container">
      <div data-chips ${wd ? 'data-automation-id="selectedItemList"' : ""}></div>
      <div class="${prefix}__placeholder" data-placeholder>Select...</div>
      <div class="${prefix}__input-container">
      <input type="text" id="react-select-${name}-input" role="combobox" aria-autocomplete="${dummy ? "none" : "list"}"
        aria-expanded="false" aria-controls="${name}-menu" autocomplete="off"
        ${dummy ? 'inputmode="none" aria-readonly="true" class="css-1hac4vs-dummyInput"' : 'class="react-select__input"'}
        ${wd ? 'data-automation-id="searchBox"' : ""}>
      </div></div>
    </div>
    <div hidden id="${name}-menu" class="${prefix}__menu" data-menu></div>
    <select hidden aria-hidden="true" tabindex="-1" class="mobile-select">
      <option value="blank" selected>Select...</option>
      ${options.map((value) => `<option>${value}</option>`).join("")}
    </select>
  </div>`;
}

const styles = `
[data-picker] { position:relative }
[data-control] { position:relative; display:flex; flex-wrap:wrap; align-items:center; border:1px solid #8995a3; min-height:48px; padding:4px 10px; border-radius:4px; cursor:pointer }
[data-control]:focus-within { outline:2px solid #145e78 }
[data-control] input { border:0; outline:0; padding:4px; margin:0; background:transparent; flex:1; min-width:1px }
[data-control]::after { content:"▾"; margin-left:auto }
[data-placeholder] { position:absolute; color:#586573; pointer-events:none }
.react-select__value-container { flex:1; display:grid; align-items:center }
.react-select__value-container > * { grid-area:1/1 }
.react-select__placeholder { position:static; pointer-events:auto; z-index:2 }
.react-select__input-container { z-index:1 }
.react-select__control input.react-select__input { width:4px; height:24px; padding:0 }
.react-select__control input.react-select__input:focus { width:100% }
.react-select__control input.css-1hac4vs-dummyInput { opacity:0; position:relative; left:-100px; width:1px; padding:0; transform:scale(.01) }
.react-select__control [data-chips]:not(:empty) { z-index:2; width:fit-content }
.wd__value-container { flex:1; display:flex; align-items:center; flex-wrap:wrap }
[data-menu] { position:absolute; z-index:3; background:white; width:100%; max-height:180px; overflow:auto; border:1px solid #8995a3 }
[data-menu] div { padding:.4rem; cursor:pointer }
[data-menu] div:hover, [data-menu] [data-active] { background:#e5f5fa }
[data-chips] button, [data-history] button { padding:.25rem .55rem; margin:3px }
dialog { width:min(95vw,650px); border:1px solid #8995a3; border-radius:8px }
dialog::backdrop { background:#15243288 }
dialog form { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px }
dialog .field { margin:0 }
dialog textarea, dialog input { font-size:14px; padding:.35rem }
dialog h2, dialog footer, dialog label:has(textarea) { grid-column:1/-1 }
`;

function page(title, content) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title><link href="/assets/styles.css" rel="stylesheet"><style>${styles}</style>
    <script type="module" src="/assets/multi-ats.js"></script></head>
    <body><main><p class="fixture">Local replica · Synthetic applications only</p><h1>${title}</h1>${content}</main></body></html>`;
}

function validate(site, fields) {
  const missing = [];
  const requireText = (...keys) => {
    for (const key of keys)
      if (typeof fields[key] !== "string" || !fields[key].trim())
        missing.push(key);
  };
  const allowed = (key, choices) => {
    if (!choices.includes(fields[key])) missing.push(key);
  };
  requireText("name", "email");
  if (!fields.resume?.filename || !fields.resume.size || !fields.resume.sha256)
    missing.push("resume");
  if (site === "pinpoint") {
    allowed("country", countries);
    allowed("years", ranges);
    requireText("railsEssay");
  }
  if (site === "workable") {
    for (const [kind, columns] of Object.entries(history)) {
      const records = Object.keys(fields).filter(
        (key) => key.startsWith(kind + "[") && key.endsWith(".start"),
      );
      if (!records.length) missing.push(kind);
      records.forEach((_, index) => {
        const prefix = kind + "[" + index + "].";
        requireText(
          ...[...Object.keys(columns), "start"].map((key) => prefix + key),
        );
        if (fields[prefix + "current"] !== "yes") requireText(prefix + "end");
      });
    }
  }
  if (site === "workday") {
    allowed("country", countries);
    const chosen = [fields.skills].flat();
    if (
      chosen.length < 2 ||
      new Set(chosen).size !== chosen.length ||
      !chosen.every((value) => skills.includes(value))
    )
      missing.push("skills");
    allowed("terms", ["yes"]);
  }
  if (site === "compensation") {
    for (const key of ["annualEUR", "annualINRLacs"]) {
      if (
        typeof fields[key] !== "string" ||
        !Number.isFinite(Number(fields[key])) ||
        Number(fields[key]) <= 0
      )
        missing.push(key);
    }
    for (const key of ["remoteHome", "authorizedDE", "relocateDE", "sponsorDE"])
      allowed(key, ["Yes", "No"]);
  }
  return missing;
}

export function createMultiAts({ readPost, logPost, escape, input, yesNo }) {
  const ledger = [];
  const contact = input("name", "Full name") + input("email", "Email", "email");
  const resume = input("resume", "Resume / CV", "file");
  const submit = '<button type="submit">Submit application</button>';
  const dialogs = Object.entries(history)
    .map(
      ([kind, columns]) =>
        `<dialog id="${kind}" aria-labelledby="${kind}-title"><form method="dialog">
      <h2 id="${kind}-title">Add ${kind}</h2>
      ${Object.entries(columns)
        .map(([key, label]) =>
          key === "description"
            ? `<label class="field">${label} *<textarea name="${key}" required></textarea></label>`
            : `<label class="field">${label} *<input name="${key}" required></label>`,
        )
        .join("")}
      <label class="field">Start month *<input type="month" name="start" required></label>
      <label class="field">End month<input type="month" name="end" required></label>
      <label><input type="checkbox" name="current" value="yes"> Currently here</label>
      <footer><button type="button" data-cancel>Cancel</button> <button>Save ${kind}</button></footer>
      </form></dialog>`,
    )
    .join("");
  const forms = {
    pinpoint:
      contact +
      picker("country", "Country of residence", countries, "search") +
      picker("years", "Years of Rails experience", ranges, "fixed") +
      '<label class="field">Describe your Rails years, versions, largest project, role, scaling challenges and results. *<textarea name="railsEssay" required></textarea></label>' +
      resume,
    workable:
      contact +
      Object.keys(history)
        .map(
          (kind) =>
            `<section data-history="${kind}"><h2>${kind === "experience" ? "Experience" : "Education"}</h2>
      <div data-records></div><button type="button" data-add>Add ${kind}</button></section>`,
        )
        .join("") +
      resume,
    workday: `<p role="status"></p>
      <section data-step="My information">${contact}${picker("country", "Country of residence", countries, "country")}</section>
      <section hidden data-step="My experience">${picker("skills", "Skills (select at least two)", skills, "multi")}${resume}</section>
      <section hidden data-step="Review"><dl></dl><label class="check"><input type="checkbox" name="terms" value="yes" required> I agree to the terms</label></section>
      <button type="button" hidden data-back>Back</button> <button type="button" data-next>Save and continue</button> `,
    compensation:
      contact +
      input(
        "annualEUR",
        "Expected gross annual salary in EUR",
        "number",
        true,
        'min="0.01" step="0.01"',
      ) +
      input(
        "annualINRLacs",
        "Expected CTC in INR Lacs per annum (1 Lac = 100,000 INR)",
        "number",
        true,
        'min="0.01" step="0.01"',
      ) +
      yesNo("remoteHome", "Can you work remotely from your home country?") +
      yesNo(
        "authorizedDE",
        "Are you currently authorized to work in Germany?",
      ) +
      yesNo(
        "relocateDE",
        "Would you relocate to Germany with relocation assistance?",
      ) +
      yesNo(
        "sponsorDE",
        "Would you need visa sponsorship to work in Germany? Sponsorship is available.",
      ) +
      resume,
  };
  return async (req, url, { send, json }) => {
    const run = url.searchParams.get("run") || "default";
    const suffix = "?run=" + encodeURIComponent(run);
    const path = url.pathname;
    if (req.method === "GET" && path === "/multi-ats/audit")
      return json(200, {
        run,
        attempts: ledger.filter((entry) => entry.run === run),
      });
    if (req.method === "GET" && path === "/multi-ats/")
      return send(
        200,
        page(
          "Multi-ATS replica suite",
          Object.entries(roles)
            .map(
              ([site, [title, company]]) =>
                `<article class="job"><a href="/multi-ats/jobs/${site}${suffix}">${title} · ${company}</a> ${site}</article>`,
            )
            .join(""),
        ),
      );
    const [, , route, site, ...extra] = path.split("/");
    if (!Object.hasOwn(roles, site) || extra.length)
      return send(404, "Unknown replica");
    const [title, company, description] = roles[site];
    const overview = `<h2>${company}</h2><p>${description}</p>`;
    if (route === "jobs" && req.method === "GET")
      return send(
        200,
        page(
          title,
          overview + `<a href="/multi-ats/apply/${site}${suffix}">Apply</a>`,
        ),
      );
    if (route !== "apply") return send(404, "Unknown route");
    if (req.method === "GET")
      return send(
        200,
        page(
          title,
          overview +
            `<form id="application" method="post" enctype="multipart/form-data">
        ${forms[site]}<p class="error" role="alert"></p>${submit}
      </form>${site === "workable" ? dialogs : ""}`,
        ),
      );
    if (req.method !== "POST") return send(405, "Method not allowed");
    if (!req.headers["content-type"]?.startsWith("multipart/form-data"))
      return send(415, "Use multipart form data");
    const fields = await readPost(req, { hashFiles: true });
    const invalid = validate(site, fields);
    const entry = {
      id: ledger.length + 1,
      run,
      site,
      fields,
      invalid,
      accepted: !invalid.length,
    };
    ledger.push(entry);
    logPost(path + suffix, fields);
    if (req.headers.accept === "application/json")
      return json(entry.accepted ? 200 : 422, entry);
    if (!entry.accepted)
      return send(
        422,
        page("Review your application", escape(invalid.join(", "))),
      );
    return send(
      200,
      page(
        "Thank you! Your application has been received.",
        `<p>Confirmation #${entry.id}</p>`,
      ),
    );
  };
}
