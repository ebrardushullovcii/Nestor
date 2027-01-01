import { Input } from "@renderer/components/ui/input";
import { Search } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

const PLACEHOLDERS = [
  "What are you looking for? Leave empty to use your profile",
  "What are you looking for?",
  "Search note",
];

export function SearchNote(props: {
  disabled: boolean;
  value: string;
  onChange: (note: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const labels = useRef<HTMLSpanElement>(null);
  const [placeholder, setPlaceholder] = useState(PLACEHOLDERS[0]);
  useLayoutEffect(() => {
    const field = input.current;
    const samples = labels.current;
    if (!field || !samples) return;
    const measure = () => {
      const styles = getComputedStyle(field);
      const room =
        field.clientWidth -
        parseFloat(styles.paddingLeft) -
        parseFloat(styles.paddingRight);
      const match = Array.from(samples.children).find(
        (sample) => sample.getBoundingClientRect().width <= room,
      );
      setPlaceholder(match?.textContent ?? "");
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(field);
    observer.observe(samples);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="relative min-w-0 flex-1 @max-[22rem]/search:basis-full">
      <span
        aria-hidden="true"
        className="pointer-events-none invisible absolute top-0 left-0 flex h-0 w-max max-w-full flex-col items-start overflow-hidden whitespace-nowrap text-(length:--text-small)"
        ref={labels}
      >
        {PLACEHOLDERS.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </span>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-3 my-auto size-4 text-foreground-muted"
      />
      <Input
        aria-label="Anything specific for this search (optional)"
        className="w-full pl-9"
        data-find-jobs-search-note
        disabled={props.disabled}
        maxLength={500}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={placeholder}
        title={PLACEHOLDERS[0]}
        ref={input}
        size="toolbar"
        value={props.value}
      />
    </div>
  );
}
