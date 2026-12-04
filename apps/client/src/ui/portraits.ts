// Both legacy Ronald PNGs contain other characters. Use his advisor artwork.
export const RONALD_PORTRAIT = "/gui/hud/shapes/111.png";

export function neighborPortrait(name: string, file = name + ".png"): string {
  return name === "Ronald" ? RONALD_PORTRAIT : "/mcity/0.501/Datas/Assets/npcs/" + file;
}
