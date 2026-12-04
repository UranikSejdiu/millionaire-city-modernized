export type FrameRate = 30 | 60;
export type VolumeChannel = "master" | "music" | "effects";

export interface PlayerSettings {
  master: number;
  music: number;
  effects: number;
  frameRate: FrameRate;
}

const STORAGE_KEY = "mcity.player-settings";
const DEFAULTS: PlayerSettings = { master: 25, music: 100, effects: 100, frameRate: 60 };

function volume(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(100, Math.max(0, Math.round(value)))
    : fallback;
}

export function readPlayerSettings(): PlayerSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<PlayerSettings> | null;
    if (saved) {
      return {
        master: volume(saved.master, DEFAULTS.master),
        music: volume(saved.music, DEFAULTS.music),
        effects: volume(saved.effects, DEFAULTS.effects),
        frameRate: saved.frameRate === 30 ? 30 : 60,
      };
    }
  } catch {
    // Use the defaults when the browser cannot load preferences.
  }
  return { ...DEFAULTS };
}

export function savePlayerSettings(settings: PlayerSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // The controls remain usable while the game is open.
  }
}

export function applySavedPlayerSettings(settings: PlayerSettings, config: Record<string, string>): void {
  settings.master = volume(Number(config.masterVolume), settings.master);
  settings.music = volume(Number(config.musicVolume), settings.music);
  settings.effects = volume(Number(config.effectsVolume), settings.effects);
  if (config.frameRate === "30" || config.frameRate === "60") {
    settings.frameRate = config.frameRate === "30" ? 30 : 60;
  }
}
