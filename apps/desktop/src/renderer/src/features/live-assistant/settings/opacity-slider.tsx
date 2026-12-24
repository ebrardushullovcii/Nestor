import { useRef, useState } from "react";

/** A percentage the popup follows while it is dragged. */
export function OpacitySlider({
  label,
  value,
  min,
  save,
}: {
  label: string;
  value: number;
  min: number;
  save: (level: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState<number>();
  const next = useRef<number>(undefined);
  const saving = useRef(false);
  const level = draft ?? value;
  /** One save at a time; a drag only keeps its newest value waiting. */
  async function change(to: number) {
    setDraft(to);
    next.current = to;
    if (saving.current) return;
    saving.current = true;
    try {
      while (next.current !== undefined) {
        const newest = next.current;
        next.current = undefined;
        await save(newest);
      }
    } finally {
      saving.current = false;
      setDraft(undefined);
    }
  }
  return (
    <label className="flex min-h-6 min-w-0 items-center gap-2 text-(length:--text-small)">
      <input
        aria-label={label}
        type="range"
        min={min}
        max={100}
        value={level}
        aria-valuetext={level + "%"}
        className="min-w-0 flex-1 cursor-pointer accent-primary"
        onChange={(event) => void change(event.currentTarget.valueAsNumber)}
      />
      <span className="w-10 text-right tabular-nums">{level}%</span>
    </label>
  );
}
