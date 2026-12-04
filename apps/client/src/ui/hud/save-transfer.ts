import { playUiSound } from "../../gui/button";
import type { UiContext } from "../context";

const MAX_SAVE_BYTES = 16 * 1024 * 1024;

interface ExportBridge {
  exportCity(filename: string, save: string): void;
}

async function requestSave(token: string, action: string, body?: BodyInit): Promise<Response> {
  const response = await fetch("/local/save-transfer", {
    method: "POST",
    headers: { "X-MCity-Session": token, "X-MCity-Save-Action": action },
    body
  });
  if (response.status === 413) throw new Error("Choose a save under 16 MB.");
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? "The save transfer failed. Please try again.");
  }
  return response;
}

export function createSaveTransfer(ctx: UiContext): HTMLFieldSetElement {
  const group = document.createElement("fieldset");
  const legend = document.createElement("legend");
  legend.textContent = "City save";
  const status = document.createElement("p");
  status.className = "mc-save-status";
  status.setAttribute("role", "status");
  const picker = document.createElement("input");
  picker.type = "file";
  picker.hidden = true;

  const fileActions = document.createElement("div");
  fileActions.className = "mc-settings-actions";
  const confirmActions = document.createElement("div");
  confirmActions.className = "mc-settings-actions";
  confirmActions.hidden = true;
  let ticket: string | null = null;

  function button(label: string, run: () => void): HTMLButtonElement {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = label;
    el.addEventListener("click", () => {
      playUiSound("click");
      run();
    });
    return el;
  }

  function setPending(value: boolean): void {
    for (const el of [exportButton, importButton, cancel, replace]) el.disabled = value;
  }

  function showFiles(): void {
    ticket = null;
    confirmActions.hidden = true;
    fileActions.hidden = false;
    importButton.focus();
  }

  async function run(message: string, action: () => Promise<void>): Promise<void> {
    setPending(true);
    status.textContent = message;
    try {
      await action();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "The save transfer failed.";
    } finally {
      setPending(false);
      if (ticket) cancel.focus();
    }
  }

  const exportButton = button("Export save", () => void run("Preparing your save…", async () => {
    await ctx.game.flush();
    const response = await requestSave(ctx.conn.token, "export");
    const filename = `Millionaire-City-${new Date().toISOString().slice(0, 10)}.mcity-save`;
    const bridge = (window as Window & { MillionaireCityFiles?: ExportBridge }).MillionaireCityFiles;
    if (bridge) {
      status.textContent = "Choose where to save your city.";
      bridge.exportCity(filename, await response.text());
      return;
    }
    const url = URL.createObjectURL(await response.blob());
    const download = document.createElement("a");
    download.href = url;
    download.download = filename;
    document.body.append(download);
    download.click();
    download.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    status.textContent = "Your city save is ready to download.";
  }));

  const importButton = button("Import save", () => {
    status.textContent = "Choose a city export or the SQLite file from a closed game.";
    picker.click();
  });

  const cancel = button("Cancel", () => {
    showFiles();
    status.textContent = "Import canceled.";
  });
  const replace = button("Replace city", () => {
    if (!ticket) return;
    const approved = ticket;
    void run("Backing up your city and importing…", async () => {
      await ctx.game.flush();
      await requestSave(ctx.conn.token, "import", approved);
      status.textContent = "City imported. Reopening the game…";
      location.reload();
    });
  });

  picker.addEventListener("change", () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    if (file.size > MAX_SAVE_BYTES) {
      status.textContent = "Choose a save under 16 MB.";
      return;
    }
    void run("Checking the save…", async () => {
      const response = await requestSave(ctx.conn.token, "preview", file);
      const preview = await response.json() as { city: string; ticket: string };
      ticket = preview.ticket;
      status.textContent = `Import ${preview.city}? The game will back up your current city before replacing it.`;
      fileActions.hidden = true;
      confirmActions.hidden = false;
    });
  });

  window.addEventListener("mcity-save-export-result", (event) => {
    status.textContent = (event as CustomEvent<string>).detail;
  });

  fileActions.append(exportButton, importButton);
  confirmActions.append(cancel, replace);
  group.append(legend, fileActions, picker, status, confirmActions);
  return group;
}
