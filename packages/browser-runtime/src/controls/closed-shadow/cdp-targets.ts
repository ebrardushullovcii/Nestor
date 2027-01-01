import type { CDPSession, Frame, Page } from "playwright";

export interface DomNode {
  nodeId?: number;
  nodeType: number;
  backendNodeId: number;
  shadowRootType?: string;
  children?: DomNode[];
  shadowRoots?: DomNode[];
  contentDocument?: DomNode;
}

export interface Target {
  frame: Frame;
  node: number;
  document: number;
}

export const targets = new WeakMap<Page, Map<string, Target>>();

export const cachedCdpSessions = new WeakMap<
  Page | Frame,
  Promise<CDPSession>
>();

export const refs = { next: 0 };

export function getReusableCdpSession(
  page: Page,
  frame: Frame,
): Promise<CDPSession> {
  const target: Page | Frame = frame === page.mainFrame() ? page : frame;
  const existing = cachedCdpSessions.get(target);
  if (existing) return existing;
  const pending = page
    .context()
    .newCDPSession(target)
    .then((session) => {
      const clear = () => {
        if (cachedCdpSessions.get(target) === pending)
          cachedCdpSessions.delete(target);
      };
      session.once?.("close", clear);
      if (target === page) page.once?.("close", clear);
      return session;
    });
  void pending.catch(() => {
    if (cachedCdpSessions.get(target) === pending)
      cachedCdpSessions.delete(target);
  });
  cachedCdpSessions.set(target, pending);
  return pending;
}

export function dropReusableCdpSession(
  page: Page,
  frame: Frame,
  session?: CDPSession,
): void {
  const target: Page | Frame = frame === page.mainFrame() ? page : frame;
  cachedCdpSessions.delete(target);
  void session?.detach?.().catch(() => undefined);
}

export async function inNode<T>(
  session: CDPSession,
  node: number,
  fn: string,
  args: unknown[] = [],
): Promise<T> {
  const { object } = await session.send("DOM.resolveNode", {
    backendNodeId: node,
  });
  if (!object.objectId) throw new Error("Stale control; observe again.");
  try {
    const result = await session.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: fn,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error("Stale control; observe again.");
    return result.result.value as T;
  } finally {
    await session
      .send("Runtime.releaseObject", { objectId: object.objectId })
      .catch(() => undefined);
  }
}
