function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasDirtySignal(dirtyShape: unknown): boolean {
  if (dirtyShape === true) {
    return true;
  }

  if (Array.isArray(dirtyShape)) {
    return dirtyShape.some((entry) => hasDirtySignal(entry));
  }

  if (isRecord(dirtyShape)) {
    return Object.values(dirtyShape).some((entry) => hasDirtySignal(entry));
  }

  return false;
}

function stableRecordId(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = value.id;

  return typeof id === "string" && id.trim().length > 0 ? id : null;
}

export type DirtyEditorMergeOutcome =
  | { status: "merged"; value: unknown }
  | { status: "conflict"; reason: string };

// Overlay the user's dirty draft values onto freshly built canonical editor
// values so a meaningful background update adopts every untouched field while
// dirty fields keep the user's exact input. Applied per leaf because RHF's
// own keepDirtyValues reset overlays whole subtrees whenever any nested field
// is dirty, which would resurrect stale untouched sibling values under a
// partially edited section.
//
// Arrays of records merge by stable id: dirty rows are mapped by id onto the
// incoming canonical order, so reorders and appends stay safe and a removed
// id can never resurrect as a sparse ghost row. Any unmatchable shape — a
// dirty record missing from the incoming data, duplicate or invalid ids, or
// a dirty list whose rows are not id-bearing records — fails the whole merge
// atomically so callers can keep the local draft untouched.
function overlayDirtyEditorPaths(
  incoming: unknown,
  draft: unknown,
  dirtyShape: unknown,
): DirtyEditorMergeOutcome {
  if (dirtyShape === true) {
    return draft !== undefined
      ? { status: "merged", value: draft }
      : {
          status: "conflict",
          reason: "The edited value is no longer present.",
        };
  }

  if (Array.isArray(dirtyShape)) {
    return overlayDirtyRecordRows(incoming, draft, dirtyShape);
  }

  if (!isRecord(dirtyShape)) {
    return { status: "merged", value: incoming };
  }

  if (!isRecord(incoming)) {
    return {
      status: "conflict",
      reason: "An edited field changed shape in the background.",
    };
  }

  const merged: Record<string, unknown> = { ...incoming };
  const draftRecord: Record<string, unknown> = isRecord(draft) ? draft : {};

  for (const [key, fieldDirtyShape] of Object.entries(dirtyShape)) {
    const fieldOutcome = overlayDirtyEditorPaths(
      incoming[key],
      draftRecord[key],
      fieldDirtyShape,
    );

    if (fieldOutcome.status === "conflict") {
      return fieldOutcome;
    }

    merged[key] = fieldOutcome.value;
  }

  return { status: "merged", value: merged };
}

export function mergeDirtyEditorValues<TValue>(
  incomingValues: TValue,
  draftValues: TValue,
  dirtyFields: unknown,
): DirtyEditorMergeOutcome {
  const outcome = overlayDirtyEditorPaths(
    incomingValues,
    draftValues,
    dirtyFields,
  );

  return outcome.status === "merged"
    ? { status: "merged", value: outcome.value as TValue }
    : outcome;
}

export function profileEditorDirtyFields(dirtyFields: unknown): unknown {
  // Permissions are one compared-and-replaced value, not id-bearing records.
  // RHF can mark removal of its last row with an empty dirty array; preserve
  // that structural edit instead of adopting the saved list again.
  if (
    isRecord(dirtyFields) &&
    isRecord(dirtyFields.eligibility) &&
    Array.isArray(dirtyFields.eligibility.limitedWorkPermissions)
  ) {
    return {
      ...dirtyFields,
      eligibility: { ...dirtyFields.eligibility, limitedWorkPermissions: true },
    };
  }
  return dirtyFields;
}

/** A background edit to a dirty value needs a choice, never a last-write-wins save. */
export function conflictsWithDirtyEdit(
  values: {
    before: unknown;
    incoming: unknown;
    draft: unknown;
    ownSave?: unknown;
  },
  dirty: unknown,
): boolean {
  const { before, incoming, draft, ownSave } = values;
  if (dirty === true)
    return (
      JSON.stringify(before) !== JSON.stringify(incoming) &&
      JSON.stringify(incoming) !== JSON.stringify(draft) &&
      JSON.stringify(incoming) !== JSON.stringify(ownSave)
    );
  if (!dirty || typeof dirty !== "object") return false;
  if (Array.isArray(dirty) && Array.isArray(draft)) {
    const draftRows: unknown[] = draft;
    const rowFor = (rows: unknown, id: string | null): unknown =>
      id && Array.isArray(rows)
        ? rows.find((row: unknown) => stableRecordId(row) === id)
        : undefined;
    return dirty.some((child: unknown, index) => {
      const row = draftRows[index];
      const id = stableRecordId(row);
      return conflictsWithDirtyEdit(
        {
          before: rowFor(before, id),
          incoming: rowFor(incoming, id),
          draft: row,
          ownSave: rowFor(ownSave, id),
        },
        child,
      );
    });
  }
  const value = (row: unknown, key: string) =>
    row && typeof row === "object"
      ? (row as Record<string, unknown>)[key]
      : undefined;
  return Object.entries(dirty).some(([key, child]) =>
    conflictsWithDirtyEdit(
      {
        before: value(before, key),
        incoming: value(incoming, key),
        draft: value(draft, key),
        ownSave: value(ownSave, key),
      },
      child,
    ),
  );
}

function overlayDirtyRecordRows(
  incoming: unknown,
  draft: unknown,
  dirtyShape: unknown[],
): DirtyEditorMergeOutcome {
  if (!Array.isArray(incoming) || !Array.isArray(draft)) {
    return {
      status: "conflict",
      reason: "An edited list changed shape in the background.",
    };
  }

  const incomingRows = incoming as unknown[];
  const draftRows = draft as unknown[];
  type DirtyRowMatch = {
    id: string;
    draftRow: unknown;
    rowDirtyShape: unknown;
  };
  const dirtyRows: DirtyRowMatch[] = [];

  for (const [index, rowDirtyShape] of dirtyShape.entries()) {
    if (!hasDirtySignal(rowDirtyShape)) {
      continue;
    }

    const draftRow = draftRows[index];
    const id = stableRecordId(draftRow);

    if (id === null) {
      return {
        status: "conflict",
        reason: "An edited list row cannot be matched safely.",
      };
    }

    dirtyRows.push({ id, draftRow, rowDirtyShape });
  }

  if (dirtyRows.length === 0) {
    return { status: "merged", value: incoming };
  }

  const incomingRowById = new Map<string, unknown>();
  const incomingIds = new Set<string>();

  for (const row of incomingRows) {
    const id = stableRecordId(row);

    if (id === null || incomingIds.has(id)) {
      return {
        status: "conflict",
        reason: "Background list rows cannot be identified uniquely.",
      };
    }

    incomingIds.add(id);
    incomingRowById.set(id, row);
  }

  const mergedRowById = new Map<string, unknown>();

  for (const dirtyRow of dirtyRows) {
    if (mergedRowById.has(dirtyRow.id)) {
      return {
        status: "conflict",
        reason: "Edited list rows cannot be identified uniquely.",
      };
    }

    const incomingRow = incomingRowById.get(dirtyRow.id);

    if (!incomingIds.has(dirtyRow.id) || incomingRow === undefined) {
      return {
        status: "conflict",
        reason: "An edited record no longer exists in the background data.",
      };
    }

    const rowOutcome = overlayDirtyEditorPaths(
      incomingRow,
      dirtyRow.draftRow,
      dirtyRow.rowDirtyShape,
    );

    if (rowOutcome.status === "conflict") {
      return rowOutcome;
    }

    mergedRowById.set(dirtyRow.id, rowOutcome.value);
  }

  const mergedRows = incomingRows.map((row) => {
    const id = stableRecordId(row);
    const mergedRow = id === null ? undefined : mergedRowById.get(id);

    return mergedRow === undefined ? row : mergedRow;
  });

  return { status: "merged", value: mergedRows };
}
