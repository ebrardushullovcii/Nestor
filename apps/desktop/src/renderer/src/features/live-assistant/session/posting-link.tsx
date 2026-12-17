import { ExternalLink } from "lucide-react";
import { useState } from "react";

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
    <button
      type="button"
      className="text-left underline underline-offset-2 focus-ring"
      onClick={() => {
        setFailed(false);
        void window.nestor.liveAssistant
          .openPosting(url)
          .catch(() => setFailed(true));
      }}
    >
      {failed ? "Couldn’t open listing. Retry" : label}{" "}
      <ExternalLink className="inline size-3" />
    </button>
  );
}
