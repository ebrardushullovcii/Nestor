/**
 * What an npm or pnpm `.cmd` shim starts, relative to its folder. Windows runs
 * those only through its command line, which reads arguments as commands, so
 * Nestor starts the program behind the shim itself.
 */
export const shimTarget = (shim: string) =>
  /"%(?:~dp0|dp0%)\\([^"]+\.(?:exe|[cm]?js))"\s+%\*/iu.exec(shim)?.[1];
