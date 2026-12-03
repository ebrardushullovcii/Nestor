import { expect, it } from "vitest";
import { siteDisplayName } from "./site-display-name";

it.each([
  [
    "https://berlinstartupjobs.com/engineering/",
    "berlinstartupjobs.com/engineering",
  ],
  ["https://jobspresso.co/remote-work", "jobspresso.co/remote-work"],
  ["https://weworkremotely.com/remote-jobs", "weworkremotely.com"],
  ["https://landing.jobs/jobs", "landing.jobs"],
  ["https://remotive.com/remote-jobs", "remotive.com"],
  ["https://wellfound.com/jobs", "wellfound.com"],
  ["https://greenhouse.io/anthropic", "greenhouse.io/anthropic"],
  ["https://ashbyhq.com/openai", "ashbyhq.com/openai"],
  ["https://lever.co/plaid", "lever.co/plaid"],
])("identifies an unnamed site at %s", (url, expected) => {
  expect(siteDisplayName("", url)).toBe(expected);
  expect(siteDisplayName(url, url)).toBe(expected);
});

it.each([
  [
    "Engineering",
    "https://berlinstartupjobs.com/engineering/",
    "berlinstartupjobs.com/engineering",
  ],
  [
    "Remote work",
    "https://jobspresso.co/remote-work",
    "jobspresso.co/remote-work",
  ],
  ["OpenAI", "https://ashbyhq.com/openai", "ashbyhq.com/openai"],
  [
    "Cloudflare",
    "https://boards.greenhouse.io/cloudflare",
    "boards.greenhouse.io/cloudflare",
  ],
  ["127.0.0.1:59693/atlas", "http://127.0.0.1:59693/atlas/", "127.0.0.1/atlas"],
  ["", "https://www.example.com/careers/open-roles", "example.com"],
  ["www.example.com", "https://www.example.com/", "example.com"],
  ["Lever replica", "http://127.0.0.1:1/lever/", "Lever replica"],
  ["", "https://board.example/careers/%FF", "board.example"],
])("uses the display name for %j at %s", (label, url, expected) => {
  expect(siteDisplayName(label, url)).toBe(expected);
});
