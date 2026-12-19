import { ChevronDown, Download, FileText } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Button } from "@renderer/components/ui/button";
import { Popover } from "@renderer/components/ui/popover";
import { useBoundedFloatingSurface } from "@renderer/features/job-finder/components/bounded-floating-surface";
import { useJobFinderOverlayOwnership } from "@renderer/features/job-finder/lib/job-finder-overlay-ownership";
import { isImeComposingEvent } from "@renderer/features/job-finder/lib/job-finder-shortcuts";

type ExportFormat = "pdf" | "docx";

const MENU_WIDTH_PX = 208;
const MENU_ITEM_CLASS =
  "flex h-8 w-full items-center gap-2 rounded-(--radius-small) px-2 text-left text-(length:--text-small) text-foreground outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:text-(--disabled-foreground) disabled:hover:bg-transparent [&_svg]:size-4 [&_svg]:shrink-0";

/**
 * One `Export ▾` toolbar button holding both file exports, so the action row
 * keeps the room two separate PDF and Word buttons took and never wraps.
 */
export function ResumeExportMenu(props: {
  busy: boolean;
  exportingFormat: ExportFormat | null;
  onExport: (format: ExportFormat) => void;
}) {
  const { busy, exportingFormat, onExport } = props;
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);
  const { isTopmost } = useJobFinderOverlayOwnership({
    active: open,
    close: () => close(true),
  });
  const placement = useBoundedFloatingSurface({
    alignment: "start",
    open,
    preferredWidth: MENU_WIDTH_PX,
    triggerRef,
  });

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsidePress = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !triggerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        close(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      if (event.key !== "Escape" || !isTopmost()) return;
      event.preventDefault();
      close(true);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [close, isTopmost, open]);

  const mounted = open && placement !== null;
  useLayoutEffect(() => {
    if (!mounted) return;
    menuRef.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
  }, [mounted]);

  const choose = (format: ExportFormat) => {
    close(true);
    onExport(format);
  };

  return (
    <>
      <Button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        data-resume-export-menu
        disabled={busy}
        onClick={() => (open ? close(false) : setOpen(true))}
        pending={exportingFormat !== null}
        ref={triggerRef}
        size="toolbar"
        title="Export PDF or Word (.docx)"
        type="button"
        variant="ghost"
      >
        <Download aria-hidden />
        Export
        <ChevronDown aria-hidden className="size-3" />
      </Button>
      {placement ? (
        <Popover
          className="grid gap-0.5 p-1"
          id={menuId}
          label="Export resume"
          onKeyDown={(event) => {
            if (isImeComposingEvent(event)) return;
            if (event.key === "Tab") {
              close(false);
              return;
            }
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                "button:not(:disabled)",
              ),
            );
            if (items.length === 0) return;
            event.preventDefault();
            const index = items.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const step = event.key === "ArrowDown" ? 1 : -1;
            items[(index + step + items.length) % items.length]?.focus();
          }}
          open={open}
          placement={{
            left: placement.left,
            maxHeight: placement.maxHeight,
            top: placement.top,
            width: placement.width,
          }}
          ref={menuRef}
          role="menu"
        >
          <button
            className={MENU_ITEM_CLASS}
            disabled={busy || exportingFormat === "docx"}
            onClick={() => choose("pdf")}
            role="menuitem"
            type="button"
          >
            <Download aria-hidden />
            Export PDF
          </button>
          <button
            aria-label="Export Word (.docx)"
            className={MENU_ITEM_CLASS}
            disabled={busy || exportingFormat === "pdf"}
            onClick={() => choose("docx")}
            role="menuitem"
            type="button"
          >
            <FileText aria-hidden />
            Export Word (.docx)
          </button>
        </Popover>
      ) : null}
    </>
  );
}
