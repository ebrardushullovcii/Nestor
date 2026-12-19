import { cn } from "@renderer/lib/cn";

const META_SEPARATOR = " · ";

/**
 * A row's `Company · Location` line in two parts, so the employer is never
 * cut before the place: the company keeps its width (cut only when it alone
 * fills the line) and everything after the first separator gives way first.
 * The text and its separator read exactly as the joined string did.
 */
export function ListRowMeta(props: { className: string; meta: string }) {
  const cut = props.meta.indexOf(META_SEPARATOR);
  const rest = cut > 0 ? props.meta.slice(cut + META_SEPARATOR.length).trim() : "";
  if (cut <= 0 || !rest) {
    const clean = cut > 0 ? props.meta.slice(0, cut) : props.meta;
    return (
      <span className={props.className} title={clean}>
        {clean}
      </span>
    );
  }
  return (
    <span
      className={cn(props.className, "flex items-baseline")}
      title={props.meta}
    >
      <span className="max-w-full shrink-0 truncate">
        {props.meta.slice(0, cut)}
      </span>
      <span className="shrink-0 whitespace-pre">{META_SEPARATOR}</span>
      <span className="min-w-0 truncate">{rest}</span>
    </span>
  );
}
