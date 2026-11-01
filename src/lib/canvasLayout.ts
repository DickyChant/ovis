import type { BotDirectory } from "../../shared/bots.ts";
import type { Machine } from "../../shared/machines.ts";
import type { PaneInfo } from "../../shared/protocol.ts";

/**
 * Where everything sits on the canvas, in world units (one unit is one CSS pixel at 100%). A PC is
 * a box around its frames; a frame is one herdr workspace (or a DSH runtime's Bots) holding its
 * panes as cards in a grid. Frames move; a PC's box follows them; cards keep their place in the
 * frame. Nothing here reads or writes herdr: positions are this browser's own (lib/canvasStore.ts).
 */
export interface Point { x: number; y: number }
export interface Rect extends Point { w: number; h: number }
export interface View extends Point { z: number }

export const PANE_CARD = { w: 320, h: 196 };
export const BOT_CARD = { w: 220, h: 64 };
export const GAP = 12;
export const FRAME_HEAD = 34;
export const MACHINE_HEAD = 40;
export const MACHINE_PAD = 16;
const ROW_WIDTH = 1400;
const MACHINE_GAP = 56;

export type CardModel =
  | { kind: "pane"; key: string; machineId: string; pane: PaneInfo; rect: Rect }
  | { kind: "bot"; key: string; machineId: string; runtimeId: string; botId: string; rect: Rect };
export interface FrameModel { key: string; machineId: string; kind: "workspace" | "bots"; label: string; rect: Rect; cards: CardModel[] }
export interface MachineBox { machine: Machine; rect: Rect; frames: FrameModel[] }
export interface CanvasLink { from: string; to: string }
export interface CanvasModel { machines: MachineBox[]; links: CanvasLink[]; bounds: Rect | null }

export const paneKey = (machineId: string, paneId: string) => `p:${machineId}:${paneId}`;
export const frameKey = (machineId: string, workspaceId: string) => `w:${machineId}:${workspaceId}`;
export const botsFrameKey = (machineId: string, runtimeId: string) => `b:${machineId}:${runtimeId}`;

/** A grid of `count` cards of `card` size: two columns from two cards, three from five. */
function grid(count: number, card: { w: number; h: number }, kind: FrameModel["kind"]): { cols: number; w: number; h: number } {
  const cols = kind === "bots" ? Math.min(Math.max(count, 1), 3) : count >= 5 ? 3 : count >= 2 ? 2 : 1;
  const rows = Math.max(1, Math.ceil(count / cols));
  return { cols, w: cols * card.w + (cols + 1) * GAP, h: FRAME_HEAD + rows * card.h + (rows + 1) * GAP };
}

/** The panes of each workspace in herdr's order: its tabs in order, each tab's panes in roster order. */
function workspacePanes(machine: Machine): { workspaceId: string; label: string; panes: PaneInfo[] }[] {
  const snapshot = machine.snapshot;
  if (!snapshot) return [];
  return snapshot.workspaces.map((workspace) => {
    const tabs = snapshot.tabs.filter((tab) => tab.workspace_id === workspace.workspace_id).map((tab) => tab.tab_id);
    const order = (pane: PaneInfo) => { const at = tabs.indexOf(pane.tab_id); return at < 0 ? tabs.length : at; };
    const panes = snapshot.panes.filter((pane) => pane.workspace_id === workspace.workspace_id)
      .map((pane, index) => ({ pane, index })).sort((a, b) => order(a.pane) - order(b.pane) || a.index - b.index).map(({ pane }) => pane);
    return { workspaceId: workspace.workspace_id, label: workspace.label, panes };
  }).filter((entry) => entry.panes.length > 0);
}

function bbox(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

/**
 * The board's two panes of one task: the reviewer's pane title is the agent's and " · review"
 * (herdr-projects' sidebar). Matched within one PC, by herdr's pane title only.
 */
export function reviewLinks(machine: Machine): CanvasLink[] {
  const panes = machine.snapshot?.panes ?? [];
  const byTitle = new Map(panes.filter((pane) => pane.title?.trim()).map((pane) => [pane.title!.trim(), pane]));
  return panes.flatMap((pane) => {
    const title = pane.title?.trim() ?? "";
    const base = title.endsWith(" · review") ? title.slice(0, -" · review".length).trim() : null;
    const worker = base ? byTitle.get(base) ?? [...byTitle.entries()].find(([candidate]) => base.endsWith("…") && candidate.startsWith(base.slice(0, -1)))?.[1] : undefined;
    return worker && worker !== pane ? [{ from: paneKey(machine.id, worker.pane_id), to: paneKey(machine.id, pane.pane_id) }] : [];
  });
}

interface Entry { key: string; kind: FrameModel["kind"]; label: string; size: { w: number; h: number }; cards(origin: Point): CardModel[] }

/** A PC's frames: its workspaces in herdr's order, then its DSH Bots when the runtime is on it. */
function machineEntries(machine: Machine, bots: BotDirectory | null): Entry[] {
  const entries: Entry[] = [];
  for (const { workspaceId, label, panes } of workspacePanes(machine)) {
    const shape = grid(panes.length, PANE_CARD, "workspace");
    entries.push({ key: frameKey(machine.id, workspaceId), kind: "workspace", label, size: shape, cards: (origin) => panes.map((pane, index) => ({
      kind: "pane", key: paneKey(machine.id, pane.pane_id), machineId: machine.id, pane, rect: cell(origin, index, shape.cols, PANE_CARD),
    })) });
  }
  if (bots?.runtimeId && bots.machineId === machine.id && bots.state !== "not_configured") {
    const runtimeId = bots.runtimeId, list = bots.bots;
    const shape = grid(list.length, BOT_CARD, "bots");
    entries.push({ key: botsFrameKey(machine.id, runtimeId), kind: "bots", label: "DSH", size: shape, cards: (origin) => list.map((bot, index) => ({
      kind: "bot", key: `${botsFrameKey(machine.id, runtimeId)}:${bot.id}`, machineId: machine.id, runtimeId, botId: bot.id, rect: cell(origin, index, shape.cols, BOT_CARD),
    })) });
  }
  return entries;
}

/** One PC from `top`: saved frames where they were put, a new one after them in rows of `width`. */
function placeMachine(machine: Machine, entries: readonly Entry[], saved: Readonly<Record<string, Point>>, width: number, top: number): MachineBox {
  let x = 0, y = top + MACHINE_HEAD + MACHINE_PAD, rowHeight = 0;
  const kept = entries.filter((entry) => saved[entry.key]);
  if (kept.length > 0) y = Math.max(y, ...kept.map((entry) => saved[entry.key]!.y + entry.size.h + GAP * 2));
  const frames: FrameModel[] = [];
  for (const entry of entries) {
    let origin = saved[entry.key];
    if (!origin) {
      if (x > 0 && x + entry.size.w > width) { x = 0; y += rowHeight + GAP * 2; rowHeight = 0; }
      origin = { x: x + MACHINE_PAD, y };
      x += entry.size.w + GAP * 2; rowHeight = Math.max(rowHeight, entry.size.h);
    }
    frames.push({ key: entry.key, machineId: machine.id, kind: entry.kind, label: entry.label, rect: { ...origin, ...entry.size }, cards: entry.cards({ x: origin.x, y: origin.y + FRAME_HEAD }) });
  }
  const inner = bbox(frames.map((frame) => frame.rect));
  const rect = inner
    ? { x: inner.x - MACHINE_PAD, y: inner.y - MACHINE_HEAD - MACHINE_PAD, w: inner.w + MACHINE_PAD * 2, h: inner.h + MACHINE_HEAD + MACHINE_PAD * 2 }
    : { x: 0, y: top, w: 360, h: MACHINE_HEAD + 56 };
  return { machine, rect, frames };
}

const moveRect = (rect: Rect, dx: number, dy: number): Rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy });
function moveBox(box: MachineBox, dx: number, dy: number): MachineBox {
  return { machine: box.machine, rect: moveRect(box.rect, dx, dy), frames: box.frames.map((frame) => ({
    ...frame, rect: moveRect(frame.rect, dx, dy), cards: frame.cards.map((card) => ({ ...card, rect: moveRect(card.rect, dx, dy) })),
  })) };
}

/** PCs in rows of `width`: side by side while they fit, then under one another. */
function packMachines(boxes: readonly MachineBox[], width: number): MachineBox[] {
  let x = 0, y = 0, rowHeight = 0;
  return boxes.map((box) => {
    if (x > 0 && x + box.rect.w > width) { x = 0; y += rowHeight + MACHINE_GAP; rowHeight = 0; }
    const placed = moveBox(box, x - box.rect.x, y - box.rect.y);
    x += box.rect.w + MACHINE_GAP; rowHeight = Math.max(rowHeight, box.rect.h);
    return placed;
  });
}

/** The screen the canvas is laid out for when it has not been measured (and in tests). */
const DEFAULT_SCREEN = { w: 1440, h: 900 };

/**
 * Lays every PC out. Until a frame is moved the layout follows the screen, as a page does: frames
 * wrap and PCs sit side by side at the row width whose whole fits this screen largest (a wide
 * screen gets wide rows, a tall one a column), and it is laid out again when the screen changes.
 * Once a frame is moved, every frame keeps its place (lib/canvasStore.ts) and a new one is
 * placed after them; Reset layout goes back to following the screen.
 */
export function layoutCanvas(machines: readonly Machine[], bots: BotDirectory | null, saved: Readonly<Record<string, Point>>, screen: { w: number; h: number } = DEFAULT_SCREEN): CanvasModel {
  const entries = machines.map((machine) => machineEntries(machine, bots));
  const links = machines.flatMap(reviewLinks);
  const all = entries.flat();
  if (all.some((entry) => saved[entry.key])) {
    // the user's own places: PCs with a moved frame where they are, the others under them
    const boxes: (MachineBox | null)[] = machines.map((machine, at) => entries[at]!.some((entry) => saved[entry.key]) ? placeMachine(machine, entries[at]!, saved, ROW_WIDTH, 0) : null);
    let top = Math.max(...boxes.map((box) => box ? box.rect.y + box.rect.h + MACHINE_GAP : 0));
    const placed = machines.map((machine, at) => {
      const box = boxes[at] ?? placeMachine(machine, entries[at]!, saved, ROW_WIDTH, top);
      if (!boxes[at]) top = box.rect.y + box.rect.h + MACHINE_GAP;
      return box;
    });
    return { machines: placed, links, bounds: bbox(placed.map((box) => box.rect)) };
  }
  // follow the screen: try row widths from the widest frame to everything in one row, keep the
  // one shown largest, and of those the one closest to the screen's shape
  const widest = Math.max(PANE_CARD.w, ...all.map((entry) => entry.size.w)) + MACHINE_PAD * 2;
  const total = Math.max(widest, all.reduce((sum, entry) => sum + entry.size.w + GAP * 2, 0) + machines.length * (MACHINE_PAD * 2 + MACHINE_GAP));
  let best: { boxes: MachineBox[]; bounds: Rect | null; zoom: number; shape: number } | null = null;
  for (let step = 0; step <= 24; step++) {
    const width = widest * (total / widest) ** (step / 24);
    const boxes = packMachines(machines.map((machine, at) => placeMachine(machine, entries[at]!, {}, width - MACHINE_PAD * 2, 0)), width);
    const bounds = bbox(boxes.map((box) => box.rect));
    const zoom = bounds ? fitView(bounds, screen.w, screen.h).z : 1;
    const shape = bounds ? Math.abs(Math.log((bounds.w / bounds.h) / (screen.w / Math.max(screen.h, 1)))) : 0;
    if (!best || zoom > best.zoom + 1e-6 || (Math.abs(zoom - best.zoom) <= 1e-6 && shape < best.shape)) best = { boxes, bounds, zoom, shape };
  }
  return { machines: best!.boxes, links, bounds: best!.bounds };
}

function cell(origin: Point, index: number, cols: number, card: { w: number; h: number }): Rect {
  return { x: origin.x + GAP + (index % cols) * (card.w + GAP), y: origin.y + GAP + Math.floor(index / cols) * (card.h + GAP), w: card.w, h: card.h };
}

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 1.6;
export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** The view that shows all of `bounds` in a `width` × `height` viewport, never past 100%. */
export function fitView(bounds: Rect | null, width: number, height: number, margin = 32): View {
  if (!bounds || width <= 0 || height <= 0) return { x: margin, y: margin, z: 1 };
  const z = clampZoom(Math.min(1, (width - margin * 2) / bounds.w, (height - margin * 2) / bounds.h));
  return { x: (width - bounds.w * z) / 2 - bounds.x * z, y: (height - bounds.h * z) / 2 - bounds.y * z, z };
}

/** Zooms by `factor` around a screen point, so the world point under it stays under it. */
export function zoomAt(view: View, factor: number, at: Point): View {
  const z = clampZoom(view.z * factor);
  const k = z / view.z;
  return { x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k, z };
}

/** Is a world rectangle on screen in a `width` × `height` viewport? */
export function onScreen(rect: Rect, view: View, width: number, height: number): boolean {
  const x = rect.x * view.z + view.x, y = rect.y * view.z + view.y;
  return x + rect.w * view.z > 0 && y + rect.h * view.z > 0 && x < width && y < height;
}
