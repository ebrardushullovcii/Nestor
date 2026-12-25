import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { TextLink } from "@renderer/components/ui/text-link";

export function PostingLink({
  url,
  label,
}: {
  url: string | null;
  label: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!url) return <span>{label}</span>;
  return (
    <TextLink
      className="text-left no-underline"
      onClick={() => {
        setFailed(false);
        void window.nestor.liveAssistant
          .openPosting(url)
          .catch(() => setFailed(true));
      }}
    >
      <span className="underline decoration-from-font underline-offset-4">
        {failed ? "Couldn’t open listing. Retry" : label}
      </span>
      <ExternalLink className="ml-1 inline size-3 align-baseline" />
    </TextLink>
  );
}
