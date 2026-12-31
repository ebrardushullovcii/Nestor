import type { TabState } from "./tab-state";
import { type FrameWorld } from "./tab-state";
import { checkTab, sendToTab } from "./commands";
import { type Remote, remote } from "./elements";

export interface FrameTree {
  frame: {
    id: string;
    loaderId: string;
    url: string;
    name?: string;
    parentId?: string;
  };
  childFrames?: FrameTree[];
}

function containsFrame(tree: FrameTree, id: string): boolean {
  return (
    tree.frame.id === id ||
    !!tree.childFrames?.some((child) => containsFrame(child, id))
  );
}

interface DomNode {
  backendNodeId: number;
  frameId?: string;
  shadowRootType?: string;
  children?: DomNode[];
  shadowRoots?: DomNode[];
  contentDocument?: DomNode;
}

export async function frameTree(tab: TabState, sessionId?: string) {
  return (
    await sendToTab<{ frameTree: FrameTree }>(
      tab,
      "Page.getFrameTree",
      {},
      sessionId,
    )
  ).frameTree;
}

export async function currentUrl(tab: TabState) {
  tab.url = (await frameTree(tab)).frame.url;
  return tab.url;
}

export async function refreshFrames(
  tab: TabState,
  options?: { includeClosedRoots: boolean },
) {
  const trees = new Map<
    string,
    { frame: FrameTree["frame"]; sessionId: string | undefined }
  >();
  const closed = new Map<string, number[]>();
  const collect = async (sessionId?: string, parent?: string) => {
    const tree = await frameTree(tab, sessionId);
    const visit = ({ frame, childFrames }: FrameTree) => {
      trees.set(frame.id, { frame, sessionId });
      childFrames?.forEach(visit);
    };
    if (parent) tree.frame.parentId ??= parent;
    visit(tree);
    // Only a controls snapshot resolves nodes inside closed shadow roots.
    // For HTML, text and screenshots, avoid transferring the whole DOM
    // over the relay a second time for every frame and readiness probe.
    if (!options?.includeClosedRoots) return;
    const { root } = await sendToTab<{ root: DomNode }>(
      tab,
      "DOM.getDocument",
      { depth: -1, pierce: true },
      sessionId,
    );
    const walk = (node: DomNode, frameId: string) => {
      if (node.shadowRootType === "closed") {
        const roots = closed.get(frameId) ?? [];
        roots.push(node.backendNodeId);
        closed.set(frameId, roots);
      }
      if (node.contentDocument)
        walk(node.contentDocument, node.frameId ?? frameId);
      for (const child of node.children ?? []) walk(child, frameId);
      for (const shadow of node.shadowRoots ?? [])
        if (shadow.shadowRootType !== "user-agent") walk(shadow, frameId);
    };
    walk(root, tree.frame.id);
  };
  await collect();
  for (const [id, target] of tab.targets) {
    await target.ready;
    if (!tab.targets.has(id)) continue;
    try {
      await collect(id, target.parent);
    } catch (error) {
      checkTab(tab);
      if (tab.targets.has(id)) throw error;
    }
  }
  for (const id of tab.worlds.keys()) if (!trees.has(id)) tab.worlds.delete(id);
  const frames: FrameWorld[] = [];
  for (const { frame, sessionId } of trees.values()) {
    let world: FrameWorld;
    try {
      world = await resolveWorld(tab, frame, sessionId);
    } catch (error) {
      checkTab(tab);
      // An iframe can disappear between getFrameTree and creation of
      // its isolated world. Ignore only a confirmed removal. Never mask
      // a failure in a surviving frame or replay an action.
      if (!frame.parentId && !sessionId) throw error;
      if (!sessionId || tab.targets.has(sessionId)) {
        const live = await frameTree(tab, sessionId);
        if (containsFrame(live, frame.id)) throw error;
      }
      tab.worlds.delete(frame.id);
      continue;
    }
    if (options?.includeClosedRoots)
      world.closedRoots = closed.get(frame.id) ?? [];
    frames.push(world);
  }
  return frames;
}

export async function resolveWorld(
  tab: TabState,
  frame: FrameTree["frame"],
  sessionId: string | undefined,
): Promise<FrameWorld> {
  const { executionContextId: contextId } = await sendToTab<{
    executionContextId: number;
  }>(
    tab,
    "Page.createIsolatedWorld",
    {
      frameId: frame.id,
      worldName: "nestor_isolated",
      grantUniveralAccess: true,
    },
    sessionId,
  );
  let world = tab.worlds.get(frame.id);
  if (
    !world ||
    world.sessionId !== sessionId ||
    world.contextId !== contextId ||
    world.loaderId !== frame.loaderId
  ) {
    // The remote object is held only by CDP. No attributes, expandos or window globals.
    const { objectId } = remote(
      await sendToTab<Remote<unknown>>(
        tab,
        "Runtime.evaluate",
        {
          contextId,
          expression: "({ ids: new WeakMap(), nodes: new Map(), counts: {} })",
          returnByValue: false,
        },
        sessionId,
      ),
    );
    if (!objectId)
      throw new Error("The isolated document is no longer available.");
    const ordinal = tab.nextWorld++;
    world = {
      id: frame.id,
      parentId: frame.parentId,
      sessionId,
      contextId,
      objectId,
      loaderId: frame.loaderId,
      name: frame.name ?? "",
      url: frame.url,
      prefix:
        (tab.options.prefix ?? "") + (ordinal === 0 ? "" : `f${ordinal - 1}`),
      closedRoots: [],
    };
    tab.worlds.set(frame.id, world);
  }
  world.url = frame.url;
  return world;
}
