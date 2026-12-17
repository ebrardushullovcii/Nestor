import { describe, expect, it } from "vitest";
import {
  isOpaqueUrlSecretValue,
  sanitizeRecordedUrl,
  sanitizeReopenUrl,
  stripUrlCredentials,
} from "./url-sanitization";

describe("url-sanitization", () => {
  it("keeps the posting identity but excludes mailbox, one-use paths and challenge state from reopen links", () => {
    expect(sanitizeReopenUrl(
      "https://example.test/apply?job=42&token=secret&__cf_chl_tk=abc#challenge",
    )).toBe("https://example.test/apply?job=42");
    expect(sanitizeReopenUrl("https://example.test/verify/ExampleToken123")).toBeNull();
    expect(sanitizeReopenUrl("https://mail.google.com/mail/u/0/")).toBeNull();
  });

  it("preserves legitimate posting and requisition ID query shapes", () => {
    const cases = [
      "https://boards.greenhouse.test/acme/jobs/4123456?gh_jid=4123456",
      "https://ats.test/careers?jobId=550e8400-e29b-41d4-a716-446655440000",
      "https://ats.test/careers?posting=a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
      "https://ats.test/careers?req=REQ-2026-009812-Senior-Fullstack-Engineer-Remote",
      "https://ats.test/careers?postingId=SeniorSoftwareEngineerRemote2026Req42",
      "https://ats.test/careers?jobRef=9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      "https://careers.acme.test/#/jobs/2026-eng-42",
    ];
    for (const url of cases) {
      expect(sanitizeRecordedUrl(url)).toBe(url);
    }
  });

  it("strips userinfo, credential query params, JWTs, opaque secret values, and credential hash fragments", () => {
    expect(
      sanitizeRecordedUrl(
        "https://alice:s3cr3t@jobs.acme.test/roles/42?gh_jid=42&access_token=tok_live_123&sig=deadbeef&code=123456",
      ),
    ).toBe("https://jobs.acme.test/roles/42?gh_jid=42");

    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    expect(
      sanitizeRecordedUrl(
        `https://jobs.acme.test/roles/42?gh_jid=42&state=${jwt}`,
      ),
    ).toBe("https://jobs.acme.test/roles/42?gh_jid=42");

    // 32+ char high-entropy opaque secret under an innocuous param name
    const opaque36 = "aB9kL2mN8pQ4rS7tU1vW5xY0zC3dE6fG9hJ2";
    expect(isOpaqueUrlSecretValue(opaque36)).toBe(true);
    expect(
      sanitizeRecordedUrl(
        `https://jobs.acme.test/roles/42?gh_jid=42&p=${opaque36}`,
      ),
    ).toBe("https://jobs.acme.test/roles/42?gh_jid=42");

    // Credential hash fragments are stripped while SPA route hashes stay intact
    expect(
      sanitizeRecordedUrl(
        "https://jobs.acme.test/callback#access_token=abc&token_type=bearer",
      ),
    ).toBe("https://jobs.acme.test/callback");

    // Cloudflare challenge query params are stripped while job IDs stay intact
    expect(
      sanitizeRecordedUrl(
        "https://careers.employer.test/job?gh_jid=4965522101&__cf_chl_tk=abc123&__cf_chl_rt_tk=def456&_cf_chl_opt=1",
      ),
    ).toBe("https://careers.employer.test/job?gh_jid=4965522101");

    // Nested percent-encoded URLs have their credentials stripped and mailbox redirects removed
    expect(
      sanitizeRecordedUrl(
        "https://careers.employer.test/job?gh_jid=4965522101&returnTo=https%3A%2F%2Fauth.employer.test%2Fsignin%3Ftoken%3Dsecret-abc%26next%3D%2Fapply",
      ),
    ).toBe(
      "https://careers.employer.test/job?gh_jid=4965522101&returnTo=https%3A%2F%2Fauth.employer.test%2Fsignin%3Fnext%3D%252Fapply",
    );
    expect(
      sanitizeRecordedUrl(
        "https://careers.employer.test/job?gh_jid=4965522101&returnTo=https%3A%2F%2Fmail.google.com%2Fmail%2Fu%2F0%2F%23inbox",
      ),
    ).toBe("https://careers.employer.test/job?gh_jid=4965522101");
  });

  it("rejects verification mailbox URLs and non-HTTP(S) schemes", () => {
    expect(
      sanitizeRecordedUrl("https://mail.google.com/mail/u/0/#inbox/FMfcgz"),
    ).toBeNull();
    expect(sanitizeRecordedUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeRecordedUrl("file:///C:/Users/example/resume.pdf")).toBeNull();
    expect(sanitizeRecordedUrl("not-a-url")).toBeNull();
    expect(sanitizeRecordedUrl("")).toBeNull();
    expect(sanitizeRecordedUrl(null)).toBeNull();
  });

  it("mutates URL instances in place via stripUrlCredentials", () => {
    const parsed = new URL(
      "https://user:pass@ats.test/jobs/99?req=REQ-99&session_id=abc&x-amz-signature=xyz#token=123",
    );
    stripUrlCredentials(parsed);
    expect(parsed.toString()).toBe("https://ats.test/jobs/99?req=REQ-99");
  });
});
