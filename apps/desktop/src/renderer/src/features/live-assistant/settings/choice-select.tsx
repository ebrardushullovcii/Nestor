import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";

export interface Choice<T extends string> {
  label: string;
  /** Null when nothing is chosen: `placeholder` stands there. */
  value: T | null;
  placeholder?: string;
  onOpen?: () => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}

/** One choice of a few, without a row of its own. */
export function ChoiceSelect<T extends string>(props: Choice<T>) {
  return (
    <Select
      value={props.value ?? ""}
      disabled={!props.options.length}
      onOpenChange={(open) => {
        if (open) props.onOpen?.();
      }}
      onValueChange={(value) => props.onChange(value as T)}
    >
      <SelectTrigger aria-label={props.label} className="w-full">
        <SelectValue placeholder={props.placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        {props.options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
