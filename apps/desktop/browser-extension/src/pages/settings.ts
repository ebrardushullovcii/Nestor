// Settings: connection status and re-pairing, the names Nestor shows for this browser, and how Nestor's tabs open.

import {
  bindCodeInput,
  byId,
  codeIsComplete,
  connectClient,
  describeState,
  linkedCode,
  renderStatusBadge,
  show,
} from "./client";
import type { CompanionStatus } from "../shared/state";

const client = connectClient();
const badge = byId("status-badge", HTMLElement);
const statusDetail = byId("status-detail", HTMLElement);
const facts = byId("connection-facts", HTMLElement);
const factBrowser = byId("fact-browser", HTMLElement);
const factPort = byId("fact-port", HTMLElement);
const factNestor = byId("fact-nestor", HTMLElement);
const factTabs = byId("fact-tabs", HTMLElement);
const reconnectButton = byId("reconnect", HTMLButtonElement);
const disconnectButton = byId("disconnect", HTMLButtonElement);
const repairToggle = byId("repair-toggle", HTMLButtonElement);
const pairForm = byId("pair-form", HTMLFormElement);
const pairInput = byId("pair-code", HTMLInputElement);
const pairButton = byId("pair-button", HTMLButtonElement);
const pairMessage = byId("pair-message", HTMLElement);
const identityForm = byId("identity-form", HTMLFormElement);
const browserLabel = byId("browser-label", HTMLInputElement);
const profileLabel = byId("profile-label", HTMLInputElement);
const identitySaved = byId("identity-saved", HTMLElement);
const separateWindow = byId("separate-window", HTMLInputElement);
const muteTabs = byId("mute-tabs", HTMLInputElement);
const version = byId("version", HTMLElement);

let editingIdentity = false;
let pairing = false;
let lastStatus: CompanionStatus | undefined;

bindCodeInput(pairInput);

function setPairMessage(text: string, tone: "ok" | "error" | "info"): void {
  pairMessage.textContent = text;
  pairMessage.dataset.tone = tone;
  show(pairMessage, text.length > 0);
}

function render(status: CompanionStatus): void {
  lastStatus = status;
  renderStatusBadge(badge, status);
  statusDetail.textContent = describeState(status).detail;
  const connected = status.state === "connected";
  show(facts, status.paired || connected);
  factBrowser.textContent = status.browserName ?? "—";
  factPort.textContent =
    status.port === null ? "—" : `127.0.0.1:${status.port}`;
  factNestor.textContent = status.relayVersion ?? "—";
  factTabs.textContent = String(status.activeTabs);
  show(disconnectButton, status.paired || connected);
  show(repairToggle, status.paired || connected);
  // Unpaired: the code field is the main action. Paired: it stays behind "Pair again".
  if (!status.paired && !connected) show(pairForm, true);
  version.textContent = `Version ${status.extensionVersion}`;
  if (!editingIdentity) {
    browserLabel.value = status.settings.browserLabel;
    browserLabel.placeholder = status.detectedBrowser;
    profileLabel.value = status.settings.profileLabel;
  }
  separateWindow.checked = status.settings.separateWindow;
  muteTabs.checked = status.settings.muteTabs;
}

async function submitCode(code: string): Promise<void> {
  if (pairing) return;
  if (!codeIsComplete(code)) {
    setPairMessage(
      "Type the 8-character connection code Nestor shows, like K7QD-3MZP.",
      "error",
    );
    return;
  }
  pairing = true;
  pairButton.disabled = true;
  setPairMessage("Checking the code with Nestor…", "info");
  const result = await client.pair(code);
  pairing = false;
  pairButton.disabled = false;
  setPairMessage(result.message, result.ok ? "ok" : "error");
  if (result.ok) {
    pairInput.value = "";
    if (lastStatus?.paired) show(pairForm, false);
  }
}

pairForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void submitCode(pairInput.value);
});

repairToggle.addEventListener("click", () => {
  show(pairForm, pairForm.hidden);
  if (!pairForm.hidden) pairInput.focus();
});

reconnectButton.addEventListener("click", () =>
  client.send({ type: "reconnect" }),
);

disconnectButton.addEventListener("click", () => {
  const ok = confirm(
    "Disconnect this browser from Nestor? Nestor lets go of its tabs here, and you'll need to set it up again in Nestor.",
  );
  if (ok) client.send({ type: "disconnect" });
});

for (const field of [browserLabel, profileLabel]) {
  field.addEventListener("focus", () => {
    editingIdentity = true;
  });
  field.addEventListener("blur", () => {
    editingIdentity = false;
  });
}

identityForm.addEventListener("submit", (event) => {
  event.preventDefault();
  client.saveSettings({
    browserLabel: browserLabel.value,
    profileLabel: profileLabel.value,
  });
  editingIdentity = false;
  show(identitySaved, true);
  setTimeout(() => show(identitySaved, false), 2_000);
});

separateWindow.addEventListener("change", () =>
  client.saveSettings({ separateWindow: separateWindow.checked }),
);
muteTabs.addEventListener("change", () =>
  client.saveSettings({ muteTabs: muteTabs.checked }),
);

client.onStatus(render);

const linked = linkedCode();
if (linked) {
  show(pairForm, true);
  pairInput.value = linked;
  void submitCode(linked);
}
