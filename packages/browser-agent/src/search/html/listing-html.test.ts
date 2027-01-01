import { expect, test } from "vitest";
import { blockedByCheck } from "../shared/bot-check";
import { collectSource } from "../collect/collect-source";
import { readCleanPageText } from "./clean-page-text";
import { readListingHtml } from "./read-listing-html";
import { readInventoryHtml } from "./read-inventory";

const source = { id: "board", label: "Board" };
const url = "https://board.example.test/jobs";

test("keeps the vacancy itself alongside linked recommendations on subsequent pages", async () => {
  const detail = `${url}/main`;
  const pages = new Map([
    [
      url,
      `<article><h2><a href="/jobs/first">First role</a></h2>Remote</article>
      <a rel="next" href="/jobs/main">Next</a>`,
    ],
    [
      detail,
      `<main><h1>Platform Engineer</h1><h2>Requirements</h2>
      <p>Maintain the infrastructure powering our regional services and build deployment tools for engineering teams.</p>
      <a href="/apply">Apply</a>
      <article><h2><a href="/jobs/other">Data Engineer</a></h2>
        <p class="company">Another employer</p><p class="location">Berlin</p></article>
    </main>`,
    ],
  ]);
  const inventory = await collectSource({
    source: { ...source, url },
    readPage: (address) =>
      Promise.resolve({ html: pages.get(address)!, finalUrl: address }),
  });
  expect(inventory.pagesRead).toBe(2);
  expect(inventory.cards.map((c) => c.url).sort()).toEqual([
    `${url}/first`,
    detail,
    `${url}/other`,
  ]);
  const primary = inventory.cards.find((c) => c.url === detail);
  expect(primary?.text).toContain("deployment tools");
  expect(primary?.text).not.toContain("Another employer");
  expect(primary?.companyHint).toBeUndefined();
  expect(primary?.locationHint).toBeUndefined();
});

test("keeps card requirements and apply actions from turning the index into a vacancy", () => {
  const html = `<main><h1>Open roles</h1><article><h2><a href="/jobs/7">Platform Engineer</a></h2>
    <h3>Requirements</h3><p>Maintain the infrastructure powering our regional services and build deployment tools for engineering teams.</p>
    <a href="/apply">Apply</a></article></main>`;
  expect(
    readInventoryHtml(html, url, source).cards.map((card) => card.url),
  ).toEqual([`${url}/7`]);
});

test("retains published facts when the same vacancy has a visible card", () => {
  const html = `<script type="application/ld+json">${JSON.stringify({
    "@type": "JobPosting",
    url: "/jobs/7",
    title: "Platform Engineer",
    identifier: { value: "req-7" },
    applicantLocationRequirements: [{ name: "France" }, { name: "Spain" }],
  })}</script>
  <article><h2><a href="/jobs/7">Platform Engineer</a></h2><p>Remote, flexible hours</p></article>`;
  const { cards } = readInventoryHtml(html, url, source);
  expect(cards).toHaveLength(1);
  expect(cards[0]?.text).toContain("flexible hours");
  expect(cards[0]?.text).toContain("France");
  expect(cards[0]?.text).toContain("Spain");
  expect(cards[0]?.sourceJobId).toBe("req-7");
});

test("keeps distinct work facts from embedded data, JSON-LD and the visible card", () => {
  const embedded = {
    title: "Engineer",
    absolute_url: "/jobs/7",
    internal_job_id: 7,
    content: "Build APIs.",
    location: { name: "London" },
    remote: false,
    timeZone: "GMT",
  };
  const workFacts = {
    jobLocation: [{ name: "Paris" }, { name: "Berlin" }],
    applicantLocationRequirements: { name: "Europe" },
    jobLocationType: ["TELECOMMUTE", "Hybrid"],
  };
  const html = `<script>const jobs = ${JSON.stringify([embedded])};</script>
    <script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Engineer",
      url: "/jobs/7",
      ...workFacts,
    })}</script>
    <article><h2><a href="/jobs/7">Engineer</a></h2>
    <p class="location">France only</p><p>Monthly travel</p></article>`;
  const [card] = readInventoryHtml(html, url, source).cards;
  expect(card?.locationHint).toBe("France only");
  expect(card?.text).toContain("Monthly travel");
  expect(card?.text).toContain("Embedded listing: ");
  expect(card?.text).toContain('"location":{"name":"London"}');
  expect(card?.text).toContain('"remote":false');
  expect(card?.text).toContain('"timeZone":"GMT"');
  expect(card?.text).toContain(
    `Inventory JobPosting: ${JSON.stringify(workFacts)}`,
  );
  expect(card?.text.match(/applicantLocationRequirements/gu)).toHaveLength(1);
});

test("an embedded record without a body complements the visible card's header and sidebar", () => {
  const embedded = {
    title: "Engineer",
    href: "/jobs/7",
    internal_job_id: 7,
    jobLocation: "Remote",
    jobLocationType: "TELECOMMUTE",
    applicantLocationRequirements: { name: "Argentina" },
  };
  const html = `<script>const jobs = ${JSON.stringify([embedded])};</script>
    <article><header><h2><a href="/jobs/7">Engineer</a></h2>Argentina only</header>
      <p>Remote</p><aside>Travel twice a year<dl><dt>Hiring time zone</dt><dd>UTC−3</dd></dl></aside>
    </article>`;
  const { cards } = readInventoryHtml(html, url, source);
  expect(cards).toHaveLength(1);
  expect(cards[0].text).toContain("Argentina only");
  expect(cards[0].text).toContain("Travel twice a year");
  expect(cards[0].text).toContain("Hiring time zone");
  expect(cards[0].text).toContain("UTC−3");
  expect(cards[0].text).toContain(
    'Embedded listing: {"jobLocation":"Remote","applicantLocationRequirements":{"name":"Argentina"},"jobLocationType":"TELECOMMUTE"}',
  );
  expect(cards[0].listingText).toBeUndefined();
});

test("listing text skips site navigation landmarks and keeps the job's requirements", () => {
  const html = `<body><main><article><div role="navigation">Welcome to the board</div>
    <h1>Backend Engineer</h1><p>Remote in Europe</p>
    <h2>Requirements</h2><p>Maintain our Go services</p>
    <div role="contentinfo">Browse more employers</div></article></main></body>`;
  expect(readListingHtml(html, "Backend Engineer").text).toBe(
    "Backend Engineer\n\nRemote in Europe\n\nRequirements\n\nMaintain our Go services",
  );
});

test("strips non-semantic div sidebar navigation chrome on body fallback while keeping the full job description", () => {
  const sidebarLinks = Array.from(
    { length: 25 },
    (_, index) =>
      `<li><a href="/category/${index}">Category ${index} Jobs</a></li>`,
  ).join("");
  const html = `<!doctype html><html><body>
    <div class="left-sidebar">
      <p>Join Board</p>
      <a href="/login">Log in</a>
      <a href="/frontpage">Board Frontpage</a>
      <p>General</p>
      <ul>${sidebarLinks}</ul>
    </div>
    <div class="page-content">
      <div class="job-header">
        <h1>Staff Distributed Systems Engineer</h1>
        <p>Northwind Labs · Remote Worldwide</p>
      </div>
      <div class="job-description">
        <h2>About the role</h2>
        <p>Design and operate low-latency distributed storage services across multi-region clusters with strong reliability guarantees.</p>
        <h2>Requirements</h2>
        <ul>
          <li>6+ years building backend systems in Go or Rust.</li>
          <li>Experience operating Kubernetes and observability pipelines in production.</li>
        </ul>
        <a href="/apply/staff-distributed">Apply for this role</a>
      </div>
    </div>
  </body></html>`;

  const result = readListingHtml(html, "Staff Distributed Systems Engineer");
  expect(result.detailHeading).toBe(true);
  expect(result.hasInteractiveContent).toBe(true);
  expect(result.text).toContain("Staff Distributed Systems Engineer");
  expect(result.text).toContain("Northwind Labs");
  expect(result.text).toContain("low-latency distributed storage services");
  expect(result.text).toContain(
    "6+ years building backend systems in Go or Rust.",
  );
  expect(result.text).not.toContain("Join Board");
  expect(result.text).not.toContain("Board Frontpage");
  expect(result.text).not.toContain("Category 0 Jobs");
  expect(result.text).not.toContain("Category 24 Jobs");
});

test("strips unclassed high-link-density div navigation blocks even when sharing the same wrapper as h1", () => {
  const navLinks = Array.from(
    { length: 12 },
    (_, index) => `<a href="/browse/${index}">Browse Topic ${index}</a>`,
  ).join(" ");
  const html = `<body>
    <div class="app">
      <div>${navLinks}</div>
      <h1>Frontend Platform Engineer</h1>
      <p>Own our design system, component architecture, and web performance benchmarks for enterprise customers.</p>
      <p>Collaborate closely with product designers and backend teams across European time zones.</p>
    </div>
  </body>`;

  const result = readListingHtml(html, "Frontend Platform Engineer");
  expect(result.detailHeading).toBe(true);
  expect(result.text).toContain("Frontend Platform Engineer");
  expect(result.text).toContain(
    "Own our design system, component architecture",
  );
  expect(result.text).not.toContain("Browse Topic 0");
  expect(result.text).not.toContain("Browse Topic 11");
});

test.each(["Show more vacancies", "Load 10 more positions", "Next results →"])(
  "B2 recognizes observed pagination wording: %s",
  (label) => {
    expect(
      readInventoryHtml(`<button>${label}</button>`, url, source)
        .needsInteraction,
    ).toBe(true);
    expect(
      readInventoryHtml(`<a href="?page=2">${label}</a>`, url, source).next,
    ).toEqual([`${url}?page=2`]);
    expect(
      readInventoryHtml(
        `<button disabled>${label}</button><button hidden>${label}</button><button aria-disabled="true">${label}</button>`,
        url,
        source,
      ).needsInteraction,
    ).toBe(false);
  },
);
const job = (title: string, path: string) =>
  JSON.stringify({
    title,
    internal_job_id: 1,
    absolute_url: path,
    content: `${title} builds the platform.`,
  });

test("reads embedded jobs and published postings from scripts it no longer parses", () => {
  const hydration = `window.__APP__ = "${"x".repeat(200_000)}";`;
  const html = `<!doctype html><html><head><title>Jobs</title>
    <script>${hydration}</script>
    <script>var jobs = [${job("Platform Engineer", "/jobs/1")}];</script>
    <SCRIPT type="application/ld+json">{"@type":"JobPosting","title":"Data Engineer","url":"/jobs/2"}</SCRIPT>
    </head><body><main><a href="/jobs/3">Backend Engineer</a></main></body></html>`;
  const inventory = readInventoryHtml(html, url, source);
  expect(inventory.cards.map((card) => card.title)).toContain(
    "Platform Engineer",
  );
});

test("leaves script-like text in comments and raw-text elements alone", () => {
  const html = `<html><body>
    <!-- <script>var jobs = [${job("Commented", "/jobs/c")}];</script> -->
    <noscript><script>var jobs = [${job("Noscript", "/jobs/n")}];</script></noscript>
    <textarea><script>var jobs = [${job("Textarea", "/jobs/t")}];</script></textarea>
    <script-x>not a script</script-x>
    <script>var jobs = [${job("Spaced end", "/jobs/s")}];</script >
    </body></html>`;
  const titles = readInventoryHtml(html, url, source).cards.map(
    (card) => card.title,
  );
  expect(titles).toContain("Spaced end");
  for (const title of ["Commented", "Noscript", "Textarea"])
    expect(titles).not.toContain(title);
});

test("a text-rich page is never a challenge page, and a sparse one still is", () => {
  expect(
    blockedByCheck(
      `<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>`,
    ),
  ).toBe(true);
  expect(
    blockedByCheck(
      `<html><body>Verify you are human${"   ".repeat(3_000)}</body></html>`,
    ),
  ).toBe(true);
  expect(
    blockedByCheck(
      `<html><head><title>Just a moment...</title></head><body>${"word ".repeat(400)}</body></html>`,
    ),
  ).toBe(false);
});

test("strips inline and encoded link stylesheet, meta, noscript, template, and style tags from listing text", () => {
  const html = `<html><body><main><article>
    <link rel="stylesheet" href="https://cdn.example.test/job.css">
    <meta name="robots" content="index,follow">
    <noscript><link rel="stylesheet" href="https://cdn.example.test/noscript.css">Enable JS</noscript>
    <template><style>.hidden { display: none; }</style><p>Template placeholder</p></template>
    <h1>Senior Platform Engineer</h1>
    <p>&lt;link rel="stylesheet" href="https://cdn.example.test/inline.css" /&gt;Own our distributed compute platform.</p>
    <p>&amp;lt;link rel="stylesheet" href="https://cdn.example.test/double.css"&amp;gt;Build resilient Go and TypeScript services.</p>
  </article></main></body></html>`;

  const result = readListingHtml(html, "Senior Platform Engineer");
  expect(result.detailHeading).toBe(true);
  expect(result.text).toContain("Senior Platform Engineer");
  expect(result.text).toContain("Own our distributed compute platform.");
  expect(result.text).toContain("Build resilient Go and TypeScript services.");
  expect(result.text).not.toContain("<link");
  expect(result.text).not.toContain("stylesheet");
  expect(result.text).not.toContain("Enable JS");
  expect(result.text).not.toContain("Template placeholder");
});

test("excludes promotional and ad-banner blocks while preserving legitimate job description text", () => {
  const html = `<html><body><main>
    <div class="promo-banner">
      <p>Upgrade to Accelerator Pro for faster applications</p>
      <a href="/pricing">Try Pro</a>
    </div>
    <div class="tw-bg-black tw-text-white">
      <a href="/pro">BLACK FRIDAY -69% on first month! Unlock 10x more remote jobs</a>
    </div>
    <article>
      <h1>Staff Backend Engineer</h1>
      <p>Keep our checkout pipeline fast during Black Friday traffic spikes and seasonal peaks.</p>
      <p>Perks include competitive salary and employee discounts on partner products.</p>
    </article>
  </main></body></html>`;

  const result = readListingHtml(html, "Staff Backend Engineer");
  expect(result.detailHeading).toBe(true);
  expect(result.text).toContain("Staff Backend Engineer");
  expect(result.text).toContain("Black Friday traffic spikes");
  expect(result.text).toContain("employee discounts on partner products");
  expect(result.text).not.toContain("BLACK FRIDAY -69%");
  expect(result.text).not.toContain("Accelerator Pro");
});

test("preserves hasInteractiveContent on iframe-backed job boards while omitting iframe fallback text", () => {
  const html = `<!doctype html><html><body><main>
    <p>Explore our open engineering roles below.</p>
    <iframe src="https://boards.greenhouse.io/embed/job_board?for=northwind">
      Your browser does not support embedded frames.
    </iframe>
  </main></body></html>`;

  const result = readListingHtml(html, "");
  expect(result.hasInteractiveContent).toBe(true);
  expect(result.text).toContain("Explore our open engineering roles below.");
  expect(result.text).not.toContain("does not support embedded frames");
});

test("preserves custom elements like svg-icon and hiring or apply blocks while stripping inline SVG and cookie consent chrome", () => {
  const html = `<!doctype html><html><head>
    <title>Staff Backend Engineer | Northwind</title>
    <meta property="og:site_name" content="Northwind Careers">
  </head><body>
    <div id="onetrust-consent-sdk" class="cookie-consent-modal">
      <p>We use cookies and telemetry trackers.</p><button>Accept All</button>
    </div>
    <div hidden><p>Hidden modal fallback text</p></div>
    <div style="display:none"><p>Display none telemetry payload</p></div>
    <main><article>
      <h1>Staff Backend Engineer</h1>
      <svg-icon name="globe"></svg-icon>
      <p>EU residency and C1 English are required for this role.</p>
      <svg viewBox="0 0 24 24"><title>icon-badge-verified</title><path d="M0 0"/></svg>
      <p>Design distributed TypeScript and PostgreSQL services across Europe.</p>
      <div class="privacy-notice"><p>Applicants must reside in Germany or Austria for tax compliance.</p></div>
      <div class="share-buttons"><a href="/apply/staff-backend">Apply Now</a></div>
    </article></main>
  </body></html>`;

  const listing = readListingHtml(html, "Staff Backend Engineer");
  expect(listing.detailHeading).toBe(true);
  expect(listing.text).toContain("Staff Backend Engineer");
  expect(listing.text).toContain("EU residency and C1 English are required");
  expect(listing.text).toContain("distributed TypeScript and PostgreSQL");
  expect(listing.text).toContain("reside in Germany or Austria");
  expect(listing.text).toContain("Apply Now");
  expect(listing.text).not.toContain("icon-badge-verified");
  expect(listing.text).not.toContain("telemetry trackers");
  expect(listing.text).not.toContain("Hidden modal fallback");
  expect(listing.text).not.toContain("Display none telemetry");

  const pageText = readCleanPageText(html);
  expect(pageText).toContain("Page title: Staff Backend Engineer | Northwind");
  expect(pageText).toContain("Site name: Northwind Careers");
  expect(pageText).toContain("EU residency and C1 English are required");
  expect(pageText).toContain("distributed TypeScript and PostgreSQL");
  expect(pageText).toContain("reside in Germany or Austria");
  expect(pageText).toContain("Apply Now");
  expect(pageText).not.toContain("icon-badge-verified");
  expect(pageText).not.toContain("telemetry trackers");
  expect(pageText).not.toContain("Hidden modal fallback");
  expect(pageText).not.toContain("Display none telemetry");
});

test("preserves job text after self-closing <svg/>, commented <!-- <svg> -->, and inside <dialog open>", () => {
  const html = `<!doctype html><html><head><title>Principal Engineer</title></head><body><main><article>
    <h1>Principal Engineer</h1>
    <svg/>
    <p>Residency in Germany is required.</p>
    <a href="/apply/principal">Apply directly</a>
    <svg viewBox="0 0 24 24"><title>svg-title-noise</title><path d="M0 0"/></svg>
    <!-- <svg> -->
    <p>Remote within EU time zones.</p>
    </svg>
    <dialog open><p>Open job details dialog: TypeScript and Rust required.</p></dialog>
    <dialog><p>Closed modal content should stay hidden.</p></dialog>
  </article></main></body></html>`;

  const listing = readListingHtml(html, "Principal Engineer");
  expect(listing.text).toContain("Residency in Germany is required.");
  expect(listing.text).toContain("Apply directly");
  expect(listing.text).toContain("Remote within EU time zones.");
  expect(listing.text).not.toContain("svg-title-noise");

  const pageText = readCleanPageText(html);
  expect(pageText).toContain("Page title: Principal Engineer");
  expect(pageText).toContain("Residency in Germany is required.");
  expect(pageText).toContain("Apply directly");
  expect(pageText).toContain("Remote within EU time zones.");
  expect(pageText).toContain(
    "Open job details dialog: TypeScript and Rust required.",
  );
  expect(pageText).not.toContain("Closed modal content should stay hidden.");
  expect(pageText).not.toContain("svg-title-noise");
});

test("readInventoryHtml excludes non-contiguous jump-to-last-page pagination links and prefers sequential next", () => {
  const numberedWithTrailingGap = `<!doctype html><html><body><main>
    <article class="job"><a href="/jobs/1">Backend Engineer</a><p>Acme</p><time datetime="2026-12-07T09:00:00Z">1d</time></article>
    <nav aria-label="Pagination">
      <a href="/jobs?page=1">1</a>
      <a href="/jobs?page=2">2</a>
      <a href="/jobs?page=3">3</a>
      <span>...</span>
      <a href="/jobs?page=201">201</a>
      <a href="/jobs?page=202">202</a>
    </nav>
  </main></body></html>`;
  const parsedGap = readInventoryHtml(
    numberedWithTrailingGap,
    "https://board.example.test/jobs",
    { id: "s", label: "Board" },
  );
  expect(parsedGap.next).toEqual([
    "https://board.example.test/jobs?page=1",
    "https://board.example.test/jobs?page=2",
    "https://board.example.test/jobs?page=3",
  ]);
  expect(parsedGap.next).not.toContain(
    "https://board.example.test/jobs?page=201",
  );
  expect(parsedGap.next).not.toContain(
    "https://board.example.test/jobs?page=202",
  );

  const withExplicitNext = `<!doctype html><html><body><main>
    <article class="job"><a href="/jobs/1">Backend Engineer</a><p>Acme</p></article>
    <nav aria-label="Pagination">
      <a href="/jobs?page=2" rel="next">Next</a>
      <a href="/jobs?page=2">2</a>
      <a href="/jobs?page=3">3</a>
      <a href="/jobs?page=202">202</a>
    </nav>
  </main></body></html>`;
  const parsedExplicit = readInventoryHtml(
    withExplicitNext,
    "https://board.example.test/jobs",
    { id: "s", label: "Board" },
  );
  expect(parsedExplicit.next).toEqual([
    "https://board.example.test/jobs?page=2",
  ]);
});

test("publication markup keeps its authored age and ignores modification and expiry dates", () => {
  const observedAt = "2026-12-12T08:00:00.000Z";
  const cards = readInventoryHtml(
    `<main>
      <article class="job"><p class="company">Example</p><h2><a href="/jobs/1">API Engineer</a></h2>
        <time datetime="2026-12-09">Office open day</time>
        <time itemprop="dateModified" datetime="2026-12-10">Updated</time>
        <time itemprop="validThrough" datetime="2026-12-30">Deadline</time>
        <time itemprop="datePosted">Posted One Month Ago</time>
      </article>
      <article class="job"><p class="company">Example</p><h2><a href="/jobs/2">Product Engineer</a></h2>
        <time itemprop="datePosted" datetime="2026-12-11">Yesterday</time>
      </article></main>`,
    "https://board.example.test/jobs",
    { id: "s", label: "Board" },
    Date.parse(observedAt),
  ).cards;
  expect(cards[0]?.postedAt).toBeUndefined();
  expect(cards).toMatchObject([
    { postedAtText: "Posted One Month Ago", postedAtObservedAt: observedAt },
    {
      postedAt: "2026-12-11T00:00:00.000Z",
      postedAtText: "Yesterday",
      postedAtObservedAt: observedAt,
    },
  ]);
});

test("readInventoryHtml parses relative BEM date classes, JSON-LD datePosted, and directoryEntries/cardDirectories", () => {
  const html = `<!doctype html><html><head>
    <script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Staff Platform Engineer",
      url: "https://board.example.test/jobs/ld-1",
      hiringOrganization: { name: "Northwind" },
      datePosted: "2026-12-06",
      jobLocationType: "TELECOMMUTE",
    })}</script>
  </head><body><main>
    <section class="jobs">
      <h2>Programming</h2>
      <ul>
        <li class="feature"><a href="/jobs/eng-1"><h2>Full-Stack Engineer</h2><span class="listing-card__date">4d</span><span class="region">Anywhere in the World</span></a></li>
      </ul>
      <a href="/categories/remote-programming-jobs">View all 120 Programming jobs</a>
    </section>
    <section class="jobs">
      <h2>Customer Support</h2>
      <ul>
        <li class="feature"><a href="/jobs/sup-1"><h2>Support Specialist</h2><span class="listing-card__date">29d</span><span class="region">USA Only</span></a></li>
      </ul>
      <a href="/categories/remote-customer-support-jobs">View all 80 Support jobs</a>
    </section>
  </main></body></html>`;

  const parsed = readInventoryHtml(
    html,
    "https://board.example.test/remote-jobs",
    {
      id: "s",
      label: "Board",
    },
  );
  const eng = parsed.cards.find((c) => c.url.endsWith("/jobs/eng-1"));
  const sup = parsed.cards.find((c) => c.url.endsWith("/jobs/sup-1"));
  const ld = parsed.cards.find((c) => c.url.endsWith("/jobs/ld-1"));
  expect(eng?.postedAt).toBeUndefined();
  expect(sup?.postedAt).toBeUndefined();
  expect(eng?.postedAtText).toBe("4d");
  expect(sup?.postedAtText).toBe("29d");
  expect(eng?.postedAtObservedAt).toEqual(expect.any(String));
  expect(ld?.postedAt).toBe("2026-12-06T00:00:00.000Z");
  expect(parsed.directoryEntries).toEqual([
    {
      url: "https://board.example.test/categories/remote-programming-jobs",
      label: "View all 120 Programming jobs",
    },
    {
      url: "https://board.example.test/categories/remote-customer-support-jobs",
      label: "View all 80 Support jobs",
    },
  ]);
  expect(
    parsed.cardDirectories.get("https://board.example.test/jobs/eng-1"),
  ).toEqual(["https://board.example.test/categories/remote-programming-jobs"]);
  expect(
    parsed.cardDirectories.get("https://board.example.test/jobs/sup-1"),
  ).toEqual([
    "https://board.example.test/categories/remote-customer-support-jobs",
  ]);
});

test("readInventoryHtml gives explicit current page precedence, ignores self-link Next, preserves JSON-LD datePosted over generic dates, and keeps standalone duplicate cards unowned", () => {
  const paginationHtml = `<!doctype html><html><body><main>
    <article class="job"><p class="company">Acme</p><h2><a href="/jobs/1">Backend Engineer</a></h2><p>Remote</p></article>
    <nav aria-label="Pagination">
      <a href="/jobs?page=1" rel="next">Next</a>
      <a href="/jobs?page=1" aria-current="page">1</a>
      <a href="/jobs?page=2">2</a>
      <span>...</span>
      <a href="/jobs?page=97">97</a>
      <a href="/jobs?page=99">99</a>
    </nav>
  </main></body></html>`;
  const parsedNav = readInventoryHtml(
    paginationHtml,
    "https://board.example.test/jobs?page=1",
    { id: "s", label: "Board" },
  );
  expect(parsedNav.next).toEqual(["https://board.example.test/jobs?page=2"]);

  const dateAndStandaloneHtml = `<!doctype html><html><head>
    <script type="application/ld+json">${JSON.stringify([
      {
        "@type": "JobPosting",
        title: "Fresh LD Engineer",
        url: "https://board.example.test/jobs/fresh-ld",
        hiringOrganization: { name: "Northwind" },
        datePosted: "2026-12-07",
      },
      {
        "@type": "JobPosting",
        title: "Undated HTML Engineer",
        url: "https://board.example.test/jobs/undated-html",
        hiringOrganization: { name: "Northwind" },
        datePosted: "2026-12-06",
      },
    ])}</script>
  </head><body><main>
    <article class="job">
      <p class="company">Northwind</p>
      <h2><a href="/jobs/fresh-ld">Fresh LD Engineer</a></h2>
      <p>Remote</p>
      <span class="contract-start-date">2024-01-01</span>
    </article>
    <article class="job">
      <p class="company">Northwind</p>
      <h2><a href="/jobs/undated-html">Undated HTML Engineer</a></h2>
      <p>Remote</p>
    </article>
    <section class="jobs">
      <article class="job"><p class="company">Acme</p><h2><a href="/jobs/shared">Platform Engineer</a></h2><p>Remote</p></article>
      <a href="/categories/sales">View all Sales jobs</a>
    </section>
    <article class="job"><p class="company">Acme</p><h2><a href="/jobs/shared">Platform Engineer</a></h2><p>Remote</p></article>
  </main></body></html>`;
  const parsedCards = readInventoryHtml(
    dateAndStandaloneHtml,
    "https://board.example.test/jobs",
    { id: "s", label: "Board" },
  );
  expect(
    parsedCards.cards.find((c) => c.url.endsWith("/jobs/fresh-ld"))?.postedAt,
  ).toBe("2026-12-07T00:00:00.000Z");
  expect(
    parsedCards.cards.find((c) => c.url.endsWith("/jobs/undated-html"))
      ?.postedAt,
  ).toBe("2026-12-06T00:00:00.000Z");
  expect(
    parsedCards.cardDirectories.has("https://board.example.test/jobs/shared"),
  ).toBe(false);
});

test("a headingless article with a full-card link, title, employer and category keeps one posting", () => {
  const inventory = readInventoryHtml(
    `<article><a href="/companies/acme/jobs/cloud"><span>View job</span></a>
      <a href="/companies/acme/jobs/cloud">Platform Engineer</a>
      <a href="/companies/acme">Acme</a><a href="/jobs/cloud">Cloud</a>
      <span>Berlin · €80k</span><time datetime="2026-12-10">6 days ago</time></article>`,
    url,
    source,
  );
  expect(inventory.cards).toHaveLength(1);
  expect(inventory.cards[0]).toMatchObject({
    url: "https://board.example.test/companies/acme/jobs/cloud",
    title: "Platform Engineer",
    postedAtText: "6 days ago",
  });
  expect(inventory.cards[0]?.text).toContain("Berlin · €80k");
});

test("multiple distinct posting pairs do not turn a directory into one headingless job", () => {
  const inventory = readInventoryHtml(
    `<article><time>Today</time>
    <a href="/jobs/remote-a">View job</a><a href="/jobs/remote-a">Platform Engineer</a>
    <a href="/jobs/remote-b">View job</a><a href="/jobs/remote-b">Systems Engineer</a>
    </article>`,
    url,
    source,
  );
  expect(inventory.cards).toEqual([]);
});

test("single-pass tree indexing preserves nested directory sections and large card inventories", () => {
  const cards = Array.from(
    { length: 40 },
    (_, index) => `
      <li class="job-row">
        <p class="company">Employer ${index}</p>
        <h3><a href="/jobs/platform-engineer-${1000 + index}">Platform Engineer ${index}</a></h3>
        <span class="job-location">Remote</span>
        <time datetime="2026-12-10">2 days ago</time>
      </li>`,
  ).join("");
  const html = `<!doctype html><html><body><main>
    <article class="all-openings">
      <h2><a href="/jobs/all-openings">All Openings</a></h2>
      <section class="category-group">
        <a href="/jobs/engineering">View all engineering jobs</a>
        <ul>${cards}</ul>
      </section>
    </article>
  </main></body></html>`;
  const inventory = readInventoryHtml(
    html,
    "https://board.example.test/jobs",
    source,
    Date.parse("2026-12-12T12:00:00.000Z"),
  );
  expect(inventory.cards).toHaveLength(40);
  expect(inventory.cards[0]).toMatchObject({
    url: "https://board.example.test/jobs/platform-engineer-1000",
    title: "Platform Engineer 0",
    companyHint: "Employer 0",
    locationHint: "Remote",
  });
  expect(inventory.directories).toEqual([
    "https://board.example.test/jobs/all-openings",
    "https://board.example.test/jobs/engineering",
  ]);
  expect(
    inventory.cardDirectories.get(
      "https://board.example.test/jobs/platform-engineer-1000",
    ),
  ).toEqual([
    "https://board.example.test/jobs/all-openings",
    "https://board.example.test/jobs/engineering",
  ]);
});
