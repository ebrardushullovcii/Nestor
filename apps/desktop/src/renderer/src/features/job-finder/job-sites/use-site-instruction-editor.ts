import { useMemo, useState } from "react";

import type {
  EditableSourceInstructionArtifact,
  SourceInstructionArtifact,
} from "@nestor/contracts";

import {
  buildLearnedInstructionIntelligenceSummaries,
  buildLearnedInstructionSections,
  normalizeEditableInstructionInput,
  updateArtifactInstructionSection,
  type LearnedInstructionField,
  type LearnedInstructionSection,
} from "./profile-source-debug-instruction-utils";

import type { SiteDebugActions } from "./site-debug-actions";

export function useSiteInstructionEditor(
  targetId: string,
  props: SiteDebugActions & {
    instructionArtifact: SourceInstructionArtifact | null;
  },
) {
  const learnedInstructionSections = useMemo(
    () => buildLearnedInstructionSections(props.instructionArtifact),
    [props.instructionArtifact],
  );
  const learnedInstructionIntelligenceSummaries = useMemo(
    () =>
      buildLearnedInstructionIntelligenceSummaries(props.instructionArtifact),
    [props.instructionArtifact],
  );
  const [editingInstruction, setEditingInstruction] = useState<{
    field: LearnedInstructionField;
    normalizedKey: string;
  } | null>(null);
  const [editingInstructionValue, setEditingInstructionValue] = useState("");
  const [pendingInstructionAction, setPendingInstructionAction] = useState<{
    field: LearnedInstructionField;
    kind: "edit" | "remove";
    normalizedKey: string;
  } | null>(null);
  const isInstructionSavePending = props.isSourceInstructionPending(targetId);
  const isTargetSourceDebugPending = props.isSourceDebugPending(targetId);
  const saveInstructionArtifact = (
    artifact: EditableSourceInstructionArtifact,
  ) => props.onSaveSourceInstructionArtifact(targetId, artifact);
  const beginEditingInstruction = (
    section: LearnedInstructionSection,
    line: LearnedInstructionSection["lines"][number],
  ) => {
    setEditingInstruction({
      field: section.field,
      normalizedKey: line.normalizedKey,
    });
    setEditingInstructionValue(line.sourceText);
  };

  const cancelEditingInstruction = () => {
    setEditingInstruction(null);
    setEditingInstructionValue("");
  };

  const persistEditedInstruction = () => {
    if (!props.instructionArtifact || !editingInstruction) {
      return;
    }

    const nextValue = normalizeEditableInstructionInput(
      editingInstruction.field,
      editingInstructionValue,
    );
    if (!nextValue) {
      return;
    }

    saveInstructionArtifact(
      updateArtifactInstructionSection(
        props.instructionArtifact,
        editingInstruction.field,
        editingInstruction.normalizedKey,
        nextValue,
      ),
    );
    setPendingInstructionAction({
      field: editingInstruction.field,
      kind: "edit",
      normalizedKey: editingInstruction.normalizedKey,
    });
    cancelEditingInstruction();
  };

  const removeInstructionLine = (
    section: LearnedInstructionSection,
    line: LearnedInstructionSection["lines"][number],
  ) => {
    if (!props.instructionArtifact) {
      return;
    }

    saveInstructionArtifact(
      updateArtifactInstructionSection(
        props.instructionArtifact,
        section.field,
        line.normalizedKey,
        null,
      ),
    );
    setPendingInstructionAction({
      field: section.field,
      kind: "remove",
      normalizedKey: line.normalizedKey,
    });

    if (
      editingInstruction?.field === section.field &&
      editingInstruction.normalizedKey === line.normalizedKey
    ) {
      cancelEditingInstruction();
    }
  };

  const isPending = (
    kind: "edit" | "remove",
    field: LearnedInstructionField | undefined,
    normalizedKey: string | undefined,
  ) =>
    isInstructionSavePending &&
    pendingInstructionAction?.kind === kind &&
    pendingInstructionAction.field === field &&
    pendingInstructionAction.normalizedKey === normalizedKey;
  return {
    checking: isTargetSourceDebugPending,
    instructions: {
      editingInstruction,
      editingInstructionValue,
      intelligenceSummaries: learnedInstructionIntelligenceSummaries,
      isEditingInstructionPending: isPending(
        "edit",
        editingInstruction?.field,
        editingInstruction?.normalizedKey,
      ),
      isInstructionEditPending: (
        section: LearnedInstructionSection,
        line: LearnedInstructionSection["lines"][number],
      ) => isPending("edit", section.field, line.normalizedKey),
      isInstructionRemovePending: (
        section: LearnedInstructionSection,
        line: LearnedInstructionSection["lines"][number],
      ) => isPending("remove", section.field, line.normalizedKey),
      isInstructionSavePending,
      instructionArtifact: props.instructionArtifact,
      onBeginEditingInstruction: beginEditingInstruction,
      onCancelEditingInstruction: cancelEditingInstruction,
      onChangeEditingInstructionValue: setEditingInstructionValue,
      onPersistEditedInstruction: persistEditedInstruction,
      onRemoveInstructionLine: removeInstructionLine,
      sections: learnedInstructionSections,
      targetId,
    },
  };
}
