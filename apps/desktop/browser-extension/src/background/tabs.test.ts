import { afterEach, expect, test, vi } from "vitest"
import { decodeSettings, mergeSettings, DEFAULT_SETTINGS } from "../shared/state"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

function browser(options: { window?: number; separateWindow?: boolean; state?: "fullscreen" | "minimized" }) {
  let normal = options.window
  let next = 10
  const groups = new Map<number, { id: number; windowId: number; title: string }>()
  const tabs = new Map<number, { id: number; windowId: number; active: boolean; url: string; title?: string; groupId: number; pinned?: boolean; index?: number }>()
  const createWindow = vi.fn(async () => {
    await Promise.resolve()
    const id = 81
    normal = id
    const starter = { id: 1, windowId: id, active: false, url: "about:blank", groupId: -1 }
    tabs.set(1, starter)
    // A blank tab opened by the person is never eligible for cleanup.
    tabs.set(2, { ...starter, id: 2 })
    return { id, tabs: [starter] }
  })
  const create = vi.fn(({ windowId, active }: {windowId: number; active: boolean}) => {
    const id = next++
    const tab = { id, windowId, index: tabs.size, active, groupId: -1, url: "about:blank" }
    tabs.set(id, tab)
    return Promise.resolve(tab)
  })
  const group = vi.fn(({ groupId, tabIds }: {groupId?: number; tabIds: number[]}) => {
    const id = groupId ?? groups.size + 42
    for (const tabId of tabIds) tabs.get(tabId)!.groupId = id
    return Promise.resolve(id)
  })
  const ungroup = vi.fn((ids: number[]) => {
    for (const id of ids) tabs.get(id)!.groupId = -1
    return Promise.resolve()
  })
  const remove = vi.fn((id: number) => {
    tabs.delete(id)
    return Promise.resolve()
  })
  const update = vi.fn((id: number, input: {title:string}) => {
    groups.set(id, {id,windowId:normal!, title:input.title})
    return Promise.resolve()
  })
  const move = vi.fn((groupId: number, { index }: { index: number }) => {
    const strip = [...tabs.values()].sort((a, b) => (a.index ?? Infinity) - (b.index ?? Infinity))
    const next = strip.filter(tab => tab.groupId !== groupId)
    next.splice(index, 0, ...strip.filter(tab => tab.groupId === groupId))
    next.forEach((tab, position) => { tab.index = position })
    return Promise.resolve(groups.get(groupId))
  })
  const windowUpdate = vi.fn()
  const event = () => ({addListener: vi.fn(), removeListener: vi.fn()})
  const onActivated = event()
  const onCreatedNavigationTarget = event()
  const tabUpdate = vi.fn((id:number, input: {active?: boolean}) => {
    if (input.active) for (const tab of tabs.values()) tab.active = tab.id === id
    return Promise.resolve(tabs.get(id))
  })
  vi.stubGlobal("chrome", {
    storage: {
      session: { get: () => Promise.resolve({}), set: () => Promise.resolve() },
      local: { get: () => Promise.resolve({"nestorCompanion.settings": options}) },
    },
    webNavigation: { onCreatedNavigationTarget, onCommitted: event(), onErrorOccurred: event() },
    windows: {
      onRemoved: event(),
      create: createWindow, get: (id: number) => Promise.resolve({id}), update: windowUpdate,
      getLastFocused: () => Promise.resolve(normal ? { id:normal, state: options.state } : undefined),
      getAll: () => Promise.resolve(normal ? [{id:normal}] : []),
    },
    tabs: {
      query: ({windowId, active}: {windowId: number; active?: boolean}) =>
        Promise.resolve([...tabs.values()].filter(tab => tab.windowId === windowId && (active === undefined || tab.active === active))),
      create, group, ungroup, remove, get:(id:number)=>Promise.resolve(tabs.get(id)),
      update: tabUpdate, onActivated, onRemoved:event(), onReplaced:event(),
    },
    tabGroups: { move, onRemoved: event(), TAB_GROUP_ID_NONE: -1, get: (id: number) => Promise.resolve({id, collapsed: true}), query: ({title}: {title:string}) => Promise.resolve([...groups.values()].filter(group => group.title === title)), update },
  })
  return {move,groups,create,createWindow,group,ungroup,remove,update,windowUpdate,tabs,onActivated,onCreatedNavigationTarget,tabUpdate}
}

test("a burst of searches opens a single collapsed group without focusing or adding windows",async () => {
  const host=browser({window:71})
  const {createTab}=await import("./tabs")
  await Promise.all(Array.from({length:12},()=>createTab({})))
  expect(host.createWindow).not.toHaveBeenCalled()
  expect(host.create).toHaveBeenCalledTimes(12)
  expect(host.update).toHaveBeenCalledExactlyOnceWith(42,{title:"Nestor",color:"blue",collapsed:true})
  expect([...host.tabs.values()].every(tab=>!tab.active && tab.windowId===71 && tab.groupId===42)).toBe(true)
  expect(host.remove).not.toHaveBeenCalled()
  expect(host.windowUpdate).not.toHaveBeenCalled()
})

test("when the profile has no normal window workers share one opened in the background",async () => {
  const host=browser({})
  const {createTab}=await import("./tabs")
  await Promise.all(Array.from({length:8},()=>createTab({})))
  await createTab({})
  expect(host.createWindow).toHaveBeenCalledExactlyOnceWith({focused:false,type:"normal"})
  expect(host.update).toHaveBeenCalledOnce()
  expect(host.remove).not.toHaveBeenCalled()
})

test("a saved separate-window preference shares one window and only removes its own starter",async () => {
  expect(decodeSettings({}).separateWindow).toBe(false)
  const settings=mergeSettings(DEFAULT_SETTINGS,{separateWindow:true})
  const host=browser({window:71,...settings})
  const {createTab}=await import("./tabs")
  await Promise.all(Array.from({length:8},()=>createTab({})))
  await createTab({})
  expect(host.createWindow).toHaveBeenCalledExactlyOnceWith({url:"about:blank",focused:false,type:"normal"})
  expect(host.remove).toHaveBeenCalledExactlyOnceWith(1)
  expect(host.group).not.toHaveBeenCalled()
})

test.each([false, true])("a background site's popup returns to the prior tab unless the person moved on (%s)",async (movedOn) => {
  const host = browser({window: 71})
  const {createTab,installTabListeners,rememberPopupGroup}=await import("./tabs")
  installTabListeners(vi.fn())
  const original = {id: 1, windowId:71, groupId:-1, active:true, url:"about:blank"}
  host.tabs.set(1,original)
  const {tabId}=await createTab({})
  const activated = host.onActivated.addListener.mock.calls[0]![0] as (e: {tabId:number;windowId:number}) => void
  const opened = host.onCreatedNavigationTarget.addListener.mock.calls[0]![0] as (e: {sourceTabId:number;tabId:number;url:string}) => void
  await rememberPopupGroup(tabId)
  original.active = false
  const url = "https://jobs.example.test/account"
  host.tabs.set(50,{...original,id:50,url,active:true})
  activated({tabId:50,windowId:71})
  opened({sourceTabId:tabId,tabId:50,url})
  if(movedOn) {
    host.tabs.set(51,{...original,id:51,active:true})
    host.tabs.get(50)!.active=false
    activated({tabId:51,windowId:71})
  }
  await vi.waitFor(()=>expect(host.tabs.get(50)?.groupId).toBe(42))
  expect(host.tabs.get(movedOn ? 51 : 1)?.active).toBe(true)
  expect(host.tabs.get(50)?.active).toBe(false)
  expect(host.update).toHaveBeenCalledWith(42,{collapsed:true})
  expect(host.windowUpdate).not.toHaveBeenCalled()
  expect(host.createWindow).not.toHaveBeenCalled()
  expect(host.remove).not.toHaveBeenCalled()
})

test("late creates can reclaim only inactive unclaimed Nestor tabs", async () => {
  const host = browser({window:71})
  const {createTab,discardUnclaimedTab} = await import("./tabs")
  const {tabId} = await createTab({})
  host.tabs.set(91, {id:91,active:false,groupId:-1,windowId:71,url:"about:blank"})
  expect(await discardUnclaimedTab(91)).toBe(false)
  host.tabs.get(tabId)!.active = true
  expect(await discardUnclaimedTab(tabId)).toBe(false)
  host.tabs.get(tabId)!.active = false
  expect(await discardUnclaimedTab(tabId)).toBe(true)
  expect(host.remove).toHaveBeenCalledExactlyOnceWith(tabId)
})

test.each([0, 2])("places one collapsed group before regular tabs after %i pins, preserving the selected tab", async (pins) => {
  const host = browser({window: 71})
  const { createTab } = await import("./tabs")
  for (let i = 0; i < pins + 2; i++) {
    host.tabs.set(i, {id:i, index:i, pinned:i<pins, windowId:71, active:i===pins, groupId:-1, url:"about:blank"})
  }
  await Promise.all([createTab({}), createTab({}), createTab({})])
  expect(host.move).toHaveBeenCalledExactlyOnceWith(42, {index: pins})
  expect(host.tabs.get(10)?.index).toBe(pins)
  expect(host.tabs.get(pins)?.active).toBe(true)
  expect(host.update).toHaveBeenCalledExactlyOnceWith(42, {title:"Nestor", color:"blue", collapsed:true})
  // A group left on the right from a previous run returns on the next join.
  const previous = [...host.tabs.values()].sort((a,b) => a.index! - b.index!)
  previous.filter(tab => !tab.pinned && tab.groupId === -1).forEach((tab, i) => {tab.index = pins + i})
  previous.filter(tab => tab.groupId === 42).forEach((tab, i) => {tab.index = pins + 2 + i})
  await createTab({})
  expect(host.move).toHaveBeenCalledTimes(2)
  expect(host.tabUpdate.mock.calls.some(([, update]) => update.active)).toBe(false)
  expect(host.windowUpdate).not.toHaveBeenCalled()
})

test("does not move or append to the person's own group with the same name", async () => {
  const host = browser({window: 71})
  const { createTab } = await import("./tabs")
  host.groups.set(85, {id:85, title:"Nestor", windowId:71})
  host.tabs.set(1, {id:1, index:0, windowId:71, active:true, groupId:85, url:"about:blank"})
  await createTab({})
  await createTab({})
  expect(host.tabs.get(1)?.groupId).toBe(85)
  expect(host.tabs.get(10)?.groupId).toBe(43)
  expect(host.tabs.get(11)?.groupId).toBe(43)
  expect(host.move).toHaveBeenCalledExactlyOnceWith(43, {index: 0})
})

test("named tasks also belong to the left of the person's current tab", async () => {
  const host = browser({window: 71})
  host.tabs.set(1, {id:1, index:0, windowId:71, active:true, groupId:-1, url:"about:blank"})
  const {createTab} = await import("./tabs")
  await createTab({group:"Study"})
  expect(host.move).toHaveBeenCalledExactlyOnceWith(42, {index:0})
  expect(host.tabs.get(1)?.active).toBe(true)
})

test.each(["fullscreen", "minimized"] as const)(
  "keeps a %s window unchanged and dissolves its group before cleanup", async state => {
    const host = browser({window: 71, state})
    host.tabs.set(1, {id:1, index:0, windowId:71, active:true, groupId:-1, url:"about:blank"})
    const {createTab, removeTab} = await import("./tabs")
    const first = await createTab({})
    const second = await createTab({})
    expect(host.move).toHaveBeenCalledExactlyOnceWith(42, {index:0})
    await removeTab(first.tabId)
    await removeTab(second.tabId)
    expect(host.ungroup.mock.calls).toEqual([[[first.tabId]], [[second.tabId]]])
    expect(host.ungroup.mock.invocationCallOrder[1]).toBeLessThan(host.remove.mock.invocationCallOrder[1]!)
    expect(host.createWindow).not.toHaveBeenCalled()
    expect(host.windowUpdate).not.toHaveBeenCalled()
    expect(host.create.mock.calls.every(([options]) => !options.active)).toBe(true)
    expect(host.tabUpdate.mock.calls.some(([, options]) => options.active)).toBe(false)
    expect(host.tabs.get(1)?.active).toBe(true)
  },
)

test("manual handoffs are tracked for closure only, outside automatic tab management", async () => {
  const host = browser({window:71})
  const {createTab, isOwned, removeTab, groupTab, ungroupTab, discardUnclaimedTab} = await import("./tabs")
  const {tabId} = await createTab({personalHandoff:true, group:false, separateWindow:false})
  expect(await isOwned(tabId)).toBe(false)
  expect(await discardUnclaimedTab(tabId)).toBe(false)
  await groupTab(tabId)
  await ungroupTab(tabId)
  expect(host.ungroup).not.toHaveBeenCalled()
  await removeTab(tabId)
  expect(host.remove).not.toHaveBeenCalled()
  expect(host.tabUpdate).not.toHaveBeenCalled()
  expect(host.group).not.toHaveBeenCalled()
})

test("a group shared with a person's tab is left alone on join and cleanup", async () => {
  const host = browser({window:71})
  const {createTab, removeTab} = await import("./tabs")
  const first = await createTab({})
  host.tabs.set(1, {id:1, index:1, windowId:71, active:true, groupId:42, url:"about:blank"})
  const next = await createTab({})
  expect(host.tabs.get(next.tabId)?.groupId).not.toBe(42)
  await removeTab(1)
  await removeTab(first.tabId)
  expect(host.ungroup).not.toHaveBeenCalled()
  expect(host.remove).toHaveBeenCalledExactlyOnceWith(first.tabId)
  expect(host.tabs.get(1)).toMatchObject({active:true, groupId:42})
})

test("a separate window keeps the person's selection during subsequent tasks", async () => {
  const host = browser({window:71, separateWindow:true})
  const {createTab} = await import("./tabs")
  await createTab({})
  host.tabs.get(2)!.active = true
  const next = await createTab({})
  expect(host.tabs.get(next.tabId)).toMatchObject({windowId:81, active:false})
  expect(host.tabs.get(2)?.active).toBe(true)
  expect(host.windowUpdate).not.toHaveBeenCalled()
  expect(host.createWindow).toHaveBeenCalledOnce()
})

test("focusTab activates the tab, unminimizes minimized windows, and returns window title metadata", async () => {
  const host = browser({window:71, state:"minimized"})
  host.tabs.set(15, {id:15, windowId:71, active:false, url:"https://jobs.example.test/apply", title:"Apply - Acme", groupId:42})
  ;(chrome.windows as unknown as { get: ReturnType<typeof vi.fn> }).get = vi.fn().mockResolvedValue({id:71, focused:false, state:"minimized"})
  const {focusTab} = await import("./tabs")
  await expect(focusTab(15)).resolves.toEqual({windowId:71, title:"Apply - Acme"})
  expect(host.tabs.get(15)?.active).toBe(true)
  expect(host.windowUpdate).toHaveBeenCalledWith(71, {focused:true, state:"normal"})
})
