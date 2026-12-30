import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import { useEffect, useRef, useState } from "react";

/** A saved application fact that commits on Enter (one-line) or blur. */
export function FactInput(props: {
  label: string;
  hint: string;
  value: string;
  disabled: boolean;
  multiline?: boolean | undefined;
  onSave: (value: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState(props.value);
  const saved = useRef(props.value);
  const saving = useRef(false);
  // A change from elsewhere shows here unless the person is mid-edit.
  useEffect(() => {
    setValue((current) =>
      current.trim() === saved.current ? props.value : current,
    );
    saved.current = props.value;
  }, [props.value]);
  const commit = () => {
    const next = value.trim();
    if (next === saved.current || saving.current) return;
    saving.current = true;
    void props.onSave(next).then((ok) => {
      saving.current = false;
      // Only a save that went through counts; a failed one can be retried.
      if (ok) saved.current = next;
    });
  };
  return (
    <label className="grid gap-1.5">
      <span className="text-sm font-medium">{props.label}</span>
      {props.multiline ? (
        <Textarea
          className="min-h-20"
          disabled={props.disabled}
          maxLength={2000}
          onBlur={commit}
          onChange={(event) => setValue(event.target.value)}
          placeholder={props.hint}
          rows={3}
          value={value}
        />
      ) : (
        <Input
          disabled={props.disabled}
          maxLength={2000}
          onBlur={commit}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
          placeholder={props.hint}
          value={value}
        />
      )}
    </label>
  );
}
