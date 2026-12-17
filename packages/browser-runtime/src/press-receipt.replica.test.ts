import { createServer } from "node:http";
import { chromium } from "playwright";
import { expect, test } from "vitest";
import { armPressReceipt, describePressReceipt } from "./press-receipt";

/**
 * An employer page that embeds its application form in a frame, the way
 * databricks.com embeds Greenhouse: the form's own script takes the Submit
 * press over and writes its answer inside the frame, never on the top page.
 */
test("a press receipt says whether the click reached an embedded form's button and what that frame shows", async () => {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    if (request.url === "/embed") {
      response.end(`<!doctype html><form id="application">
        <label>First Name <input name="first_name" value="Test"></label>
        <p id="elsewhere">Apply for this job</p>
        <div id="message"></div>
        <button id="send" type="submit">Submit application</button>
      </form><script>
        document.getElementById("send").addEventListener("click", (event) => {
          event.preventDefault();
          document.getElementById("message").textContent =
            "There was an error processing your application. Please try again.";
        });
      </script>`);
      return;
    }
    response.end(`<!doctype html><h1>Senior Engineer</h1>
      <button id="top-send" type="button">Apply now</button>
      <iframe src="/embed" style="width: 40rem; height: 20rem"></iframe>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(origin);
    const frame = page.frameLocator("iframe");
    await frame.locator("#send").waitFor();

    const read = await armPressReceipt(frame.locator("#send"));
    expect(read).not.toBeNull();
    await frame.locator("#send").click();
    const receipt = await read!();
    expect(receipt).toMatchObject({
      reached: true,
      defaultPrevented: true,
      submitted: false,
      frameOrigin: origin,
    });
    expect(receipt?.frameText).toContain(
      "There was an error processing your application. Please try again.",
    );
    const told = describePressReceipt(receipt, "Submit application");
    expect(told).toContain(
      `The click reached "Submit application" in the embedded frame from ${origin}. The page's own script took the press over`,
    );
    expect(told).toContain("Text of that embedded frame after the press:\n");
    expect(told).toContain("There was an error processing your application.");

    // A click that lands somewhere else in the frame does not count.
    const missedRead = await armPressReceipt(frame.locator("#send"));
    await frame.locator("#elsewhere").click();
    const missed = await missedRead!();
    expect(missed).toMatchObject({ reached: false });
    expect(describePressReceipt(missed, "Submit application")).toContain(
      'The click did not reach "Submit application" in the embedded frame',
    );

    // On the top page there is no frame of its own to report.
    const topRead = await armPressReceipt(page.locator("#top-send"));
    await page.locator("#top-send").click();
    expect(await topRead!()).toMatchObject({
      reached: true,
      defaultPrevented: false,
      frameOrigin: null,
      frameText: null,
    });

    // A control that is gone has no receipt to arm.
    expect(await armPressReceipt(page.locator("#missing"))).toBeNull();
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 30_000);
