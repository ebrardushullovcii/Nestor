import { describe, expect, test } from "vitest";
import { readReviewReply } from "./review-reply";

const answer = {
  line: 4,
  question: "What does useMemo do?",
  topic: "React",
  label: "strong",
  said: "It keeps a value between renders.",
  good: "Right.",
  missing: "",
  stronger: "",
};
const point = { title: "Trade-offs", why: "", question: "SQL or not?" };

describe("the AI's review as text", () => {
  test("is read from a code fence with text around it", () => {
    const reply = readReviewReply(
      `Here it is:\n\`\`\`json\n${JSON.stringify({
        answers: [answer],
        practice: [point],
        again: "Trade-offs again.",
        pictures: [{ id: "P2", shows: "A coding task" }],
      })}\n\`\`\`\nGood luck!`,
    );
    expect(reply?.answers).toEqual([{ ...answer, lineId: null }]);
    expect(reply?.practice).toEqual([point]);
    expect(reply?.again).toBe("Trade-offs again.");
    expect(reply?.pictures).toEqual([{ ref: "P2", shows: "A coding task" }]);
  });

  test("keeps the good items beside a bad one", () => {
    const reply = readReviewReply(
      JSON.stringify({
        answers: [
          { ...answer, label: "perfect" },
          { ...answer, question: null },
          { ...answer, line: "#7", label: "Could be stronger", said: null },
          { ...answer, stronger: "a".repeat(5_000) },
          "nothing",
        ],
        practice: [{ title: "No question" }, point],
      }),
    );
    expect(reply?.answers.map(({ line, label }) => [line, label])).toEqual([
      [7, "could_be_stronger"],
      [4, "strong"],
    ]);
    expect(reply?.answers[1]?.stronger).toHaveLength(4_000);
    expect(reply?.practice).toEqual([point]);
  });

  test("forgives line breaks inside a text and a comma too many", () => {
    const reply = readReviewReply(
      `{"answers":[{"line":1,"question":"Why\nus?","label":"missed",},],}`,
    );
    expect(reply?.answers[0]?.question).toBe("Why us?");
  });

  test("keeps what came before the reply broke off", () => {
    const whole = JSON.stringify({ answers: [answer, answer, answer] });
    const reply = readReviewReply(whole.slice(0, -40));
    expect(reply?.answers).toHaveLength(2);
  });

  test("tells an empty review from an unusable reply", () => {
    expect(readReviewReply(`{"answers":[],"practice":[]}`)?.answers).toEqual(
      [],
    );
    expect(readReviewReply("I can't review this.")).toBeNull();
    expect(readReviewReply(`{"review":"fine"}`)).toBeNull();
    expect(readReviewReply(`{"answers":[{"label":"strong"}]}`)).toBeNull();
  });
});
