import { setTimeout as delay } from "node:timers/promises";
import type { TabState } from "./tab-state";
import { type FrameWorld } from "./tab-state";
import { sendToTab } from "./commands";

export type Remote<T> = {
  result: { value: T; objectId?: string };
  exceptionDetails?: { exception?: { description?: string } };
};

export function remote<T>(response: Remote<T>) {
  if (response.exceptionDetails)
    throw new Error(
      response.exceptionDetails.exception?.description ??
        "Could not read this page.",
    );
  return response.result;
}

export function frameOf(tab: TabState, ref: string) {
  const world = tab.refs.get(ref);
  if (!world || tab.worlds.get(world.id) !== world)
    throw new Error("Stale control, observe again.");
  return world;
}

export async function callInFrame<T>(
  tab: TabState,
  world: FrameWorld,
  declaration: string,
  args: unknown[] = [],
  objects: string[] = [],
  objectId = world.objectId,
): Promise<T> {
  return remote(
    await sendToTab<Remote<T>>(
      tab,
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: declaration,
        arguments: [
          ...args.map((value) => ({ value })),
          ...objects.map((objectId) => ({ objectId })),
        ],
        awaitPromise: true,
        returnByValue: true,
      },
      world.sessionId,
    ),
  ).value;
}

export async function onElement<T>(
  tab: TabState,
  ref: string,
  operation: string,
  ...args: unknown[]
): Promise<T> {
  return callInFrame<T>(
    tab,
    frameOf(tab, ref),
    `function(ref,...args) {
      const el=this.nodes.get(ref)?.deref();
      if(!el?.isConnected || el.ownerDocument !== document) throw Error("Stale control, observe again.");
      return (${operation})(el,...args);
    }`,
    [ref, ...args],
  );
}

export async function elementObjectId(tab: TabState, ref: string) {
  const world = frameOf(tab, ref);
  const { objectId } = remote(
    await sendToTab<Remote<unknown>>(
      tab,
      "Runtime.callFunctionOn",
      {
        objectId: world.objectId,
        functionDeclaration:
          "function(ref){const el=this.nodes.get(ref)?.deref();return el?.isConnected ? el : null}",
        arguments: [{ value: ref }],
      },
      world.sessionId,
    ),
  );
  if (!objectId) throw new Error("Stale control, observe again.");
  return objectId;
}

export async function resolveNode(
  tab: TabState,
  world: FrameWorld,
  backendNodeId: number,
) {
  const result = await sendToTab<{ object: { objectId: string } }>(
    tab,
    "DOM.resolveNode",
    {
      backendNodeId,
      executionContextId: world.contextId,
    },
    world.sessionId,
  );
  return result.object.objectId;
}

export async function releaseNode(
  tab: TabState,
  world: FrameWorld,
  objectId: string,
) {
  await sendToTab(
    tab,
    "Runtime.releaseObject",
    { objectId },
    world.sessionId,
  ).catch(() => undefined);
}

export async function ownerBox(
  tab: TabState,
  world: FrameWorld,
  point?: { x: number; y: number },
) {
  const parent = tab.worlds.get(world.parentId ?? "");
  if (!parent) throw new Error("Frame owner unavailable.");
  const { backendNodeId } = await sendToTab<{ backendNodeId: number }>(
    tab,
    "DOM.getFrameOwner",
    { frameId: world.id },
    parent.sessionId,
  );
  const owner = await resolveNode(tab, parent, backendNodeId);
  try {
    // scrollIntoView on the actual control propagates through its ancestor
    // scrollers. Scrolling the iframe again can undo that positioning on
    // high-DPI displays. Let Chromium update its cross-process pointer routing
    // before checking the parent hit. A minimized tab can suspend page rAF.
    if (point && world.sessionId !== parent.sessionId) await delay(40);
    return await callInFrame<{
      x: number;
      y: number;
      width: number;
      height: number;
    }>(
      tab,
      parent,
      `function(point) {
        const rect=this.getBoundingClientRect();
        const x=rect.x+this.clientLeft, y=rect.y+this.clientTop;
        if(point && this.getRootNode().elementFromPoint(point.x+x,point.y+y)!==this) throw Error("Frame is covered.");
        return {x,y,width:this.clientWidth,height:this.clientHeight};
      }`,
      [point ?? null],
      [],
      owner,
    );
  } finally {
    await releaseNode(tab, parent, owner);
  }
}

export async function toViewport(
  tab: TabState,
  world: FrameWorld,
  point?: { x: number; y: number },
) {
  let x = point?.x ?? 0,
    y = point?.y ?? 0;
  while (world.parentId) {
    const offset = await ownerBox(tab, world, point ? { x, y } : undefined);
    x += offset.x;
    y += offset.y;
    world = tab.worlds.get(world.parentId)!;
  }
  return { x, y };
}
