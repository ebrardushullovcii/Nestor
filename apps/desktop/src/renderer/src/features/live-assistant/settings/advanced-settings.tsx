import type { ReactNode } from "react";
import { Disclosure } from "@renderer/components/ui/disclosure";

/**
 * Less common settings, folded away so each section opens on its basics.
 * `note` says what they set inside themselves, so it doesn’t go unseen.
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
