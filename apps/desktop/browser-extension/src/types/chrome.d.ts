// The slice of the Chromium extension API this extension uses, typed by hand so the build needs no extra
// dependency. Shapes follow https://developer.chrome.com/docs/extensions/reference/api (Chrome 125+).

declare namespace chrome {
  export interface ChromeEvent<Listener extends (...args: never[]) => unknown> {
    addListener(listener: Listener): void
    removeListener(listener: Listener): void
    hasListener(listener: Listener): boolean
  }

  export namespace runtime {
    const id: string
    const lastError: { message?: string } | undefined
    interface Manifest {
      readonly version: string
      readonly name: string
    }
    interface MessageSender {
      readonly id?: string
      readonly url?: string
      readonly origin?: string
      readonly frameId?: number
      readonly documentId?: string
      readonly tab?: tabs.Tab
    }
    interface Port {
      readonly name: string
      readonly sender?: MessageSender
      postMessage(message: unknown): void
      disconnect(): void
      readonly onMessage: ChromeEvent<(message: unknown, port: Port) => void>
      readonly onDisconnect: ChromeEvent<(port: Port) => void>
    }
    interface InstalledDetails {
      readonly reason: "install" | "update" | "chrome_update" | "shared_module_update"
      readonly previousVersion?: string
    }
    function getURL(path: string): string
    function getManifest(): Manifest
    function getPlatformInfo(): Promise<{ os: string; arch: string }>
    function openOptionsPage(): Promise<void>
    function reload(): void
    function sendMessage(message: unknown): Promise<unknown>
    function connect(info: { name: string }): Port
    const onInstalled: ChromeEvent<(details: InstalledDetails) => void>
    const onStartup: ChromeEvent<() => void>
    const onConnect: ChromeEvent<(port: Port) => void>
    const onMessage: ChromeEvent<
      (message: unknown, sender: MessageSender, sendResponse: (response?: unknown) => void) => boolean | undefined
    >
  }

  export namespace storage {
    interface StorageChange {
      readonly oldValue?: unknown
      readonly newValue?: unknown
    }
    interface StorageArea {
      get(keys?: string | string[] | null): Promise<Record<string, unknown>>
      set(items: Record<string, unknown>): Promise<void>
      remove(keys: string | string[]): Promise<void>
    }
    const local: StorageArea
    const session: StorageArea
    const onChanged: ChromeEvent<(changes: Record<string, StorageChange>, areaName: string) => void>
  }

  export namespace tabs {
    const TAB_ID_NONE: number
    interface Tab {
      readonly id?: number
      readonly windowId: number
      readonly index: number
      readonly url?: string
      readonly pendingUrl?: string
      readonly title?: string
      readonly groupId: number
      readonly pinned: boolean
      readonly active: boolean
      readonly incognito: boolean
      readonly discarded: boolean
      readonly status?: "unloaded" | "loading" | "complete"
      readonly openerTabId?: number
      readonly audible?: boolean
      readonly lastAccessed?: number
    }
    interface CreateProperties {
      url?: string
      active?: boolean
      windowId?: number
      index?: number
      openerTabId?: number
    }
    interface UpdateProperties {
      url?: string
      active?: boolean
      muted?: boolean
      autoDiscardable?: boolean
    }
    interface ChangeInfo {
      readonly status?: "unloaded" | "loading" | "complete"
      readonly url?: string
      readonly groupId?: number
      readonly discarded?: boolean
    }
    interface GroupOptions {
      tabIds: number | number[]
      groupId?: number
      createProperties?: { windowId?: number }
    }
    function create(properties: CreateProperties): Promise<Tab>
    function get(tabId: number): Promise<Tab>
    function captureVisibleTab(windowId: number, options: { format: "jpeg"; quality: number }): Promise<string>
    function update(tabId: number, properties: UpdateProperties): Promise<Tab | undefined>
    function remove(tabIds: number | number[]): Promise<void>
    function query(info: { active?: boolean; windowId?: number; groupId?: number; currentWindow?: boolean; url?: string | string[] }): Promise<Tab[]>
    function group(options: GroupOptions): Promise<number>
    function ungroup(tabIds: number | number[]): Promise<void>
    function sendMessage(tabId: number, message: unknown, options?: { frameId?: number }): Promise<unknown>
    const onRemoved: ChromeEvent<(tabId: number, info: { windowId: number; isWindowClosing: boolean }) => void>
    const onUpdated: ChromeEvent<(tabId: number, change: ChangeInfo, tab: Tab) => void>
    const onActivated: ChromeEvent<(info: { tabId: number; windowId: number }) => void>
    const onAttached: ChromeEvent<(tabId: number, info: { newWindowId: number }) => void>
    const onReplaced: ChromeEvent<(addedTabId: number, removedTabId: number) => void>
  }

  export namespace tabGroups {
    const TAB_GROUP_ID_NONE: number
    type Color = "grey" | "blue" | "red" | "yellow" | "green" | "pink" | "purple" | "cyan" | "orange"
    interface TabGroup {
      readonly id: number
      readonly windowId: number
      readonly title?: string
      readonly collapsed: boolean
      readonly color: Color
    }
    const onRemoved: ChromeEvent<(group: TabGroup) => void>
    function get(groupId: number): Promise<TabGroup>
    function move(groupId: number, properties: { index: number }): Promise<TabGroup>
    function query(info: { windowId?: number; title?: string }): Promise<TabGroup[]>
    function update(groupId: number, properties: { title?: string; collapsed?: boolean; color?: Color }): Promise<TabGroup | undefined>
  }

  export namespace windows {
    const WINDOW_ID_NONE: number
    interface Window {
      readonly id?: number
      readonly focused: boolean
      readonly state?: "normal" | "minimized" | "maximized" | "fullscreen" | "locked-fullscreen"
      readonly type?: "normal" | "popup" | "panel" | "app" | "devtools"
      readonly tabs?: tabs.Tab[]
    }
    function create(data: { url?: string; focused?: boolean; type?: "normal" | "popup"; state?: "normal" | "minimized" }): Promise<Window | undefined>
    function get(windowId: number): Promise<Window>
    function getLastFocused(filter: { windowTypes: ["normal"] }): Promise<Window>
    function getAll(filter?: { windowTypes?: Array<"normal" | "popup" | "panel" | "app" | "devtools"> }): Promise<Window[]>
    function update(
      windowId: number,
      info: { focused?: boolean; state?: "normal" | "minimized" | "maximized" | "fullscreen" },
    ): Promise<Window>
    const onRemoved: ChromeEvent<(windowId: number) => void>
  }

  export namespace _debugger {
    interface Debuggee {
      tabId?: number
      sessionId?: string
    }
    type DetachReason = "target_closed" | "canceled_by_user"
    function attach(target: Debuggee, requiredVersion: string): Promise<void>
    function detach(target: Debuggee): Promise<void>
    function sendCommand(target: Debuggee, method: string, params?: Record<string, unknown>): Promise<unknown>
    const onEvent: ChromeEvent<(source: Debuggee, method: string, params?: unknown) => void>
    const onDetach: ChromeEvent<(source: Debuggee, reason: DetachReason) => void>
  }
  export { _debugger as debugger }

  export namespace action {
    function setBadgeText(details: { tabId?: number; text: string }): Promise<void>
    function setBadgeBackgroundColor(details: { tabId?: number; color: string }): Promise<void>
    function setBadgeTextColor(details: { tabId?: number; color: string }): Promise<void>
    function setTitle(details: { tabId?: number; title: string }): Promise<void>
    const onClicked: ChromeEvent<(tab: tabs.Tab) => void>
  }

  export namespace alarms {
    interface Alarm {
      readonly name: string
    }
    function create(name: string, info: { periodInMinutes?: number; delayInMinutes?: number }): Promise<void>
    function clear(name: string): Promise<boolean>
    const onAlarm: ChromeEvent<(alarm: Alarm) => void>
  }

  export namespace webNavigation {
    interface CreatedNavigationTargetDetails {
      readonly sourceTabId: number
      readonly sourceFrameId: number
      readonly tabId: number
      readonly url: string
    }
    interface CommittedDetails {
      readonly tabId: number
      readonly frameId: number
      readonly url: string
      readonly documentLifecycle?: string
    }
    const onCreatedNavigationTarget: ChromeEvent<(details: CreatedNavigationTargetDetails) => void>
    interface ErrorOccurredDetails {
      readonly tabId: number
      readonly frameId: number
      readonly url: string
      readonly error: string
    }
    const onCommitted: ChromeEvent<(details: CommittedDetails) => void>
    const onErrorOccurred: ChromeEvent<(details: ErrorOccurredDetails) => void>
  }

  export namespace webRequest {
    type ResourceType =
      | "main_frame"
      | "sub_frame"
      | "stylesheet"
      | "script"
      | "image"
      | "font"
      | "object"
      | "xmlhttprequest"
      | "ping"
      | "csp_report"
      | "media"
      | "websocket"
      | "webbundle"
      | "other"
    interface RequestFilter {
      urls: string[]
      types?: ResourceType[]
      tabId?: number
    }
    interface RequestDetails {
      readonly requestId: string
      readonly tabId: number
      readonly type: ResourceType
      readonly url: string
    }
    interface RequestEvent {
      addListener(listener: (details: RequestDetails) => undefined, filter: RequestFilter): void
      removeListener(listener: (details: RequestDetails) => undefined): void
    }
    const onBeforeRequest: RequestEvent
    const onCompleted: RequestEvent
    const onErrorOccurred: RequestEvent
  }

  export namespace scripting {
    interface InjectionTarget {
      tabId: number
      frameIds?: number[]
      documentIds?: string[]
      allFrames?: boolean
    }
    interface InjectionResult<Result> {
      readonly documentId: string
      readonly frameId: number
      readonly result?: Result
    }
    function executeScript(injection: {
      target: InjectionTarget
      files: string[]
      injectImmediately?: boolean
    }): Promise<unknown[]>
    function executeScript<Result, Args extends unknown[] = []>(injection: {
      target: InjectionTarget
      args?: Args
      func: (...args: Args) => Result
      injectImmediately?: boolean
    }): Promise<InjectionResult<Awaited<Result>>[]>
  }

  export namespace offscreen {
    function createDocument(parameters: { url: string; reasons: "USER_MEDIA"[]; justification: string }): Promise<void>
    function closeDocument(): Promise<void>
  }

  export namespace tabCapture {
    function getMediaStreamId(options: { targetTabId: number }): Promise<string>
  }

  export namespace notifications {
    function create(
      id: string,
      options: { type: "basic"; iconUrl: string; title: string; message: string; priority?: number },
    ): Promise<string>
    function clear(id: string): Promise<boolean>
    const onClicked: ChromeEvent<(notificationId: string) => void>
  }
}

interface NavigatorUABrandVersion {
  readonly brand: string
  readonly version: string
}

interface Navigator {
  readonly userAgentData?: { readonly brands: readonly NavigatorUABrandVersion[]; readonly platform: string }
  readonly brave?: { isBrave(): Promise<boolean> }
}
