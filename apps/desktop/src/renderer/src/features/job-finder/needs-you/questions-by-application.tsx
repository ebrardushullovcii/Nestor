import { type NeedsYouTriage, type WaitingQuestion } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AnswerProgress, type AnswerFollowUp } from "./answer-progress";
import { RoleAnswers } from "./role-answers";
import { describeError } from "./task-answer-copy";
import { WaitingRoleList } from "./waiting-role-list";
import { waitingRoles } from "./waiting-roles";

type Props = {
  triage: NeedsYouTriage;
  error: string | null;
  refresh: () => Promise<void>;
  followUp: AnswerFollowUp;
};

const indexPath = "/job-finder/actions?view=application";

export function QuestionsByApplication({
  triage,
  error,
  refresh,
  followUp,
}: Props) {
  const [params] = useSearchParams();
  const selected = Number(params.get("applicationId"));
  const navigate = useNavigate();
  const [filter, setFilter] = useState("");
  const [questions, setQuestions] = useState<WaitingQuestion[]>();
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    let current = true;
    void window.nestor.needsYou
      .run("read_need_questions", {})
      .then((rows) => {
        if (!current) return;
        setQuestions(rows);
        setFailure(undefined);
      })
      .catch((reason: unknown) => {
        if (current) setFailure(describeError(reason));
      });
    return () => {
      current = false;
    };
  }, [triage]);
  const roles = useMemo(
    () => waitingRoles(triage, questions ?? []),
    [triage, questions],
  );
  const role = roles.find((r) => r.id === selected);
  const query = filter.trim().toLowerCase();
  const visible = roles.filter((r) =>
    [r.company, r.title, r.location].join(" ").toLowerCase().includes(query),
  );
  const back = useCallback(() => {
    void navigate(indexPath, { replace: true });
    void refresh();
  }, [navigate, refresh]);
  return (
    <div data-needs-by-application className="grid min-w-0 gap-4 pb-16">
      <AnswerProgress
        recipients={followUp.recipients}
        onDismiss={() => followUp.dismiss(followUp.recipients)}
        retained={followUp.retained}
      />
      {error || failure ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>Couldn't refresh application steps. {error || failure}</span>
          <Button size="sm" variant="outline" onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      ) : null}
      {!questions ? (
        failure ? null : (
          <p role="status">Loading application steps…</p>
        )
      ) : selected ? (
        role ? (
          <RoleAnswers
            key={role.id}
            role={role}
            back={back}
            refresh={refresh}
            followUp={followUp}
          />
        ) : (
          <div className="grid justify-items-start gap-3">
            <p>This application has no steps here now.</p>
            <Button variant="outline" onClick={back}>
              All applications
            </Button>
            <Link className="underline" to="/job-finder/actions">
              Check Workbench
            </Link>
          </div>
        )
      ) : !roles.length ? (
        <p role="status">
          No applications waiting for answers or site steps.{" "}
          <Link className="underline" to="/job-finder/actions">
            Review other items in Workbench
          </Link>
        </p>
      ) : (
        <WaitingRoleList
          roles={roles}
          filter={filter}
          setFilter={setFilter}
          visible={visible}
          navigate={navigate}
        />
      )}
    </div>
  );
}
