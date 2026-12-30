import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { PageStatusItem } from "./page-status-item";

const ITEM_GAP_PX = 12;
/** Used until the "+N more" button has been measured once. */
const MORE_BUTTON_FALLBACK_WIDTH_PX = 76;

export function usePageStatusFit(shownItems: readonly PageStatusItem[]) {
  const signature = shownItems
    .map(
      (item) => `${item.id}\u0000${item.text}\u0000${item.action?.label ?? ""}`,
    )
    .join("\u0001");

  const lineRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const widthsRef = useRef<number[]>([]);
  const measuredSignatureRef = useRef<string | null>(null);
  const moreWidthRef = useRef(MORE_BUTTON_FALLBACK_WIDTH_PX);
  // null renders every item so each one can be measured; a number is how
  // many fit before the "+N more" button.
  const [fitCount, setFitCount] = useState<number | null>(null);
  const computeFit = useCallback(() => {
    const line = lineRef.current;
    const widths = widthsRef.current;
    if (!line || widths.length === 0) return;
    const available = line.clientWidth;
    const total =
      widths.reduce((sum, width) => sum + width, 0) +
      ITEM_GAP_PX * (widths.length - 1);
    if (available <= 0 || total <= available) {
      setFitCount(widths.length);
      return;
    }
    const reserve = ITEM_GAP_PX + moreWidthRef.current;
    let count = widths.length - 1;
    let used =
      widths.slice(0, count).reduce((sum, width) => sum + width, 0) +
      ITEM_GAP_PX * Math.max(0, count - 1);
    while (count > 1 && used + reserve > available) {
      count -= 1;
      used -= (widths[count] ?? 0) + ITEM_GAP_PX;
    }
    setFitCount(Math.max(1, count));
  }, []);

  // A changed set of items is measured again with every item rendered.
  useLayoutEffect(() => {
    setFitCount(null);
  }, [signature]);

  useLayoutEffect(() => {
    if (fitCount !== null) return;
    const line = lineRef.current;
    if (!line) return;
    widthsRef.current = Array.from(
      line.querySelectorAll<HTMLElement>("[data-page-status-item]"),
    ).map((element) => element.offsetWidth);
    measuredSignatureRef.current = signature;
    computeFit();
  }, [computeFit, fitCount, signature]);

  // Measured when what the button says can change, not after every render:
  // reading it forces a layout.
  useLayoutEffect(() => {
    if (moreRef.current && moreRef.current.offsetWidth > 0) {
      moreWidthRef.current = moreRef.current.offsetWidth;
    }
  }, [fitCount, signature]);

  useEffect(() => {
    const line = lineRef.current;
    if (!line || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => computeFit());
    observer.observe(line);
    return () => observer.disconnect();
  }, [computeFit, signature]);

  return { lineRef, moreRef, fitCount, signature, measuredSignatureRef };
}
