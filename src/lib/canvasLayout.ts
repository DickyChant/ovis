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

/** Lays every PC out: saved frame places first, a new frame at the end of its PC's rows. */
export function layoutCanvas(machines: readonly Machine[], bots: BotDirectory | null, saved: Readonly<Record<string, Point>>): CanvasModel {
  const boxes: MachineBox[] = [];
  let top = 0;
  for (const machine of machines) {
    const frames: FrameModel[] = [];
    const entries: { key: string; kind: FrameModel["kind"]; label: string; size: { w: number; h: number }; cards: (origin: Point) => CardModel[] }[] = [];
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
    // a new frame goes after the rows of this PC: right of the last one, or under them past ROW_WIDTH
    let x = 0, y = top + MACHINE_HEAD + MACHINE_PAD, rowHeight = 0;
    const placedSaved = entries.map((entry) => saved[entry.key]).filter((point): point is Point => point !== undefined);
    if (placedSaved.length > 0) y = Math.max(y, ...entries.filter((entry) => saved[entry.key]).map((entry) => saved[entry.key]!.y + entry.size.h + GAP * 2));
    for (const entry of entries) {
      let origin = saved[entry.key];
      if (!origin) {
        if (x > 0 && x + entry.size.w > ROW_WIDTH) { x = 0; y += rowHeight + GAP * 2; rowHeight = 0; }
        origin = { x: x + MACHINE_PAD, y };
        x += entry.size.w + GAP * 2; rowHeight = Math.max(rowHeight, entry.size.h);
      }
      frames.push({ key: entry.key, machineId: machine.id, kind: entry.kind, label: entry.label, rect: { ...origin, ...entry.size }, cards: entry.cards({ x: origin.x, y: origin.y + FRAME_HEAD }) });
    }
    const inner = bbox(frames.map((frame) => frame.rect));
    const rect = inner
      ? { x: inner.x - MACHINE_PAD, y: inner.y - MACHINE_HEAD - MACHINE_PAD, w: inner.w + MACHINE_PAD * 2, h: inner.h + MACHINE_HEAD + MACHINE_PAD * 2 }
      : { x: 0, y: top, w: 360, h: MACHINE_HEAD + 56 };
    boxes.push({ machine, rect, frames });
    top = Math.max(top, rect.y + rect.h) + MACHINE_GAP;
  }
  return { machines: boxes, links: machines.flatMap(reviewLinks), bounds: bbox(boxes.map((box) => box.rect)) };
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
