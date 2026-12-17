import { expect, test } from "vitest";
import { meetingSignals, speakerSamples } from "./meeting-signals";

test("only explicit remote sharing indicators enable visual context", () => {
  for (const text of [
    "Mira is sharing their screen",
    "You are viewing Chris’s screen",
    "Ola (Presenting)",
    "Anna is presenting",
    "Shared content from Samuel",
  ])
    expect(meetingSignals([text]).sharing, text).toBe(true);
  for (const text of [
    "Share screen",
    "You are sharing your screen",
    "Stop presenting",
    "You (Presenting)",
    "No one is presenting",
    "Shared content view",
    "Present now",
    "People",
  ])
    expect(meetingSignals([text]).sharing, text).toBe(false);
});
test("names require a single active speaker and consistent evidence during actual capture", () => {
  expect(meetingSignals(["Ari (Guest) is speaking"]).speaker).toBe("Ari");
  expect(
    meetingSignals(["Active speaker: Ana", "Ana is speaking", "Jules, muted"])
      .speaker,
  ).toBe("Ana");
  expect(
    meetingSignals([
      "You are speaking",
      "Someone is speaking",
      "Contact list",
      "Mira is not speaking",
    ]).speaker,
  ).toBeNull();
  expect(
    meetingSignals(["Mira is speaking", "Søren (speaking)"]),
  ).toMatchObject({ speaker: null, mixed: true });
  const history = speakerSamples();
  const date = (n: number) => new Date(n).toISOString();
  const samples = ["Mira", "Mira", "Søren", "Søren"];
  samples.forEach((speaker, index) =>
    history.push({ speaker, time: index * 900, mixed: false }),
  );
  expect(history.during(date(0), date(950))).toBe("Mira");
  expect(history.during(date(0), date(2700))).toEqual({ mixed: true });
  expect(history.during(date(1100), date(2700))).toBe("Søren");
  expect(history.during(date(1100), date(1850))).toBeUndefined();
  history.clear();
  expect(history.during(date(0), date(950))).toBeUndefined();
});
test("keeps the presenter distinct and declines ambiguous or local shares", () => {
  expect(
    meetingSignals(["Ria is speaking", "You are viewing Erik’s screen"]),
  ).toMatchObject({ speaker: "Ria", presenter: "Erik", sharing: true });
  for (const conflict of [
    "Stop sharing",
    "You are presenting",
    "Tessa is presenting",
  ])
    expect(
      meetingSignals(["Erik is sharing their screen", conflict]),
    ).toMatchObject({ sharing: false, presenter: undefined });
});
test("two updates in a single burst are insufficient for attribution", () => {
  const history = speakerSamples();
  for (const time of [0, 120])
    history.push({ time, mixed: false, speaker: "Lara" });
  expect(
    history.during(new Date(0).toISOString(), new Date(1000).toISOString()),
  ).toBeUndefined();
});

test("only sustained activity from the same two speakers triggers recovery", () => {
  const history = speakerSamples();
  const date = (n: number) => new Date(n).toISOString();
  const active = (time: number, pair?: string[]) =>
    history.push({ time, speaker: null, mixed: true, pair });
  const overlap = () => history.overlapping(date(0), date(3000));
  active(0, ["Sam", "Alex"]);
  active(100, ["Sam", "Alex"]);
  expect(overlap()).toBeUndefined();
  history.push({ time: 200, mixed: false, speaker: "Sam" });
  active(300, ["Sam", "Alex"]);
  expect(overlap()).toBeUndefined();
  active(700, ["Alex", "Sam"]);
  expect(overlap()).toEqual(["Alex", "Sam"]);
  active(900, ["Sam", "Eve"]);
  expect(overlap()).toBeUndefined();
  history.clear();
  active(100);
  active(900);
  expect(overlap()).toBeUndefined();
});
