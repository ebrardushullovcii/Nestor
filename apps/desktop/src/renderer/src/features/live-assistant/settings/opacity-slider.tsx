import { useState } from "react";

/** A percentage that previews while dragging and saves when let go. */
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
  const level = draft ?? value;
  const commit = () => {
    if (draft !== undefined && draft !== value) void save(draft);
    setDraft(undefined);
  };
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
        onChange={(event) => setDraft(event.currentTarget.valueAsNumber)}
        onPointerUp={commit}
        onPointerCancel={() => setDraft(undefined)}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="w-10 text-right tabular-nums">{level}%</span>
    </label>
  );
}
