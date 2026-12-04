import { Button, playUiSound } from "../../gui/button";
import { Widget } from "../../gui/widget";
import { uiBus } from "../bus";
import type { UiContext } from "../context";
import { savePlayerSettings, type VolumeChannel } from "./player-settings";
import { createSaveTransfer } from "./save-transfer";
import { createUpdates } from "./updates";
import { getQuality, persistGameConfig, setQualityLocal } from "./settings";
import "./options.css";

const ZOOM_MIN = 0.3;
const ZOOM_MAX = 3;

export class OptionsPanel {
  readonly el: HTMLElement;
  private w!: Widget;

  private constructor(private readonly ctx: UiContext) {
    this.el = document.createElement("div");
    this.el.className = "mc-options";
    this.el.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;z-index:6";
  }

  static async create(ctx: UiContext): Promise<OptionsPanel> {
    const panel = new OptionsPanel(ctx);
    await panel.build();
    return panel;
  }

  private async build(): Promise<void> {
    const { audio, game, city, playerSettings, setFrameRate } = this.ctx;
    const w = (this.w = await Widget.create("hud", "options_panel"));
    this.el.appendChild(w.root);
    for (const name of ["zoomin", "zoomout", "fullscreen", "music", "volume", "quality"]) w.part(name).setVisible(false);
    (w.root.firstElementChild as HTMLElement | null)?.style.setProperty("display", "none");

    const dialog = document.createElement("dialog");
    dialog.className = "mc-game-settings";
    dialog.setAttribute("aria-labelledby", "mc-game-settings-title");
    const title = document.createElement("h2");
    title.id = "mc-game-settings-title";
    title.textContent = "Settings";

    const audioGroup = document.createElement("fieldset");
    audioGroup.className = "mc-settings-audio";
    const audioTitle = document.createElement("legend");
    audioTitle.textContent = "Audio";
    audioGroup.append(audioTitle,
      this.volumeSlider("master", "Master volume"),
      this.volumeSlider("music", "Music volume"),
      this.volumeSlider("effects", "Effects volume"));
    const music = this.toggle("Music enabled", audio.musicOn, (checked) => audio.setMusicOn(checked));
    const sound = this.toggle("Sound effects enabled", audio.sfxOn, (checked) => audio.setSfxOn(checked));
    audioGroup.append(music, sound);

    const displayGroup = document.createElement("fieldset");
    displayGroup.className = "mc-settings-display";
    const displayTitle = document.createElement("legend");
    displayTitle.textContent = "Display";
    const rate = document.createElement("select");
    for (const fps of [30, 60] as const) {
      rate.add(new Option(`${fps} FPS`, String(fps), false, fps === playerSettings.frameRate));
    }
    rate.addEventListener("change", () => {
      playerSettings.frameRate = rate.value === "30" ? 30 : 60;
      setFrameRate(playerSettings.frameRate);
      savePlayerSettings(playerSettings);
      persistGameConfig(game, audio, playerSettings);
    });
    const rateLabel = document.createElement("label");
    rateLabel.className = "mc-settings-control";
    rateLabel.append("Frame rate", rate);
    const effects = this.toggle("City animations and effects", getQuality() === "high", (checked) => {
      setQualityLocal(checked ? "high" : "low");
      persistGameConfig(game, audio, playerSettings);
    });
    displayGroup.append(displayTitle, rateLabel, effects);

    const zoomBy = (factor: number): void => {
      const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, city.world.scale.x * factor)) / city.world.scale.x;
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      city.world.x = cx - (cx - city.world.x) * k;
      city.world.y = cy - (cy - city.world.y) * k;
      city.world.scale.set(city.world.scale.x * k);
    };
    const actions = document.createElement("div");
    actions.className = "mc-settings-actions";
    actions.append(
      this.action("Zoom in", () => zoomBy(1.25)),
      this.action("Zoom out", () => zoomBy(0.8)),
    );
    if (!("MillionaireCityFiles" in window) && document.fullscreenEnabled) {
      actions.append(this.action("Full screen", () => {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen();
      }));
    }
    const updates = createUpdates(this.ctx);
    if (updates) {
      const openUpdates = this.action("Updates", updates.show);
      updates.dialog.addEventListener("close", () => openUpdates.focus({ preventScroll: true }));
      this.el.appendChild(updates.dialog);
      actions.append(openUpdates);
    }
    actions.append(this.action("Done", () => dialog.close()));

    const content = document.createElement("div");
    content.className = "mc-settings-content";
    content.append(audioGroup, displayGroup, createSaveTransfer(this.ctx));
    dialog.append(title, content, actions);
    this.el.appendChild(dialog);
    const toggle = new Button(w.part("options"));
    toggle.setTip("Settings");
    const gear = toggle.el.querySelector<HTMLElement>(".g-btnhit")!;
    gear.tabIndex = 0;
    gear.setAttribute("role", "button");
    gear.setAttribute("aria-label", "Settings");
    gear.setAttribute("aria-haspopup", "dialog");
    const show = (): void => {
      if (dialog.open) return;
      dialog.showModal();
      dialog.querySelector("input")?.focus();
    };
    toggle.onClick(show);
    gear.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggle.click();
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") event.stopPropagation();
    });
    dialog.addEventListener("close", () => gear.focus({ preventScroll: true }));
    uiBus.on("openOptions", show);

    audio.onConfigChange = () => persistGameConfig(game, audio, playerSettings);
    try {
      const cfg = ((await this.ctx.conn.query("get_game_config"))?._dat ?? {}) as Record<string, string>;
      setQualityLocal(cfg.quality === "0" ? "low" : "high");
      effects.querySelector("input")!.checked = getQuality() === "high";
    } catch {
      // Keep the default scene quality.
    }
  }

  private volumeSlider(channel: VolumeChannel, name: string): HTMLLabelElement {
    const { audio, game, playerSettings } = this.ctx;
    const label = document.createElement("label");
    label.className = "mc-settings-volume";
    const value = document.createElement("output");
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.value = String(playerSettings[channel]);
    slider.setAttribute("aria-label", name);
    value.textContent = `${slider.value}%`;
    slider.addEventListener("input", () => {
      playerSettings[channel] = slider.valueAsNumber;
      value.textContent = `${slider.value}%`;
      audio.setVolume(playerSettings.master * playerSettings.music / 10000, playerSettings.master * playerSettings.effects / 10000);
      savePlayerSettings(playerSettings);
    });
    slider.addEventListener("change", () => persistGameConfig(game, audio, playerSettings));
    label.append(name, value, slider);
    return label;
  }

  private toggle(name: string, checked: boolean, change: (checked: boolean) => void): HTMLLabelElement {
    const label = document.createElement("label");
    label.className = "mc-settings-control";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = checked;
    input.addEventListener("change", () => change(input.checked));
    label.append(name, input);
    return label;
  }

  private action(name: string, run: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    button.addEventListener("click", () => {
      playUiSound("click");
      run();
    });
    return button;
  }

  layout(right: number, bottom: number): void {
    // Align the gear independently so its touch area stays clear of the demolition tool.
    const gear = this.w.part("options");
    this.el.style.transform = `translate(${right - 24 - gear.x}px,${bottom - 19 - gear.y}px)`;
  }
}
