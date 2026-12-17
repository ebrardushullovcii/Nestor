import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";

const spawnMock = vi.fn();
vi.mock("node:child_process", () => ({ spawn: spawnMock }));

const { activateWindowsBrowserWindow, browserProcessCandidates } = await import(
  "./windows-foreground"
);

const realPlatform = process.platform;
afterEach(() => {
  Object.defineProperty(process, "platform", { value: realPlatform });
  spawnMock.mockReset();
});

describe("windows-foreground", () => {
  test("maps browser names to Windows process candidates", () => {
    expect(browserProcessCandidates("Google Chrome")).toEqual([
      "chrome",
      "chromium",
      "msedge",
      "brave",
    ]);
    expect(browserProcessCandidates("Microsoft Edge")).toEqual([
      "msedge",
      "chrome",
    ]);
    expect(browserProcessCandidates("Brave")).toEqual(["brave", "chrome"]);
  });

  test("no-ops cleanly off Windows without spawning PowerShell", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    await expect(
      activateWindowsBrowserWindow({
        browserName: "Chrome",
        windowTitle: "Babble Cloud",
      }),
    ).resolves.toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  test("pipes browser metadata over stdin on Windows and returns activation state", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    const child = new EventEmitter() as EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      kill: ReturnType<typeof vi.fn>;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.kill = vi.fn();
    let sent = "";
    child.stdin.on("data", (chunk: Buffer) => {
      sent += chunk.toString("utf8");
    });
    spawnMock.mockReturnValue(child);

    const pending = activateWindowsBrowserWindow({
      browserName: "Google Chrome",
      windowTitle: "Preliminary questions - Babble Cloud",
    });
    child.stdout.end("1");
    child.emit("close", 0);

    await expect(pending).resolves.toBe(true);
    expect(spawnMock).toHaveBeenCalledOnce();
    expect(spawnMock.mock.calls[0]?.[2]).toEqual({
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    expect(JSON.parse(sent)).toEqual({
      processNames: ["chrome", "chromium", "msedge", "brave"],
      windowTitle: "Preliminary questions - Babble Cloud",
    });
  });
});
