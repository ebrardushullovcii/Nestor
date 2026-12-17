import { setTimeout as delay } from "node:timers/promises";
import type { RawApplyPageMessage } from "@nestor/contracts";
import type {
  CompanionCdpEvent,
  CompanionTabDetachedEvent,
  CompanionTempUploadFile,
  CompanionTransport,
} from "./companion-transport";
import {
  CompanionNetwork,
  type CompanionSelectedFile,
} from "./companion-network";

interface FrameTree {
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
  return tree.frame.id === id ||
    !!tree.childFrames?.some((child) => containsFrame(child, id));
}

interface DomNode {
  backendNodeId: number;
  frameId?: string;
  shadowRootType?: string;
  children?: DomNode[];
  shadowRoots?: DomNode[];
  contentDocument?: DomNode;
}
type Remote<T> = {
  result: { value: T; objectId?: string };
  exceptionDetails?: { exception?: { description?: string } };
};
export interface FrameWorld {
  id: string;
  parentId: string | undefined;
  sessionId: string | undefined;
  contextId: number;
  objectId: string;
  loaderId: string;
  url: string;
  name: string;
  prefix: string;
  closedRoots: number[];
}

export interface CompanionTabOptions {
  transport: CompanionTransport;
  browserId: string;
  tabId: number;
  prefix?: string;
  onDetach?: (event: CompanionTabDetachedEvent) => void;
  onCommandTimeout?: (detail: string) => void;
}

const autoAttach = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
};
function remote<T>(response: Remote<T>) {
  if (response.exceptionDetails)
    throw new Error(
      response.exceptionDetails.exception?.description ??
        "Could not read this page.",
    );
  return response.result;
}

export class CompanionTab {
  readonly network = new CompanionNetwork();
  readonly messages: RawApplyPageMessage[] = [];
  readonly uploads = new Set<CompanionTempUploadFile>();
  readonly selections = new Map<string, CompanionSelectedFile>();
  readonly worlds = new Map<string, FrameWorld>();
  readonly refs = new Map<string, FrameWorld>();
  readonly secretRefs = new Set<string>();
  private readonly targets = new Map<
    string,
    { parent?: string; ready: Promise<void> }
  >();
  private readonly unsubscribe: (() => void)[] = [];
  private readonly detached = new AbortController();
  private preserveUploadsOnDetach = false;
  private tabClosed = false;
  private deferredUploadCloseOff: (() => void) | undefined;
  private nextWorld = 0;
  private focusEmulated = false;
  private mainFrameId: string | undefined;
  private mainFrameLoading = false;
  private lastActivityMs = 0;
  private readonly activityWaiters = new Set<() => void>();
  private readonly loadStopWaiters = new Set<() => void>();
  signal: AbortSignal | undefined;
  url = "";
  title = "";
  constructor(readonly options: CompanionTabOptions) {
    this.network.inspectRequestPostData = async (requestId, sessionId) => {
      if (this.isDetached) return null;
      const result = await this.options.transport
        .sendCdp<{ postData?: string }>(
          this.options.browserId,
          this.options.tabId,
          "Network.getRequestPostData",
          { requestId },
          sessionId,
        )
        .catch(() => null);
      return typeof result?.postData === "string" ? result.postData : null;
    };
    this.network.inspectResponseBody = async (requestId, sessionId) => {
      const read = () =>
        this.options.transport
          .sendCdp<{ body?: string; base64Encoded?: boolean }>(
            this.options.browserId,
            this.options.tabId,
            "Network.getResponseBody",
            { requestId },
            sessionId,
          )
          .catch(() => null);
      if (this.isDetached) return null;
      let result = await read();
      if (!result && !this.isDetached) {
        // Network.responseReceived can arrive just before loadingFinished makes
        // the body readable over CDP; allow one brief settle tick.
        await delay(25).catch(() => undefined);
        if (!this.isDetached) result = await read();
      }
      if (typeof result?.body !== "string") return null;
      return result.base64Encoded
        ? Buffer.from(result.body, "base64").toString("utf8")
        : result.body;
    };
  }

  get id() {
    return this.options.tabId;
  }
  get isDetached() {
    return this.detached.signal.aborted;
  }
  get detachSignal() {
    return this.detached.signal;
  }
  check() {
    this.detached.signal.throwIfAborted();
    this.signal?.throwIfAborted();
    const pin = this.options.transport.getPinnedState();
    if (!pin.connected || pin.pinnedBrowserId !== this.options.browserId)
      throw new Error("The selected browser is no longer connected.");
  }
  async send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ) {
    this.check();
    const { transport, browserId, tabId } = this.options;
    const result = await transport.sendCdp<T>(
      browserId,
      tabId,
      method,
      params,
      sessionId,
    ).catch((error: unknown) => {
      if (error instanceof Error && error.name === "CompanionRpcTimeout")
        this.options.onCommandTimeout?.(error.message);
      throw error;
    });
    this.check();
    return result;
  }
  async setFocusEmulated(enabled: boolean) {
    this.focusEmulated = enabled;
    if (this.isDetached) return;
    await this.send("Emulation.setFocusEmulationEnabled", { enabled }).catch(
      () => undefined,
    );
  }
  markBeforeClick() {
    return Date.now();
  }
  async waitIfActiveAfterClick(sinceMs: number, signal?: AbortSignal) {
    this.check();
    // Avoid paying net.quiet's 500ms idle tail on local UI clicks (toggles,
    // dropdowns, dialogs) that trigger neither a navigation nor a network call.
    if (!this.mainFrameLoading && this.lastActivityMs < sinceMs) {
      await new Promise<void>((resolve) => {
        if (signal?.aborted || this.isDetached) {
          resolve();
          return;
        }
        const done = () => {
          clearTimeout(timer);
          this.activityWaiters.delete(done);
          signal?.removeEventListener("abort", done);
          this.detached.signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, 40);
        this.activityWaiters.add(done);
        signal?.addEventListener("abort", done, { once: true });
        this.detached.signal.addEventListener("abort", done, { once: true });
      });
    }
    if (!this.mainFrameLoading && this.lastActivityMs < sinceMs) return;
    await this.waitForPostClickSettle(sinceMs, signal);
  }
  async waitForPostClickSettle(sinceMs: number, signal?: AbortSignal) {
    this.check();
    const waitEvent = (set: Set<() => void>, ms: number) =>
      new Promise<void>((resolve) => {
        if (signal?.aborted || this.isDetached) {
          resolve();
          return;
        }
        const done = () => {
          clearTimeout(timer);
          set.delete(done);
          signal?.removeEventListener("abort", done);
          this.detached.signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        set.add(done);
        signal?.addEventListener("abort", done, { once: true });
        this.detached.signal.addEventListener("abort", done, { once: true });
      });
    // A form POST or navigation often queues asynchronously right after
    // mouseReleased; wait briefly for activity before treating the page as quiet.
    if (!this.mainFrameLoading && this.lastActivityMs < sinceMs) {
      await waitEvent(this.activityWaiters, 350);
    }
    if (this.mainFrameLoading) {
      await waitEvent(this.loadStopWaiters, 5_000);
    }
    await this.quiet();
    if (this.mainFrameLoading) {
      await waitEvent(this.loadStopWaiters, 2_000);
    }
  }
  async quiet() {
    this.check();
    const { transport, browserId, tabId } = this.options;
    await transport.waitForNetworkQuiet(browserId, tabId).catch((error: unknown) => {
      if (error instanceof Error && error.name === "CompanionRpcTimeout")
        this.options.onCommandTimeout?.(error.message);
      throw error;
    });
    this.check();
  }
  async attach() {
    const { transport, browserId, tabId, onDetach } = this.options;
    this.check();
    this.unsubscribe.push(
      transport.onTabDetached(browserId, tabId, (event) => {
        if (event.tabId !== tabId) return;
        const closed =
          event.reason === "tab_closed" ||
          event.reason === "browser_disconnected";
        if (closed) {
          this.tabClosed = true;
          this.preserveUploadsOnDetach = false;
        } else {
          // The tab remains open in Chrome (e.g. user takeover or debugger bar
          // canceled). Keep staged upload files intact until the tab closes so
          // lazy disk-backed File objects are never clobbered mid-submission.
          this.preserveUploadsOnDetach = true;
        }
        this.detached.abort(
          new Error(event.detail ?? "The browser tab was detached."),
        );
        onDetach?.(event);
        void this.dispose(false).catch(() => undefined);
      }),
      transport.onCdpEvent(browserId, tabId, (event) => {
        if (event.tabId === tabId) this.event(event);
      }),
    );
    await transport.attachDebugger(browserId, tabId);
    await this.initialize();
  }
  private async initialize(sessionId?: string) {
    await this.send("Page.enable", {}, sessionId);
    await this.send("Network.enable", {}, sessionId);
    await this.send("Target.setAutoAttach", autoAttach, sessionId);
    if (!sessionId) {
      this.focusEmulated = true;
      // Keep background tabs unthrottled so mouse events and native form
      // submissions execute immediately without taking OS focus.
      await this.send("Emulation.setFocusEmulationEnabled", {
        enabled: true,
      }).catch(() => undefined);
      const tree = await this.frameTree().catch(() => null);
      if (tree) {
        this.mainFrameId = tree.frame.id;
        if (tree.frame.url) this.url = tree.frame.url;
      }
    }
  }
  private notifyActivity() {
    this.lastActivityMs = Date.now();
    for (const wake of [...this.activityWaiters]) wake();
  }
  private notifyLoadStopped() {
    this.mainFrameLoading = false;
    for (const wake of [...this.loadStopWaiters]) wake();
  }
  private event(event: CompanionCdpEvent) {
    const { method, params, sessionId } = event;
    if (method.startsWith("Network.")) {
      const frameId = typeof params.frameId === "string" ? params.frameId : "";
      const isMainFrame =
        !sessionId &&
        (!frameId || !this.mainFrameId || frameId === this.mainFrameId);
      this.network.event(event, isMainFrame);
      if (method === "Network.requestWillBeSent") this.notifyActivity();
    }
    if (!sessionId) {
      if (method === "Page.frameStartedLoading") {
        const frameId =
          typeof params.frameId === "string" ? params.frameId : "";
        if (!this.mainFrameId || frameId === this.mainFrameId) {
          this.mainFrameLoading = true;
          this.network.mainDocumentStatus = null;
          this.notifyActivity();
        }
      } else if (method === "Page.frameNavigated") {
        const frame = params.frame as
          | { id?: string; parentId?: string; url?: string }
          | undefined;
        if (frame && !frame.parentId) {
          if (frame.id) this.mainFrameId = frame.id;
          if (frame.url) this.url = frame.url;
          this.notifyActivity();
          if (this.focusEmulated) {
            void this.send("Emulation.setFocusEmulationEnabled", {
              enabled: true,
            }).catch(() => undefined);
          }
        }
      } else if (
        method === "Page.frameStoppedLoading" &&
        (!this.mainFrameId ||
          (typeof params.frameId === "string" ? params.frameId : "") ===
            this.mainFrameId)
      ) {
        this.notifyLoadStopped();
      } else if (method === "Page.loadEventFired") {
        this.notifyLoadStopped();
      }
    }
    if (method === "Target.attachedToTarget") {
      const info = params.targetInfo as {
        type: string;
        parentFrameId?: string;
      };
      if (info.type === "iframe") {
        const id = String(params.sessionId);
        const ready = this.initialize(id).catch((error) => {
          if (this.targets.has(id)) throw error;
        });
        // The read below awaits this initialization, even if it failed before the read.
        void ready.catch(() => undefined);
        this.targets.set(id, {
          ...(info.parentFrameId ? { parent: info.parentFrameId } : {}),
          ready,
        });
      }
    }
    if (method === "Target.detachedFromTarget")
      this.targets.delete(String(params.sessionId));
    if (method === "Page.javascriptDialogOpening") {
      const kind = params.type;
      if (kind === "alert" || kind === "confirm" || kind === "prompt")
        this.messages.push({
          kind,
          text: String(params.message),
          at: Date.now(),
        });
      void this.send(
        "Page.handleJavaScriptDialog",
        { accept: false },
        sessionId,
      ).catch(() => undefined);
    }
  }
  private async disposeUploads() {
    const files = [...this.uploads];
    this.uploads.clear();
    // A local cleanup error must not replace the application result or
    // cause the caller to replay an action that has already reached the site.
    await Promise.all(
      files.map(async (file) => {
        try {
          await file.dispose();
        } catch {
          console.warn(
            "Unable to remove a temporary Companion upload after tab disposal.",
          );
        }
      }),
    );
  }
  async dispose(close: boolean) {
    const { transport, browserId, tabId } = this.options;
    for (const off of this.unsubscribe.splice(0)) off();
    if (!this.isDetached) {
      if (this.focusEmulated) {
        this.focusEmulated = false;
        await transport
          .sendCdp(browserId, tabId, "Emulation.setFocusEmulationEnabled", {
            enabled: false,
          })
          .catch(() => undefined);
      }
      this.detached.abort();
      // Older Companion workers may wait for the closing page to reply.
      // Dispatch the clear first, but let detach and close release the page.
      void transport
        .setPageStatus(browserId, tabId, null)
        .catch(() => undefined);
      await transport.detachDebugger(browserId, tabId).catch(() => undefined);
      if (close)
        await transport.closeTab(browserId, tabId).catch(() => undefined);
    }
    if (close) {
      this.tabClosed = true;
      this.preserveUploadsOnDetach = false;
    }
    if (this.preserveUploadsOnDetach && !this.tabClosed && this.uploads.size) {
      if (!this.deferredUploadCloseOff) {
        this.deferredUploadCloseOff = transport.onTabDetached(
          browserId,
          tabId,
          (event) => {
            if (
              event.tabId !== tabId ||
              (event.reason !== "tab_closed" &&
                event.reason !== "browser_disconnected")
            )
              return;
            this.tabClosed = true;
            this.preserveUploadsOnDetach = false;
            this.deferredUploadCloseOff?.();
            this.deferredUploadCloseOff = undefined;
            void this.disposeUploads();
          },
        );
      }
      return;
    }
    this.deferredUploadCloseOff?.();
    this.deferredUploadCloseOff = undefined;
    await this.disposeUploads();
  }
  async frameTree(sessionId?: string) {
    return (
      await this.send<{ frameTree: FrameTree }>(
        "Page.getFrameTree",
        {},
        sessionId,
      )
    ).frameTree;
  }
  async currentUrl() {
    this.url = (await this.frameTree()).frame.url;
    return this.url;
  }
  async refreshFrames(options?: { includeClosedRoots: boolean }) {
    const trees = new Map<
      string,
      { frame: FrameTree["frame"]; sessionId: string | undefined }
    >();
    const closed = new Map<string, number[]>();
    const collect = async (sessionId?: string, parent?: string) => {
      const tree = await this.frameTree(sessionId);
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
      const { root } = await this.send<{ root: DomNode }>(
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
    for (const [id, target] of this.targets) {
      await target.ready;
      if (!this.targets.has(id)) continue;
      try {
        await collect(id, target.parent);
      } catch (error) {
        this.check();
        if (this.targets.has(id)) throw error;
      }
    }
    for (const id of this.worlds.keys())
      if (!trees.has(id)) this.worlds.delete(id);
    const frames: FrameWorld[] = [];
    for (const { frame, sessionId } of trees.values()) {
      let world: FrameWorld;
      try {
        world = await this.resolveWorld(frame, sessionId);
      } catch (error) {
        this.check();
        // An iframe can disappear between getFrameTree and creation of
        // its isolated world. Ignore only a confirmed removal. Never mask
        // a failure in a surviving frame or replay an action.
        if (!frame.parentId && !sessionId) throw error;
        if (!sessionId || this.targets.has(sessionId)) {
          const live = await this.frameTree(sessionId);
          if (containsFrame(live, frame.id)) throw error;
        }
        this.worlds.delete(frame.id);
        continue;
      }
      if (options?.includeClosedRoots)
        world.closedRoots = closed.get(frame.id) ?? [];
      frames.push(world);
    }
    return frames;
  }
  private async resolveWorld(
    frame: FrameTree["frame"],
    sessionId: string | undefined,
  ): Promise<FrameWorld> {
    const { executionContextId: contextId } = await this.send<{
      executionContextId: number;
    }>(
      "Page.createIsolatedWorld",
      {
        frameId: frame.id,
        worldName: "nestor_isolated",
        grantUniveralAccess: true,
      },
      sessionId,
    );
    let world = this.worlds.get(frame.id);
    if (
      !world ||
      world.sessionId !== sessionId ||
      world.contextId !== contextId ||
      world.loaderId !== frame.loaderId
    ) {
      // The remote object is held only by CDP. No attributes, expandos or window globals.
      const { objectId } = remote(
        await this.send<Remote<unknown>>(
          "Runtime.evaluate",
          {
            contextId,
            expression:
              "({ ids: new WeakMap(), nodes: new Map(), counts: {} })",
            returnByValue: false,
          },
          sessionId,
        ),
      );
      if (!objectId)
        throw new Error("The isolated document is no longer available.");
      const ordinal = this.nextWorld++;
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
          (this.options.prefix ?? "") +
          (ordinal === 0 ? "" : `f${ordinal - 1}`),
        closedRoots: [],
      };
      this.worlds.set(frame.id, world);
    }
    world.url = frame.url;
    return world;
  }
  binding(ref: string) {
    const world = this.refs.get(ref);
    if (!world || this.worlds.get(world.id) !== world)
      throw new Error("Stale control, observe again.");
    return world;
  }
  async call<T>(
    world: FrameWorld,
    declaration: string,
    args: unknown[] = [],
    objects: string[] = [],
    objectId = world.objectId,
  ): Promise<T> {
    return remote(
      await this.send<Remote<T>>(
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
  async element<T>(
    ref: string,
    operation: string,
    ...args: unknown[]
  ): Promise<T> {
    return this.call<T>(
      this.binding(ref),
      `function(ref,...args) {
      const el=this.nodes.get(ref)?.deref();
      if(!el?.isConnected || el.ownerDocument !== document) throw Error("Stale control, observe again.");
      return (${operation})(el,...args);
    }`,
      [ref, ...args],
    );
  }
  async elementId(ref: string) {
    const world = this.binding(ref);
    const { objectId } = remote(
      await this.send<Remote<unknown>>(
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
  async resolve(world: FrameWorld, backendNodeId: number) {
    const result = await this.send<{ object: { objectId: string } }>(
      "DOM.resolveNode",
      {
        backendNodeId,
        executionContextId: world.contextId,
      },
      world.sessionId,
    );
    return result.object.objectId;
  }
  async release(world: FrameWorld, objectId: string) {
    await this.send(
      "Runtime.releaseObject",
      { objectId },
      world.sessionId,
    ).catch(() => undefined);
  }
  async ownerBox(world: FrameWorld, point?: { x: number; y: number }) {
    const parent = this.worlds.get(world.parentId ?? "");
    if (!parent) throw new Error("Frame owner unavailable.");
    const { backendNodeId } = await this.send<{ backendNodeId: number }>(
      "DOM.getFrameOwner",
      { frameId: world.id },
      parent.sessionId,
    );
    const owner = await this.resolve(parent, backendNodeId);
    try {
      // scrollIntoView on the actual control propagates through its ancestor
      // scrollers. Scrolling the iframe again can undo that positioning on
      // high-DPI displays. Let Chromium update its cross-process pointer routing
      // before checking the parent hit. A minimized tab can suspend page rAF.
      if (point && world.sessionId !== parent.sessionId) await delay(40);
      return await this.call<{
        x: number;
        y: number;
        width: number;
        height: number;
      }>(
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
      await this.release(parent, owner);
    }
  }
  async toViewport(world: FrameWorld, point?: { x: number; y: number }) {
    let x = point?.x ?? 0,
      y = point?.y ?? 0;
    while (world.parentId) {
      const offset = await this.ownerBox(world, point ? { x, y } : undefined);
      x += offset.x;
      y += offset.y;
      world = this.worlds.get(world.parentId)!;
    }
    return { x, y };
  }
  async point(ref: string) {
    const position = await this.element<{
      x: number;
      y: number;
      opensTab?: boolean;
    }>(
      ref,
      `el=>{
      const flatParent=(node)=>{
        if(node.assignedSlot) return node.assignedSlot;
        if(node.parentElement) return node.parentElement;
        const root=node.getRootNode();
        return root instanceof ShadowRoot ? root.host : null;
      };
      const composedContains=(container,candidate)=>{
        for(let cur=candidate;cur;cur=flatParent(cur)){
          if(cur===container) return true;
        }
        return false;
      };
      const nodeHasTextRectAtPoint=(candidate,x,y)=>{
        if(candidate.nodeType===Node.TEXT_NODE){
          if(!candidate.textContent) return false;
          const range=document.createRange();
          range.selectNodeContents(candidate);
          for(const r of Array.from(range.getClientRects())){
            if(x>=r.left-2&&x<=r.right+2&&y>=r.top-2&&y<=r.bottom+2) return true;
          }
          return false;
        }
        if(candidate instanceof Element && getComputedStyle(candidate).display==="contents"){
          return Array.from(candidate.childNodes).some((child)=>nodeHasTextRectAtPoint(child,x,y));
        }
        return false;
      };
      const resolveSlottedTextHostInShadow=(shadow,host,x,y)=>{
        const candidates=[];
        for(const slot of Array.from(shadow.querySelectorAll("slot"))){
          const assigned=slot.assignedNodes({flatten:true});
          if(assigned.some((assignedNode)=>nodeHasTextRectAtPoint(assignedNode,x,y))){
            const targetEl=slot.parentElement ?? slot;
            if(
              targetEl!==host &&
              getComputedStyle(slot).pointerEvents!=="none" &&
              getComputedStyle(targetEl).pointerEvents!=="none" &&
              !candidates.includes(targetEl)
            ){
              candidates.push(targetEl);
            }
          }
        }
        if(candidates.length===0) return null;
        if(candidates.length===1) return candidates[0];
        if(typeof shadow.elementsFromPoint==="function"){
          const stack=shadow.elementsFromPoint(x,y);
          for(const item of stack){
            if(item.getRootNode()!==shadow) continue;
            for(const candidate of candidates){
              if(item===candidate || candidate.contains(item)) return candidate;
            }
          }
        }
        return candidates[0];
      };
      const resolveSlottedElementInShadow=(shadow,hit)=>{
        if(!hit || hit.getRootNode()===shadow) return null;
        for(const slot of Array.from(shadow.querySelectorAll("slot"))){
          for(const assigned of slot.assignedElements({flatten:true})){
            if(assigned===hit || composedContains(assigned,hit)){
              return slot.parentElement ?? slot;
            }
          }
        }
        return null;
      };
      const checkPoint=(target,x,y)=>{
        let deepestHit=null;
        for(let node=target;node;node=node.getRootNode().host){
          const root=node.getRootNode();
          let hit=root.elementFromPoint(x,y);
          if(root instanceof ShadowRoot){
            // Chromium retargets hits on light-DOM text nodes assigned to a <slot>
            // to the shadow host (or an outer ancestor) instead of the shadow element
            // wrapping the slot. Resolve to the slot's shadow owner only when an
            // assigned text node actually spans the hit point.
            if(!hit || hit===root.host || composedContains(hit,root.host)){
              const resolved=resolveSlottedTextHostInShadow(root,root.host,x,y);
              if(resolved) hit=resolved;
            } else if(!composedContains(node,hit)){
              const resolved=resolveSlottedElementInShadow(root,hit);
              if(resolved) hit=resolved;
            }
          }
          if(!deepestHit) deepestHit=hit;
          if(!hit || !composedContains(node,hit)) return {error:"covered",hit};
        }
        return {hit:deepestHit};
      };
      const pointFor=(target,avoidLinks=false)=>{
        target.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
        const r=target.getBoundingClientRect();
        if(!r.width||!r.height) return {error:"unavailable"};
        const left=Math.max(0,r.left), right=Math.min(innerWidth,r.right);
        const top=Math.max(0,r.top), bottom=Math.min(innerHeight,r.bottom);
        if(left>=right||top>=bottom) return {error:"unavailable"};
        const cx=(left+right)/2, cy=(top+bottom)/2;
        let x=cx, y=cy;
        let checked=checkPoint(target,x,y);
        if(avoidLinks && !("error" in checked) && !target.closest('a[href]') && checked.hit?.closest?.('a[href]')){
          const inset=Math.min(10,(right-left)/4);
          for(const px of [left+inset,right-inset]){
            const alt=checkPoint(target,px,cy);
            if(!("error" in alt) && !alt.hit?.closest?.('a[href]')){
              x=px;
              checked=alt;
              break;
            }
          }
        }
        if("error" in checked) return checked;
        const a=target.closest('a[href]');
        const blankLink=a?.target.toLowerCase()==='_blank' && !a.hasAttribute('download') &&
          (a.protocol==='https:' || a.protocol==='http:');
        // A plain non-submit button may itself declare a new window.
        // Read only that declaration, never evaluate or copy page script.
        const button=target.closest("button[onclick]");
        const popup=button?.type==="button" &&
          button.getAttribute("onclick").trimStart().startsWith("window.open(");
        return {x,y,opensTab:blankLink||popup};
      };
      if(el.matches(':disabled,[aria-disabled=true]')) throw Error("Control is unavailable.");
      const comboboxTrigger=()=>{
        if(!(el instanceof HTMLInputElement)||!el.matches("[role='combobox'],[aria-autocomplete='list'],[aria-autocomplete='both']")) return null;
        return el.parentElement?.closest("[role='combobox'],[aria-haspopup='listbox'],button,[role='button'],[class*='__control'],[class*='-control'],.select-shell") ?? null;
      };
      const ancestorsVisible=(node)=>{
        for(let cur=flatParent(node);cur;cur=flatParent(cur)){
          const s=getComputedStyle(cur);
          if(s.display==="none"||s.visibility==="hidden"||s.visibility==="collapse"||s.opacity==="0") return false;
        }
        return true;
      };
      const isVisibleFallback=(candidate)=>{
        if(!candidate || candidate.matches(':disabled,[aria-disabled=true]')) return false;
        const s=getComputedStyle(candidate);
        if(
          s.display==="none" ||
          s.visibility==="hidden" ||
          s.visibility==="collapse" ||
          s.opacity==="0" ||
          s.pointerEvents==="none" ||
          !ancestorsVisible(candidate)
        ) return false;
        const cr=candidate.getBoundingClientRect();
        return cr.width>=2 && cr.height>=2;
      };
      const toggleTargets=()=>{
        if(!(el instanceof HTMLInputElement) || (el.type!=="checkbox" && el.type!=="radio")) return [];
        const candidates=[];
        const add=(candidate)=>{
          if(candidate && candidate!==el && !candidates.includes(candidate) && isVisibleFallback(candidate)){
            candidates.push(candidate);
          }
        };
        for(const label of Array.from(el.labels ?? [])) add(label);
        add(el.closest("label"));
        add(el.parentElement?.closest("[role='checkbox'],[role='radio'],[role='switch']"));
        const root=el.getRootNode();
        if(root instanceof ShadowRoot){
          const host=root.host;
          add(host.closest("label"));
          const hostRoot=host.getRootNode();
          if(host.id && (hostRoot instanceof Document || hostRoot instanceof ShadowRoot)){
            try{
              for(const label of Array.from(hostRoot.querySelectorAll('label[for="'+CSS.escape(host.id)+'"]'))){
                add(label);
              }
            }catch{}
          }
          add(host.matches("[role='checkbox'],[role='radio'],[role='switch']") ? host : host.closest("[role='checkbox'],[role='radio'],[role='switch']"));
          if(root.querySelectorAll("input:not([type='hidden']),select,textarea,button").length===1){
            add(host);
          }
        }
        return candidates;
      };
      const style=getComputedStyle(el);
      const rect=el.getBoundingClientRect();
      const isToggleInput=el instanceof HTMLInputElement && (el.type==="checkbox" || el.type==="radio");
      const dummy=style.opacity==="0"||rect.width<2||rect.height<2;
      const direct=dummy?{error:"unavailable"}:pointFor(el);
      if(!("error" in direct)) return direct;
      const trigger=comboboxTrigger();
      if(trigger&&(dummy||direct.error==="unavailable"||(direct.hit&&(direct.hit===trigger||composedContains(trigger,direct.hit))))){
        const fallback=pointFor(trigger);
        if(!("error" in fallback)) return fallback;
        throw Error(fallback.error==="covered"?"Control is covered.":"Control is unavailable.");
      }
      if(isToggleInput){
        const candidates=toggleTargets();
        let covered=direct.error==="covered";
        if(
          dummy &&
          candidates.length>0 &&
          style.display!=="none" &&
          style.visibility!=="hidden" &&
          style.visibility!=="collapse" &&
          style.pointerEvents!=="none" &&
          rect.width>=2 &&
          rect.height>=2 &&
          ancestorsVisible(el)
        ){
          const transparentDirect=pointFor(el);
          if(!("error" in transparentDirect)) return transparentDirect;
          if(transparentDirect.error==="covered") covered=true;
        }
        for(const candidate of candidates){
          if(!dummy && direct.error==="covered" && (!direct.hit || !composedContains(candidate,direct.hit))){
            continue;
          }
          const fallback=pointFor(candidate,true);
          if(!("error" in fallback)) return fallback;
          if(fallback.error==="covered") covered=true;
        }
        if(covered) throw Error("Control is covered.");
      }
      throw Error(direct.error==="covered"?"Control is covered.":"Control is unavailable.");
    }`,
    );
    const point = await this.toViewport(this.binding(ref), position);
    return { ...point, opensTab: !!position.opensTab };
  }
}
