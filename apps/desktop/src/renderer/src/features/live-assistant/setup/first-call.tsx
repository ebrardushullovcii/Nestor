import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";

/** Asked once, before the first call starts. */
export function FirstCall(props: {
  /** Settings → Questions → Check unclear questions. */
  checks: boolean;
  close: () => void;
  agree: () => void;
}) {
  return (
    <Dialog
      open
      size="sm"
      title="Before your first call"
      onClose={props.close}
      footer={
        <>
          <Button variant="outline" onClick={props.close}>
            Not now
          </Button>
          <Button onClick={props.agree}>Agree and start</Button>
        </>
      }
    >
      <ul className="grid list-disc gap-2 pl-5 text-sm leading-6">
        <li>Speech is turned into text on this computer.</li>
        <li>
          To answer, your AI provider receives that text, your notes for the
          call, and any pictures you send or allow.
        </li>
        {props.checks ? (
          <li>
            When it isn’t clear whether they asked something, your AI provider
            gets those sentences by itself and decides. Settings → Questions
            turns this off.
          </li>
        ) : null}
        <li>Calls stay on this computer until you delete them.</li>
      </ul>
    </Dialog>
  );
}
