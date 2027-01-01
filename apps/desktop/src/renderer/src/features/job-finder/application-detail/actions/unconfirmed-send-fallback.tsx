import { receiptCheckToast } from "./receipt-check-toast";
import { APPLICATION_STATUS_WORDS } from "@nestor/contracts";
import { ArrowRight, Check, ExternalLink, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import { describeError } from "../use-application";

/**
 * Settling an unconfirmed send while the full application record is not on
 * screen (still reading, or the row came in from Needs you before it): the
 * same Check with AI / went through / didn't go through actions Apply's
 * own card offers, plus the way to Needs you, so the pane is never a dead
 * end. Nothing is sent again from here.
 */
export function UnconfirmedSendFallback(props: {
  jobId: number;
  listingUrl: string | null;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [applicationId, setApplicationId] = useState<{
    jobId: number;
    id: number | null;
  } | null>(null);
  const [busy, setBusy] = useState<"check_ai" | "sent" | "not_sent" | null>(
    null,
  );
  useEffect(() => {
    let live = true;
    void Promise.resolve()
      .then(() =>
        window.nestor.jobFinder.applicationsForJobs({ jobIds: [props.jobId] }),
      )
      .then((rows) => {
        if (live)
          setApplicationId({ jobId: props.jobId, id: rows[0]?.id ?? null });
      })
      .catch(() => {
        if (live) setApplicationId({ jobId: props.jobId, id: null });
      });
    return () => {
      live = false;
    };
  }, [props.jobId]);
  const id = applicationId?.jobId === props.jobId ? applicationId.id : null;
  const { listingUrl } = props;
  const canCheck =
    id !== null &&
    typeof window.nestor.jobFinder?.checkUncertainSend === "function";
  const canSettle =
    id !== null &&
    typeof window.nestor.jobFinder?.resolveUncertainSend === "function";
  const { checkWithAi, settle } = fallbackReceiptCommands({
    id,
    setBusy,
    showToast,
  });
  return (
    <div className="grid min-w-0 gap-2" data-unconfirmed-send-fallback>
      <p className="min-w-0 wrap-anywhere text-sm text-foreground-soft">
        {canCheck
          ? "Use “Check with AI” to check without resending, or check the employer’s site and your email, then mark what you find."
          : APPLICATION_STATUS_WORDS.check_send.hint}
      </p>
      <div className="flex flex-wrap gap-2">
        {canCheck ? (
          <Button
            disabled={busy !== null}
            onClick={() => void checkWithAi()}
            pending={busy === "check_ai"}
            size="toolbar"
          >
            <Sparkles aria-hidden />
            Check with AI
          </Button>
        ) : null}
        {listingUrl ? (
          <Button
            disabled={busy !== null}
            onClick={() => openUrlInJobFinderBrowser(listingUrl)}
            size="toolbar"
            variant={canCheck ? "soft" : "primary"}
          >
            <ExternalLink aria-hidden />
            Check site
          </Button>
        ) : null}
        {canSettle ? (
          <>
            <Button
              disabled={busy !== null}
              onClick={() => void settle(true)}
              pending={busy === "sent"}
              size="toolbar"
              variant="soft"
            >
              <Check aria-hidden />
              It went through
            </Button>
            <Button
              disabled={busy !== null}
              onClick={() => void settle(false)}
              pending={busy === "not_sent"}
              size="toolbar"
              variant="soft"
            >
              <X aria-hidden />
              It didn’t go through
            </Button>
          </>
        ) : null}
        <Button
          onClick={() => void navigate("/job-finder/actions")}
          size="toolbar"
          variant="ghost"
        >
          <ArrowRight aria-hidden />
          Open in Needs you
        </Button>
      </div>
    </div>
  );
}

function fallbackReceiptCommands({
  id,
  setBusy,
  showToast,
}: {
  id: number | null;
  setBusy: (action: "check_ai" | "sent" | "not_sent" | null) => void;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  const checkWithAi = async () => {
    if (id === null) return;
    setBusy("check_ai");
    try {
      const result = await window.nestor.jobFinder.checkUncertainSend({ id });
      showToast(receiptCheckToast(result));
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };
  const settle = async (sent: boolean) => {
    if (id === null) return;
    setBusy(sent ? "sent" : "not_sent");
    try {
      const done = await window.nestor.jobFinder.resolveUncertainSend({
        id,
        sent,
      });
      showToast(
        done
          ? sent
            ? { title: "Moved to Applied", tone: "success" }
            : { title: "Marked as not sent", tone: "success" }
          : { title: "It had already moved on.", tone: "warning" },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(null);
    }
  };

  return { checkWithAi, settle };
}
