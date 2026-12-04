import { TILE } from "../game/geometry";
import type { Rect } from "./layout";

/** Fit exported artwork, whose coordinates are expressed in original stage pixels. */
export function fitScale(bounds: Rect, width: number, height: number, preferred: number): number {
  return Math.min(preferred, Math.max(1, width) / (bounds[2] - bounds[0]), Math.max(1, height) / (bounds[3] - bounds[1]));
}

/** Clamp the registration point, including artwork extending left/up from that point. */
export function placeArtwork(bounds: Rect, width: number, height: number, x: number, y: number, preferred = 1, gutter = 6) {
  const scale = fitScale(bounds, width - 2 * gutter, height - 2 * gutter, preferred);
  return {
    scale,
    x: Math.max(gutter - bounds[0] * scale, Math.min(x, width - gutter - bounds[2] * scale)),
    y: Math.max(gutter - bounds[1] * scale, Math.min(y, height - gutter - bounds[3] * scale)),
  };
}

export function popupLayout(bounds: Rect, width: number, height: number) {
  const gutter = 12;
  const preferred = Math.max(1, Math.min(1.35, width / 1280, height / 800));
  const scale = fitScale(bounds, width - 2 * gutter, height - 2 * gutter, preferred);
  // Exported registration points can sit well above the visible centre.
  const dx = height < 620 ? (bounds[0] + bounds[2]) * scale / 2 : 0;
  const dy = height < 620 ? (bounds[1] + bounds[3]) * scale / 2 : 0;
  return placeArtwork(bounds, width, height, width / 2 - dx, height / 2 - dy, preferred, gutter);
}

/** The keyboard can reduce the visible area without resizing the WebView or the canvas. */
export function popupPlacement(bounds: Rect, host: HTMLElement, editing = false) {
  const viewport = window.visualViewport;
  if (!viewport || viewport.scale !== 1) return popupLayout(bounds, host.clientWidth, host.clientHeight);
  const rect = host.getBoundingClientRect();
  const left = Math.max(0, viewport.offsetLeft - rect.left);
  const top = Math.max(0, viewport.offsetTop - rect.top);
  const width = Math.min(host.clientWidth, viewport.offsetLeft + viewport.width - rect.left) - left;
  const height = Math.min(host.clientHeight, viewport.offsetTop + viewport.height - rect.top) - top;
  // Android can float a keyboard toolbar over the bottom without resizing
  // the viewport. Avoid reserving space twice when the full keyboard is up.
  const reserve = editing && height >= host.clientHeight - 1 && height < 620 ? Math.min(84, height * 0.24) : 0;
  const p = popupLayout(bounds, width, height - reserve);
  return { ...p, x: left + p.x, y: top + p.y };
}

export function observeViewport(host: HTMLElement, layout: () => void) {
  const observer = new ResizeObserver(layout);
  observer.observe(host);
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", layout);
  viewport?.addEventListener("scroll", layout);
  return () => {
    observer.disconnect();
    viewport?.removeEventListener("resize", layout);
    viewport?.removeEventListener("scroll", layout);
  };
}

export const HUD_WIDTH = 785;
export const FRIENDS_BAR_HEIGHT = 124;
export const MAP_BOTTOM_INSET = 96;
// On phones the neighbor strip shows fewer slots, so its scale is limited by height first.
export const hudScaleFor = (width: number, height: number): number =>
  Math.min(1, height / 610, Math.max(0.72, width / HUD_WIDTH), width / 260);

/** Reflow the exported groups as units. The two tool clusters span x=25..295 and x=484..765. */
export function hudLayout(width: number, height: number, tutorial = false, neighborsOpen = false) {
  const compact = height < 620;
  const compactTutorial = tutorial && compact;
  const hideFriends = compact && (tutorial || !neighborsOpen);
  const friendsScale = hudScaleFor(width, height);
  const friendsWidth = Math.min(HUD_WIDTH, width / friendsScale);
  const statusScale = Math.min(1, (compact && !tutorial ? width - 88 : width) / 760, Math.max(0.7, height / 530));
  const statusBottom = 62 * statusScale + 6;
  const toolsScale = Math.min(1, compact && !tutorial ? Math.max(0.3, (width - 116) / 586) : width / 600, Math.max(0.82, height / 490));
  const span = Math.min(HUD_WIDTH, width / toolsScale);
  // Only Buy, Build and Road can be used in the tutorial. Centre those three under the map.
  const base = height - (hideFriends ? 12 : FRIENDS_BAR_HEIGHT * friendsScale);
  const toolsX = (width - span * toolsScale) / 2;
  const toolsY = base + (hideFriends ? 114 : FRIENDS_BAR_HEIGHT) * toolsScale;
  const toolsTop = base - (compactTutorial ? 60 : 72) * toolsScale;
  return { compact, hideFriends, compactTutorial, friendsScale, friendsWidth, statusScale, statusBottom, toolsScale, span, toolsX, toolsY, toolsTop, base };
}

/** Wrap missions into a second column when a single column would make each icon too small. */
export function missionLayout(width: number, height: number, count: number, iconSize: number) {
  const { statusBottom, toolsTop } = hudLayout(width, height, false, true);
  const available = Math.max(1, toolsTop - statusBottom - 4);
  const rows = available / count < 40 ? Math.ceil(count / 2) : count;
  return { top: statusBottom, rows, scale: Math.min(1, available / (rows * iconSize)) };
}

/** Keep the tutorial HQ, plots and roads (rows -3 through +4) in the playable area.
 * Preserve the original centre and zoom when the full route already fits. */
export function tutorialCamera(width: number, height: number) {
  const { statusBottom, toolsTop, base, toolsScale } = hudLayout(width, height, true);
  // Leave context around the building sites instead of zooming in to fill the space from the hidden strip.
  const scale = Math.min(toolsScale, (toolsTop - statusBottom) / (8 * TILE), width / (14 * TILE));
  const tile = Math.max(0.3, scale) * TILE;
  const y = Math.max(statusBottom + 3 * tile, Math.min(base / 2, toolsTop - 5 * tile));
  return { scale: tile / TILE, x: width / 2 + tile, y };
}
