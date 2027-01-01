import { isVerificationCodeControl } from "@nestor/contracts";

import type { CustomComboboxState } from "../controls/custom-combobox-state";

import type { CompanionTab } from "./companion-tab";
import { APPLY_PAGE_SELECTORS } from "../page-mechanics/observation/selectors";

import { applyObservedControlEnrichment } from "../page-mechanics/observation/observed-controls";
import type { FrameWorld } from "./tab/tab-state";

import { APPLICATION_FINAL_CONTROL_SELECTOR } from "../sending/submission-hands/read-form";
import { type Snapshot, reader } from "./page/capture-document";

async function captureFrame(tab: CompanionTab, world: FrameWorld) {
  const roots: string[] = [];
  try {
    for (const backendNodeId of world.closedRoots) {
      const { node } = await tab.send<{
        node: { backendNodeId: number; shadowRootType: string };
      }>("DOM.describeNode", { backendNodeId }, world.sessionId);
      if (node.shadowRootType === "closed")
        roots.push(await tab.resolve(world, node.backendNodeId));
    }
    const snapshot = await tab.call<Snapshot>(
      world,
      reader,
      [APPLY_PAGE_SELECTORS, APPLICATION_FINAL_CONTROL_SELECTOR, world.prefix],
      roots,
    );
    const { page, native, customEntries, heldEntries } = snapshot;
    const customStates = new Map<number, CustomComboboxState>();
    for (const [index, state] of customEntries) {
      if (state) customStates.set(index, state);
    }
    const held = new Map<number, string[]>(
      heldEntries.flatMap(([index, items]) =>
        items ? [[index, items] as [number, string[]]] : [],
      ),
    );
    page.controls = applyObservedControlEnrichment(
      page.controls,
      customStates,
      held,
    );
    for (const control of page.controls)
      if (
        control.inputType === "password" ||
        isVerificationCodeControl(control)
      ) {
        control.value = "";
        tab.secretRefs.add(control.ref!);
      }
    for (const entry of [
      ...page.controls,
      ...page.actions,
      ...page.links,
      ...page.clickables,
    ])
      tab.refs.set(entry.ref!, world);
    for (const entry of native) tab.refs.set(entry.binding, world);
    return snapshot;
  } finally {
    await Promise.all(roots.map((root) => tab.release(world, root)));
  }
}

export async function captureTab(tab: CompanionTab) {
  const [main, ...frames] = await tab.refreshFrames({
    includeClosedRoots: true,
  });
  if (!main) throw new Error("Application page is unavailable.");
  const snapshot = await captureFrame(tab, main);
  const { page } = snapshot;
  tab.url = page.url ?? "";
  tab.title = page.title ?? "";
  page.networkMutationCount = tab.network.mutations;
  page.pageMessages = [...tab.messages];
  if (frames.length) page.embeddedFrames = [];
  for (const frame of frames) {
    const box = await tab.ownerBox(frame).catch(() => null);
    const child = await captureFrame(tab, frame).catch(() => null);
    const url = URL.parse(child?.page.url ?? frame.url);
    const owner = {
      origin: url?.origin ?? "null",
      pathname: url?.pathname ?? "",
    };
    page.embeddedFrames!.push({
      origin: owner.origin,
      name: frame.name,
      width: box?.width ?? 0,
      height: box?.height ?? 0,
      crossOrigin: owner.origin !== URL.parse(tab.url)?.origin,
      readable: !!child,
      controlCount: child?.page.controls.length ?? 0,
      actionCount: child?.page.actions.length ?? 0,
    });
    if (!child) continue;
    for (const group of [
      "controls",
      "actions",
      "links",
      "clickables",
    ] as const) {
      for (const entry of child.page[group]) entry.frame = owner;
    }
    page.controls.push(...child.page.controls);
    page.actions.push(...child.page.actions);
    page.links.push(...child.page.links);
    page.clickables.push(...child.page.clickables);
    page.headings.push(...child.page.headings);
    page.validationErrors.push(...child.page.validationErrors);
    page.summaryRows?.push(
      ...(child.page.summaryRows ?? []).map((row) => ({
        ...row,
        frame: owner,
      })),
    );
    page.bodyText += "\n" + child.page.bodyText;
    page.loading ||= child.page.loading;
    page.stepLabel ??= child.page.stepLabel;
  }
  const heldInSubmittingForm = new Set<string>();
  const selectionList = [...tab.selections.values()];
  for (const control of page.controls) {
    if (!control.upload) continue;
    const direct = control.ref ? tab.selections.get(control.ref) : undefined;
    const directMatches =
      direct &&
      (!control.upload.fileName ||
        (direct.name === control.upload.fileName &&
          direct.size === control.upload.fileSize));
    const heldMatches =
      !directMatches && control.upload.fileName
        ? selectionList.filter(
            (file) =>
              file.name === control.upload?.fileName &&
              file.size === control.upload?.fileSize,
          )
        : [];
    const holders =
      heldMatches.length === 1
        ? page.controls.filter(
            (other) =>
              other.upload?.fileName === control.upload?.fileName &&
              other.upload?.fileSize === control.upload?.fileSize,
          )
        : [];
    const selected =
      (directMatches ? direct : undefined) ??
      (heldMatches.length === 1 && holders.length === 1
        ? heldMatches[0]
        : undefined);
    if (selected) {
      control.upload.selectedFileName = selected.name;
      control.upload.selectedFileSize = selected.size;
      const evidence = tab.network.uploadEvidence(selected);
      if (evidence) {
        control.upload.network = evidence.network;
        control.upload.requests = evidence.requests;
      } else if (
        control.upload.formSubmits === true &&
        control.upload.fileName === selected.name &&
        control.upload.fileSize === selected.size
      ) {
        heldInSubmittingForm.add(`${selected.name}\0${selected.size}`);
      }
    }
  }
  if (selectionList.length) {
    // Report observed upload carrier outcomes when present; omit synthetic
    // "unconfirmed" only when a native submitting <form> holds the exact file
    // with no separate async upload request (matching Playwright's ledger).
    const uploads = selectionList.flatMap((file) => {
      const evidence = tab.network.uploadEvidence(file);
      if (evidence) return [{ fileName: file.name, network: evidence.network }];
      if (heldInSubmittingForm.has(`${file.name}\0${file.size}`)) return [];
      return [{ fileName: file.name, network: "unconfirmed" as const }];
    });
    if (uploads.length) page.uploads = uploads;
  }
  tab.check();
  return snapshot;
}
