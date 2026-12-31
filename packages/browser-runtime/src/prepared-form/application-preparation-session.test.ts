import type { ApplyPageSession } from "@nestor/contracts";
import { expect, test, vi } from "vitest";
import {
  applicationSiteKey,
  createApplicationPreparationScheduler,
} from "../pacing/application-preparation-scheduler";
import { guardApplicationPreparationSession } from "./application-preparation-session";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// A run's form hands go through its lease. `waitForReady` stands in for site
// pacing, which moves the lease to the page the hand is about to act on.
type Lease = Awaited<
  ReturnType<
    ReturnType<typeof createApplicationPreparationScheduler>["acquire"]
  >
>;

function guardedRun(
  lease: Lease,
  page: { url: string },
  log: string[],
  name: string,
): ApplyPageSession {
  const session = {
    readPage: vi.fn(() => {
      log.push(`${name}:read ${page.url}`);
      return Promise.resolve({ url: page.url });
    }),
    navigate: vi.fn((url: string) => {
      page.url = url;
      log.push(`${name}:navigate ${url}`);
      return Promise.resolve();
    }),
  } as unknown as ApplyPageSession;
  return guardApplicationPreparationSession(session, lease, () =>
    lease.moveTo(page.url),
  );
}

test("two listings that redirect to one shared apply route take turns on it, so the second sees the first's press", async () => {
  // Two board listings of one requisition (an exact repost saved as two
  // jobs, each with its own application) land on the employer's shared ATS
  // route. The second run cannot act there until the first lets the site go,
  // by which time the first run's press is already in the send ledger the
  // second run's next model turn reads.
  const shared = "https://ats.example/acme/jobs/7776635/apply";
  expect(applicationSiteKey(shared)).toBe("ats.example/acme");
  const scheduler = createApplicationPreparationScheduler(2);
  const log: string[] = [];
  const firstPage = { url: "https://board-one.test/job/go/1" };
  const secondPage = { url: "https://board-two.test/listing/2" };
  const firstLease = await scheduler.acquire(firstPage.url);
  const secondLease = await scheduler.acquire(secondPage.url);
  const first = guardedRun(firstLease, firstPage, log, "first");
  const second = guardedRun(secondLease, secondPage, log, "second");

  await first.navigate(shared);
  await first.readPage();
  // The second run follows its own redirect to the same route.
  let secondArrived = false;
  const secondNavigation = second.navigate(shared).then(() => {
    secondArrived = true;
  });
  await tick();
  expect(secondArrived).toBe(false);
  log.push("first:press recorded");
  firstLease.release();
  await secondNavigation;
  await second.readPage();
  expect(log).toEqual([
    `first:navigate ${shared}`,
    `first:read ${shared}`,
    "first:press recorded",
    `second:navigate ${shared}`,
    `second:read ${shared}`,
  ]);
  secondLease.release();
});

test("two openings at one employer on a shared route are only serialized, never refused", async () => {
  const scheduler = createApplicationPreparationScheduler(2);
  const log: string[] = [];
  const firstPage = { url: "https://ats.example/acme/jobs/1/apply" };
  const secondPage = { url: "https://board.test/listing/2" };
  const firstLease = await scheduler.acquire(firstPage.url);
  const secondLease = await scheduler.acquire(secondPage.url);
  const first = guardedRun(firstLease, firstPage, log, "first");
  const second = guardedRun(secondLease, secondPage, log, "second");

  await first.readPage();
  const waiting = second.navigate("https://ats.example/acme/jobs/2/apply");
  await tick();
  expect(log).toEqual(["first:read https://ats.example/acme/jobs/1/apply"]);
  firstLease.release();
  await waiting;
  await second.readPage();
  expect(log.slice(1)).toEqual([
    "second:navigate https://ats.example/acme/jobs/2/apply",
    "second:read https://ats.example/acme/jobs/2/apply",
  ]);
  secondLease.release();
});
