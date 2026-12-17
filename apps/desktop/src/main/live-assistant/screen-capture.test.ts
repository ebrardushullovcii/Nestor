import { beforeEach, expect, test, vi } from "vitest";
import { captureScreen } from "./screen-capture";

function fakeWindow(route: string) {
  let visible = true;
  return {
    webContents: {
      getURL: () => "file:///app.html#" + route,
      isDestroyed: () => false,
    },
    hide: vi.fn(() => {
      visible = false;
    }),
    showInactive: vi.fn(() => {
      visible = true;
    }),
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: () => visible,
  };
}
const main = fakeWindow("/live-assistant");
const jobs = fakeWindow("/job-finder");
const popup = fakeWindow("/live-assistant/popup");
const layer = {
  hidden: () => false,
  suspendForCapture: () => {
    popup.hide();
    return popup.showInactive;
  },
};
const sources = vi.fn<(request: unknown) => ReturnType<typeof source>[]>();
vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [main, jobs, popup],
    getFocusedWindow: () => null,
  },
  desktopCapturer: { getSources: (request: unknown) => sources(request) },
  screen: {
    getCursorScreenPoint: () => ({ x: 4, y: 10 }),
    getDisplayNearestPoint: () => ({
      id: 2,
      scaleFactor: 2,
      size: { width: 1920, height: 1080 },
    }),
  },
}));

beforeEach(() => vi.clearAllMocks());
const source = (id: number) => ({
  display_id: String(id),
  thumbnail: { isEmpty: () => false, toJPEG: () => new Uint8Array([id]) },
});

test("temporarily hides assistant UI, captures only the pointer display and restores windows", async () => {
  sources.mockImplementationOnce(() => {
    expect(main.isVisible()).toBe(false);
    expect(popup.isVisible()).toBe(false);
    expect(jobs.isVisible()).toBe(true);
    return [source(1), source(2)];
  });
  const image = await captureScreen(layer);
  expect(image.bytes).toEqual(new Uint8Array([2]));
  expect(sources).toHaveBeenCalledWith({
    types: ["screen"],
    thumbnailSize: { width: 1920, height: 1080 },
  });
  expect(main.isVisible()).toBe(true);
  expect(popup.isVisible()).toBe(true);
  expect(jobs.hide).not.toHaveBeenCalled();
});

test("a missing display never falls back to another screen and failures restore the layer", async () => {
  sources.mockReturnValueOnce([source(1)]);
  await expect(captureScreen(layer)).rejects.toThrow("selected display");
  expect(main.isVisible()).toBe(true);
  expect(popup.isVisible()).toBe(true);
});

test("a window that reappears during capture prevents a send", async () => {
  sources.mockImplementationOnce(() => {
    popup.showInactive();
    return [source(2)];
  });
  await expect(captureScreen(layer)).rejects.toThrow("No screenshot was sent");
  expect(main.isVisible()).toBe(true);
});
