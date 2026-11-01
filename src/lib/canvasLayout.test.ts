import { describe, expect, it } from "bun:test";
import type { BotDirectory } from "../../shared/bots.ts";
import type { Machine } from "../../shared/machines.ts";
import { botsFrameKey, fitView, frameKey, layoutCanvas, onScreen, paneKey, reviewLinks, zoomAt, type Rect } from "./canvasLayout.ts";
import { parseCanvasState } from "./canvasStore.ts";

const pane = (pane_id: string, workspace_id: string, tab_id: string, extra: Record<string, unknown> = {}) =>
  ({ pane_id, workspace_id, tab_id, agent_status: "idle", focused: false, revision: 1, terminal_id: `t-${pane_id}`, ...extra });
function machine(id: string, panes: ReturnType<typeof pane>[], workspaces = [...new Set(panes.map((p) => p.workspace_id))]): Machine {
  const tabs = [...new Set(panes.map((p) => `${p.workspace_id}|${p.tab_id}`))].map((key) => { const [workspace_id, tab_id] = key.split("|"); return { workspace_id, tab_id, label: tab_id, number: 1, pane_count: 1, focused: false, agent_status: "idle" }; });
  return {
    id, name: id.toUpperCase(), kind: id === "local" ? "local" : "ssh", enabled: true, state: "connected", error: null,
    snapshot: { workspaces: workspaces.map((workspace_id, number) => ({ workspace_id, label: `Space ${workspace_id}`, number, active_tab_id: "", agent_status: "idle", focused: false, pane_count: 1, tab_count: 1 })), tabs, panes, layouts: [] },
  } as unknown as Machine;
}
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("canvas layout", () => {
  it("follows the screen's shape: PCs side by side on a wide screen, one under another on a tall one", () => {
    const machines = [machine("local", [pane("p1", "w1", "t1"), pane("p2", "w2", "t2")]), machine("vm", [pane("q1", "x1", "u1"), pane("q2", "x2", "u2")])];
    const wide = layoutCanvas(machines, null, {}, { w: 2400, h: 700 });
    const tall = layoutCanvas(machines, null, {}, { w: 700, h: 2400 });
    expect(wide.bounds!.w / wide.bounds!.h).toBeGreaterThan(1.5);
    expect(tall.bounds!.h / tall.bounds!.w).toBeGreaterThan(1.5);
    const [a, b] = tall.machines;
    expect(b!.rect.y).toBeGreaterThanOrEqual(a!.rect.y + a!.rect.h);
    // shown larger than the old fixed rows would be on either screen
    for (const [model, w, h] of [[wide, 2400, 700], [tall, 700, 2400]] as const) {
      expect(fitView(model.bounds, w, h).z).toBeGreaterThan(0.5);
      for (const x of model.machines) for (const y of model.machines) if (x !== y) expect(overlaps(x.rect, y.rect)).toBe(false);
    }
  });

  it("puts each workspace in a frame inside its PC's box, nothing overlapping", () => {
    const model = layoutCanvas([
      machine("local", [pane("p1", "w1", "t1"), pane("p2", "w1", "t2"), pane("p3", "w2", "t3")]),
      machine("vm", [pane("q1", "x1", "u1")]),
    ], null, {});
    expect(model.machines.map((box) => box.frames.map((frame) => frame.key))).toEqual([[frameKey("local", "w1"), frameKey("local", "w2")], [frameKey("vm", "x1")]]);
    const [local, vm] = model.machines;
    for (const box of model.machines) for (const frame of box.frames) {
      expect(frame.rect.x).toBeGreaterThanOrEqual(box.rect.x);
      expect(frame.rect.y + frame.rect.h).toBeLessThanOrEqual(box.rect.y + box.rect.h);
      for (const card of frame.cards) expect(card.rect.y).toBeGreaterThan(frame.rect.y);
    }
    expect(overlaps(local!.rect, vm!.rect)).toBe(false);
    expect(overlaps(local!.frames[0]!.rect, local!.frames[1]!.rect)).toBe(false);
    // two panes: two columns, side by side
    const [a, b] = local!.frames[0]!.cards;
    expect(a!.rect.y).toBe(b!.rect.y);
    expect(b!.rect.x).toBeGreaterThan(a!.rect.x);
  });

  it("keeps a saved frame where it was put, and its PC's box follows it", () => {
    const machines = [machine("local", [pane("p1", "w1", "t1"), pane("p2", "w2", "t2")])];
    const model = layoutCanvas(machines, null, { [frameKey("local", "w2")]: { x: 3000, y: 900 } });
    const moved = model.machines[0]!.frames.find((frame) => frame.key === frameKey("local", "w2"))!;
    expect([moved.rect.x, moved.rect.y]).toEqual([3000, 900]);
    expect(model.machines[0]!.rect.x + model.machines[0]!.rect.w).toBeGreaterThan(3000 + moved.rect.w);
    // the card moves with its frame
    expect(moved.cards[0]!.rect.x).toBeGreaterThan(3000);
  });

  it("puts the DSH Bots in a frame of their own on the runtime's PC only", () => {
    const bots: BotDirectory = { version: 1, machineId: "local", runtimeId: "rt1", state: "online", observedAt: 1, openUrl: null,
      bots: [{ id: "chief", name: "Chief", role: "lead", status: "available", conversations: [] }] };
    const model = layoutCanvas([machine("local", [pane("p1", "w1", "t1")]), machine("vm", [pane("q1", "x1", "u1")])], bots, {});
    expect(model.machines[0]!.frames.map((frame) => frame.key)).toEqual([frameKey("local", "w1"), botsFrameKey("local", "rt1")]);
    expect(model.machines[1]!.frames.some((frame) => frame.kind === "bots")).toBe(false);
    expect(layoutCanvas([machine("local", [])], { ...bots, state: "not_configured" }, {}).machines[0]!.frames).toEqual([]);
  });

  it("gives a PC with nothing to show a small box of its own", () => {
    const model = layoutCanvas([machine("local", []), machine("vm", [pane("q1", "x1", "u1")])], null, {});
    expect(model.machines[0]!.frames).toEqual([]);
    expect(overlaps(model.machines[0]!.rect, model.machines[1]!.rect)).toBe(false);
  });

  it("links a task's reviewer pane to its agent's pane by the board's titles, long ones cut included", () => {
    const m = machine("local", [
      pane("a", "w1", "t1", { title: "PRJ-1 Add a greeting" }), pane("r", "w1", "t2", { title: "PRJ-1 Add a greeting · review" }),
      pane("b", "w2", "t3", { title: "PRJ-2 A very long title that goes on" }), pane("s", "w2", "t4", { title: "PRJ-2 A very long… · review" }),
      pane("lone", "w3", "t5", { title: "PRJ-3 Nobody · review" }),
    ]);
    expect(reviewLinks(m)).toEqual([
      { from: paneKey("local", "a"), to: paneKey("local", "r") },
      { from: paneKey("local", "b"), to: paneKey("local", "s") },
    ]);
  });
});

describe("canvas view", () => {
  it("fits everything without going past 100%", () => {
    const view = fitView({ x: 0, y: 0, w: 4000, h: 1000 }, 1000, 600);
    expect(view.z).toBeLessThan(1);
    expect(onScreen({ x: 0, y: 0, w: 4000, h: 1000 }, view, 1000, 600)).toBe(true);
    expect(fitView({ x: 0, y: 0, w: 100, h: 100 }, 1000, 600).z).toBe(1);
  });

  it("zooms around the pointer, within its limits", () => {
    const view = zoomAt({ x: 0, y: 0, z: 1 }, 2, { x: 100, y: 100 });
    // the world point under the pointer (100, 100) stays under it
    expect((100 - view.x) / view.z).toBeCloseTo(100);
    expect(zoomAt({ x: 0, y: 0, z: 1 }, 100, { x: 0, y: 0 }).z).toBe(1.6);
    expect(zoomAt({ x: 0, y: 0, z: 1 }, 0.001, { x: 0, y: 0 }).z).toBe(0.2);
  });

  it("knows what is off screen", () => {
    expect(onScreen({ x: 2000, y: 0, w: 100, h: 100 }, { x: 0, y: 0, z: 1 }, 1000, 600)).toBe(false);
    expect(onScreen({ x: 2000, y: 0, w: 100, h: 100 }, { x: 0, y: 0, z: 0.4 }, 1000, 600)).toBe(true);
  });
});

describe("canvas store", () => {
  it("keeps only usable frame places and a usable view", () => {
    expect(parseCanvasState(null)).toEqual({ frames: {}, view: null });
    expect(parseCanvasState("not json")).toEqual({ frames: {}, view: null });
    expect(parseCanvasState(JSON.stringify({ frames: { a: { x: 1, y: 2 }, b: { x: "1", y: 2 }, c: null }, view: { x: 1, y: 2, z: 0 } })))
      .toEqual({ frames: { a: { x: 1, y: 2 } }, view: null });
    expect(parseCanvasState(JSON.stringify({ view: { x: 1, y: 2, z: 0.5 } }))).toEqual({ frames: {}, view: { x: 1, y: 2, z: 0.5 } });
  });
});
