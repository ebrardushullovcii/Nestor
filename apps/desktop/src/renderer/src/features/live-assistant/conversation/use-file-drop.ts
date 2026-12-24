import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * Files dropped anywhere on the chat around this box go into it. True while
 * some are held over it.
 */
export function useFileDrop(
  box: RefObject<HTMLElement | null>,
  drop: (files: File[]) => void,
) {
  const [over, setOver] = useState(false);
  const receive = useRef(drop);
  receive.current = drop;
  useEffect(() => {
    // The whole popup, or the answers in the main window.
    const zone = box.current?.closest<HTMLElement>(".call-popup, section");
    if (!zone) return;
    // Not once the call ends: the box can't send anything then.
    const takes = ({ dataTransfer }: DragEvent) =>
      !!dataTransfer?.types.includes("Files") &&
      !box.current?.matches(":disabled *");
    const holding = (event: DragEvent) => {
      if (!takes(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
      setOver(true);
    };
    const leaving = ({ relatedTarget }: DragEvent) => {
      if (!zone.contains(relatedTarget as Node | null)) setOver(false);
    };
    const dropped = (event: DragEvent) => {
      setOver(false);
      if (!takes(event)) return;
      event.preventDefault();
      receive.current([...event.dataTransfer!.files]);
    };
    zone.addEventListener("dragover", holding);
    zone.addEventListener("dragleave", leaving);
    zone.addEventListener("drop", dropped);
    return () => {
      zone.removeEventListener("dragover", holding);
      zone.removeEventListener("dragleave", leaving);
      zone.removeEventListener("drop", dropped);
    };
  }, [box]);
  return over;
}
