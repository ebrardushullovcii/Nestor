import type { ReactNode } from "react";
import { Disclosure } from "@renderer/components/ui/disclosure";

/**
 * Less common settings, folded away so each section opens on its basics.
 * `note` says what is turned on inside, so nothing set there goes unseen.
 */
export function AdvancedSettings(props: {
  children: ReactNode;
  note?: string | undefined;
  open?: boolean;
}) {
  return (
    <Disclosure
      size="block"
      defaultOpen={!!props.open}
      className="border-t border-(--surface-panel-border) pt-3"
      contentClassName="pt-3"
      summary={
        <span>
          Advanced
          {props.note ? (
            <span className="font-normal text-muted-foreground">
              {" · " + props.note}
            </span>
          ) : null}
        </span>
      }
    >
      {props.children}
    </Disclosure>
  );
}

/** "2 on" when some of the given advanced switches are turned on. */
export const turnedOn = (values: readonly boolean[]) => {
  const count = values.filter(Boolean).length;
  return count ? `${count} on` : undefined;
};
