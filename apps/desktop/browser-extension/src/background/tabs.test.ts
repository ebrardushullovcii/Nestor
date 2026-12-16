import { afterEach, expect, test, vi } from "vitest"
import { decodeSettings, mergeSettings, DEFAULT_SETTINGS } from "../shared/state"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

function browser(options: { window?: number; separateWindow?: boolean }) {
  let normal = options.window
  let next = 10
  const groups = new Map<number, { id: number; windowId: number; title: string }>()
  const tabs = new Map<number, { id: number; windowId: number; active: boolean; url: string; groupId: number; pinned?: boolean; index?: number }>()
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
  const remove = vi.fn(() => Promise.resolve())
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
      getLastFocused: () => Promise.resolve(normal ? { id:normal } : undefined),
      getAll: () => Promise.resolve(normal ? [{id:normal}] : []),
    },
    tabs: {
      query: ({windowId, active}: {windowId: number; active?: boolean}) =>
        Promise.resolve([...tabs.values()].filter(tab => tab.windowId === windowId && (active === undefined || tab.active === active))),
      create, group, remove, get:(id:number)=>Promise.resolve(tabs.get(id)),
      update: tabUpdate, onActivated, onRemoved:event(), onReplaced:event(),
    },
    tabGroups: { move, TAB_GROUP_ID_NONE: -1, get: (id: number) => Promise.resolve({id, collapsed: true}), query: ({title}: {title:string}) => Promise.resolve([...groups.values()].filter(group => group.title === title)), update },
  })
  return {move,groups,create,createWindow,group,remove,update,windowUpdate,tabs,onActivated,onCreatedNavigationTarget,tabUpdate}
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
