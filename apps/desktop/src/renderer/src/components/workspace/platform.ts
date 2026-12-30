export type DesktopPlatform = "darwin" | "linux" | "win32";
export function desktopPlatform(): DesktopPlatform {
  const platform = navigator.platform.toLowerCase();
  const userAgent = navigator.userAgent.toLowerCase();
  if (platform.includes("mac") || userAgent.includes("macintosh")) {
    return "darwin";
  }
  if (platform.includes("win") || userAgent.includes("windows")) {
    return "win32";
  }
  if (platform.includes("linux") || userAgent.includes("linux")) {
    return "linux";
  }
  return "win32";
}

export function isMacPlatform(): boolean {
  return desktopPlatform() === "darwin";
}

/** A modifier shortcut as it reads in a hint: "⌘ + A" or "Ctrl + A". */
export function modShortcut(key: string): string {
  return isMacPlatform() ? `⌘ + ${key}` : `Ctrl + ${key}`;
}
