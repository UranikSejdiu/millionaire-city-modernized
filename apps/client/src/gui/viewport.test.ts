import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { TILE } from "../game/geometry";
import { TUTORIAL_POSITIONS } from "../game/tutorial";
import { instantiate, type GuiLayout, type Rect } from "./layout";
import { localBounds } from "./widget";
import { hudLayout, hudScaleFor, missionLayout, placeArtwork, popupLayout, popupPlacement, tutorialCamera } from "./viewport";

describe("game viewport", () => {
  it("preserves the original desktop placement and large desktop scaling", () => {
    const bounds: Rect = [-380, -285, 380, 285];
    expect(popupLayout(bounds, 1024, 768)).toEqual({ x: 512, y: 384, scale: 1 });
    expect(popupLayout(bounds, 1920, 1080)).toEqual({ x: 960, y: 540, scale: 1.35 });
    expect(hudScaleFor(1024, 768)).toBe(1);
  });

  it("fits an asymmetric dialog on a short landscape screen", () => {
    const bounds: Rect = [-410, -515, 345, 90];
    const { x, y, scale } = popupLayout(bounds, 850, 360);
    expect(x + bounds[0] * scale).toBeGreaterThanOrEqual(12);
    expect(x + bounds[2] * scale).toBeLessThanOrEqual(838);
    expect(y + bounds[1] * scale).toBeCloseTo(12);
    expect(y + bounds[3] * scale).toBeCloseTo(348);
    expect(hudScaleFor(850, 360)).toBeLessThan(0.7);
  });

  it("reclaims the locked neighbor strip on a landscape phone without cropping the road tool", () => {
    const phone = hudLayout(914, 411, true);
    expect(phone.compactTutorial).toBe(true);
    expect(tutorialCamera(914, 411).scale).toBeCloseTo(0.84, 2);
    expect(phone.toolsY - 116 * phone.toolsScale).toBeLessThan(411);
    expect(phone.toolsTop - phone.statusBottom).toBeGreaterThan(280);
    expect(hudLayout(914, 411).compactTutorial).toBe(false);
    expect(hudLayout(1024, 768, true).compactTutorial).toBe(false);
  });

  it("fits a wide popup to a narrow screen", () => {
    const { x, y, scale } = popupLayout([-380, -260, 380, 260], 375, 680);
    expect(x - 380 * scale).toBeCloseTo(12);
    expect(x + 380 * scale).toBeCloseTo(363);
    expect(y).toBe(340);
  });
});

describe.each([[480, 270], [568, 320], [640, 320], [740, 360], [844, 390], [915, 412], [1024, 600], [1180, 820], [1920, 1080]])(
  "landscape viewport %i x %i", (width, height) => {
    it("keeps the tool groups separated and all five mission slots above them", () => {
      const hud = hudLayout(width, height);
      const { toolsX, toolsY, toolsScale, span, statusBottom, toolsTop } = hud;
      expect(toolsX).toBeGreaterThanOrEqual(0);
      expect(span - 775 + 484).toBeGreaterThan(295);
      expect(toolsX + (span - 10) * toolsScale).toBeLessThan(width);
      expect(toolsY - 245 * toolsScale).toBeGreaterThan(statusBottom);
      expect(hud.friendsWidth * hud.friendsScale).toBeLessThanOrEqual(width + 0.01);
      for (let count = 1; count <= 5; count++) {
        const { top, rows, scale } = missionLayout(width, height, count, 64);
        expect(top).toBeGreaterThanOrEqual(statusBottom);
        expect(top + rows * scale * 64).toBeLessThanOrEqual(toolsTop);
      }
    });

    it("keeps the neighbor toggle between the tool groups and opens the strip below them", () => {
      if (height >= 620) return;
      const closed = hudLayout(width, height);
      const open = hudLayout(width, height, false, true);
      expect(closed.hideFriends).toBe(true);
      expect(open.hideFriends).toBe(false);
      expect(closed.toolsTop).toBeGreaterThan(open.toolsTop);
      expect(closed.toolsX + 295 * closed.toolsScale).toBeLessThan(width / 2 - 54);
      expect(closed.toolsX + (closed.span - 775 + 484) * closed.toolsScale).toBeGreaterThan(width / 2 + 54);
      expect(closed.toolsY - 104 * closed.toolsScale).toBeLessThan(height);
    });

    it("leaves every required tutorial plot clear of the status bar and tools", () => {
      const { statusBottom, toolsTop } = hudLayout(width, height, true);
      const { x, y, scale } = tutorialCamera(width, height);
      const { hq, addRoad, addTerrain, addDecoration, house } = TUTORIAL_POSITIONS;
      for (const tile of [hq, ...addRoad, ...addTerrain, addDecoration, house]) {
        expect(x + tile.x * TILE * scale).toBeGreaterThanOrEqual(width / 2 - 0.01);
        expect(x + (tile.x + 1) * TILE * scale).toBeLessThanOrEqual(width);
        expect(y + tile.y * TILE * scale).toBeGreaterThanOrEqual(statusBottom - 0.01);
        expect(y + (tile.y + 1) * TILE * scale).toBeLessThanOrEqual(toolsTop + 0.01);
      }
    });

    it("constrains asymmetric artwork and anchored info boxes at every edge", () => {
      for (const bounds of [[-245, -104, 0, 72], [0, -120, 235, 98], [-420, -316, 331, 299]] as Rect[]) {
        for (const anchorX of [-100, width + 100]) for (const anchorY of [-100, height + 100]) {
          const { x, y, scale } = placeArtwork(bounds, width, height, anchorX, anchorY);
          expect(x + bounds[0] * scale).toBeGreaterThanOrEqual(5.99);
          expect(y + bounds[1] * scale).toBeGreaterThanOrEqual(5.99);
          expect(x + bounds[2] * scale).toBeLessThanOrEqual(width - 5.99);
          expect(y + bounds[3] * scale).toBeLessThanOrEqual(height - 5.99);
        }
      }
    });
  },
);

it("keeps a dialog inside the visible part of an offset host while the keyboard is open", () => {
  const host = { clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ left: 20, top: 10 }) } as HTMLElement;
  vi.stubGlobal("window", { visualViewport: { scale: 1, offsetLeft: 0, offsetTop: 60, width: 860, height: 220 } });
  try {
    const { x, y, scale } = popupPlacement([-300, -200, 300, 200], host);
    expect(x).toBe(400);
    expect(y - 200 * scale).toBeCloseTo(62);
    expect(y + 200 * scale).toBeCloseTo(258);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps the name dialog above a floating phone keyboard toolbar", () => {
  const host = { clientWidth: 915, clientHeight: 412, getBoundingClientRect: () => ({ left: 0, top: 0 }) } as HTMLElement;
  vi.stubGlobal("window", { visualViewport: { scale: 1, offsetLeft: 0, offsetTop: 0, width: 915, height: 412 } });
  try {
    const { y, scale } = popupPlacement([-220, -190, 220, 190], host, true);
    expect(y + 190 * scale).toBeLessThanOrEqual(412 - 84);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("fits the shipped dialog artwork, including newly exported popup classes", () => {
  const root = join(__dirname, "../../public-opt/gui");
  let checked = 0;
  for (const swf of readdirSync(root)) {
    const file = join(root, swf, "layout.json");
    if (!existsSync(file)) continue;
    const layout: GuiLayout = JSON.parse(readFileSync(file, "utf8"));
    for (const name of Object.keys(layout.classes)) {
      if (!/^(popup(_|$)|exchange_0|shop$|missions_box)/i.test(name)) continue;
      const b = localBounds(instantiate(layout, name));
      if (!b) continue;
      checked++;
      if (["popup_missions_background_menu", "popup_stocks_background_01", "popup_stocks_background_02"].includes(name)) {
        // Large masked rays behind these panels used to shrink them to half their visible size.
        const layout = popupLayout(b, 915, 412);
        expect(layout.scale, name).toBeCloseTo(1);
        expect(layout.y + (b[1] + b[3]) / 2, name).toBeCloseTo(206);
      }
      for (const [width, height] of [[480, 270], [740, 320], [915, 412], [1024, 768]]) {
        const { x, y, scale } = popupLayout(b, width, height);
        const margin = Math.min(x + b[0] * scale, y + b[1] * scale, width - x - b[2] * scale, height - y - b[3] * scale);
        expect(margin, `${swf}/${name} at ${width}x${height}`).toBeGreaterThanOrEqual(11.99);
      }
    }
  }
  expect(checked).toBeGreaterThan(100);
});
