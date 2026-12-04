import { Application, Graphics } from "pixi.js";
import { AudioManager } from "./audio/audio";
import { installDebugPanel } from "./debug/panel";
import { Game } from "./game/game";
import { MAP_COLS, MAP_ROWS, TILE } from "./game/geometry";
import { FRIENDS_BAR_HEIGHT, hudScaleFor } from "./gui/viewport";
import { loadDefinitions } from "./model/definitions";
import { GameConnection } from "./net/protocol";
import { initUI } from "./ui";
import { applySavedPlayerSettings, readPlayerSettings } from "./ui/hud/player-settings";
import { CityView } from "./view/city";
import { SpriteLibrary } from "./view/sprites";
import { TrafficView } from "./view/traffic";

/** Fill cost grows with resolution squared (2x costs 3.6x per frame in the perf review): cap it; the UI text is DOM and stays sharp. */
const MAX_RESOLUTION = 1.5;
/** After this long without input the map renders at IDLE_FPS (cars and decorations still animate smoothly enough). */
const IDLE_AFTER_MS = 4000;
const IDLE_FPS = 30;

async function boot(): Promise<void> {
  const host = document.getElementById("game")!;
  const app = new Application();
  await app.init({ resizeTo: window, background: 0x1d2a1f, antialias: false, resolution: Math.min(window.devicePixelRatio || 1, MAX_RESOLUTION), autoDensity: true });
  host.appendChild(app.canvas);
  const playerSettings = readPlayerSettings();
  app.ticker.maxFPS = playerSettings.frameRate;
  let lastInput = Date.now();
  const touch = (): void => {
    lastInput = Date.now();
    app.ticker.maxFPS = playerSettings.frameRate;
  };
  for (const ev of ["pointerdown", "pointermove", "wheel", "keydown", "touchstart"]) window.addEventListener(ev, touch, { passive: true });
  window.setInterval(() => {
    if (Date.now() - lastInput > IDLE_AFTER_MS && app.ticker.maxFPS !== IDLE_FPS) app.ticker.maxFPS = IDLE_FPS;
  }, 1000);

  // keepalive lets the last queued commands survive a page unload (see pagehide handler below).
  const conn = new GameConnection({ fetchFn: (input, init) => fetch(input, { ...init, keepalive: true }) });
  await conn.login();
  const [defs, lib, config] = await Promise.all([loadDefinitions(), SpriteLibrary.load(), conn.query("get_game_config")]);
  const gameConfig = (config?._dat ?? {}) as Record<string, string>;
  applySavedPlayerSettings(playerSettings, gameConfig);
  app.ticker.maxFPS = playerSettings.frameRate;
  const game = await Game.boot({ conn, defs, fetchText: Game.fetchRules(), skipTutorial: new URLSearchParams(location.search).has("skipTutorial") });

  const city = new CityView(app, lib, defs);
  city.hudScale = hudScaleFor(app.screen.width, app.screen.height);
  await city.render(game.state);
  // Rival companies' for-sale buildings (StateOnIA) are drawn like any item; their sign is added by ui/extras/rivals.ts.
  for (const c of game.state.companies) if (c !== game.state.mine) for (const it of c.items) void city.addItem(it);
  const hq = game.items().find((i) => i.sku === "HeadQuarter");
  if (hq && !game.tutorial) city.centerOnHQ(hq);
  else city.cameraStartTutorial();
  // Preserve the map point at the centre of the playable area through rotation and split view.
  let previousWidth = app.screen.width;
  let previousHeight = app.screen.height;
  app.renderer.on("resize", (width, height) => {
    const scale = hudScaleFor(width, height);
    city.world.x += (width - previousWidth) / 2;
    city.world.y += (height - previousHeight - FRIENDS_BAR_HEIGHT * (scale - hudScaleFor(previousWidth, previousHeight))) / 2;
    previousWidth = width;
    previousHeight = height;
    city.hudScale = scale;
    if (game.tutorial) city.cameraStartTutorial();
    else city.clampCamera();
  });
  city.stateProvider = (sid) => {
    const it = game.item(sid);
    return it ? { stateId: it.stateId, mode: it.mode, time: it.time, incomeMs: it.incomeMs } : undefined;
  };

  const roadMap = () => ({ cols: MAP_COLS, rows: MAP_ROWS, roads: new Set(game.world.roads) });
  const traffic = new TrafficView(app, roadMap(), lib, {
    plots: game.expansions.states.filter((s) => s === 2).length,
    owned: (sku: string) => game.items().filter((i) => i.sku === sku).length
  });
  city.world.addChildAt(traffic.container, 1);
  await traffic.start();

  const audio = new AudioManager();
  audio.setVolume(playerSettings.master * playerSettings.music / 10000, playerSettings.master * playerSettings.effects / 10000);
  audio.applyConfig(gameConfig);
  // DollarsGame.as:1640: once per session, when the world is shown (owner role): TASK_LOAD_SUCCESS {sig} (Server.java:466 resets load_fails).
  game.sendCommand(game.commands.loadSuccess());

  // Game -> view wiring.
  const selectionBox = new Graphics();
  city.overlayLayer.addChild(selectionBox);
  game.on("item-added", (item) => void city.addItem(item.placed));
  game.on("item-removed", ({ sid }) => city.removeItem(sid));
  game.on("item-changed", (item) => city.moveItemView(item.sid, item.sku, item.tileX, item.tileY));
  game.on("item-skin", ({ sid }) => {
    const it = game.item(sid);
    if (it) city.reskinItem(it.placed);
  });
  game.on("ghost", (g) => city.setGhost(g));
  game.on("map", ({ kind }) => {
    void city.redrawGround(game.world);
    if (kind === "road") traffic.setRoads(roadMap());
  });
  game.on("sound", ({ event, isDecoration }) => audio.play(event, { isDecoration }));
  game.on("selection", (item) => {
    selectionBox.clear();
    if (item) {
      selectionBox.rect(item.tileX * TILE, item.tileY * TILE, item.cols * TILE, item.rows * TILE).stroke({ color: 0xffff00, width: 2 });
    }
  });
  city.pointerHandlers = {
    move: (wx, wy) => game.pointerMove(wx, wy),
    click: (wx, wy) => game.pointerClick(wx, wy),
    leave: () => game.pointerLeave()
  };

  // Frame loop: wall-clock delta (Pixi caps deltaMS at 100 ms, which would slow timers in background tabs).
  let last = Date.now();
  app.ticker.add(() => {
    const now = Date.now();
    game.tick(now - last);
    last = now;
    traffic.tick(app.ticker.deltaMS);
  });
  const flushNow = (): void => {
    game.queue.flush();
    game.queue.tick(0);
  };
  window.addEventListener("pagehide", flushNow);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushNow());
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") game.setTool({ kind: "select" });
  });

  const root = document.createElement("div");
  root.id = "ui-root";
  root.style.cssText = "position:fixed;inset:0;pointer-events:none;overflow:clip";
  document.body.appendChild(root);
  await initUI({ game, conn, defs, audio, city, root, playerSettings, setFrameRate: touch });

  const debug = installDebugPanel(game);
  (window as unknown as { __mcity: unknown }).__mcity = { conn, game, state: game.state, city, defs, traffic, audio, debug };
}

boot().catch((err) => {
  document.body.insertAdjacentHTML("beforeend", `<pre style="color:#fff;padding:1em">${String(err)}</pre>`);
  console.error(err);
});
