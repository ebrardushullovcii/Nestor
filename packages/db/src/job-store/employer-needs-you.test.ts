/**
 * Employer-scoped answers follow one employer's posting, never a form that
 * many employers share. Synthetic employers only.
 */
import { describe, expect, it } from "vitest";

import {
  samePostingForEmployers,
  strictEmployerKey,
} from "./employer-needs-you";

const FORM_UUID = "5f0c2d1e-8a7b-4c3d-9e2f-1a2b3c4d5e6f";
const POSTING_UUID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

const side = (url: string, company: string | null) => ({
  urls: [url],
  strictKeys: [company === null ? null : strictEmployerKey(company)],
});

describe("samePostingForEmployers", () => {
  it.each([
    `https://agency.example.test/forms/${FORM_UUID}`,
    `https://agency.example.test/form/${FORM_UUID}`,
    `https://agency.example.test/intake/${FORM_UUID}`,
    `https://agency.example.test/survey/${FORM_UUID}`,
    `https://agency.example.test/questionnaire/${FORM_UUID}`,
    `https://agency.example.test/apply/${FORM_UUID}`,
    `https://agency.example.test/jobs/forms/${FORM_UUID}`,
    `https://agency.example.test/jobs/intake/${FORM_UUID}`,
    `https://agency.example.test/jobs/apply/${FORM_UUID}`,
    `https://agency.example.test/jobs/portal/${FORM_UUID}`,
    `https://agency.example.test/postings/forms/${FORM_UUID}`,
  ])(
    "keeps different employers apart on the shared form %s, and one employer's spellings together",
    (form) => {
      expect(
        samePostingForEmployers(
          side(form, "Acme Corp"),
          side(form, "Beta Labs"),
        ),
      ).toBe(false);
      expect(
        samePostingForEmployers(side(form, "Acme"), side(form, "Acme Inc.")),
      ).toBe(true);
      // The form alone cannot say whose answers these are.
      expect(samePostingForEmployers(side(form, null), side(form, null))).toBe(
        false,
      );
    },
  );

  it.each([
    `https://boards.ats.example.test/jobs/${POSTING_UUID}`,
    `https://boards.ats.example.test/postings/${POSTING_UUID}`,
    `https://boards.ats.example.test/positions/${POSTING_UUID}`,
    `https://agency.example.test/jobs/7776635/forms/${FORM_UUID}`,
  ])(
    "links an agency listing and the employer's own listing through the requisition %s",
    (posting) => {
      expect(
        samePostingForEmployers(
          side(posting, "RecruitCo Agency"),
          side(posting, "Northwind Cloud"),
        ),
      ).toBe(true);
    },
  );
});
