import { SelectableRow } from "@renderer/components/ui/selectable-row";
import { cn } from "@renderer/lib/cn";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { useListDetailRegionId } from "../detail/list-detail-layout";
import { jobFinderListRowClassName } from "./list-row";
import { ListRowBody } from "./list-row-body";
import { ListRowCheck } from "./list-row-check";
import type { ListRowState } from "./list-row-placement";
import { listRowPlacement } from "./list-row-placement";
import { useRowPress } from "./list-row-press";

/**
 * A row's left padding: 16px, and 44px in select mode so the tick box has
 * the row's leading slot. The text moves once, over 160ms, when the mode
 * starts or ends; never when a row is ticked.
 */
export const LIST_ROW_SELECT_PAD_CLASS =
  "transition-[padding-left] duration-(--duration-base) ease-(--ease-standard) group-data-[selecting=true]/list:pl-11";

/**
 * A compact pane (`ListPane compact`, Find jobs only): the same row box, type
 * and controls, 6px above and below and 2px between the title and meta lines
 * instead of 12px and 6px. Read from the pane's `data-density`, so no row
 * re-renders for it and Shortlisted and Applications keep their rhythm.
 */
export const LIST_ROW_COMPACT_PAD_CLASS =
  "group-data-[density=compact]/list:py-1.5";
const LIST_ROW_BUTTON_CLASS = cn(
  jobFinderListRowClassName,
  LIST_ROW_SELECT_PAD_CLASS,
  LIST_ROW_COMPACT_PAD_CLASS,
);
const LIST_ROW_LI_WINDOWED_CLASS = "relative min-w-0 [contain:layout_style]";
const LIST_ROW_LI_FLOW_CLASS = "relative min-w-0";
const ListRowButton = memo(function ListRowButton(props: {
  id: number;
  detailId: string;
  name: string;
  active: boolean;
  checked: boolean;
  onActivate: (id: number) => void;
  onToggle: (id: number, shiftKey: boolean) => void;
  body: ReactNode;
}) {
  const press = useRowPress(props.id, props.onActivate, props.onToggle);
  return (
    <SelectableRow
      aria-controls={props.detailId}
      aria-label={props.name}
      className={LIST_ROW_BUTTON_CLASS}
      onClick={press.onClick}
      onMouseDown={press.onMouseDown}
      selected={props.active}
      checked={props.checked}
    >
      {props.body}
    </SelectableRow>
  );
});

/**
 * One row: title (with one badge slot), meta and status lines. Selection
 * never changes the row's size, and an empty meta or status line keeps its
 * height, so every row of a windowed list is the same height. A list that
 * passes neither `status` nor `trailing` draws two lines: title and meta.
 */
export const ListRowFrame = memo(function ListRowFrame(
  props: ListRowState & {
    id: number;
    title: string;
    onActivate: (id: number) => void;
    onToggle: (id: number, shiftKey: boolean) => void;
    /** Trailing on the title line: a score, a status badge. */
    badge?: ReactNode;
    /** Before the title, decorative: a job site's own icon. */
    titleLead?: ReactNode;
    /** Under the title: employer, place. */
    meta: string;
    /** Keep this prefix together when dropping location and work mode. */
    metaMinimum?: string | undefined;
    /** Why it fits. A long employer can take extra room before this. */
    metaReason?: string | undefined;
    /** The reason in a few words, for a narrow row (a job's `fitShort`). */
    metaReasonShort?: string | null | undefined;
    /** Right end of the meta line, quiet: an age. */
    metaTrailing?: ReactNode;
    /** Third line: why it fits, what it is waiting on. */
    status?: ReactNode;
    /** Right end of the third line: dates, sources. */
    trailing?: ReactNode;
    /**
     * What the row's badge, status and trailing say, in words, for its
     * accessible name (they may be marks or elements). The name is built
     * from these and the title, meta and reason, never read off the drawn
     * text, so it is the same at every width and in select mode.
     */
    nameParts?: {
      badge?: string | null | undefined;
      status?: string | null | undefined;
      trailing?: string | null | undefined;
    };
  },
) {
  const detailId = useListDetailRegionId();
  const badgeName = props.nameParts?.badge;
  const statusName =
    props.nameParts?.status ??
    (typeof props.status === "string" ? props.status : null);
  const trailingName =
    props.nameParts?.trailing ??
    (typeof props.trailing === "string" ? props.trailing : null);
  const name = useMemo(
    () =>
      rowName({
        title: props.title,
        badge: badgeName,
        meta: props.meta,
        reason: props.metaReason,
        status: statusName,
        trailing: trailingName,
      }),
    [
      props.title,
      badgeName,
      props.meta,
      props.metaReason,
      statusName,
      trailingName,
    ],
  );
  const body = useMemo(
    () => (
      <ListRowBody
        badge={props.badge}
        meta={props.meta}
        metaMinimum={props.metaMinimum}
        metaReason={props.metaReason}
        metaReasonShort={props.metaReasonShort}
        metaTrailing={props.metaTrailing}
        status={props.status}
        title={props.title}
        titleLead={props.titleLead}
        trailing={props.trailing}
      />
    ),
    [
      props.badge,
      props.meta,
      props.metaMinimum,
      props.metaReason,
      props.metaReasonShort,
      props.metaTrailing,
      props.status,
      props.title,
      props.titleLead,
      props.trailing,
    ],
  );
  const itemRef = useRef<HTMLLIElement | null>(null);
  const { measureRef } = props;
  const setItemRef = useCallback(
    (node: HTMLLIElement | null) => {
      itemRef.current = node;
      measureRef?.(node);
    },
    [measureRef],
  );
  useLayoutEffect(() => {
    const button =
      itemRef.current?.querySelector<HTMLElement>("[aria-controls]");
    if (!button) return;
    const desired = props.active ? "0" : "-1";
    // Skip redundant setAttribute("tabindex") when `moveRowFocus` already
    // synced roving tabindex before commit: unconditionally calling
    // setAttribute("tabindex", "0") on the currently focused button triggers
    // Blink's UpdateFocusable forced style/layout flush.
    if (button.getAttribute("tabindex") !== desired) {
      button.setAttribute("tabindex", desired);
    }
  }, [props.active]);
  return (
    <li
      className={
        props.index === undefined
          ? LIST_ROW_LI_FLOW_CLASS
          : LIST_ROW_LI_WINDOWED_CLASS
      }
      data-index={props.index}
      data-list-row-id={props.id}
      ref={setItemRef}
      {...listRowPlacement(props)}
    >
      <ListRowCheck
        checked={props.checked}
        id={props.id}
        label={props.title}
        onToggle={props.onToggle}
      />
      <ListRowButton
        active={props.active}
        body={body}
        checked={props.checked}
        detailId={detailId}
        id={props.id}
        name={name}
        onActivate={props.onActivate}
        onToggle={props.onToggle}
      />
    </li>
  );
});

/**
 * A row's accessible name from its data, parts joined by ", ": "Senior
 * Frontend Engineer, 92, Strong fit, Pine Ledger Co, Berlin, Remote, Strong
 * React and TypeScript match, today". The meta's "·" separators become
 * commas; nothing drawn (a cut place, a hidden age) changes it.
 */
function rowName(parts: {
  title: string;
  badge?: string | null | undefined;
  meta?: string | null | undefined;
  reason?: string | null | undefined;
  status?: string | null | undefined;
  trailing?: string | null | undefined;
}): string {
  return (
    [
      parts.title,
      parts.badge,
      ...(parts.meta ?? "").split(/\s*·\s*/u),
      parts.reason,
      parts.status,
      parts.trailing,
    ]
      // A part's own closing full stop would read ".," before the next one.
      .map((part) => part?.trim().replace(/\.+$/u, ""))
      .filter(Boolean)
      .join(", ")
  );
}
