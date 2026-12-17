import { useState } from "react";

export function DimOpacity({
  value,
  save,
}: {
  value: number;
  save: (level: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState<number>();
  const level = draft ?? value;
  const commit = () => {
    if (draft !== undefined && draft !== value) void save(draft);
    setDraft(undefined);
  };
  return (
    <label className="flex min-w-0 items-center gap-2 text-xs">
      <input
        aria-label="Dimmed opacity"
        type="range"
        min={20}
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
      <span className="w-9 text-right tabular-nums">{level}%</span>
    </label>
  );
}
