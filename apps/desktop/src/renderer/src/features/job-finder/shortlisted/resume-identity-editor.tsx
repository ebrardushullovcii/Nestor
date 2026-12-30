import type { ResumeDraftIdentity } from "@nestor/contracts";
import { getResumeIdentityTargetId } from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

// Keep exactly what the person typed while they type: a trailing space is the
// separator before the next word. Fields are trimmed when they lose focus.
function normalizeNullableText(value: string): string | null {
  return value.trim().length > 0 ? value : null;
}

function trimNullableText(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

type IdentityTextField = Exclude<keyof ResumeDraftIdentity, "additionalLinks">;

function normalizeUrlKey(value: string | null | undefined): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/\/+$/u, "");
}

function dedupeAdditionalLinks(identity: ResumeDraftIdentity): string[] {
  const dedicated = new Set(
    [
      identity.portfolioUrl,
      identity.linkedinUrl,
      identity.githubUrl,
      identity.personalWebsiteUrl,
    ]
      .map(normalizeUrlKey)
      .filter(Boolean),
  );
  const seen = new Set<string>();
  return identity.additionalLinks.filter((entry) => {
    const key = normalizeUrlKey(entry);
    if (!key || dedicated.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeLinkList(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

interface ResumeIdentityEditorProps {
  disabled: boolean;
  identity: ResumeDraftIdentity | null;
  onChange: (identity: ResumeDraftIdentity) => void;
  selectedTargetId: string | null;
  /** New for every request to open a field, so the same one opens again. */
  selectionKey?: number;
}

export function ResumeIdentityEditor(props: ResumeIdentityEditorProps) {
  const containerRef = useRef<HTMLDetailsElement | null>(null);
  // Entered from a click on the page's header: mount already open, so the
  // clicked field exists to take focus.
  const [isOpen, setIsOpen] = useState(() =>
    Boolean(props.selectedTargetId?.startsWith("identity:")),
  );
  const identity = props.identity ?? {
    fullName: null,
    headline: null,
    location: null,
    email: null,
    phone: null,
    portfolioUrl: null,
    linkedinUrl: null,
    githubUrl: null,
    personalWebsiteUrl: null,
    additionalLinks: [],
  };

  const updateIdentity = (patch: Partial<ResumeDraftIdentity>) => {
    props.onChange({
      ...identity,
      ...patch,
    });
  };

  const targetProps = (targetId: string) => ({
    "data-resume-editor-target": targetId,
  });

  const trimOnBlur = (field: IdentityTextField) => () => {
    const value = identity[field];
    const trimmed = trimNullableText(value);
    if (trimmed !== value) {
      updateIdentity({ [field]: trimmed });
    }
  };

  // The links box keeps its own text so Enter can start a new line before the
  // next link is typed; the saved list drops blank lines. Exclude URLs already
  // shown in dedicated Portfolio/LinkedIn/GitHub/Website fields so the editor
  // never shows duplicate copies of the same link.
  const uniqueAdditionalLinks = dedupeAdditionalLinks(identity);
  const savedLinksKey = uniqueAdditionalLinks.join("\n");
  const [linksText, setLinksText] = useState(() => savedLinksKey);
  useEffect(() => {
    setLinksText((current) =>
      normalizeLinkList(current).join("\n") === savedLinksKey
        ? current
        : savedLinksKey,
    );
  }, [savedLinksKey]);

  // Click-to-edit: open the part and focus the clicked field. A preview
  // click arrives from the frame's own document, so React commits its update
  // at default priority; a focus queued for the next frame could run before
  // `open` was committed, and Chromium ignores focus() inside a closed
  // <details>, leaving focus on the body. Open the element itself first, then
  // focus in the same commit, and check again on the next frame in case the
  // pane that held focus was hidden after it.
  useLayoutEffect(() => {
    const targetId = props.selectedTargetId;
    if (!targetId?.startsWith("identity:")) {
      return;
    }

    setIsOpen(true);

    const focusTarget = () => {
      const container = containerRef.current;
      if (!container) {
        return null;
      }
      if (!container.open) {
        container.open = true;
      }
      const target = container.querySelector<HTMLElement>(
        `[data-resume-editor-target="${targetId}"]`,
      );
      if (target && document.activeElement !== target) {
        target.focus({ preventScroll: true });
      }
      return target;
    };

    focusTarget();

    const alignScroll = (target: HTMLElement, container: HTMLElement) => {
      const scrollRegion =
        container.closest<HTMLElement>(
          "[data-resume-workspace-scroll-region]",
        ) ??
        container.closest<HTMLElement>("[data-resume-editor-scroll-region]") ??
        container.closest<HTMLElement>("[data-resume-preview-scroll-region]");
      if (!scrollRegion) {
        return;
      }

      const regionTop = scrollRegion.scrollTop;
      const regionBottom = regionTop + scrollRegion.clientHeight;
      const regionRect = scrollRegion.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const targetTop =
        scrollRegion.scrollTop + targetRect.top - regionRect.top;
      const targetBottom = targetTop + targetRect.height;

      if (targetTop < regionTop) {
        scrollRegion.scrollTop = Math.max(0, targetTop - 24);
        return;
      }

      if (targetBottom > regionBottom) {
        scrollRegion.scrollTop = targetBottom - scrollRegion.clientHeight + 24;
      }
    };

    // Chromium 131+ implements closed <details> via `content-visibility: hidden`
    // on `::details-content`, which does not unlock focusability until after a
    // full frame commit when transitioning from closed -> open (especially when
    // the parent editor pane simultaneously switches from display:none -> flex).
    // Focus immediately, then re-verify across the next two animation frames.
    let frame2 = 0;
    const frame1 = window.requestAnimationFrame(() => {
      const target = focusTarget();
      const container = containerRef.current;
      if (target && container) {
        alignScroll(target, container);
      }
      if (!target || document.activeElement !== target) {
        frame2 = window.requestAnimationFrame(() => {
          const retryTarget = focusTarget();
          const retryContainer = containerRef.current;
          if (retryTarget && retryContainer) {
            alignScroll(retryTarget, retryContainer);
          }
        });
      }
    });

    const settleTimer = window.setTimeout(() => {
      const active = document.activeElement;
      if (!active || active === document.body) {
        focusTarget();
      }
    }, 60);

    return () => {
      window.cancelAnimationFrame(frame1);
      if (frame2) window.cancelAnimationFrame(frame2);
      window.clearTimeout(settleTimer);
    };
  }, [props.selectedTargetId, props.selectionKey]);

  return (
    <Disclosure
      className="min-w-0 px-1 py-3"
      contentClassName="pt-0"
      data-resume-identity-details
      onOpenChange={setIsOpen}
      open={isOpen}
      ref={containerRef}
      size="block"
      summary={
        // One disclosure style across the editor: the title is the
        // control, led by the shared chevron.
        <span className="flex min-w-0 items-center gap-1.5">
          <h3 className="font-display text-(length:--text-item) font-semibold text-(--text-headline)">
            Name and contact
          </h3>
          <span className="min-w-0 truncate text-(length:--text-small) font-normal text-foreground-soft">
            · The header at the top of the page
          </span>
        </span>
      }
      tabIndex={-1}
    >
      <div className="grid min-w-0 gap-3 pt-3">
        <Field>
          <FieldLabel htmlFor="resume_identity_full_name">Full name</FieldLabel>
          <Input
            id="resume_identity_full_name"
            {...targetProps(getResumeIdentityTargetId("fullName"))}
            disabled={props.disabled}
            value={identity.fullName ?? ""}
            onBlur={trimOnBlur("fullName")}
            onChange={(event) =>
              updateIdentity({
                fullName: normalizeNullableText(event.currentTarget.value),
              })
            }
          />
        </Field>

        {/* A headline is a sentence and a location a few words: the
            headline takes two thirds, so it reads whole at 1280×720. */}
        <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <Field>
            <FieldLabel htmlFor="resume_identity_headline">Headline</FieldLabel>
            <Input
              id="resume_identity_headline"
              {...targetProps(getResumeIdentityTargetId("headline"))}
              disabled={props.disabled}
              value={identity.headline ?? ""}
              onBlur={trimOnBlur("headline")}
              onChange={(event) =>
                updateIdentity({
                  headline: normalizeNullableText(event.currentTarget.value),
                })
              }
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="resume_identity_location">Location</FieldLabel>
            <Input
              id="resume_identity_location"
              {...targetProps(getResumeIdentityTargetId("location"))}
              disabled={props.disabled}
              value={identity.location ?? ""}
              onBlur={trimOnBlur("location")}
              onChange={(event) =>
                updateIdentity({
                  location: normalizeNullableText(event.currentTarget.value),
                })
              }
            />
          </Field>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="resume_identity_email">Email</FieldLabel>
            <Input
              id="resume_identity_email"
              {...targetProps(getResumeIdentityTargetId("email"))}
              disabled={props.disabled}
              value={identity.email ?? ""}
              onBlur={trimOnBlur("email")}
              onChange={(event) =>
                updateIdentity({
                  email: normalizeNullableText(event.currentTarget.value),
                })
              }
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="resume_identity_phone">Phone</FieldLabel>
            <Input
              id="resume_identity_phone"
              {...targetProps(getResumeIdentityTargetId("phone"))}
              disabled={props.disabled}
              value={identity.phone ?? ""}
              onBlur={trimOnBlur("phone")}
              onChange={(event) =>
                updateIdentity({
                  phone: normalizeNullableText(event.currentTarget.value),
                })
              }
            />
          </Field>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="resume_identity_portfolio">
              Portfolio URL
            </FieldLabel>
            <Input
              id="resume_identity_portfolio"
              {...targetProps(getResumeIdentityTargetId("portfolioUrl"))}
              disabled={props.disabled}
              value={identity.portfolioUrl ?? ""}
              onBlur={trimOnBlur("portfolioUrl")}
              onChange={(event) =>
                updateIdentity({
                  portfolioUrl: normalizeNullableText(
                    event.currentTarget.value,
                  ),
                })
              }
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="resume_identity_linkedin">
              LinkedIn URL
            </FieldLabel>
            <Input
              id="resume_identity_linkedin"
              {...targetProps(getResumeIdentityTargetId("linkedinUrl"))}
              disabled={props.disabled}
              value={identity.linkedinUrl ?? ""}
              onBlur={trimOnBlur("linkedinUrl")}
              onChange={(event) =>
                updateIdentity({
                  linkedinUrl: normalizeNullableText(event.currentTarget.value),
                })
              }
            />
          </Field>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="resume_identity_github">GitHub URL</FieldLabel>
            <Input
              id="resume_identity_github"
              {...targetProps(getResumeIdentityTargetId("githubUrl"))}
              disabled={props.disabled}
              value={identity.githubUrl ?? ""}
              onBlur={trimOnBlur("githubUrl")}
              onChange={(event) =>
                updateIdentity({
                  githubUrl: normalizeNullableText(event.currentTarget.value),
                })
              }
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="resume_identity_website">
              Personal website URL
            </FieldLabel>
            <Input
              id="resume_identity_website"
              {...targetProps(getResumeIdentityTargetId("personalWebsiteUrl"))}
              disabled={props.disabled}
              value={identity.personalWebsiteUrl ?? ""}
              onBlur={trimOnBlur("personalWebsiteUrl")}
              onChange={(event) =>
                updateIdentity({
                  personalWebsiteUrl: normalizeNullableText(
                    event.currentTarget.value,
                  ),
                })
              }
            />
          </Field>
        </div>

        <Field>
          <FieldLabel htmlFor="resume_identity_additional_links">
            Additional links
          </FieldLabel>
          <Textarea
            className="min-h-28"
            id="resume_identity_additional_links"
            {...targetProps(getResumeIdentityTargetId("additionalLinks"))}
            disabled={props.disabled}
            rows={4}
            value={linksText}
            onChange={(event) => {
              const text = event.currentTarget.value;
              setLinksText(text);
              updateIdentity({ additionalLinks: normalizeLinkList(text) });
            }}
          />
        </Field>
      </div>
    </Disclosure>
  );
}
