import type { ResumeDraft, ResumeDraftBullet } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { Textarea } from "@renderer/components/ui/textarea";
import { removeSkillFromDraft } from "./resume-diff-edits";

type Mention = {
  label: string;
  text: string;
  locked: boolean;
  replace: (draft: ResumeDraft, text: string) => void;
};

// A literal find command on the selected chip, including names like C++
// and .NET. Nothing is applied to the draft until the person saves the text.
function skillPattern(skill: string) {
  const literal = skill.trim().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{N}_+#])${literal}(?![\\p{L}\\p{N}_+#])`,
    "giu",
  );
}

export function findSkillMentions(draft: ResumeDraft, skill: string) {
  const matches: Mention[] = [];
  const pattern = skillPattern(skill);
  const add = (
    label: string,
    text: string | null | undefined,
    locked: boolean,
    replace: Mention["replace"],
  ) => {
    if (text && text.search(pattern) >= 0)
      matches.push({ label, text, locked, replace });
  };
  const addBullets = (
    label: string,
    bullets: ResumeDraftBullet[],
    locked: boolean,
    getRows: (next: ResumeDraft) => ResumeDraftBullet[],
  ) => {
    bullets.forEach((bullet, index) => {
      if (!bullet.included) return;
      add(
        `${label} · Bullet ${index + 1}`,
        bullet.text,
        locked || bullet.locked,
        (next, text) => {
          const row = getRows(next)[index]!;
          if (!text) row.included = false;
          else {
            row.text = text;
            row.origin = "user_edited";
          }
        },
      );
    });
  };
  add("Headline", draft.identity?.headline, false, (next, text) => {
    next.identity!.headline = text || null;
  });
  draft.sections.forEach((section, i) => {
    if (
      !section.included ||
      section.kind === "skills" ||
      section.kind === "keywords"
    )
      return;
    add(section.label, section.text, section.locked, (next, text) => {
      next.sections[i]!.text = text || null;
      next.sections[i]!.origin = "user_edited";
    });
    addBullets(
      section.label,
      section.bullets,
      section.locked,
      (next) => next.sections[i]!.bullets,
    );
    section.entries.forEach((entry, j) => {
      if (!entry.included) return;
      const label = `${section.label} · ${entry.title ?? j + 1}`;
      const locked = section.locked || entry.locked;
      const getEntry = (next: ResumeDraft) => next.sections[i]!.entries[j]!;
      add(`${label} · Summary`, entry.summary, locked, (next, text) => {
        getEntry(next).summary = text || null;
        getEntry(next).origin = "user_edited";
      });
      addBullets(
        label,
        entry.bullets,
        locked,
        (next) => getEntry(next).bullets,
      );
    });
  });
  return matches;
}

interface SkillRemovalDialogProps {
  draft: ResumeDraft;
  skill: string;
  sectionId: string;
  matches: Mention[];
  disabled: boolean;
  onChange: (draft: ResumeDraft) => void;
  onClose: () => void;
}

export function SkillRemovalDialog(props: SkillRemovalDialogProps) {
  const { draft, skill, sectionId, matches, disabled, onClose } = props;
  const [values, setValues] = useState(() =>
    matches.map((match) => match.text),
  );
  const edited = matches.some((match, i) => values[i] !== match.text);
  const save = () => {
    // The find results refer to this exact snapshot. Mutate only a private
    // copy, keeping the original and the writer's sources available for undo.
    const next = structuredClone(draft);
    matches.forEach((match, i) => {
      if (!match.locked && values[i] !== match.text)
        match.replace(next, values[i]!.trim());
    });
    props.onChange(removeSkillFromDraft(next, sectionId, skill));
    onClose();
  };
  return (
    <Dialog
      open
      title={`Remove ${skill}?`}
      description="This skill also appears in the text below. Edit the wording or remove just the skill from the list. Clearing a bullet hides it."
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={disabled} onClick={save}>
            {edited ? "Save changes" : "Remove from Skills only"}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <Button
          className="justify-self-start"
          disabled={disabled || matches.every((match) => match.locked)}
          variant="outline"
          type="button"
          onClick={() =>
            setValues((current) =>
              current.map((text, i) =>
                matches[i]!.locked
                  ? text
                  : text.replace(skillPattern(skill), ""),
              ),
            )
          }
        >
          Remove mentions from editable text
        </Button>
        {matches.map((match, i) => (
          <label key={i} className="grid gap-1 text-xs text-foreground-soft">
            {match.label}
            {match.locked ? " (locked)" : ""}
            <Textarea
              aria-label={match.label}
              className="[field-sizing:content] text-sm"
              disabled={disabled || match.locked}
              rows={2}
              value={values[i]}
              onChange={(event) => {
                const text = event.currentTarget.value;
                setValues((current) =>
                  current.map((value, j) => (i === j ? text : value)),
                );
              }}
            />
          </label>
        ))}
      </div>
    </Dialog>
  );
}
