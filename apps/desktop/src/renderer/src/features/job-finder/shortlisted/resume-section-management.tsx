import { useId, useState, type FormEvent } from "react";
import {
  ResumeDraftSectionSchema,
  type ResumeDraft,
  type ResumeDraftSection,
  type ResumeDraftSectionKind,
} from "@nestor/contracts";
import { Plus } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Input } from "@renderer/components/ui/input";

interface ResumeSectionPreset {
  kind: Exclude<ResumeDraftSectionKind, "header">;
  label: string;
  description: string;
}

/**
 * Standard resume sections supported by `ResumeDraftSectionSchema` and rendered
 * cleanly by all templates. Custom sections reuse any non-header kind with the
 * person's chosen heading label.
 */
const STANDARD_RESUME_SECTION_PRESETS: readonly ResumeSectionPreset[] = [
  {
    kind: "summary",
    label: "Summary",
    description: "Short profile overview or custom text section",
  },
  {
    kind: "experience",
    label: "Experience",
    description: "Roles with dates and accomplishment bullets",
  },
  {
    kind: "projects",
    label: "Projects",
    description: "Named projects, publications, or initiatives",
  },
  {
    kind: "skills",
    label: "Skills",
    description: "Compact skill lines",
  },
  {
    kind: "education",
    label: "Education",
    description: "Degrees, schools, and dates",
  },
  {
    kind: "certifications",
    label: "Certifications",
    description: "Licenses, credentials, or awards",
  },
  {
    kind: "keywords",
    label: "Keywords",
    description: "Compact keyword list",
  },
];

const CUSTOM_SECTION_KIND_OPTIONS: readonly {
  kind: Exclude<ResumeDraftSectionKind, "header">;
  label: string;
}[] = [
  { kind: "summary", label: "Text & bullets" },
  { kind: "projects", label: "Structured entries (title, dates, bullets)" },
  { kind: "skills", label: "Compact list (skills / languages)" },
  { kind: "experience", label: "Work-style roles" },
  { kind: "education", label: "Education entries" },
  { kind: "certifications", label: "Certifications / awards" },
];

function canDeleteResumeSection(section: ResumeDraftSection): boolean {
  if (section.locked) return false;
  if (section.bullets.some((bullet) => bullet.locked)) return false;
  return !section.entries.some(
    (entry) => entry.locked || entry.bullets.some((bullet) => bullet.locked),
  );
}

interface CreateResumeDraftSectionInput {
  kind: Exclude<ResumeDraftSectionKind, "header">;
  label: string;
  sortOrder: number;
  id?: string | undefined;
  now?: string | undefined;
}

function createResumeDraftSection(
  input: CreateResumeDraftSectionInput,
): ResumeDraftSection {
  const label = input.label.trim();
  if (!label) {
    throw new Error("Give the new section a title.");
  }
  return ResumeDraftSectionSchema.parse({
    id: input.id ?? `section_${crypto.randomUUID()}`,
    kind: input.kind,
    label,
    origin: "user_edited",
    locked: false,
    included: true,
    sortOrder: input.sortOrder,
    updatedAt: input.now ?? new Date().toISOString(),
  });
}

/**
 * Pure draft transform appending a standard or custom section. Because the
 * returned `ResumeDraft` is immutable, passing it to `useResume.edit` gives
 * full Undo/Redo and live preview updates automatically.
 */
export function addSectionToResumeDraft(
  draft: ResumeDraft,
  input: {
    kind: Exclude<ResumeDraftSectionKind, "header">;
    label: string;
    id?: string | undefined;
    now?: string | undefined;
  },
): { draft: ResumeDraft; section: ResumeDraftSection } {
  const section = createResumeDraftSection({
    ...input,
    sortOrder: draft.sections.length,
  });
  const sections = [...draft.sections, section].map((item, sortOrder) => ({
    ...item,
    sortOrder,
  }));
  return {
    section,
    draft: {
      ...draft,
      sectionOrder: "manual",
      sections,
    },
  };
}

/**
 * Pure draft transform removing an unlocked section and reindexing `sortOrder`.
 * Returns the original draft unchanged if the section is missing or has any
 * locked section/entry/bullet content.
 */
export function deleteSectionFromResumeDraft(
  draft: ResumeDraft,
  sectionId: string,
): ResumeDraft {
  const target = draft.sections.find((section) => section.id === sectionId);
  if (!target || !canDeleteResumeSection(target)) {
    return draft;
  }
  return {
    ...draft,
    sections: draft.sections
      .filter((section) => section.id !== sectionId)
      .map((section, sortOrder) => ({ ...section, sortOrder })),
  };
}

export function ResumeAddSectionControl(props: {
  disabled: boolean;
  existingSections: readonly ResumeDraftSection[];
  onAdd: (input: {
    kind: Exclude<ResumeDraftSectionKind, "header">;
    label: string;
  }) => void;
}) {
  const titleId = useId();
  const styleId = useId();
  const [open, setOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState("");
  const [customKind, setCustomKind] =
    useState<Exclude<ResumeDraftSectionKind, "header">>("summary");

  const existingKinds = new Set(
    props.existingSections.map((section) => section.kind),
  );
  const missingStandard = STANDARD_RESUME_SECTION_PRESETS.filter(
    (preset) => !existingKinds.has(preset.kind),
  );

  const close = () => {
    setOpen(false);
    setCustomTitle("");
    setCustomKind("summary");
  };

  const addPreset = (preset: ResumeSectionPreset) => {
    props.onAdd({ kind: preset.kind, label: preset.label });
    close();
  };

  const submitCustom = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = customTitle.trim();
    if (!trimmed || props.disabled) return;
    props.onAdd({ kind: customKind, label: trimmed });
    close();
  };

  if (!open) {
    return (
      <div className="flex shrink-0 px-1 pt-2 pb-4" data-resume-add-section>
        <Button
          disabled={props.disabled}
          onClick={() => setOpen(true)}
          size="xs"
          type="button"
          variant="outline"
        >
          <Plus aria-hidden />
          Add section
        </Button>
      </div>
    );
  }

  return (
    <div
      className="grid min-w-0 gap-3 px-1 pt-3 pb-4"
      data-resume-add-section="open"
    >
      {missingStandard.length > 0 ? (
        <div className="grid gap-1.5">
          <p className="text-xs font-medium text-foreground-soft">
            Standard sections
          </p>
          <div className="flex flex-wrap gap-1.5">
            {missingStandard.map((preset) => (
              <Button
                disabled={props.disabled}
                key={preset.kind}
                onClick={() => addPreset(preset)}
                size="xs"
                title={preset.description}
                type="button"
                variant="outline"
              >
                <Plus aria-hidden />
                {preset.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <form
        className="grid min-w-0 gap-2.5"
        data-unsaved-text={customTitle.trim() ? "edited" : undefined}
        onSubmit={submitCustom}
      >
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          <Field className="min-w-0">
            <FieldLabel htmlFor={titleId}>Custom section title</FieldLabel>
            <Input
              autoFocus
              disabled={props.disabled}
              id={titleId}
              placeholder="e.g. Publications, Volunteering, Languages"
              value={customTitle}
              onChange={(event) => setCustomTitle(event.currentTarget.value)}
            />
          </Field>
          <Field className="min-w-0">
            <FieldLabel htmlFor={styleId}>Section layout</FieldLabel>
            <select
              className="h-9 rounded-(--radius-field) border border-(--control-border) bg-card px-2 text-sm text-foreground"
              disabled={props.disabled}
              id={styleId}
              value={customKind}
              onChange={(event) =>
                setCustomKind(
                  event.currentTarget.value as Exclude<
                    ResumeDraftSectionKind,
                    "header"
                  >,
                )
              }
            >
              {CUSTOM_SECTION_KIND_OPTIONS.map((option) => (
                <option key={option.kind} value={option.kind}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={props.disabled || customTitle.trim().length === 0}
            size="xs"
            type="submit"
          >
            Add custom section
          </Button>
          <Button
            disabled={props.disabled}
            onClick={close}
            size="xs"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}
