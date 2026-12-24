import type { LiveCallPicture, LiveImageInput } from "@nestor/contracts";
import { Bookmark, BookmarkCheck, Download, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AttachmentGroup } from "@renderer/components/ui/attachment";
import { Button } from "@renderer/components/ui/button";
import { PictureTile } from "../conversation/picture-tile";
import { Problem, useAttempt } from "../shell/attempt";
import { DeleteButton } from "../shell/delete-button";
import { useLiveValue } from "../state/live-store";

const bridge = () => window.nestor.liveAssistant;

/** The saved picture itself. Null when it couldn’t be read, nothing until then. */
function useSaved(id: string) {
  const [image, setImage] = useState<LiveImageInput | null>();
  useEffect(() => {
    let live = true;
    bridge()
      .readPicture(id)
      .then(
        (found) => live && setImage(found),
        () => live && setImage(null),
      );
    return () => {
      live = false;
    };
  }, [id]);
  return useMemo(
    () =>
      image &&
      new Blob([new Uint8Array(image.bytes)], { type: image.mimeType }),
    [image],
  );
}

/** Only where pictures go by themselves is there something to keep one from. */
function Keep(props: {
  picture: LiveCallPicture;
  attempt: ReturnType<typeof useAttempt>["attempt"];
}) {
  const { id, kept } = props.picture;
  const expires = useLiveValue((view) => view.settings.keepPictures === "week");
  if (!expires && !kept) return null;
  return (
    <Button
      size="sm"
      variant="soft"
      aria-pressed={kept}
      onClick={() =>
        void props.attempt(() => bridge().keepPicture({ id, kept: !kept }))
      }
    >
      {kept ? <BookmarkCheck /> : <Bookmark />}
      {kept ? "Kept" : "Keep"}
    </Button>
  );
}

/** Below the large picture: how long it stays, and what to do with it. */
function PictureActions({ picture }: { picture: LiveCallPicture }) {
  const { id, kept } = picture;
  const { attempt, problem } = useAttempt();
  const expires = useLiveValue((view) => view.settings.keepPictures === "week");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="mr-auto min-w-0 text-xs text-foreground-soft">
        {kept
          ? "Stays until you delete it or the call."
          : expires
            ? "Will be deleted 7 days after the call."
            : null}
        <Problem text={problem} />
      </div>
      <Keep picture={picture} attempt={attempt} />
      <Button
        size="sm"
        variant="soft"
        onClick={() => void attempt(() => bridge().savePictureAs(id))}
      >
        <Download /> Save picture as…
      </Button>
      <DeleteButton
        title="Delete this picture?"
        description="The question and its answer stay."
        sure="Delete picture"
        act={() => void attempt(() => bridge().deletePicture(id))}
      >
        <Trash2 /> Delete
      </DeleteButton>
    </div>
  );
}

function SavedPicture({ picture }: { picture: LiveCallPicture }) {
  const file = useSaved(picture.id);
  return (
    <PictureTile
      file={file}
      name={picture.name}
      className="h-14 w-20"
      footer={<PictureActions picture={picture} />}
    />
  );
}

/** One picture that went to the AI: press it to see it large. When it is gone, what it showed. */
function CallPicture({ picture }: { picture: LiveCallPicture }) {
  const { gone } = picture;
  const [wasHere] = useState(!gone);
  const note = useRef<HTMLParagraphElement>(null);
  // Deleted just now: the keyboard was on it.
  useEffect(() => {
    if (gone && wasHere) note.current?.focus({ preventScroll: true });
  }, [gone, wasHere]);
  if (!gone) return <SavedPicture picture={picture} />;
  return (
    <p
      ref={note}
      role="listitem"
      tabIndex={-1}
      className="basis-full text-xs text-muted-foreground outline-none"
    >
      Picture deleted.
      {picture.shows ? ` It showed: ${picture.shows}` : null}
    </p>
  );
}

/** Pictures side by side, as a list. */
export function CallPictures(props: { pictures: readonly LiveCallPicture[] }) {
  if (!props.pictures.length) return null;
  return (
    <AttachmentGroup
      role="list"
      aria-label="Pictures"
      className="flex-wrap gap-2 py-0"
    >
      {props.pictures.map((picture) => (
        <CallPicture key={picture.id} picture={picture} />
      ))}
    </AttachmentGroup>
  );
}

/** Those that went with one question. */
export const turnPictures = (
  pictures: readonly LiveCallPicture[] | undefined,
  turnId: string,
) => pictures?.filter((picture) => picture.turnId === turnId) ?? [];
