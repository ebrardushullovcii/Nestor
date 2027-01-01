# Job Finder

## Purpose

Owns profile, resume import, discovery, source-debug, resumes, applications, and apply orchestration. The user flow is Profile -> Find jobs -> Shortlisted -> Applications; Home, Needs you and Settings support it without adding steps. Screen scope: `docs/PRODUCT.md`.

## Hard Rules

- Keep boundaries typed through `packages/contracts`.
- Do not hardcode one job board's routing, query maps, triage overrides, or recovery behavior into shared discovery (ADR 0007). Reusable provider adapters (Ashby, Workday, Lever) are fine; board-specific workflow policy is not.
- Apply takes the ready resume at the chosen level, approved or not; approval is the person's marker, never a condition (ADR 0079), and the application records which file went. Original attaches the unchanged imported file without generating a draft.
- Queued shortlist writing, manual rewrites, and on-demand Apply run live pre-writer verification before invoking `resume_writer`: stored Fit and application history are passed as facts rather than code vetoes, real closed/ineligible/wrong-role verdicts make zero `resume_writer` calls, and recoverable read failures (`unreadable`/transient) make zero `resume_writer` calls on shortlist without blocking manual user recovery or Apply's live employer-page check (ADR 0079).
- Job Finder is a harness for a capable model ([ADR 0079](../adr/0079-job-finder-is-a-harness.md)): the model gets complete facts, every tool, its action history and the person's settings as instructions, without mode-withheld tools, preflight vetoes, answer gates or step/time budgets. The send ledger writes an intent before a send click and the outcome (`confirmed`, `uncertain`, `waiting` or `failed`) after, never replaying a consumed call ID automatically; an uncertain outcome goes back to the model as a fact. Application sign-in recovery continues once the page is accessible, with Check again available in Needs you; source sign-ins use "I've signed in, check it". Settings guide CAPTCHA attempts, sign-in, account creation, required agreements and sending as instructions; Needs you holds only facts or secrets the person alone has, or a step handed off on the open page after a real attempt. Passwords are entered on the site or filled by the main-owned password manager; its save/update offers are explicit, storage is encrypted locally, and passwords, cookies, tokens and non-email MFA secrets never enter the AI or app renderer. Emailed verification codes may be read from the signed-in mailbox in a second tab for the current step and never enter saved answers, the profile or retained evidence; non-email MFA and creating a new Google account stay with the person.
- Treat browser visual evidence as schema-validated review/recovery context only.
- Never persist a paged or stale saved-job collection through a destructive replacement API; ordinary mutations use the row-local repository commit.
- Application documents fail closed on stale question/application lineage.
- Every covering surface (dialogs, menus, palettes) registers through `useJobFinderOverlayOwnership` so one Escape closes only the topmost layer. The resume preview is an inert iframe outside that registry, so keys like Ctrl+Enter stay with the screen.
- One assistant serves every Job Finder screen from the right-hand sidebar (ADR 0037). It opens only when asked. Asked-for edits apply with a per-change Undo and never overwrite unsaved typing; suggestions stay proposals. It works in the browser only in the tab lent to it (ADR 0038). New visible actions need an entry in `packages/job-finder/src/assistant/actions/action-inventory.ts` and a tool, or a stated exclusion.
- Resume rewrites stay grounded: only Aggressive may go past the saved evidence, through ADR 0018's two user-owned relaxations, which choosing Aggressive accepts (ADR 0051). The writer decides what each resume shows and settles lines it cannot back; nothing is approved, queued, or sent without the person's press or their written instruction to the assistant (ADR 0039).

## See also

- product baseline: `docs/PRODUCT.md`
- boundaries: `AGENTS.md`, `docs/ARCHITECTURE.md`
- decisions: `docs/adr/README.md`
