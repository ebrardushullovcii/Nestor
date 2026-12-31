# UI Design Rules

Canonical design-system and layout contract for the Nestor desktop renderer (`Paper and pine`). Read this before editing renderer UI. All rules below are external build/QA gates and never product-side vetoes around the in-app model (ADR 0079).

## T1–T4 Typography

| ID | Rule |
| --- | --- |
| **T1** | **7-step scale only** (`globals.css`): `12/16`, `13/20`, `14/20`, `16/24`, `19/26`, `24/32`, `30/36` px (`0.75 / 0.8125 / 0.875 / 1 / 1.1875 / 1.5 / 1.875 rem`). Prose line-height `>= 1.4×`; hard floor `>= 12px` everywhere; `tabular-nums` for counts, tables, and times. |
| **T2** | **Role lock:** `--text-item` (`14px`) for list row titles; `13px` (`--text-small` / `--text-description` / `--text-field-label`) for meta, field labels, and toolbar controls; `12px` (`--text-tiny` / `--text-label` / `--text-count` / `--text-eyebrow`) for badges, counts, and `xs` chips only. |
| **T3** | **Zero raw sizes:** no arbitrary `text-[N]` or `leading-[N]` in Job Finder `.tsx` outside `components/ui/`, and no off-scale CSS `font-size: 1–11px` or `15px` in Job Finder `.css`. |
| **T4** | **Never shrink fonts per item** to avoid wrapping. `FitText` selects shorter copy candidates only for secondary status/meta lines — never job titles or company names. |

## K1–K4 Controls

Four named height tiers only: **`xs`** (`24px` / `12px`), **`toolbar` / `sm` / `compact`** (`32px` / `13px`), **`default`** (`36px` / `14px`, standalone only — **never** beside a form field), and **`field` / `lg`** (`40px` / `14px`, matching form inputs & selects).

| ID | Rule |
| --- | --- |
| **K1** | **Named sizes only:** never override `h-*`/`min-h-*` on `Button`, `Input`, `SelectTrigger`, or `SegmentedControl` to off-tier heights (`20px`/`28px`/`44px` via `h-5`/`h-7`/`h-11` or `[&_[data-slot=...].h-8]:h-7`). |
| **K2** | **Rowmate parity:** horizontal rowmates match height and center-Y within `<= 2px` across every interactive pair (`button`, `input`, `select`, Radix `combobox`, `SegmentedControl`). |
| **K3** | **Clickable target floor:** interactive controls stay `>= 24×24px` (`>= 23px` subpixel tolerance). |
| **K4** | **ChoiceCard symmetry:** side-by-side `ChoiceCards` stretch to equal height and aligned bottom edges (`<= 2px` spread) in each grid row. |

## S1–S6 Spacing & Dividers

| ID | Rule |
| --- | --- |
| **S1** | **4px grid** (`4 / 8 / 12 / 16 / 20 / 24 px`; tokens `--gap-field`, `--gap-content`, `--gap-card`, `--gap-section`). Half-steps (`2px`/`6px`) only inside controls, badges, or status dots. |
| **S2** | **No pixel dot nudges:** never use arbitrary `[Npx]` vertical nudges to align indicators; use `items-baseline` or `h-lh`. |
| **S3** | **Divider clearance:** keep `>= 8px` target (`>= 4px` hard floor) on **both** sides of every divider/hairline separating bordered controls. |
| **S4** | **Popover margins:** popovers and menus keep `>= 4px` offset from their trigger and `>= 8px` margin from viewport edges. |
| **S5** | **Sticky-header clearance:** sticky scroll targets clear measured sticky header height + `>= 8px` so headings and first controls are never sliced. |
| **S6** | **Card bottom breathing room:** card bottom padding `>= 12px` so trailing actions never crowd or clip at card edges. |

## D1–D4 Dynamic Text & Anti-Truncation

| ID | Rule |
| --- | --- |
| **D1** | **Zero double-truncation:** when a list row truncates a title or company, the selected detail header shows the full title (`<= 110–140` chars: 2 lines on `Shortlisted`, a 3rd only when a wider system font such as Segoe UI needs it, to protect `>= 55%` paper height; unbounded wrap on scrolling panes) and full company name — never `truncate` on detail `<h2>` or company. |
| **D2** | **List row readability:** row titles use `14px` `--text-item`, `line-clamp-2`, priority width (`>= 200px` / `>= 60%`), measured `variableRowHeight` (`0px` overlap, `>= 48px` row height, `<= 2px` windowed gap); company never clips before location. |
| **D3** | **Truncated copy tooltips:** provide hover `title` or tooltip on any intentionally truncated label. |
| **D4** | **Non-displacing notices:** inline notices expand in an anchored overlay without displacing primary content (`Shortlisted` resume paper keeps `>= 55%` viewport height at `1280×720+`). |

## C1–C7 Visual Calm & Density

| ID | Rule |
| --- | --- |
| **C1** | **No yellow-on-yellow banners:** never pair `bg-(--warning-surface)` with `text-(--warning-text)` on full-width banners or callout boxes. |
| **C2** | **Neutral warning surfaces:** render inline notices on neutral `--surface-panel` / `--surface-well` with a `6px` `--warning-text` dot or `2px` left accent bar + `text-foreground`. Reserve `--warning-surface` strictly for compact badges and count pills. |
| **C3** | **Status bar budget:** max 1 calm status bar per region (fold additional notices into `+N more`); never stack or nest warning fills. |
| **C4** | **CTA & toolbar budget:** max 1 visible filled `variant="primary"` CTA per visible main/detail pane region; max 2 toolbar rows at `1280×720` (`[data-resume-toolbar-row="actions"]` stays single-row and never wraps). |
| **C5** | **Quiet buttons:** a secondary button is `variant="soft"` (a grey wash, no line around it) in both modules; `ghost` for tools inside a toolbar or row. Lines are for what you type or choose in (inputs, selects) and for cards. |
| **C6** | **Few things at once:** what a person needs on every job stays in view; rare actions go in the row's or toolbar's `⋯` menu (`shared/action-menu.tsx`). Moving one there never removes it, its name or its shortcut. |
| **C7** | **One card, one day name:** content cards use the panel surface (`surface-panel-shell` or `bg-card`), never the page's own grey; days read "Today", "Tomorrow", "Yesterday" or the date (`lib/day-names.ts`), the same in both modules. |

## X1–X2 Cross-Module Ownership

| ID | Rule |
| --- | --- |
| **X1** | **Job Finder & shared shell:** strictly obey `Paper and pine` tokens (`globals.css` 7-step type scale, 4-step radius scale, WCAG contrast floors `>= 7:1` body, `>= 4.5:1` secondary, `>= 3:1` borders/controls; no raw hex/rgb or raw Tailwind palette colors in `.tsx`). |
| **X2** | **Live Assistant (`features/live-assistant/`):** owned by Vigan. It uses the shared `Paper and pine` tokens in both themes, with no palette of its own. Automated checks exclude it from failing CI and log token drift as a non-blocking warning only; coordinate with Vigan before editing Live Assistant source files. |

## Enforcement & Opposing Guards

| Rule family | Static (`pnpm structure:check`) | Runtime (`pnpm dogfood`) | Blind Council rubric | Opposing guard |
| --- | --- | --- | --- | --- |
| **T1–T4, X1–X2** | `checkUiDesignRules` (`globals.css` 7-step scale, 4-step radii, light/dark WCAG contrast floors, raw `text-[N]`/`leading-[N]` & CSS `font-size` lint, Live Assistant warn-only) | `gate_c_primary_title_truncation` (`>= 11.9px` text floor), `gate_c_text_contrast` (light & dark WCAG AA) | #1 Color restraint, #4 Copy honesty, #5 Dark-mode parity | Larger text must not cause horizontal overflow (`gate_c_overflow_and_wheel_scroll`) or row collapse (`gate_c_list_paint_and_packing`). |
| **K1–K4, S1–S6** | `checkUiDesignRules` (banned `h-5`/`h-7`/`h-11` overrides & `[&_[data-slot=...].h-8]:h-7` hacks) | `gate_c_control_geometry_and_dividers` (all screens + `Save view`), `gate_c_control_occlusion` (sticky/edge clip), `gate_c_scroll_void` | #2 Toolbar hierarchy & control parity, #3 Density & whitespace | Uniform control heights must not wrap toolbars past 2 rows (`C4`) or clip buttons at card edges (`S6`). |
| **D1–D4** | `checkDogfoodInvariants` (pins all 37 invariants with zero area orphans) | `gate_c_primary_title_truncation`, `gate_c_10_shortlisted_paper_height`, `gate_c_list_paint_and_packing`, `gate_b_transition_stability` | #2 Toolbar hierarchy, #3 Density & whitespace, #6 Motion continuity | Full detail titles on `Shortlisted` must keep resume paper `>= 55%` vh (`gate_c_10_shortlisted_paper_height`) and 0 remount flashes. |
| **C1–C7** | `checkUiDesignRules` (yellow-on-yellow block banner lint) | `gate_c_surface_calm_and_toolbar_budget`, `gate_c_count_agreement_and_banners`, `gate_c_text_contrast` | #1 Color restraint & semantic calm, #2 Toolbar hierarchy | Calming notices must preserve visible warning text (no deleting notices to pass) and keep contrast `>= 4.5:1`. |
