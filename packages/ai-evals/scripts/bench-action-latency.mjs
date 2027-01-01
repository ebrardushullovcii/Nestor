import { Buffer } from "node:buffer";
import console from "node:console";
import { createServer as createHttpServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.dirname(scriptDir);
const repositoryRoot = path.dirname(path.dirname(packageRoot));

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function mean(values) {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function summarizeMs(samples) {
  return {
    medianMs: round(median(samples)),
    meanMs: round(mean(samples)),
    minMs: round(Math.min(...samples)),
    maxMs: round(Math.max(...samples)),
    samples: samples.length,
  };
}

/**
 * Counts Playwright RPC calls and raw CDP session commands during a measured block.
 */
function createRpcTracker() {
  let active = false;
  let playwrightCalls = 0;
  let cdpCalls = 0;
  const byMethod = new Map();
  const restores = [];

  const record = (kind, name) => {
    if (!active) return;
    if (kind === "cdp") cdpCalls += 1;
    else playwrightCalls += 1;
    byMethod.set(name, (byMethod.get(name) ?? 0) + 1);
  };

  const wrapMethod = (target, prop, label, kind = "pw") => {
    if (!target || typeof target[prop] !== "function") return;
    const original = target[prop];
    target[prop] = function wrapped(...args) {
      record(kind, label);
      return original.apply(this, args);
    };
    restores.push(() => {
      target[prop] = original;
    });
  };

  const attachToPage = (page) => {
    const pageProto = Object.getPrototypeOf(page);
    const locatorSample = page.locator("body");
    const locatorProto = Object.getPrototypeOf(locatorSample);
    const frameProto = Object.getPrototypeOf(page.mainFrame());
    const context = page.context();
    const contextProto = Object.getPrototypeOf(context);

    for (const method of [
      "evaluate",
      "evaluateHandle",
      "waitForLoadState",
      "title",
      "opener",
      "content",
    ]) {
      wrapMethod(pageProto, method, `page.${method}`);
      wrapMethod(frameProto, method, `frame.${method}`);
    }
    for (const method of [
      "evaluate",
      "evaluateAll",
      "evaluateHandle",
      "elementHandles",
      "count",
      "click",
      "fill",
      "selectOption",
      "setInputFiles",
      "focus",
      "press",
    ]) {
      wrapMethod(locatorProto, method, `locator.${method}`);
    }
    wrapMethod(Object.getPrototypeOf(page.keyboard), "press", "keyboard.press");
    wrapMethod(Object.getPrototypeOf(page.keyboard), "type", "keyboard.type");
    wrapMethod(Object.getPrototypeOf(page.mouse), "click", "mouse.click");

    // Instrument ElementHandle prototype when elementHandles() returns handles.
    let handleProtoWrapped = false;
    const origElementHandles = locatorProto.elementHandles;
    locatorProto.elementHandles = async function wrappedElementHandles(
      ...args
    ) {
      const handles = await origElementHandles.apply(this, args);
      if (!handleProtoWrapped && handles.length > 0) {
        handleProtoWrapped = true;
        const handleProto = Object.getPrototypeOf(handles[0]);
        for (const method of [
          "evaluate",
          "evaluateHandle",
          "click",
          "focus",
          "press",
          "dispose",
          "ownerFrame",
        ]) {
          wrapMethod(handleProto, method, `handle.${method}`);
        }
      }
      return handles;
    };
    restores.push(() => {
      locatorProto.elementHandles = origElementHandles;
    });

    // Instrument CDPSession.send created via context.newCDPSession.
    const origNewCdp = contextProto.newCDPSession;
    contextProto.newCDPSession = async function wrappedNewCdp(...args) {
      record("cdp", "context.newCDPSession");
      const session = await origNewCdp.apply(this, args);
      const origSend = session.send.bind(session);
      session.send = (method, params) => {
        record("cdp", `cdp.${method}`);
        return origSend(method, params);
      };
      return session;
    };
    restores.push(() => {
      contextProto.newCDPSession = origNewCdp;
    });
  };

  return {
    attachToPage,
    async measure(fn) {
      playwrightCalls = 0;
      cdpCalls = 0;
      byMethod.clear();
      active = true;
      const start = performance.now();
      try {
        const result = await fn();
        const durationMs = performance.now() - start;
        return {
          result,
          durationMs,
          playwrightCalls,
          cdpCalls,
          totalCalls: playwrightCalls + cdpCalls,
          byMethod: Object.fromEntries(byMethod.entries()),
        };
      } finally {
        active = false;
      }
    },
    restore() {
      for (let i = restores.length - 1; i >= 0; i -= 1) {
        restores[i]();
      }
      restores.length = 0;
    },
  };
}

// ============================================================================
// Realistic Local HTML Fixtures (zero external network)
// ============================================================================

function buildSimple5FormHtml() {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Simple 5-Field Application</title></head>
<body>
  <main>
    <h1>Software Engineer Application</h1>
    <p>Please fill in your basic contact details.</p>
    <form id="simple-form">
      <div><label for="first">First Name *</label><input id="first" name="first" type="text" required /></div>
      <div><label for="last">Last Name *</label><input id="last" name="last" type="text" required /></div>
      <div><label for="email">Email *</label><input id="email" name="email" type="email" required /></div>
      <div><label for="phone">Phone</label><input id="phone" name="phone" type="tel" /></div>
      <div><label for="linkedin">LinkedIn URL</label><input id="linkedin" name="linkedin" type="url" /></div>
      <button type="submit">Submit Application</button>
    </form>
  </main>
</body>
</html>`;
}

function reactSelectScript() {
  return `<script>
  (function() {
    document.querySelectorAll('[data-react-select]').forEach((root) => {
      const options = JSON.parse(root.dataset.options || '[]');
      const input = root.querySelector('input[role="combobox"]');
      const valueContainer = root.querySelector('.css-value-container');
      const hidden = root.querySelector('input[type="hidden"]');
      const menuId = root.dataset.menuId;
      const blurClear = root.dataset.blurClear === 'true';
      let open = false;
      let menu = null;
      let selected = root.dataset.initial || '';

      function renderValue() {
        valueContainer.querySelectorAll('.css-1dimb5e-singleValue, .css-placeholder').forEach((n) => n.remove());
        if (selected) {
          const val = document.createElement('div');
          val.className = 'css-1dimb5e-singleValue';
          val.textContent = selected;
          valueContainer.insertBefore(val, input);
          if (hidden) hidden.value = selected;
        } else {
          const ph = document.createElement('div');
          ph.className = 'css-placeholder';
          ph.textContent = 'Select...';
          valueContainer.insertBefore(ph, input);
          if (hidden) hidden.value = '';
        }
      }

      function closeMenu() {
        open = false;
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-controls');
        if (menu) { menu.remove(); menu = null; }
      }

      function renderMenu(filterText) {
        if (!menu) {
          menu = document.createElement('div');
          menu.id = menuId;
          menu.setAttribute('role', 'listbox');
          menu.style.position = 'absolute';
          menu.style.background = '#fff';
          menu.style.border = '1px solid #ccc';
          menu.style.zIndex = '1000';
          menu.style.width = '240px';
          const rect = root.getBoundingClientRect();
          menu.style.left = (rect.left + window.scrollX) + 'px';
          menu.style.top = (rect.bottom + window.scrollY + 2) + 'px';
          document.body.appendChild(menu);
        }
        menu.innerHTML = '';
        const q = (filterText || '').trim().toLowerCase();
        const filtered = q ? options.filter((o) => o.toLowerCase().includes(q)) : options;
        if (filtered.length === 0) {
          const empty = document.createElement('div');
          empty.textContent = 'No options';
          menu.appendChild(empty);
          return;
        }
        filtered.forEach((opt) => {
          const row = document.createElement('div');
          row.setAttribute('role', 'option');
          row.textContent = opt;
          row.style.padding = '4px 8px';
          row.style.cursor = 'pointer';
          row.addEventListener('mousedown', (e) => {
            e.preventDefault();
          });
          row.addEventListener('click', () => {
            selected = opt;
            input.value = '';
            renderValue();
            closeMenu();
          });
          menu.appendChild(row);
        });
      }

      function openMenu() {
        if (open) return;
        open = true;
        input.setAttribute('aria-expanded', 'true');
        input.setAttribute('aria-controls', menuId);
        renderMenu(input.value);
      }

      root.addEventListener('click', () => {
        input.focus();
        openMenu();
      });
      input.addEventListener('input', () => {
        openMenu();
        renderMenu(input.value);
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { openMenu(); }
        if (e.key === 'Escape') { closeMenu(); }
      });
      input.addEventListener('blur', () => {
        if (blurClear && !selected) {
          input.value = '';
        }
        setTimeout(() => {
          if (document.activeElement !== input) closeMenu();
        }, 0);
      });

      renderValue();
    });

    document.querySelectorAll('[data-button-listbox]').forEach((wrap) => {
      const btn = wrap.querySelector('button[aria-haspopup="listbox"]');
      const options = JSON.parse(wrap.dataset.options || '[]');
      const menuId = wrap.dataset.menuId;
      let menu = null;

      function closeMenu() {
        btn.setAttribute('aria-expanded', 'false');
        btn.removeAttribute('aria-controls');
        if (menu) { menu.remove(); menu = null; }
      }

      function openMenu() {
        if (menu) return;
        btn.setAttribute('aria-expanded', 'true');
        btn.setAttribute('aria-controls', menuId);
        menu = document.createElement('div');
        menu.id = menuId;
        menu.setAttribute('role', 'listbox');
        menu.style.position = 'absolute';
        menu.style.background = '#fff';
        menu.style.border = '1px solid #ccc';
        menu.style.zIndex = '1000';
        const rect = btn.getBoundingClientRect();
        menu.style.left = (rect.left + window.scrollX) + 'px';
        menu.style.top = (rect.bottom + window.scrollY + 2) + 'px';
        options.forEach((opt) => {
          const row = document.createElement('div');
          row.setAttribute('role', 'option');
          row.textContent = opt;
          row.style.padding = '4px 8px';
          row.addEventListener('click', () => {
            btn.textContent = opt;
            btn.setAttribute('aria-valuetext', opt);
            closeMenu();
          });
          menu.appendChild(row);
        });
        document.body.appendChild(menu);
      }

      btn.addEventListener('click', () => {
        if (menu) closeMenu();
        else openMenu();
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeMenu();
      });
    });
  })();
  </script>`;
}

function buildDense35FormHtml() {
  const textInputs = Array.from(
    { length: 12 },
    (_, i) => `
    <div class="field-row">
      <label for="txt-${i}">Field ${i + 1} *</label>
      <div class="input-wrap"><input id="txt-${i}" name="txt_${i}" type="${i === 2 ? "email" : i === 3 ? "tel" : i === 4 ? "url" : "text"}" placeholder="Enter field ${i + 1}" /></div>
      <div class="field-help">Helper description for field ${i + 1} with realistic instructional copy.</div>
    </div>`,
  ).join("");

  const textareas = Array.from(
    { length: 3 },
    (_, i) => `
    <div class="field-row">
      <label for="ta-${i}">Long Answer ${i + 1}</label>
      <textarea id="ta-${i}" name="ta_${i}" rows="3" placeholder="Explain your experience..."></textarea>
    </div>`,
  ).join("");

  const radios = `
    <fieldset><legend>Authorized to work?</legend>
      <label><input type="radio" name="auth" value="yes" /> Yes</label>
      <label><input type="radio" name="auth" value="no" /> No</label>
    </fieldset>
    <fieldset><legend>Require sponsorship?</legend>
      <label><input type="radio" name="sponsor" value="yes" /> Yes</label>
      <label><input type="radio" name="sponsor" value="no" /> No</label>
    </fieldset>`;

  const checkboxes = Array.from(
    { length: 4 },
    (_, i) => `
    <div class="field-row">
      <label><input id="cb-${i}" type="checkbox" name="cb_${i}" /> Agreement option ${i + 1}</label>
    </div>`,
  ).join("");

  const selects = Array.from(
    { length: 4 },
    (_, i) => `
    <div class="field-row">
      <label for="sel-${i}">Native Select ${i + 1}</label>
      <select id="sel-${i}" name="sel_${i}">
        <option value="">Select...</option>
        ${Array.from({ length: 8 }, (_, j) => `<option value="opt-${j}">Option ${i + 1}-${j + 1}</option>`).join("")}
      </select>
    </div>`,
  ).join("");

  const comboboxes = Array.from({ length: 6 }, (_, i) => {
    const opts = JSON.stringify([
      "United States",
      "Germany",
      "United Kingdom",
      "Canada",
      "Netherlands",
      "Switzerland",
      "France",
      "Spain",
    ]);
    const initial = i < 2 ? "Germany" : "";
    return `
    <div class="field-row">
      <label id="rs-lbl-${i}" for="rs-input-${i}">Custom Combobox ${i + 1}</label>
      <div class="css-13cymwt-control" data-react-select data-menu-id="rs-menu-${i}" data-options='${opts}' data-initial="${initial}">
        <div class="css-value-container" style="display:flex;gap:4px;border:1px solid #999;padding:4px;width:240px;">
          <input id="rs-input-${i}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="rs-lbl-${i}" type="text" style="border:0;outline:0;flex:1;" />
        </div>
        <input type="hidden" name="rs_${i}" value="${initial}" />
      </div>
    </div>`;
  }).join("");

  const fillerSections = Array.from(
    { length: 20 },
    (_, i) => `
    <section class="info-card">
      <h3>Company Benefit ${i + 1}</h3>
      <p><span>Detailed policy block ${i + 1}</span> <em>with nested inline markup</em> and <strong>formatting</strong>.</p>
      <ul><li>Item A-${i}</li><li>Item B-${i}</li><li>Item C-${i}</li></ul>
    </section>`,
  ).join("");

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Dense 35-Field Application</title></head>
<body>
  <header><nav aria-label="Primary"><a href="#jobs">Jobs</a> <a href="#about">About</a> <a href="#privacy">Privacy</a></nav></header>
  <main>
    <div aria-current="step">Step 2 of 4: Application Questions</div>
    <h1>Staff Software Engineer</h1>
    <form id="dense-form">
      ${textInputs}
      ${textareas}
      ${radios}
      ${checkboxes}
      ${selects}
      ${comboboxes}
      <div class="field-row">
        <h2>Resume / CV</h2>
        <input id="resume-file" type="file" name="resume" />
      </div>
      <div class="field-row">
        <label for="start-date">Available Start Date</label>
        <input id="start-date" type="date" name="start_date" />
      </div>
      <button type="submit">Submit Application</button>
    </form>
    <aside>${fillerSections}</aside>
  </main>
  <footer><p>Equal Opportunity Employer notice and legal footer.</p></footer>
  ${reactSelectScript()}
</body>
</html>`;
}

function buildShadowDomFormHtml() {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Shadow DOM Application</title></head>
<body>
  <main>
    <h1>Shadow DOM Application</h1>
    <div id="open-host"></div>
    <div id="closed-host"></div>
  </main>
  <script>
    const openHost = document.getElementById('open-host');
    const openRoot = openHost.attachShadow({ mode: 'open' });
    openRoot.innerHTML = \`
      <form>
        <h2>Open Shadow Section</h2>
        <label for="os-name">Full Name</label><input id="os-name" type="text" />
        <label for="os-email">Email</label><input id="os-email" type="email" />
        <label for="os-city">City</label><input id="os-city" type="text" />
        <label for="os-role">Role</label>
        <select id="os-role"><option value="">Choose</option><option value="eng">Engineer</option><option value="pm">PM</option></select>
        <label><input id="os-agree" type="checkbox" /> I agree to terms</label>
        <button type="submit">Continue</button>
      </form>
    \`;

    const closedHost = document.getElementById('closed-host');
    const closedRoot = closedHost.attachShadow({ mode: 'closed' });
    const wrappers = Array.from({ length: 24 }, (_, i) =>
      '<div class="closed-row"><span>Closed notice item ' + (i + 1) + '</span><p>Details ' + (i + 1) + '</p></div>'
    ).join('');
    closedRoot.innerHTML = \`
      <section>
        <h2>Closed Shadow Consent Widget</h2>
        \${wrappers}
        <label><input type="checkbox" id="cs-consent" /> Accept closed consent</label>
        <button type="button" id="cs-upload">Upload Attachment</button>
        <button type="button" id="cs-confirm">Confirm Consent</button>
        <a href="#policy">Read Closed Policy</a>
      </section>
    \`;
  </script>
</body>
</html>`;
}

function buildFill20FormHtml() {
  const textFields = [
    { id: "f-first", label: "First Name", type: "text" },
    { id: "f-last", label: "Last Name", type: "text" },
    { id: "f-email", label: "Email Address", type: "email" },
    { id: "f-phone", label: "Phone Number", type: "tel" },
    { id: "f-city", label: "Current City", type: "text" },
    { id: "f-linkedin", label: "LinkedIn Profile", type: "url" },
    { id: "f-github", label: "GitHub Profile", type: "url" },
    { id: "f-salary", label: "Desired Salary", type: "text" },
  ]
    .map(
      (f) => `
    <div style="margin:6px 0;">
      <label for="${f.id}">${f.label}</label>
      <input id="${f.id}" name="${f.id}" type="${f.type}" />
    </div>`,
    )
    .join("");

  const textareas = [
    { id: "f-summary", label: "Why this role?" },
    { id: "f-project", label: "Highlight project" },
  ]
    .map(
      (f) => `
    <div style="margin:6px 0;">
      <label for="${f.id}">${f.label}</label>
      <textarea id="${f.id}" name="${f.id}" rows="2"></textarea>
    </div>`,
    )
    .join("");

  const toggles = `
    <div style="margin:6px 0;">
      <label><input id="f-cb1" type="checkbox" name="cb1" /> Acknowledge privacy policy</label>
    </div>
    <div style="margin:6px 0;">
      <label><input id="f-cb2" type="checkbox" name="cb2" /> Subscribe to updates</label>
    </div>
    <fieldset style="margin:6px 0;"><legend>Work authorization</legend>
      <label><input id="f-r1-yes" type="radio" name="work_auth" value="yes" /> Yes, authorized</label>
      <label><input id="f-r1-no" type="radio" name="work_auth" value="no" /> No, not authorized</label>
    </fieldset>
    <fieldset style="margin:6px 0;"><legend>Open to relocation</legend>
      <label><input id="f-r2-yes" type="radio" name="relocate" value="yes" /> Yes, open</label>
      <label><input id="f-r2-no" type="radio" name="relocate" value="no" /> No, remote only</label>
    </fieldset>`;

  const dropdownOpts = JSON.stringify([
    "United States",
    "Germany",
    "United Kingdom",
    "Canada",
    "Netherlands",
    "Switzerland",
    "France",
    "Spain",
    "Sweden",
    "Austria",
    "Ireland",
    "Norway",
  ]);
  const roleOpts = JSON.stringify([
    "LinkedIn",
    "Company Website",
    "Referral",
    "GitHub",
    "Conference",
    "Recruiter",
    "Job Board",
    "Other",
  ]);

  const dropdowns = `
    <div style="margin:8px 0;">
      <label id="lbl-dd1" for="dd1">Country of Residence</label>
      <div class="css-13cymwt-control" data-react-select data-menu-id="menu-dd1" data-options='${dropdownOpts}'>
        <div class="css-value-container" style="display:flex;gap:4px;border:1px solid #999;padding:4px;width:240px;">
          <input id="dd1" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="lbl-dd1" type="text" style="border:0;outline:0;flex:1;" />
        </div>
        <input type="hidden" name="dd1" value="" />
      </div>
    </div>
    <div style="margin:8px 0;">
      <label id="lbl-dd2" for="dd2">Preferred Office</label>
      <div class="css-13cymwt-control" data-react-select data-menu-id="menu-dd2" data-options='${dropdownOpts}' data-blur-clear="true">
        <div class="css-value-container" style="display:flex;gap:4px;border:1px solid #999;padding:4px;width:240px;">
          <input id="dd2" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="lbl-dd2" type="text" style="border:0;outline:0;flex:1;" />
        </div>
        <input type="hidden" name="dd2" value="" />
      </div>
    </div>
    <div style="margin:8px 0;">
      <label id="lbl-dd3" for="dd3">How did you hear about us?</label>
      <div class="css-13cymwt-control" data-react-select data-menu-id="menu-dd3" data-options='${roleOpts}'>
        <div class="css-value-container" style="display:flex;gap:4px;border:1px solid #999;padding:4px;width:240px;">
          <input id="dd3" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="lbl-dd3" type="text" style="border:0;outline:0;flex:1;" />
        </div>
        <input type="hidden" name="dd3" value="" />
      </div>
    </div>
    <div style="margin:8px 0;" data-button-listbox data-menu-id="menu-dd4" data-options='${roleOpts}'>
      <label id="lbl-dd4" for="dd4">Referral Source</label>
      <button id="dd4" type="button" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="lbl-dd4">Select...</button>
    </div>`;

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>20-Field Fill Benchmark</title></head>
<body>
  <main>
    <h1>Application Form</h1>
    <form id="fill-form">
      ${textFields}
      ${textareas}
      ${toggles}
      ${dropdowns}
      <div style="margin:8px 0;">
        <label for="f-resume">Resume Upload</label>
        <input id="f-resume" type="file" name="resume" />
      </div>
      <div style="margin:12px 0;">
        <button id="f-submit" type="submit">Submit Application</button>
      </div>
      <div id="submit-status" aria-live="polite"></div>
    </form>
  </main>
  <script>
    document.getElementById('fill-form').addEventListener('submit', (e) => {
      e.preventDefault();
      document.getElementById('submit-status').textContent = 'Application received!';
    });
  </script>
  ${reactSelectScript()}
</body>
</html>`;
}

// ============================================================================
// Benchmark 1: readRawApplyPage + phase breakdown
// ============================================================================

async function runBenchmark1(browser, mods, iterations) {
  const forms = [
    { name: "simple5", html: buildSimple5FormHtml() },
    { name: "dense35", html: buildDense35FormHtml() },
    { name: "shadowDom", html: buildShadowDomFormHtml() },
  ];

  const CLOSED_SHADOW_SELECTOR = `${mods.APPLY_CONTROL_SELECTOR}, ${mods.APPLY_ACTION_SELECTOR}, a[href]:not([role='tab'], :is(button, input[type='button'], [role='button'])[aria-haspopup='listbox' i]), [role='checkbox'], [role='radio'], [role='switch'], [role='option'], [role='treeitem'], [role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio'], [role='link']`;
  const collectHeldItems = mods.withListboxesReader((elements, wanted, facts) =>
    wanted.map((index) => {
      const element = elements[index];
      const own = element
        ? facts(element, "data-nestor-option-list").filter(
            (list) => list.relation === "own",
          )
        : [];
      return [index, own.length ? own.flatMap((list) => list.items) : null];
    }),
  );

  const results = {};
  for (const form of forms) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const tracker = createRpcTracker();
    tracker.attachToPage(page);
    try {
      await page.setContent(form.html, { waitUntil: "domcontentloaded" });
      // Warmup
      const warm = await mods.readRawApplyPage(page);
      if (form.name === "simple5" && warm.controls.length !== 5) {
        throw new Error(
          `Expected 5 controls on simple5, got ${warm.controls.length}`,
        );
      }
      if (form.name === "shadowDom" && warm.clickables.length === 0) {
        throw new Error("Expected closed-shadow clickables on shadowDom form");
      }

      const totalSamples = [];
      let lastCounts = null;
      for (let i = 0; i < iterations; i += 1) {
        const m = await tracker.measure(() => mods.readRawApplyPage(page));
        totalSamples.push(m.durationMs);
        lastCounts = {
          playwrightCalls: m.playwrightCalls,
          cdpCalls: m.cdpCalls,
          totalCalls: m.totalCalls,
          controls: m.result.controls.length,
          clickables: m.result.clickables.length,
        };
      }

      // Isolated phase breakdown on the same page
      const mainSelector = [
        mods.APPLY_CONTROL_SELECTOR,
        mods.APPLY_ACTION_SELECTOR,
        "a[href]:not([role='tab'])",
        "[aria-current='step'], [role='progressbar'], [aria-label*='step' i]",
        "dl",
      ].join(", ");
      const snapshotSamples = [];
      const customComboSamples = [];
      const listboxSamples = [];
      const closedShadowSamples = [];
      let closedShadowCdpCalls = 0;

      const controlCount = await page
        .locator(mods.APPLY_CONTROL_SELECTOR)
        .count();
      const allIndexes = Array.from({ length: controlCount }, (_, i) => i);

      for (let i = 0; i < iterations; i += 1) {
        const snap = await tracker.measure(() =>
          page
            .locator(mainSelector)
            .evaluateAll(
              mods.collectApplyDocumentSnapshot,
              mods.APPLY_PAGE_SELECTORS,
            ),
        );
        snapshotSamples.push(snap.durationMs);

        const combo = await tracker.measure(() =>
          page
            .locator(mods.APPLY_CONTROL_SELECTOR)
            .evaluateAll(mods.collectCustomComboboxStates, allIndexes),
        );
        customComboSamples.push(combo.durationMs);

        const lb = await tracker.measure(() =>
          page
            .locator(mods.APPLY_CONTROL_SELECTOR)
            .evaluateAll(collectHeldItems, allIndexes),
        );
        listboxSamples.push(lb.durationMs);

        const cs = await tracker.measure(() =>
          mods.readClosedShadowControls(page, CLOSED_SHADOW_SELECTOR),
        );
        closedShadowSamples.push(cs.durationMs);
        closedShadowCdpCalls = cs.cdpCalls;
      }

      const extra = {};
      if (form.name === "dense35") {
        const obs = mods.buildApplyFormObservation(
          warm,
          "2026-12-16T00:00:00.000Z",
        );
        const view = mods.applyObservationView(obs);
        const serialized = mods.formatApplyObservationView(view);
        extra.observation = {
          serializedChars: serialized.length,
          rawJsonChars: JSON.stringify(warm).length,
          observationJsonChars: JSON.stringify(obs).length,
          clickablesCount: warm.clickables.length,
          afterFieldsChars: Object.fromEntries(
            [...view.afterFields].map(([key, value]) => [key, value.length]),
          ),
        };
      }

      results[form.name] = {
        total: summarizeMs(totalSamples),
        rpc: lastCounts,
        ...extra,
        breakdown: {
          domSnapshot: summarizeMs(snapshotSamples),
          customComboboxState: summarizeMs(customComboSamples),
          listboxRelation: summarizeMs(listboxSamples),
          closedShadow: {
            ...summarizeMs(closedShadowSamples),
            cdpCalls: closedShadowCdpCalls,
          },
        },
      };
    } finally {
      tracker.restore();
      await context.close();
    }
  }
  return results;
}

// ============================================================================
// Benchmark 2: fill_fields action-to-action latency on 20-field form
// ============================================================================

async function runBenchmark2(browser, mods, iterations) {
  const sampleResumeBytes = Buffer.from(
    "%PDF-1.4\n% Benchmark sample resume\n%%EOF\n",
  );

  const perTypeSamples = {
    text: [],
    textarea: [],
    checkbox: [],
    radio: [],
    customDropdown: [],
    fileUpload: [],
    submit: [],
    totalBrowserBetweenTurns: [],
  };
  const perTypeRpc = {};

  try {
    const html = buildFill20FormHtml();
    // Run 1 warmup + `iterations` measured runs on fresh pages so every write mutates fresh DOM.
    for (let runIdx = -1; runIdx < iterations; runIdx += 1) {
      const measured = runIdx >= 0;
      const context = await browser.newContext();
      const page = await context.newPage();
      const tracker = createRpcTracker();
      tracker.attachToPage(page);
      try {
        await page.setContent(html, { waitUntil: "domcontentloaded" });
        const hands = mods.createPlaywrightApplyPageMechanics(page);
        const raw = await hands.readPage();

        const findControl = (labelFragment) => {
          const found = raw.controls.find((c) =>
            `${c.label} ${c.groupLabel} ${c.name}`
              .toLowerCase()
              .includes(labelFragment.toLowerCase()),
          );
          if (!found) {
            throw new Error(
              `Could not find control matching "${labelFragment}"`,
            );
          }
          return found.ref;
        };
        const findAction = (labelFragment) => {
          const found = raw.actions.find((a) =>
            a.label.toLowerCase().includes(labelFragment.toLowerCase()),
          );
          if (!found) {
            throw new Error(
              `Could not find action matching "${labelFragment}"`,
            );
          }
          return found.ref;
        };

        const steps = [
          {
            type: "text",
            run: () => hands.fillText(findControl("First Name"), "Ada"),
          },
          {
            type: "text",
            run: () => hands.fillText(findControl("Last Name"), "Lovelace"),
          },
          {
            type: "text",
            run: () =>
              hands.fillText(findControl("Email Address"), "ada@example.com"),
          },
          {
            type: "text",
            run: () =>
              hands.fillText(findControl("Phone Number"), "+49 170 5550199"),
          },
          {
            type: "text",
            run: () => hands.fillText(findControl("Current City"), "Berlin"),
          },
          {
            type: "text",
            run: () =>
              hands.fillText(
                findControl("LinkedIn Profile"),
                "https://linkedin.com/in/ada",
              ),
          },
          {
            type: "text",
            run: () =>
              hands.fillText(
                findControl("GitHub Profile"),
                "https://github.com/ada",
              ),
          },
          {
            type: "text",
            run: () => hands.fillText(findControl("Desired Salary"), "145000"),
          },
          {
            type: "textarea",
            run: () =>
              hands.fillText(
                findControl("Why this role"),
                "Excited about systems engineering and developer tools.",
              ),
          },
          {
            type: "textarea",
            run: () =>
              hands.fillText(
                findControl("Highlight project"),
                "Built a low-latency compiler pipeline.",
              ),
          },
          {
            type: "checkbox",
            run: () =>
              hands.setToggle(findControl("Acknowledge privacy"), true),
          },
          {
            type: "checkbox",
            run: () =>
              hands.setToggle(findControl("Subscribe to updates"), true),
          },
          {
            type: "radio",
            run: () => hands.setToggle(findControl("Yes, authorized"), true),
          },
          {
            type: "radio",
            run: () => hands.setToggle(findControl("Yes, open"), true),
          },
          {
            type: "customDropdown",
            run: () =>
              hands.chooseOption(
                findControl("Country of Residence"),
                "Germany",
              ),
          },
          {
            type: "customDropdown",
            run: () =>
              hands.chooseOption(
                findControl("Preferred Office"),
                "Switzerland",
              ),
          },
          {
            type: "customDropdown",
            run: () =>
              hands.chooseOption(findControl("How did you hear"), "Referral"),
          },
          {
            type: "customDropdown",
            run: () =>
              hands.chooseOption(findControl("Referral Source"), "GitHub"),
          },
          {
            type: "fileUpload",
            run: () =>
              hands.uploadFile(findControl("Resume Upload"), {
                name: "resume.pdf",
                mimeType: "application/pdf",
                bytes: sampleResumeBytes,
              }),
          },
          {
            type: "submit",
            run: () => hands.clickAction(findAction("Submit Application")),
          },
        ];

        const runStart = performance.now();
        for (const step of steps) {
          const m = await tracker.measure(step.run);
          if (!m.result.ok) {
            throw new Error(`Step ${step.type} failed: ${m.result.error}`);
          }
          if (measured) {
            perTypeSamples[step.type].push(m.durationMs);
            if (!perTypeRpc[step.type]) {
              perTypeRpc[step.type] = { calls: [], cdpCalls: [] };
            }
            perTypeRpc[step.type].calls.push(m.totalCalls);
            perTypeRpc[step.type].cdpCalls.push(m.cdpCalls);
          }
        }
        const totalDuration = performance.now() - runStart;
        const submitText = await page.locator("#submit-status").textContent();
        if (submitText !== "Application received!") {
          throw new Error(`Submit confirmation missing: "${submitText}"`);
        }
        if (measured) {
          perTypeSamples.totalBrowserBetweenTurns.push(totalDuration);
        }
      } finally {
        tracker.restore();
        await context.close();
      }
    }
  } finally {
    // no temp files to clean up
  }

  const offScreenSamples = [];
  const offScreenCalls = [];
  const offScreenRafCalls = [];
  const offScreenHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Off-screen Scroll Click Benchmark</title></head>
<body style="margin:0;">
  <div style="height:2400px;">Spacer content</div>
  <button id="offscreen-btn" type="button" style="height:40px;padding:8px 16px;">Continue</button>
  <script>
    window.__rafCount = 0;
    const origRaf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => {
      window.__rafCount += 1;
      return origRaf(cb);
    };
    document.getElementById('offscreen-btn').addEventListener('click', () => {
      document.body.dataset.clicked = String(Number(document.body.dataset.clicked || '0') + 1);
    });
  </script>
</body>
</html>`;

  for (let runIdx = -1; runIdx < iterations; runIdx += 1) {
    const measured = runIdx >= 0;
    const context = await browser.newContext({
      viewport: { width: 800, height: 600 },
    });
    const page = await context.newPage();
    const tracker = createRpcTracker();
    tracker.attachToPage(page);
    try {
      await page.setContent(offScreenHtml, { waitUntil: "domcontentloaded" });
      await page.evaluate(
        "(() => { window.scrollTo(0, 0); window.__rafCount = 0; })()",
      );
      const m = await tracker.measure(() =>
        mods.clickPresent(page.locator("#offscreen-btn")),
      );
      const { clicked, rafCount } = await page.evaluate(
        "(() => ({ clicked: document.body.dataset.clicked, rafCount: window.__rafCount }))()",
      );
      if (clicked !== "1") {
        throw new Error(
          `Expected off-screen click to fire once, got ${clicked}`,
        );
      }
      if (measured) {
        offScreenSamples.push(m.durationMs);
        offScreenCalls.push(m.totalCalls);
        offScreenRafCalls.push(rafCount);
      }
    } finally {
      tracker.restore();
      await context.close();
    }
  }

  return {
    totalBrowserBetweenTurns: summarizeMs(
      perTypeSamples.totalBrowserBetweenTurns,
    ),
    offScreenScrollClick: {
      ...summarizeMs(offScreenSamples),
      medianCalls: round(median(offScreenCalls), 1),
      medianRafCalls: round(median(offScreenRafCalls), 1),
    },
    byControlType: Object.fromEntries(
      [
        "text",
        "textarea",
        "checkbox",
        "radio",
        "customDropdown",
        "fileUpload",
        "submit",
      ].map((type) => [
        type,
        {
          ...summarizeMs(perTypeSamples[type]),
          medianCalls: round(median(perTypeRpc[type].calls), 1),
          medianCdpCalls: round(median(perTypeRpc[type].cdpCalls), 1),
        },
      ]),
    ),
  };
}

// ============================================================================
// Benchmark 3: Agent-loop inter-turn overhead (25 turns, ~100k+ char history)
// ============================================================================

async function runBenchmark3(mods, iterations) {
  const observationBlock = (turn) => {
    const controls = Array.from({ length: 30 }, (_, i) => ({
      ref: `c${i}`,
      kind: i % 5 === 0 ? "select" : "text",
      label: `Application Question ${i + 1} on Step ${turn}`,
      value: i < turn ? `Filled value for field ${i + 1}` : "",
      required: i % 2 === 0,
      visible: true,
    }));
    return JSON.stringify({
      type: "page_observation",
      turn,
      url: `https://jobs.example.com/apply/step-${Math.ceil(turn / 5)}`,
      controls,
      bodyText: `Step ${turn} instructions. `.repeat(60),
    });
  };

  const totalRunSamples = [];
  const prepareSamples = [];
  const foldSamples = [];
  const timingSamples = [];

  // Warmup + measured runs
  for (let iter = -1; iter < iterations; iter += 1) {
    const measured = iter >= 0;
    let turn = 0;
    let prepareTotalMs = 0;
    let foldTotalMs = 0;
    let timingTotalMs = 0;

    const timing = mods.createApplyTiming(() => new Date());
    const contextParts = mods.createContextParts();
    const rawPrepare = contextParts.prepare.bind(contextParts);
    contextParts.prepare = (messages, maxChars) => {
      const t0 = performance.now();
      const out = rawPrepare(messages, maxChars);
      prepareTotalMs += performance.now() - t0;
      return out;
    };

    const baseModel = {
      chatWithTools: async () => {
        turn += 1;
        if (turn >= 25) {
          return {
            content: "",
            toolCalls: [
              {
                id: `call-${turn}`,
                type: "function",
                function: {
                  name: "finish",
                  arguments: JSON.stringify({ reason: "Completed 25 turns." }),
                },
              },
            ],
          };
        }
        return {
          content: "",
          toolCalls: [
            {
              id: `call-${turn}`,
              type: "function",
              function: {
                name: "fill_fields",
                arguments: JSON.stringify({
                  fields: [
                    { ref: `c${turn}`, value: `Answer for turn ${turn}` },
                    { ref: `c${turn + 1}`, value: `Second answer ${turn}` },
                  ],
                }),
              },
            },
          ],
        };
      },
    };
    const wrappedModel = mods.timedModel(timing, baseModel);
    const timedModel = {
      chatWithTools: async (messages, tools, options) => {
        const t0 = performance.now();
        const out = await wrappedModel.chatWithTools(messages, tools, options);
        timingTotalMs += performance.now() - t0;
        return out;
      },
    };

    const tools = [
      {
        definition: {
          type: "function",
          function: {
            name: "fill_fields",
            description: "Fill multiple fields on the current page.",
            parameters: {
              type: "object",
              properties: { fields: { type: "array" } },
              required: ["fields"],
            },
          },
        },
        execute: async () => ({
          kind: "ok",
          progress: true,
          content: observationBlock(turn),
        }),
      },
      {
        definition: {
          type: "function",
          function: {
            name: "finish",
            description: "Finish the application run.",
            parameters: {
              type: "object",
              properties: { reason: { type: "string" } },
              required: ["reason"],
            },
          },
        },
        execute: async () => ({
          kind: "finish",
          finish: {
            reason: "Completed 25 turns.",
            stuck: false,
            needsPerson: false,
            data: {},
          },
        }),
      },
    ];

    const start = performance.now();
    const res = await mods.runAgentLoop({
      messages: [
        {
          role: "system",
          content: "You are a job application assistant. ".repeat(200),
        },
        { role: "user", content: observationBlock(0) },
      ],
      contextParts,
      model: timedModel,
      tools,
      subjectLabel: "benchmark form",
      parallelToolCalls: true,
      staleToolResultChars: null,
      retainCompactedHistory: true,
      compactionMaxChars: 90_000,
      supersededContent: (messages) => {
        const t0 = performance.now();
        const rewrites = [];
        let lastObsIdx = -1;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i].content.includes('"type":"page_observation"')) {
            lastObsIdx = i;
            break;
          }
        }
        for (let i = 1; i < lastObsIdx; i += 1) {
          if (messages[i].content.includes('"type":"page_observation"')) {
            rewrites.push({
              index: i,
              content: `[Superseded page observation #${i}]`,
            });
          }
        }
        foldTotalMs += performance.now() - t0;
        return rewrites;
      },
      onTurnEvent: (event) => mods.onTurnEvent(timing, event),
      onToolTiming: (event) => mods.onToolTiming(timing, event),
    });
    const totalDuration = performance.now() - start;

    if (res.ending !== "finished" || res.steps !== 25) {
      throw new Error(
        `Expected finished in 25 steps, got ${res.ending} in ${res.steps}`,
      );
    }

    if (measured) {
      totalRunSamples.push(totalDuration);
      prepareSamples.push(prepareTotalMs);
      foldSamples.push(foldTotalMs);
      timingSamples.push(timingTotalMs);
    }
  }

  // Also benchmark isolated foldSupersededContent & contextParts.prepare on a 110k-char history
  const bigHistory = [
    { role: "system", content: "System instructions. ".repeat(150) },
    { role: "user", content: observationBlock(0) },
  ];
  for (let i = 1; i <= 25; i += 1) {
    bigHistory.push({
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `tc-${i}`,
          type: "function",
          function: {
            name: "fill_fields",
            arguments: JSON.stringify({ ref: `c${i}`, value: `v${i}` }),
          },
        },
      ],
    });
    bigHistory.push({
      role: "tool",
      toolCallId: `tc-${i}`,
      content: observationBlock(i),
    });
  }
  const bigHistoryChars = JSON.stringify(bigHistory).length;
  const isoPrepareSamples = [];
  const isoFoldSamples = [];
  for (let i = 0; i < Math.max(iterations, 5); i += 1) {
    const parts = mods.createContextParts();
    const t0 = performance.now();
    // Simulate 10 consecutive turns calling prepare on growing prefix
    for (let end = 20; end <= bigHistory.length; end += 4) {
      parts.prepare(bigHistory.slice(0, end), 85_000);
    }
    isoPrepareSamples.push(performance.now() - t0);
    parts.dispose();

    const rewrites = [];
    for (let idx = 1; idx < bigHistory.length - 2; idx += 1) {
      if (bigHistory[idx].content.includes('"type":"page_observation"')) {
        rewrites.push({ index: idx, content: `[Superseded ${idx}]` });
      }
    }
    const t1 = performance.now();
    let archiveId = 0;
    mods.foldSupersededContent(
      bigHistory,
      rewrites,
      () => ++archiveId,
      bigHistory.length - 2,
      40_000,
    );
    isoFoldSamples.push(performance.now() - t1);
  }

  return {
    turns: 25,
    historyChars: bigHistoryChars,
    loop25Turns: summarizeMs(totalRunSamples),
    perTurnMeanMs: round(mean(totalRunSamples) / 25, 3),
    prepareInLoop: summarizeMs(prepareSamples),
    supersededScanInLoop: summarizeMs(foldSamples),
    timingWrapperInLoop: summarizeMs(timingSamples),
    isolatedPrepare10TurnsOver100k: summarizeMs(isoPrepareSamples),
    isolatedFoldSuperseded100k: summarizeMs(isoFoldSamples),
  };
}

// ============================================================================
// Benchmark 4: AI HTTP transport connection & SSE streaming overhead
// ============================================================================

async function runBenchmark4(mods, iterations) {
  let tcpConnections = 0;
  let requestsHandled = 0;

  const makeSseChunks = (chunkCount) => {
    const chunks = [];
    chunks.push(
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "fill_fields", arguments: "" },
                },
              ],
            },
          },
        ],
      })}\n\n`,
    );
    const argParts = [
      '{"fields":[',
      ...Array.from(
        { length: Math.max(1, chunkCount - 3) },
        (_, i) => `${i > 0 ? "," : ""}{"ref":"c${i}","value":"val_${i}"}`,
      ),
      "]}",
    ];
    for (const part of argParts) {
      chunks.push(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, function: { arguments: part } }],
              },
            },
          ],
        })}\n\n`,
      );
    }
    chunks.push(
      `data: ${JSON.stringify({
        choices: [{ delta: {}, finish_reason: "tool_calls" }],
        usage: {
          prompt_tokens: 1200,
          completion_tokens: chunkCount * 4,
          total_tokens: 1200 + chunkCount * 4,
        },
      })}\n\n`,
    );
    chunks.push("data: [DONE]\n\n");
    return chunks;
  };

  const smallChunks = makeSseChunks(25);
  const largeChunks = makeSseChunks(500);

  const server = createHttpServer((req, res) => {
    requestsHandled += 1;
    const chunks = req.url === "/large" ? largeChunks : smallChunks;
    req.resume();
    req.on("end", () => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      for (const chunk of chunks) {
        res.write(chunk);
      }
      res.end();
    });
  });
  server.keepAliveTimeout = 60_000;
  server.on("connection", () => {
    tcpConnections += 1;
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  // Silence [AI request]/[AI usage] info logs during benchmark runs so stdout stays clean.
  const origConsoleInfo = console.info;
  console.info = (...args) => {
    if (args[0] === "[AI request]" || args[0] === "[AI usage]") return;
    origConsoleInfo(...args);
  };

  try {
    const body = {
      model: "bench-model",
      messages: [{ role: "user", content: "Fill the form fields." }],
    };
    const headers = {
      "Content-Type": "application/json",
      Authorization: "Bearer bench-key",
    };

    // Warmup 1 request
    await mods.performModelRequest({
      url: `${baseUrl}/small`,
      headers,
      body,
      apiMode: "chat_completions",
      streaming: true,
    });

    // 4a: 20 rapid sequential SSE turns
    const seqTotalSamples = [];
    const seqPerTurnSamples = [];
    let seqConnections = 0;
    for (let iter = 0; iter < iterations; iter += 1) {
      const connBefore = tcpConnections;
      const tStart = performance.now();
      for (let i = 0; i < 20; i += 1) {
        const t0 = performance.now();
        const payload = await mods.performModelRequest({
          url: `${baseUrl}/small`,
          headers,
          body,
          apiMode: "chat_completions",
          streaming: true,
        });
        const dt = performance.now() - t0;
        if (!payload.choices?.[0]?.message?.tool_calls?.length) {
          throw new Error("Expected parsed tool_calls from SSE stream");
        }
        seqPerTurnSamples.push(dt);
      }
      seqTotalSamples.push(performance.now() - tStart);
      seqConnections = tcpConnections - connBefore;
    }

    // 4b: 8 concurrent SSE streams (2 waves to verify pool reuse on wave 2)
    const concWave1Samples = [];
    const concWave2Samples = [];
    let concWave1Connections = 0;
    let concWave2Connections = 0;
    for (let iter = 0; iter < iterations; iter += 1) {
      // On Windows, Node's fetch can resolve before its pool marks the sockets
      // idle. Give it a turn before each wave, outside the timed intervals.
      await setImmediate();
      const c1 = tcpConnections;
      const t1 = performance.now();
      await Promise.all(
        Array.from({ length: 8 }, () =>
          mods.performModelRequest({
            url: `${baseUrl}/small`,
            headers,
            body,
            apiMode: "chat_completions",
            streaming: true,
          }),
        ),
      );
      concWave1Samples.push(performance.now() - t1);
      concWave1Connections = tcpConnections - c1;

      await setImmediate();
      const c2 = tcpConnections;
      const t2 = performance.now();
      await Promise.all(
        Array.from({ length: 8 }, () =>
          mods.performModelRequest({
            url: `${baseUrl}/small`,
            headers,
            body,
            apiMode: "chat_completions",
            streaming: true,
          }),
        ),
      );
      concWave2Samples.push(performance.now() - t2);
      concWave2Connections = tcpConnections - c2;
    }

    // 4c: 500-chunk SSE stream parsing overhead (10 calls per iter)
    const largeSamples = [];
    for (let iter = 0; iter < iterations; iter += 1) {
      for (let i = 0; i < 10; i += 1) {
        const t0 = performance.now();
        const payload = await mods.performModelRequest({
          url: `${baseUrl}/large`,
          headers,
          body,
          apiMode: "chat_completions",
          streaming: true,
        });
        const dt = performance.now() - t0;
        if (
          !payload.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments
        ) {
          throw new Error("Expected large tool_calls arguments");
        }
        largeSamples.push(dt);
      }
    }

    return {
      totalRequestsHandled: requestsHandled,
      totalTcpConnections: tcpConnections,
      sequential20: {
        total: summarizeMs(seqTotalSamples),
        perTurn: summarizeMs(seqPerTurnSamples),
        newTcpConnectionsInLastIter: seqConnections,
      },
      concurrent8: {
        wave1: summarizeMs(concWave1Samples),
        wave2: summarizeMs(concWave2Samples),
        wave1NewTcpConnections: concWave1Connections,
        wave2NewTcpConnections: concWave2Connections,
      },
      largeStream500Chunks: summarizeMs(largeSamples),
    };
  } finally {
    console.info = origConsoleInfo;
    await new Promise((resolve) => server.close(resolve));
  }
}

// ============================================================================
// Benchmark 5: Round 4 micro-benchmarks (unrelated listbox, mutation response
// fast path, inspect_pickers batch)
// ============================================================================

function buildPlainTextWithListboxesHtml() {
  // Each text field sits in its own row, but the rows share sections with
  // three ARIA comboboxes whose listboxes stay mounted. A field's own picker
  // check must stay scoped to the field, not to anything in its form.
  const opts = ["Berlin", "Lisbon", "Toronto", "Austin", "Dublin"];
  const combo = (i) => `
      <div class="field-row">
        <label id="lb-lbl-${i}" for="lb-input-${i}">Office ${i + 1}</label>
        <input id="lb-input-${i}" role="combobox" aria-expanded="false" aria-controls="lb-list-${i}" aria-labelledby="lb-lbl-${i}" type="text" />
        <ul id="lb-list-${i}" role="listbox" aria-label="Office ${i + 1} options">${opts.map((o) => `<li role="option">${o}</li>`).join("")}</ul>
      </div>`;
  const sections = Array.from({ length: 4 }, (_, s) => {
    const fields = Array.from({ length: 5 }, (_, j) => {
      const i = s * 5 + j;
      return `
      <div class="field-row">
        <label for="pt-${i}">Text field ${i + 1}</label>
        <input id="pt-${i}" name="pt_${i}" type="text" />
      </div>`;
    }).join("");
    return `<section><h2>Section ${s + 1}</h2>${fields}${s < 3 ? combo(s) : ""}</section>`;
  }).join("");
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Plain Text With Unrelated Listboxes</title></head>
<body><main><h1>Application</h1><form id="lb-form">${sections}<button type="submit">Submit</button></form></main></body>
</html>`;
}

function buildInspectPickersHtml() {
  const countries = JSON.stringify([
    "United States",
    "Germany",
    "United Kingdom",
    "Canada",
    "Netherlands",
    "Switzerland",
    "France",
    "Spain",
  ]);
  const native = (i) => `
    <div style="margin:6px 0;">
      <label for="np-${i}">Native picker ${i + 1}</label>
      <select id="np-${i}" name="np_${i}">
        <option value="">Select...</option>
        ${Array.from({ length: 8 }, (_, j) => `<option value="v${j}">Choice ${i + 1}-${j + 1}</option>`).join("")}
      </select>
    </div>`;
  const custom = (i) => `
    <div style="margin:8px 0;">
      <label id="cp-lbl-${i}" for="cp-${i}">Custom picker ${i + 1}</label>
      <div class="css-13cymwt-control" data-react-select data-menu-id="cp-menu-${i}" data-options='${countries}'>
        <div class="css-value-container" style="display:flex;gap:4px;border:1px solid #999;padding:4px;width:240px;">
          <input id="cp-${i}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="cp-lbl-${i}" type="text" style="border:0;outline:0;flex:1;" />
        </div>
        <input type="hidden" name="cp_${i}" value="" />
      </div>
    </div>`;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Inspect Pickers Batch</title></head>
<body><main><h1>Application</h1><form id="ip-form">${native(0)}${native(1)}${custom(0)}${custom(1)}<button type="submit">Submit</button></form></main>
${reactSelectScript()}
</body>
</html>`;
}

const MUTATION_COUNT = 10;

function mutationPageHtml() {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Mutation Responses</title></head>
<body><main><h1>Autosave</h1><p id="status">Saving…</p></main>
<script>
  (async () => {
    for (let i = 0; i < ${MUTATION_COUNT}; i += 1) {
      await fetch("/mutate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draft: i, answer: "value " + i }),
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    document.getElementById("status").textContent = "Saved";
  })();
</script>
</body>
</html>`;
}

async function runBenchmark5(browser, mods, iterations) {
  const textSamples = [];
  const textCalls = [];
  const textCdp = [];
  const textTotals = [];
  const html = buildPlainTextWithListboxesHtml();
  for (let runIdx = -1; runIdx < iterations; runIdx += 1) {
    const measured = runIdx >= 0;
    const context = await browser.newContext();
    const page = await context.newPage();
    const tracker = createRpcTracker();
    tracker.attachToPage(page);
    try {
      await page.setContent(html, { waitUntil: "domcontentloaded" });
      const hands = mods.createPlaywrightApplyPageMechanics(page);
      const raw = await hands.readPage();
      const textRefs = raw.controls
        .filter((c) => /^Text field \d+$/u.test(c.label.trim()))
        .map((c) => c.ref);
      const listboxes = await page.locator("[role='listbox']").count();
      if (textRefs.length !== 20 || listboxes !== 3) {
        throw new Error(
          `Expected 20 text fields and 3 mounted listboxes, got ${textRefs.length} and ${listboxes}`,
        );
      }
      const start = performance.now();
      for (const [index, ref] of textRefs.entries()) {
        const value = `Answer ${index + 1}`;
        const m = await tracker.measure(() => hands.fillText(ref, value));
        if (!m.result.ok || m.result.observedValue !== value) {
          throw new Error(
            `fillText ${ref} failed: ${JSON.stringify(m.result)}`,
          );
        }
        if (measured) {
          textSamples.push(m.durationMs);
          textCalls.push(m.totalCalls);
          textCdp.push(m.cdpCalls);
        }
      }
      if (measured) textTotals.push(performance.now() - start);
    } finally {
      tracker.restore();
      await context.close();
    }
  }

  // Mutation responses: the page fires POSTs on its own after load, so no
  // harness evaluate runs during the measured window. Any frame.evaluate
  // seen there is the fallback poller, which must stay idle when the native
  // response.text() succeeds.
  let mutationRequests = 0;
  const server = createHttpServer((req, res) => {
    if (req.method === "POST" && req.url === "/mutate") {
      mutationRequests += 1;
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ saved: true, id: mutationRequests }));
      });
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(mutationPageHtml());
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const pageUrl = `http://127.0.0.1:${server.address().port}/`;
  const readSamples = [];
  const batchSamples = [];
  const backgroundEvaluates = [];
  try {
    for (let runIdx = -1; runIdx < iterations; runIdx += 1) {
      const measured = runIdx >= 0;
      const context = await browser.newContext();
      await context.addInitScript(mods.installMutationResponseBodyObserver);
      const page = await context.newPage();
      const tracker = createRpcTracker();
      tracker.attachToPage(page);
      const queue = [];
      let wake = null;
      page.on("response", (response) => {
        if (!response.url().endsWith("/mutate")) return;
        queue.push(response);
        wake?.();
      });
      const nextResponse = async () => {
        while (queue.length === 0) {
          await new Promise((resolve) => {
            wake = resolve;
          });
          wake = null;
        }
        return queue.shift();
      };
      try {
        const m = await tracker.measure(async () => {
          await page.goto(pageUrl, { waitUntil: "domcontentloaded" });
          const reads = [];
          const batchStart = performance.now();
          for (let i = 0; i < MUTATION_COUNT; i += 1) {
            const response = await nextResponse();
            const t0 = performance.now();
            const text = await mods.readPageMutationResponseText(
              page,
              response,
            );
            reads.push(performance.now() - t0);
            if (JSON.parse(text).saved !== true) {
              throw new Error(`Unexpected mutation body: ${text}`);
            }
          }
          const batchMs = performance.now() - batchStart;
          // A leaked poller keeps evaluating every 100ms for 1.5s.
          await new Promise((resolve) => globalThis.setTimeout(resolve, 400));
          return { reads, batchMs };
        });
        if (measured) {
          readSamples.push(...m.result.reads);
          batchSamples.push(m.result.batchMs);
          backgroundEvaluates.push(
            (m.byMethod["frame.evaluate"] ?? 0) +
              (m.byMethod["frame.evaluateHandle"] ?? 0),
          );
        }
      } finally {
        tracker.restore();
        await context.close();
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const pickerHtml = buildInspectPickersHtml();
  const byKind = { native: [], custom: [] };
  const byKindCalls = { native: [], custom: [] };
  const byKindCdp = { native: [], custom: [] };
  const pickerBatch = [];
  for (let runIdx = -1; runIdx < iterations; runIdx += 1) {
    const measured = runIdx >= 0;
    const context = await browser.newContext();
    const page = await context.newPage();
    const tracker = createRpcTracker();
    tracker.attachToPage(page);
    try {
      await page.setContent(pickerHtml, { waitUntil: "domcontentloaded" });
      const hands = mods.createPlaywrightApplyPageMechanics(page);
      const raw = await hands.readPage();
      const pickers = [
        ["native", "Native picker 1"],
        ["native", "Native picker 2"],
        ["custom", "Custom picker 1"],
        ["custom", "Custom picker 2"],
      ].map(([kind, label]) => {
        const control = raw.controls.find((c) => c.label.trim() === label);
        if (!control) throw new Error(`Missing picker "${label}"`);
        return { kind, label, ref: control.ref };
      });
      const start = performance.now();
      for (const picker of pickers) {
        const m = await tracker.measure(() => hands.inspectPicker(picker.ref));
        if (m.result.options.length !== 8) {
          throw new Error(
            `${picker.label} offered ${m.result.options.length} options: ${JSON.stringify(m.result.options)}`,
          );
        }
        if (measured) {
          byKind[picker.kind].push(m.durationMs);
          byKindCalls[picker.kind].push(m.totalCalls);
          byKindCdp[picker.kind].push(m.cdpCalls);
        }
      }
      if (measured) pickerBatch.push(performance.now() - start);
      const stillOpen = await page.locator("[role='listbox']").count();
      if (stillOpen !== 0) {
        throw new Error(
          `${stillOpen} picker list(s) stayed open after inspection`,
        );
      }
    } finally {
      tracker.restore();
      await context.close();
    }
  }

  return {
    plainTextWithUnrelatedListbox: {
      fields: 20,
      mountedListboxes: 3,
      perField: {
        ...summarizeMs(textSamples),
        medianCalls: round(median(textCalls), 1),
        maxCalls: Math.max(...textCalls),
        medianCdpCalls: round(median(textCdp), 1),
      },
      total20Fields: summarizeMs(textTotals),
    },
    mutationResponseFastPath: {
      mutations: MUTATION_COUNT,
      perRead: summarizeMs(readSamples),
      batch10: summarizeMs(batchSamples),
      backgroundFrameEvaluateCalls: Math.max(...backgroundEvaluates),
    },
    inspectPickersBatch: {
      pickers: 4,
      batch4: summarizeMs(pickerBatch),
      native: {
        ...summarizeMs(byKind.native),
        medianCalls: round(median(byKindCalls.native), 1),
        medianCdpCalls: round(median(byKindCdp.native), 1),
      },
      custom: {
        ...summarizeMs(byKind.custom),
        medianCalls: round(median(byKindCalls.custom), 1),
        medianCdpCalls: round(median(byKindCdp.custom), 1),
      },
    },
  };
}

// ============================================================================
// Main Runner
// ============================================================================

async function loadWorkspaceModules() {
  const vite = await createViteServer({
    root: repositoryRoot,
    configFile: path.join(repositoryRoot, "vitest.config.ts"),
    logLevel: "silent",
    server: { middlewareMode: true, watch: null },
    appType: "custom",
  });
  try {
    const applyMechanics = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/apply-page-mechanics.ts",
    );
    const readPage = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/page-mechanics/observation/read-page.ts",
    );
    const documentSnapshot = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/page-mechanics/observation/collect-document-snapshot.ts",
    );
    const pageSelectors = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/page-mechanics/observation/selectors.ts",
    );
    const customCombobox = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/controls/custom-combobox-state.ts",
    );
    const listboxRelation = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/controls/listbox-relation.ts",
    );
    const closedShadow = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/controls/closed-shadow/read-controls.ts",
    );
    const presentControl = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/controls/present-control.ts",
    );
    const buildObservation = await vite.ssrLoadModule(
      "/packages/browser-agent/src/page/build-observation.ts",
    );
    const pageView = await vite.ssrLoadModule(
      "/packages/browser-agent/src/page/page-view.ts",
    );
    const pageChanges = await vite.ssrLoadModule(
      "/packages/browser-agent/src/page/page-changes.ts",
    );
    const agentRuntime = await vite.ssrLoadModule(
      "/packages/agent-runtime/src/index.ts",
    );
    const applyClock = await vite.ssrLoadModule(
      "/packages/browser-agent/src/apply/timing/apply-clock.ts",
    );
    const timedCalls = await vite.ssrLoadModule(
      "/packages/browser-agent/src/apply/timing/timed-calls.ts",
    );
    const modelTransport = await vite.ssrLoadModule(
      "/packages/ai-providers/src/transport/model-request-transport.ts",
    );
    const mutationResponseBody = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/requests/mutation-response-body.ts",
    );
    const mutationResponseRead = await vite.ssrLoadModule(
      "/packages/browser-runtime/src/requests/mutation-response/read-body.ts",
    );
    return {
      vite,
      mods: {
        readRawApplyPage: readPage.readRawApplyPage,
        createPlaywrightApplyPageMechanics:
          applyMechanics.createPlaywrightApplyPageMechanics,
        collectApplyDocumentSnapshot:
          documentSnapshot.collectApplyDocumentSnapshot,
        APPLY_CONTROL_SELECTOR: applyMechanics.APPLY_CONTROL_SELECTOR,
        APPLY_ACTION_SELECTOR: pageSelectors.APPLY_ACTION_SELECTOR,
        APPLY_PAGE_SELECTORS: pageSelectors.APPLY_PAGE_SELECTORS,
        collectCustomComboboxStates: customCombobox.collectCustomComboboxStates,
        withListboxesReader: listboxRelation.withListboxesReader,
        readClosedShadowControls: closedShadow.readClosedShadowControls,
        clickPresent: presentControl.clickPresent,
        buildApplyFormObservation: buildObservation.buildApplyFormObservation,
        applyObservationView: pageView.applyObservationView,
        formatApplyObservationView: pageChanges.formatApplyObservationView,
        runAgentLoop: agentRuntime.runAgentLoop,
        createContextParts: agentRuntime.createContextParts,
        foldSupersededContent: agentRuntime.foldSupersededContent,
        createApplyTiming: applyClock.createApplyTiming,
        onTurnEvent: applyClock.onTurnEvent,
        onToolTiming: applyClock.onToolTiming,
        timedModel: timedCalls.timedModel,
        performModelRequest: modelTransport.performModelRequest,
        installMutationResponseBodyObserver:
          mutationResponseBody.installMutationResponseBodyObserver,
        readPageMutationResponseText:
          mutationResponseRead.readPageMutationResponseText,
      },
    };
  } catch (error) {
    await vite.close();
    throw error;
  }
}

function parseArgs(argv) {
  const opts = {
    iterations: 3,
    output: null,
    compare: null,
    markdown: null,
    label: "run",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--iterations" && argv[i + 1]) {
      opts.iterations = Math.max(1, Number.parseInt(argv[++i], 10) || 3);
    } else if (arg === "--output" && argv[i + 1]) {
      opts.output = argv[++i];
    } else if (arg === "--compare" && argv[i + 1]) {
      opts.compare = argv[++i];
    } else if (arg === "--label" && argv[i + 1]) {
      opts.label = argv[++i];
    } else if (arg === "--markdown" && argv[i + 1]) {
      opts.markdown = argv[++i];
    }
  }
  return opts;
}

export function buildComparison(before, after) {
  const row = (metric, beforeMs, afterMs, extra = {}) => {
    const deltaMs = round(afterMs - beforeMs, 3);
    const pctChange =
      beforeMs > 0 ? round(((afterMs - beforeMs) / beforeMs) * 100, 1) : 0;
    return {
      metric,
      beforeMs: round(beforeMs, 3),
      afterMs: round(afterMs, 3),
      deltaMs,
      pctChange,
      ...extra,
    };
  };
  return [
    row(
      "B1: readRawApplyPage (simple5)",
      before.bench1.simple5.total.medianMs,
      after.bench1.simple5.total.medianMs,
      {
        beforeCalls: before.bench1.simple5.rpc.totalCalls,
        afterCalls: after.bench1.simple5.rpc.totalCalls,
      },
    ),
    row(
      "B1: readRawApplyPage (dense35)",
      before.bench1.dense35.total.medianMs,
      after.bench1.dense35.total.medianMs,
      {
        beforeCalls: before.bench1.dense35.rpc.totalCalls,
        afterCalls: after.bench1.dense35.rpc.totalCalls,
      },
    ),
    row(
      "B1: readRawApplyPage (shadowDom)",
      before.bench1.shadowDom.total.medianMs,
      after.bench1.shadowDom.total.medianMs,
      {
        beforeCalls: before.bench1.shadowDom.rpc.totalCalls,
        afterCalls: after.bench1.shadowDom.rpc.totalCalls,
      },
    ),
    row(
      "B1: closedShadow scan (dense35)",
      before.bench1.dense35.breakdown.closedShadow.medianMs,
      after.bench1.dense35.breakdown.closedShadow.medianMs,
      {
        beforeCdp: before.bench1.dense35.breakdown.closedShadow.cdpCalls,
        afterCdp: after.bench1.dense35.breakdown.closedShadow.cdpCalls,
      },
    ),
    row(
      "B1: closedShadow scan (shadowDom)",
      before.bench1.shadowDom.breakdown.closedShadow.medianMs,
      after.bench1.shadowDom.breakdown.closedShadow.medianMs,
      {
        beforeCdp: before.bench1.shadowDom.breakdown.closedShadow.cdpCalls,
        afterCdp: after.bench1.shadowDom.breakdown.closedShadow.cdpCalls,
      },
    ),
    row(
      "B2: 20-field fill+submit total",
      before.bench2.totalBrowserBetweenTurns.medianMs,
      after.bench2.totalBrowserBetweenTurns.medianMs,
    ),
    ...(before.bench2.offScreenScrollClick && after.bench2.offScreenScrollClick
      ? [
          row(
            "B2: off-screen scroll + click",
            before.bench2.offScreenScrollClick.medianMs,
            after.bench2.offScreenScrollClick.medianMs,
            {
              beforeRafCalls: before.bench2.offScreenScrollClick.medianRafCalls,
              afterRafCalls: after.bench2.offScreenScrollClick.medianRafCalls,
            },
          ),
        ]
      : []),
    ...(before.bench1.dense35.observation && after.bench1.dense35.observation
      ? [
          row(
            "B1: dense35 serialized observation chars",
            before.bench1.dense35.observation.serializedChars,
            after.bench1.dense35.observation.serializedChars,
          ),
        ]
      : []),
    ...[
      "text",
      "textarea",
      "checkbox",
      "radio",
      "customDropdown",
      "fileUpload",
      "submit",
    ].map((type) =>
      row(
        `B2: control[${type}]`,
        before.bench2.byControlType[type].medianMs,
        after.bench2.byControlType[type].medianMs,
        {
          beforeCalls: before.bench2.byControlType[type].medianCalls,
          afterCalls: after.bench2.byControlType[type].medianCalls,
        },
      ),
    ),
    row(
      "B3: agent-loop 25 turns (100k+ history)",
      before.bench3.loop25Turns.medianMs,
      after.bench3.loop25Turns.medianMs,
    ),
    row(
      "B3: timingWrapper in 25-turn loop",
      before.bench3.timingWrapperInLoop.medianMs,
      after.bench3.timingWrapperInLoop.medianMs,
    ),
    row(
      "B3: isolated contextParts.prepare (10 turns)",
      before.bench3.isolatedPrepare10TurnsOver100k.medianMs,
      after.bench3.isolatedPrepare10TurnsOver100k.medianMs,
    ),
    row(
      "B3: isolated foldSupersededContent (100k)",
      before.bench3.isolatedFoldSuperseded100k.medianMs,
      after.bench3.isolatedFoldSuperseded100k.medianMs,
    ),
    row(
      "B4: sequential 20 SSE turns total",
      before.bench4.sequential20.total.medianMs,
      after.bench4.sequential20.total.medianMs,
    ),
    row(
      "B4: concurrent 8 SSE wave2",
      before.bench4.concurrent8.wave2.medianMs,
      after.bench4.concurrent8.wave2.medianMs,
    ),
    row(
      "B4: large SSE stream (500 chunks)",
      before.bench4.largeStream500Chunks.medianMs,
      after.bench4.largeStream500Chunks.medianMs,
    ),
    // Older baselines have no bench5; those rows appear once both sides do.
    ...(before.bench5 && after.bench5
      ? [
          row(
            "B5: plain text beside unrelated listboxes (per field)",
            before.bench5.plainTextWithUnrelatedListbox.perField.medianMs,
            after.bench5.plainTextWithUnrelatedListbox.perField.medianMs,
            {
              beforeCalls:
                before.bench5.plainTextWithUnrelatedListbox.perField
                  .medianCalls,
              afterCalls:
                after.bench5.plainTextWithUnrelatedListbox.perField.medianCalls,
            },
          ),
          row(
            "B5: plain text beside unrelated listboxes (20 fields)",
            before.bench5.plainTextWithUnrelatedListbox.total20Fields.medianMs,
            after.bench5.plainTextWithUnrelatedListbox.total20Fields.medianMs,
          ),
          row(
            "B5: mutation response read (per read)",
            before.bench5.mutationResponseFastPath.perRead.medianMs,
            after.bench5.mutationResponseFastPath.perRead.medianMs,
            {
              beforeBackgroundEvaluates:
                before.bench5.mutationResponseFastPath
                  .backgroundFrameEvaluateCalls,
              afterBackgroundEvaluates:
                after.bench5.mutationResponseFastPath
                  .backgroundFrameEvaluateCalls,
            },
          ),
          row(
            "B5: inspectPicker native",
            before.bench5.inspectPickersBatch.native.medianMs,
            after.bench5.inspectPickersBatch.native.medianMs,
            {
              beforeCalls: before.bench5.inspectPickersBatch.native.medianCalls,
              afterCalls: after.bench5.inspectPickersBatch.native.medianCalls,
            },
          ),
          row(
            "B5: inspectPicker custom ARIA",
            before.bench5.inspectPickersBatch.custom.medianMs,
            after.bench5.inspectPickersBatch.custom.medianMs,
            {
              beforeCalls: before.bench5.inspectPickersBatch.custom.medianCalls,
              afterCalls: after.bench5.inspectPickersBatch.custom.medianCalls,
            },
          ),
          row(
            "B5: inspect_pickers batch (2 native + 2 custom)",
            before.bench5.inspectPickersBatch.batch4.medianMs,
            after.bench5.inspectPickersBatch.batch4.medianMs,
          ),
        ]
      : []),
  ];
}

const signed = (value, unit = "") =>
  value === null || value === undefined
    ? "n/a"
    : `${value > 0 ? "+" : ""}${value}${unit}`;

/** One Markdown row per compared metric: before, after, delta ms and %. */
export function formatComparisonMarkdown(comparison) {
  const callsCell = (row) => {
    const pairs = Object.keys(row)
      .filter((key) => key.startsWith("before") && key !== "beforeMs")
      .map((key) => {
        const name = key.slice("before".length);
        const afterValue = row[`after${name}`];
        return `${name[0].toLowerCase()}${name.slice(1)} ${row[key]} -> ${afterValue}`;
      });
    return pairs.join(", ") || "";
  };
  const lines = [
    "| Metric | Before (ms) | After (ms) | Delta (ms) | Delta % | Calls |",
    "| --- | ---: | ---: | ---: | ---: | --- |",
    ...comparison.map(
      (row) =>
        `| ${row.metric} | ${row.beforeMs} | ${row.afterMs} | ${signed(row.deltaMs)} | ${signed(row.pctChange, "%")} | ${callsCell(row)} |`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

export async function runActionLatencyBenchmark(options = {}) {
  const iterations = options.iterations ?? 3;
  const { vite, mods } = await loadWorkspaceModules();
  const browser = await chromium.launch({ headless: true });
  try {
    const bench1 = await runBenchmark1(browser, mods, iterations);
    const bench2 = await runBenchmark2(browser, mods, iterations);
    const bench3 = await runBenchmark3(mods, iterations);
    const bench4 = await runBenchmark4(mods, iterations);
    const bench5 = await runBenchmark5(browser, mods, iterations);
    return {
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      iterations,
      bench1,
      bench2,
      bench3,
      bench4,
      bench5,
    };
  } finally {
    await browser.close();
    await vite.close();
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const opts = parseArgs(process.argv.slice(2));
  const report = await runActionLatencyBenchmark({
    iterations: opts.iterations,
  });
  let outputPayload = { label: opts.label, ...report };
  if (opts.compare) {
    const parsedBefore = JSON.parse(readFileSync(opts.compare, "utf8"));
    const before = parsedBefore.bench1 ? parsedBefore : parsedBefore.after;
    outputPayload = {
      generatedAt: new Date().toISOString(),
      before,
      after: report,
      comparison: buildComparison(before, report),
    };
  }
  if (opts.output) {
    mkdirSync(path.dirname(opts.output), { recursive: true });
    writeFileSync(opts.output, JSON.stringify(outputPayload, null, 2) + "\n");
  }
  if (outputPayload.comparison) {
    const table = formatComparisonMarkdown(outputPayload.comparison);
    // stdout stays pure JSON; the readable diff goes to stderr.
    process.stderr.write(`\n${table}`);
    if (opts.markdown) {
      mkdirSync(path.dirname(opts.markdown), { recursive: true });
      writeFileSync(
        opts.markdown,
        `# Action latency: ${opts.label}\n\n${table}`,
      );
    }
  }
  process.stdout.write(JSON.stringify(outputPayload, null, 2) + "\n");
}
