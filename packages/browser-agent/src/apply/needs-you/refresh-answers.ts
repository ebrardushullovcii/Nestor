import type { ApplyRun } from "../run/apply-run";

export async function refreshAnswers(run: ApplyRun) {
  if (run.input.readReusableAnswers) {
    // The service reads the complete library and this application's local
    // answers. Merging the opening snapshot would resurrect deleted facts.
    const current = await run.input.readReusableAnswers([]);
    run.config.sources.reusableAnswers = [
      ...new Map(current.map((answer) => [answer.id, answer])).values(),
    ];
  }
}
