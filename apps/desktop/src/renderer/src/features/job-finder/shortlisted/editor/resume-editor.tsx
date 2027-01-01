import type { Dispatch, SetStateAction } from "react";

import type {
  ResumeCommandOutputs,
  ResumeDraft,
  ResumeDraftSection,
} from "@nestor/contracts";
import { useState } from "react";

import { ResumeIdentityEditor } from "./resume-identity-editor";
import { ResumeSectionEditor } from "./entries/resume-section-editor";
import {
  addSectionToResumeDraft,
  deleteSectionFromResumeDraft,
  ResumeAddSectionControl,
} from "./entries/resume-section-management";

import { cn } from "@renderer/lib/cn";

import { applyEditorPatch } from "./persistence/apply-editor-patch";
import type { ResumePreviewTarget } from "../../shared/resume/resume-preview";

/**
 * A request to open one field, from a click on the preview. `key` is new for
 * every click, so the same line clicked twice is brought back again.
 */
export interface ResumeEditorFocusRequest extends ResumePreviewTarget {
  key: number;
}

/**
 * The resume's fields. Every edit shows in the preview at once and saves
 * itself; Hide and Lock work per line, role and section. A click on the
 * preview (`focusRequest`) opens its section, scrolls to its field and puts
 * the caret there.
 */
interface ResumeEditorProps {
  draft: ResumeDraft;
  disabled: boolean;
  onChange: (draft: ResumeDraft, field?: string) => void;
  className?: string;
  templates: ResumeCommandOutputs["get_resume"]["templates"];
  focusRequest?: ResumeEditorFocusRequest | null | undefined;
  /** The field that took focus, so the preview can outline it. */
  onActiveTargetChange?: ((targetId: string) => void) | undefined;
}

export function ResumeEditor(props: ResumeEditorProps) {
  const { draft } = props;
  const [openSectionId, setOpenSectionId] = useState<string | null>(
    draft.sections[0]?.id ?? null,
  );
  const [selected, setSelected] = useState<{
    sectionId: string | null;
    entryId: string | null;
  }>({ sectionId: null, entryId: null });
  // A new request opens its section and selects its entry in this same
  // render, so the field is there to focus when the section's effect runs.
  const request = props.focusRequest ?? null;
  const [handledKey, setHandledKey] = useState<number | null>(null);
  const [dismissedKey, setDismissedKey] = useState<number | null>(null);
  if (request && request.key !== handledKey) {
    setHandledKey(request.key);
    if (request.sectionId) {
      setOpenSectionId(request.sectionId);
      setSelected({ sectionId: request.sectionId, entryId: request.entryId });
    }
  }
  // Once the person moves to another part, the request is spent: its field
  // never pulls focus back.
  const active = request && request.key !== dismissedKey ? request : null;
  const select = (sectionId: string, entryId: string | null) => {
    setSelected({ sectionId, entryId });
    if (
      active &&
      (active.sectionId !== sectionId || active.entryId !== entryId)
    )
      setDismissedKey(active.key);
  };

  const editFields = (next: ResumeDraft) => {
    const active = document.activeElement;
    const field =
      active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLInputElement && active.type === "text")
        ? active.dataset.resumeEditorTarget
        : undefined;
    props.onChange(next, field);
  };

  const moveSection = (index: number, delta: number) => {
    const sections = [...draft.sections];
    const [section] = sections.splice(index, 1);
    if (!section) return;
    sections.splice(index + delta, 0, section);
    props.onChange({
      ...draft,
      sectionOrder: "manual",
      sections: sections.map((item, sortOrder) => ({ ...item, sortOrder })),
    });
  };

  const changeSection = (next: ResumeDraftSection) =>
    editFields({
      ...draft,
      sections: draft.sections.map((section) =>
        section.id === next.id ? next : section,
      ),
    });

  const addSection = (input: {
    kind: Exclude<ResumeDraftSection["kind"], "header">;
    label: string;
  }) => {
    const { draft: next, section } = addSectionToResumeDraft(draft, input);
    props.onChange(next);
    setOpenSectionId(section.id);
    select(section.id, null);
  };

  const deleteSection = (sectionId: string) => {
    const next = deleteSectionFromResumeDraft(draft, sectionId);
    if (next === draft) return;
    props.onChange(next);
    if (openSectionId === sectionId) {
      setOpenSectionId(next.sections[0]?.id ?? null);
    }
    if (selected.sectionId === sectionId) {
      setSelected({ sectionId: null, entryId: null });
    }
  };

  return (
    <div
      data-resume-pane="edit"
      data-resume-editor-scroll-region
      onFocusCapture={(event) => {
        const target = event.target;
        const id =
          target instanceof HTMLElement
            ? target.dataset.resumeEditorTarget
            : undefined;
        if (id) props.onActiveTargetChange?.(id);
      }}
      className={cn(
        // Parts on hairlines, like Profile: never a box per part inside
        // the pane's frame (and entry cards inside those boxes).
        "flex min-h-0 flex-1 flex-col overflow-y-auto pr-1 [&>*+*]:border-t [&>*+*]:border-(--surface-panel-border)",
        props.className,
      )}
    >
      {<ResumeTemplateField props={props} draft={draft} />}
      <ResumeIdentityEditor
        disabled={props.disabled}
        identity={draft.identity}
        onChange={(identity) => editFields({ ...draft, identity })}
        selectedTargetId={
          active?.targetId?.startsWith("identity:") ? active.targetId : null
        }
        selectionKey={active?.key ?? 0}
      />
      {
        <ResumeEditorSections
          draft={draft}
          props={props}
          openSectionId={openSectionId}
          selected={selected}
          changeSection={changeSection}
          deleteSection={deleteSection}
          moveSection={moveSection}
          select={select}
          setOpenSectionId={setOpenSectionId}
          active={active}
        />
      }
      <ResumeAddSectionControl
        disabled={props.disabled}
        existingSections={draft.sections}
        onAdd={addSection}
      />
    </div>
  );
}

function ResumeTemplateField({
  props,
  draft,
}: {
  props: Parameters<typeof ResumeEditor>[0];
  draft: ResumeDraft;
}) {
  return props.templates.length > 1 ? (
    <label className="flex items-center gap-2 px-1 pt-2 pb-3 text-sm text-foreground-soft">
      Template
      <select
        className="h-8 rounded-(--radius-field) border border-(--control-border) bg-card px-2 text-sm text-foreground"
        disabled={props.disabled}
        onChange={(event) => {
          const template = props.templates.find(
            (entry) => entry.id === event.target.value,
          );
          if (template) props.onChange({ ...draft, templateId: template.id });
        }}
        value={draft.templateId}
      >
        {props.templates.map((template) => (
          <option key={template.id} value={template.id}>
            {template.label}
          </option>
        ))}
      </select>
    </label>
  ) : null;
}

interface ResumeEditorSectionsProps {
  draft: ResumeDraft;
  props: Parameters<typeof ResumeEditor>[0];
  openSectionId: string | null;
  selected: { sectionId: string | null; entryId: string | null };
  changeSection: (next: ResumeDraftSection) => void;
  deleteSection: (sectionId: string) => void;
  moveSection: (index: number, delta: number) => void;
  select: (sectionId: string, entryId: string | null) => void;
  setOpenSectionId: Dispatch<SetStateAction<string | null>>;
  active: ResumeEditorFocusRequest | null;
}

function ResumeEditorSections({
  draft,
  props,
  openSectionId,
  selected,
  changeSection,
  deleteSection,
  moveSection,
  select,
  setOpenSectionId,
  active,
}: ResumeEditorSectionsProps) {
  return (
    <>
      {draft.sections.map((section, index) => (
        <ResumeSectionEditor
          disabled={props.disabled}
          isExpanded={openSectionId === section.id}
          isSelected={selected.sectionId === section.id}
          key={section.id}
          onChange={changeSection}
          onDelete={() => deleteSection(section.id)}
          move={{
            up: index > 0 ? () => moveSection(index, -1) : null,
            down:
              index < draft.sections.length - 1
                ? () => moveSection(index, 1)
                : null,
          }}
          onPatch={(patch) => props.onChange(applyEditorPatch(draft, patch))}
          onSelectEntry={(sectionId, entryId) => select(sectionId, entryId)}
          onSelectSection={(sectionId) => select(sectionId, null)}
          onToggleExpanded={(sectionId) =>
            setOpenSectionId((current) =>
              current === sectionId ? null : sectionId,
            )
          }
          section={section}
          selectedEntryId={
            selected.sectionId === section.id ? selected.entryId : null
          }
          selectedTargetId={
            active?.sectionId === section.id ? active.targetId : null
          }
          {...(active?.sectionId === section.id
            ? { selectionScrollKey: active.key }
            : {})}
          showGeneratedMarkers={false}
          workHistoryReviewSuggestions={[]}
        />
      ))}
    </>
  );
}
