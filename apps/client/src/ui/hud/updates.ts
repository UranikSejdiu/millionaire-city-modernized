import { playUiSound } from "../../gui/button";
import type { UiContext } from "../context";

interface UpdateBridge {
  getStatus(): string;
  check(): void;
  download(): void;
  install(): void;
}

interface UpdateStatus {
  version?: string;
  latest?: string;
  preview?: boolean;
  state?: string;
  message?: string;
  progress?: number;
  notes?: string;
  size?: number;
}

export function createUpdates(ctx: UiContext): { dialog: HTMLDialogElement; show(): void } | undefined {
  const bridge = (window as Window & { MillionaireCityUpdates?: UpdateBridge }).MillionaireCityUpdates;
  if (!bridge) return;

  const dialog = document.createElement("dialog");
  dialog.className = "mc-game-settings mc-update-dialog";
  dialog.setAttribute("aria-labelledby", "mc-update-title");
  const title = document.createElement("h2");
  title.id = "mc-update-title";
  title.textContent = "Game updates";

  const content = document.createElement("div");
  content.className = "mc-settings-content";
  const version = document.createElement("p");
  const message = document.createElement("p");
  message.setAttribute("role", "status");
  const progress = document.createElement("progress");
  progress.max = 100;
  progress.setAttribute("aria-label", "Update download");
  progress.hidden = true;
  const details = document.createElement("details");
  details.hidden = true;
  const summary = document.createElement("summary");
  summary.textContent = "Release notes";
  const notes = document.createElement("div");
  notes.className = "mc-update-notes";
  details.append(summary, notes);
  content.append(version, message, progress, details);

  const actions = document.createElement("div");
  actions.className = "mc-settings-actions";
  const check = makeButton("Check for updates", () => bridge.check());
  const start = makeButton("Download update", () => {
    if (state.state === "ready") {
      start.disabled = true;
      void ctx.game.flush().then(() => {
        bridge.install();
      }).catch(() => {
        message.textContent = "Could not save your latest changes. Try installing again.";
      }).finally(() => { start.disabled = false; });
    } else {
      bridge.download();
    }
  });
  const done = makeButton("Back", () => dialog.close());
  start.hidden = true;
  actions.append(check, start, done);
  dialog.append(title, content, actions);

  let state: UpdateStatus = {};
  let last = "";
  let timer: number | undefined;

  function refresh(): void {
    const raw = bridge!.getStatus();
    if (!raw || raw === last) return;
    last = raw;
    state = JSON.parse(raw) as UpdateStatus;
    const working = ["checking", "downloading", "verifying"].includes(state.state ?? "");
    check.disabled = working;
    start.hidden = !!state.preview || !["available", "ready"].includes(state.state ?? "");
    start.textContent = state.state === "ready" ? "Install update" : "Download update";
    const installed = state.version ? `Installed ${state.version}` : "Installed version";
    version.textContent = state.latest ? `${installed} · Available ${state.latest}` : installed;
    const size = state.size && state.state === "available" && !state.preview
      ? ` Download size ${Math.ceil(state.size / 1048576)} MB.` : "";
    message.textContent = (state.message || "Check for a newer release.") + size;
    progress.hidden = state.state !== "downloading";
    progress.value = state.progress ?? 0;
    details.hidden = !state.notes;
    if (notes.textContent !== (state.notes ?? "")) notes.textContent = state.notes ?? "";
  }

  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") event.stopPropagation();
  });
  dialog.addEventListener("close", () => window.clearInterval(timer));

  return {
    dialog,
    show() {
      if (dialog.open) return;
      refresh();
      dialog.showModal();
      timer = window.setInterval(refresh, 350);
    },
  };
}

function makeButton(label: string, action: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", () => {
    playUiSound("click");
    action();
  });
  return button;
}
