import type {
  LiveAssistantSettings,
  LiveKeepPictures,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";

const PICTURES: Record<LiveKeepPictures, string> = {
  never: "Pictures sent to the AI aren’t kept after the call.",
  week: "Pictures sent to the AI stay on this computer for 7 days after the call.",
  call: "Pictures sent to the AI stay on this computer until you delete the call.",
};

/** Asked once, before the first call starts. */
export function FirstCall(props: {
  /** Send what I say. */
  ownSpeech: boolean;
  afterCall: LiveAssistantSettings["afterCall"];
  keepPictures: LiveKeepPictures;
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
          <Button variant="soft" onClick={props.close}>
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
          call, what is switched on in Prep, such as your CV and projects, and
          any pictures you send or allow.
        </li>
        <li>
          {props.ownSpeech
            ? "It also gets what you say yourself. Settings → AI model turns this off."
            : "It doesn’t get what you say yourself, unless you turn that on in Settings → AI model."}
        </li>
        <li>
          When it isn’t clear whether they asked something, your AI provider
          gets those sentences by itself and decides, except in Manual mode.
        </li>
        {props.afterCall === "every" ||
        (props.afterCall === "interviews" && props.ownSpeech) ? (
          <li>
            {props.afterCall === "every"
              ? "After a call"
              : "After an interview"}{" "}
            it gets the whole conversation again, to write a summary and look at
            your answers. Settings → Automation turns this off.
          </li>
        ) : null}
        <li>Calls stay on this computer until you delete them.</li>
        <li>
          {PICTURES[props.keepPictures]} Settings → Automation changes that.
        </li>
      </ul>
    </Dialog>
  );
}
