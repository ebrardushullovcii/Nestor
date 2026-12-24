import {
  LIVE_EXAMPLE_LIMITS,
  type LiveAssistantSettings,
} from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";

export type Example =
  LiveAssistantSettings["interviewTools"]["stories"][number];

/** The name and the words of one of "My examples". */
export function ExampleFields(props: {
  example: Example;
  edit: (example: Example) => void;
  autoFocus?: boolean;
}) {
  const { example, edit } = props;
  return (
    <>
      <Input
        autoFocus={props.autoFocus}
        aria-label="Example title"
        placeholder="Project or achievement"
        value={example.title}
        maxLength={LIVE_EXAMPLE_LIMITS.title}
        onChange={(e) => edit({ ...example, title: e.target.value })}
      />
      <Textarea
        className="min-h-36"
        aria-label="Experience"
        placeholder="What was the problem? What did you do, and what changed?"
        value={example.body}
        maxLength={LIVE_EXAMPLE_LIMITS.body}
        onChange={(e) => edit({ ...example, body: e.target.value })}
      />
    </>
  );
}
