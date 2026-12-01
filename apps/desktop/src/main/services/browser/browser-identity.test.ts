import { describe, expect, test } from "vitest";
import { runInNewContext } from "node:vm";
import {
  alignClientHintHeaders,
  CHROME_IDENTITY_SCRIPT,
  withChromeBrand,
} from "./browser-identity";

describe("browser identity", () => {
  test("adds the Chrome brand next to Chromium and keeps the grease brand", () => {
    expect(
      withChromeBrand('"Not?A_Brand";v="24", "Chromium";v="152"', "152"),
    ).toBe('"Not?A_Brand";v="24", "Chromium";v="152", "Google Chrome";v="152"');
  });
  test("does not duplicate an existing Chrome brand", () => {
    const value = '"Chromium";v="152", "Google Chrome";v="152"';
    expect(withChromeBrand(value, "152")).toBe(value);
  });
  test("aligns only client-hint brand headers, case-insensitively", () => {
    expect(
      alignClientHintHeaders(
        {
          "Sec-CH-UA": '"Chromium";v="152", "Not?A_Brand";v="24"',
          "sec-ch-ua-full-version-list":
            '"Chromium";v="152.0.1.2", "Not?A_Brand";v="24.0.0.0"',
          "sec-ch-ua-platform": '"macOS"',
          Accept: "*/*",
        },
        "152.0.1.2",
      ),
    ).toEqual({
      "Sec-CH-UA":
        '"Chromium";v="152", "Google Chrome";v="152", "Not?A_Brand";v="24"',
      "sec-ch-ua-full-version-list":
        '"Chromium";v="152.0.1.2", "Google Chrome";v="152.0.1.2", "Not?A_Brand";v="24.0.0.0"',
      "sec-ch-ua-platform": '"macOS"',
      Accept: "*/*",
    });
  });
  test("the page script only reshapes identity, never automation or device facts", () => {
    expect(CHROME_IDENTITY_SCRIPT).toContain("userAgentData");
    expect(CHROME_IDENTITY_SCRIPT).toContain("window.chrome");
    for (const forbidden of [
      "webdriver",
      "plugins",
      "hardwareConcurrency",
      "ipcRenderer",
    ])
      expect(CHROME_IDENTITY_SCRIPT).not.toContain(forbidden);
  });
  test("strips Electron and app brand tokens and aligns mismatched Chromium versions", () => {
    expect(
      withChromeBrand(
        '"Not?A_Brand";v="24", "Chromium";v="149", "Electron";v="44", "Nestor";v="0.1"',
        "152",
        "Nestor",
      ),
    ).toBe('"Not?A_Brand";v="24", "Chromium";v="152", "Google Chrome";v="152"');
    expect(withChromeBrand('"Electron";v="44"', "152")).toBe(
      '"Not?A_Brand";v="24", "Chromium";v="152", "Google Chrome";v="152"',
    );
    expect(
      withChromeBrand(
        '"Chromium";v="150.0.0.0", "Google Chrome";v="150.0.0.0", "Electron";v="44.2.0"',
        "152.0.7977.76",
      ),
    ).toBe('"Chromium";v="152.0.7977.76", "Google Chrome";v="152.0.7977.76"');
  });

  test("strips Electron/app tokens from User-Agent and aligns Client Hints instead of bailing out", () => {
    const headers = {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.76 Electron/44.2.0 Nestor/0.1.0 Safari/537.36",
      "Sec-CH-UA":
        '"Electron";v="44", "Chromium";v="152", "Not?A_Brand";v="24"',
      "Sec-CH-UA-Full-Version-List":
        '"Electron";v="44.2.0", "Chromium";v="152.0.7977.76", "Not?A_Brand";v="24.0.0.0"',
      "Sec-CH-UA-Full-Version": '"150.0.0.0"',
      "Sec-CH-UA-Platform": '""',
      "Sec-CH-UA-Mobile": "",
    };
    expect(
      alignClientHintHeaders(headers, "152.0.7977.76", {
        url: "https://jobs.lever.co/acme/apply",
        platform: "darwin",
        appName: "Nestor",
      }),
    ).toEqual({
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.76 Safari/537.36",
      "Sec-CH-UA":
        '"Chromium";v="152", "Google Chrome";v="152", "Not?A_Brand";v="24"',
      "Sec-CH-UA-Full-Version-List":
        '"Chromium";v="152.0.7977.76", "Google Chrome";v="152.0.7977.76", "Not?A_Brand";v="24.0.0.0"',
      "Sec-CH-UA-Full-Version": '"152.0.7977.76"',
      "Sec-CH-UA-Platform": '"macOS"',
      "Sec-CH-UA-Mobile": "?0",
    });
  });

  test("restores missing low-entropy Client Hints on secure origins only, and never on OPTIONS", () => {
    const baseHeaders = {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.76 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    };
    expect(
      alignClientHintHeaders(baseHeaders, "152.0.7977.76", {
        url: "https://apply.workable.com/api/v3/accounts/acme/jobs/1/apply",
        method: "POST",
        platform: "win32",
        appName: "Nestor",
      }),
    ).toEqual({
      ...baseHeaders,
      "Sec-CH-UA":
        '"Not?A_Brand";v="24", "Chromium";v="152", "Google Chrome";v="152"',
      "Sec-CH-UA-Mobile": "?0",
      "Sec-CH-UA-Platform": '"Windows"',
    });

    expect(
      alignClientHintHeaders(baseHeaders, "152.0.7977.76", {
        url: "http://example.com/jobs",
        method: "GET",
        platform: "win32",
      }),
    ).toEqual(baseHeaders);

    expect(
      alignClientHintHeaders(baseHeaders, "152.0.7977.76", {
        url: "https://apply.workable.com/api/v3/apply",
        method: "OPTIONS",
        platform: "win32",
      }),
    ).toEqual(baseHeaders);
  });

  test("the page script aligns navigator.userAgentData brands, high-entropy values, and platform cleanly", async () => {
    const proto = {
      get brands() {
        return [
          { brand: "Electron", version: "44" },
          { brand: "Chromium", version: "151" },
          { brand: "Not?A_Brand", version: "24" },
        ];
      },
      get platform() {
        return "";
      },
      getHighEntropyValues(hints: string[]) {
        return Promise.resolve({
          brands: [],
          ...(hints.includes("fullVersionList")
            ? { fullVersionList: [{ brand: "Electron", version: "44.2.0" }] }
            : {}),
          ...(hints.includes("uaFullVersion") ? { uaFullVersion: "" } : {}),
          ...(hints.includes("platform") ? { platform: "" } : {}),
        });
      },
      toJSON() {
        return {
          brands: [{ brand: "Chromium", version: "152" }],
          mobile: false,
          platform: "",
        };
      },
    };
    const data = Object.create(proto) as typeof proto;
    const chrome = {};
    runInNewContext(CHROME_IDENTITY_SCRIPT, {
      navigator: {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.76 Safari/537.36",
        userAgentData: data,
      },
      window: { chrome },
    });

    expect(data.brands).toEqual([
      { brand: "Chromium", version: "152" },
      { brand: "Google Chrome", version: "152" },
      { brand: "Not?A_Brand", version: "24" },
    ]);
    expect(data.platform).toBe("macOS");
    expect(data.toJSON()).toEqual({
      brands: [
        { brand: "Chromium", version: "152" },
        { brand: "Google Chrome", version: "152" },
      ],
      mobile: false,
      platform: "macOS",
    });
    await expect(
      data.getHighEntropyValues([
        "fullVersionList",
        "uaFullVersion",
        "platform",
      ]),
    ).resolves.toEqual({
      brands: [
        { brand: "Not?A_Brand", version: "24" },
        { brand: "Chromium", version: "152" },
        { brand: "Google Chrome", version: "152" },
      ],
      fullVersionList: [
        { brand: "Not?A_Brand", version: "24.0.0.0" },
        { brand: "Chromium", version: "152.0.7977.76" },
        { brand: "Google Chrome", version: "152.0.7977.76" },
      ],
      uaFullVersion: "152.0.7977.76",
      platform: "macOS",
    });
    expect(chrome).toHaveProperty("app");
    expect(chrome).toHaveProperty("runtime");
  });
});
