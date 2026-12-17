# Product

Nestor is one local-first desktop app. Job Finder is the product. Live Assistant is parked until the owner approves Job Finder.

This is the owner's scope, in their terms (2026-10-25). Where an older doc or ADR disagrees, this file wins — except [ADR 0079](adr/0079-job-finder-is-a-harness.md), which governs Job Finder's harness mechanics, permissions, and Needs you rules wherever older prose disagrees.

## The rule

Someone imports a resume, finds lots of relevant jobs, gets a good resume for each and applies — faster and easier than doing the whole hunt themselves, finding included. Otherwise there's no point. Dead simple: no PhD and flight license needed. It is a paid product, so it also works for someone who wants a few very relevant jobs or light resume changes, not just high volume.

## AI and automation

- The goal is that the app does the job well for the person: anything we put in the model's way must protect safety, privacy or the person's own settings; when results look wrong or worse than expected, find the cause and fix the same pattern everywhere.
- AI access is included in the product. People do not enter API keys, configure providers or choose models. Provider configuration is for development and operations; unavailable AI is a service outage, not a setup task for the person.
- The AI should do the work through capable tools within the person's saved permissions. Use its judgment where rigid rules fail, avoid asking for facts already known, and ask for help only when the person really needs to act.
- Development checks use isolated instances, synthetic data and local replica sites for application submissions. The detailed rules belong in [Testing](TESTING.md#safety-rules).

## Job Finder screens

- **Home:** a real dashboard with charts that make sense.
- **Profile:** import once, the AI builds it, the person fixes what's wrong and adds their own job sites (about 900).
- **Find jobs:** a few simple choices before each search — which sites, how to search, what to keep — replace the Search plans screen; how picky is the list's fit floor, which the next search records. Searches run in the background, the app stays usable, jobs show up as they're found with fit scores and duplicates merged, and a repeat search adds only new ones. Triage is fast: list and detail, keys or clicks, select some or all, shortlist, hide, Undo, and easy ways to move things back.
- **Shortlisted:** the resume starts writing the moment a job is shortlisted, at the default level from Settings, many at once. The AI fixes its own flagged problems, with no chores for the person. Apply works as soon as a resume is written, approved or not; approving it is the person's own marker.
- **Resume editor:** editing, preview, PDF/export and approval.
- **Apply:** one setting — either fill everything and leave it for the person's click, or send it for them. Apply one, the selected ones, the page or all, in background tabs, several at once but never unlimited. Needs you receives only what the person alone has: a missing fact not in their profile, resume, or saved answers (asked once and remembered); a secret the vault lacks (such as non-email MFA); or a sign-in, CAPTCHA/anti-bot check, or submission step that still fails after a real attempt, handed off on the open page or in the person's own browser ([ADR 0079](adr/0079-job-finder-is-a-harness.md)).
- **Needs you:** the one place for what only the person can do. Form answers live only here.
- **Applications:** a real tracker, with statuses, replies and interviews, built for about 200 applications a week.
- **Settings:** shorter, with one home per setting. Resumes holds every resume choice: the default level, template, font and whether a resume is written on shortlist (owner, 2026-12-16).
- **Assistant:** the chat on the side of the app stays. Behind it goes a proper MCP for the app, so the chat can do everything the person can, navigation included, and someone could mostly run the app from the chat.

## Resume levels

Original, Light, Tailored, Aggressive, exactly as they are now. Don't reword Aggressive.

## Applying and pacing

- Send for me is the person's authorization, and the person's settings act as instructions for the in-app model ([ADR 0079](adr/0079-job-finder-is-a-harness.md)). Sign-ins, account creation, emailed verification codes, required agreements, and CAPTCHA/anti-bot checks are attempted within those permissions rather than paused up front; Needs you holds only what the person alone has (a missing fact, a secret the vault lacks, non-email MFA, creating a new Google account, or a step that still fails after a real attempt, handed off on the open page or in the person's own browser).
- Pacing is automatic without artificial step, turn, retry, or wall-clock budgets, and never slower than needed. The send guards (single send path, send ledger recording intent and outcome, no automatic replay after an uncertain send), exact receipts/lineage, and any numeric limits the person sets stay.

## Cut

Quick review, Safeguards, any default or mandatory daily limit (an optional user-set numeric daily send cap in Daily run stays per [ADR 0079](adr/0079-job-finder-is-a-harness.md), defaulting to no limit), the Search plans screen, Companies, Outcomes, the Resume approaches screen and the unused Settings section. Don't build on them or bring them back.

## Screen rules

One clear main action per screen. The same list/detail layout and selection everywhere. Every action shows what happened at once. No dead ends. No one-option dropdowns. The design language stays as it is.

Use AI judgment where rigid rules break, and spend AI only where it's needed. Sweat the small quality-of-life touches, and don't regress anything the person actually uses.

## Speed

Launch under a second. Navigation, scrolling and clicks instant, with no stutter. The work a screen does must not grow with how many jobs there are, and a screen loads only what it shows.

## Later, not now

Subscriptions and syncing across devices. Keep that path open; don't build it.

## Live Assistant (parked)

Interview help in a visible window: the person starts a session, chooses microphone, meeting audio and screenshots separately, and gets answers from a live transcript. Capture and model use stay explicit and user-started (ADR 0003, ADR 0008). See `docs/modules/LIVE_ASSISTANT.md`.
