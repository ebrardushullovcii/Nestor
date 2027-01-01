# ADR 0037: One assistant in a side chat

Status: accepted (2026-09-27).

Replaces the Profile Copilot rail and the Resume studio's own assistant panel.

## Context

Job Finder had two chats: one beside the profile and one inside the Resume studio. Each knew only its own screen, proposed changes the person had to accept one by one, and could not act anywhere else. People asked either chat for things the other one owned, or for work on other screens, and got nothing useful.

## Decision

- **One conversation, app-wide.** A right-hand sidebar in Job Finder holds one assistant. It opens only from the Assistant button, ⌘I or an "Ask the assistant" entry point, never by itself. Moving between screens keeps the same conversation, the running work and the page's own state. Below 520 px of remaining page width the sidebar switches between the page and the chat instead of squeezing both.
- **The main process owns the conversation.** The session host (`packages/job-finder/src/assistant/session-host.ts`) keeps conversations, messages, turns, events, operations, change receipts, grants, plans, result sets and compaction checkpoints in its own store (`assistant.sqlite`, `packages/db` `createAssistantRepository`). The renderer reads through the typed preload bridge and follows an event stream from a sequence cursor, so a reload or restart replays instead of losing messages.
- **Context references, not screenshots.** Each sent message carries what the screen means by "this": the route, the focused record, the list's selected, displayed and filtered ids (frozen into result sets at send time so "these" and "the second one" keep their meaning), editor snapshots with unsaved fields and the saved revision, the visible browser tab, selected text, @ mentions and attached files.
- **Asked-for edits apply at once, with Undo.** A clear request edits the real record and adds a change card with a per-change Undo that reverts only that change, and only while the record still holds what the assistant wrote. Suggestions the person did not ask for stay proposals with Apply and Dismiss. An edit never overwrites a field the person has typed into and not saved.
- **Picks respect the person's choices.** Job lists the assistant reads leave out excluded employers, flag a posting already applied to on another site (ADR 0030), and shortlisting or applying holds those back unless the person asks for them by name. Replies report what the records say was saved, not what the model meant to save.
- **MCP calls the app's commands.** The side chat connects to an in-process MCP server. Store command schemas and descriptions come from contracts, and main registers the same runners the screens use. Groups load on demand to limit model input. Existing actions retain their grants and cancellation checks while their store replacements land. Tool inventories are coverage aids; real actions must also be checked in the built app.
- **Work continues across background runs.** A search, resume batch or application run the assistant starts is watched; when it finishes the host continues the same turn's plan without a new message. Stop fences the turn, cancels its runs and releases its browser tab.
- **Bounded context.** Old tool outputs become handles the model can reopen, and long threads compact into validated checkpoints that keep corrections, result order, pending questions, grants and outcomes.
- **No legacy chat migration.** The Job Finder rewrite starts with fresh data. The side chat does not scan or import the old Profile Copilot and Resume assistant histories.
- **AI is bundled.** The default route is `deepseek-v4.1-flash` over Chat Completions, with `muse-spark-1.3-contributor` over Responses as the alternative (`NESTOR_AI_ASSISTANT_*`). A missing or failing model reads as a temporary outage, never as a setup task. Amended 2026-11-27 (owner's decision on PR #464): when an AI account refuses calls (402 out of credit, 401 key not accepted, 403 no access to the model), the work it held up parks with its queue kept and continues by itself once a call goes through (`packages/ai-providers/src/provider-routing/ai-provider-access-state.ts`). With Nestor's bundled key this stays the outage it reads as: the app says Nestor's AI service is paused and asks nothing of the person. With the person's own key (from their settings or local environment) it is one Needs you step only they can take, with the service's own words and link. A 429, 5xx or timeout stays an ordinary retry.

## Consequences

The profile and studio screens no longer mount their own chats; they publish context and offer "Ask the assistant". The old Profile and Resume chat routes refuse new messages and proposal writes. Two-pane screens relax their column minimums while the sidebar is docked (`assistant-docked:` variant).
