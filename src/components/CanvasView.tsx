import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { Bot, LayoutDashboard, RotateCcw, Scan, X, ZoomIn, ZoomOut } from "lucide-react";
import type { BotDirectory, BotStatus } from "../../shared/bots.ts";
import type { Machine } from "../../shared/machines.ts";
import { apiFetch } from "../lib/api-request-id.ts";
import { fetchPaneTranscript } from "../lib/api.ts";
import { fitView, layoutCanvas, onScreen, zoomAt, type CanvasModel, type CardModel, type Point, type Rect, type View } from "../lib/canvasLayout.ts";
import { isCanvasPage, navigateCanvas } from "../lib/canvasPage.ts";
import { storeCanvasState, storedCanvasState } from "../lib/canvasStore.ts";
import { useT } from "../lib/i18n.ts";
import { AgentMark, hasAgentMark } from "./AgentMark.tsx";
import { displayPaneTitle, StatusBadge } from "./Sidebar.tsx";
import "./CanvasView.css";

/** How many lines of a pane the canvas shows, how often it reads them again, and from what zoom. */
const PREVIEW_LINES = 12;
const PREVIEW_EVERY_MS = 4000;
const PREVIEW_MIN_ZOOM = 0.35;
/** How far a press may move before it is a drag and not a click. */
const DRAG_SLOP = 4;
/** Below this width the canvas is one column of cards that scrolls, as a page does on a phone. */
const LIST_BELOW = 800;

/** `watching`: a watch-only device, which sees no Bots here, as it has no Bots page */
interface Props { machines: Machine[]; watching: boolean; onOpenPane(machineId: string, paneId: string): void; onClose(): void }

/**
 * The canvas: every PC's workspaces as frames on one board, each pane a card with its last lines,
 * and the DSH Bots beside them. Read only: it moves nothing in herdr, sends nothing to a pane,
 * and opens a pane in the usual pane view. A frame's place and the view are this device's own.
 * Follows OpenCove's infinite canvas of agent terminals, with read-only previews instead of
 * live terminals: a dozen attached terminals at once would be the browser's whole budget.
 * It adapts to the screen as a responsive page does: until something is moved, the layout and
 * the view follow the board's size (wide rows on a wide screen, a column on a tall one), and
 * below LIST_BELOW it is a plain column of the same frames and cards, with no pan or zoom.
 */
export function CanvasView({ machines, watching, onOpenPane, onClose }: Props) {
  const t = useT();
  const [saved, setSaved] = useState(storedCanvasState);
  const [view, setView] = useState<View | null>(saved.view);
  const [moving, setMoving] = useState<{ key: string; at: Point } | null>(null);
  const [bots, setBots] = useState<BotDirectory | null>(null);
  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(() => new Map());
  const viewport = useRef<HTMLDivElement>(null);

  const frames = useMemo(() => moving ? { ...saved.frames, [moving.key]: moving.at } : saved.frames, [saved.frames, moving]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // the page's width says board or list: the board is hidden as a list, and measures nothing then
  const page = useRef<HTMLElement>(null);
  const [pageWidth, setPageWidth] = useState(0);
  const list = pageWidth > 0 && pageWidth < LIST_BELOW;
  const model = useMemo(() => layoutCanvas(machines, bots, frames, size.w > 0 && size.h > 0 ? size : undefined), [machines, bots, frames, size]);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const section = page.current!;
    const measure = () => {
      setPageWidth(section.clientWidth);
      // a hidden board keeps the size it had, for when it is shown again
      if (element.clientWidth > 0 && element.clientHeight > 0) setSize({ w: element.clientWidth, h: element.clientHeight });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(section);
    measure();
    return () => observer.disconnect();
  }, []);
  // no view of the user's own (null): the view follows the screen and fits everything, again on
  // every resize or roster change; a pan or a zoom makes it theirs, and Fit everything follows again
  const shown = view ?? fitView(model.bounds, size.w, size.h);
  const remember = useCallback((next: { frames?: Record<string, Point>; view?: View | null }) => {
    setSaved((current) => {
      const state = { frames: next.frames ?? current.frames, view: next.view === undefined ? current.view : next.view };
      storeCanvasState(state);
      return state;
    });
  }, []);
  // a view is remembered once it stops moving
  useEffect(() => {
    if (view === null) return;
    const timer = setTimeout(() => remember({ view }), 400);
    return () => clearTimeout(timer);
  }, [view, remember]);

  useEffect(() => {
    if (watching) { setBots(null); return; }
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await apiFetch("/api/bots", { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]), cache: "no-store" });
        if (!abort.signal.aborted) setBots(response.ok ? await response.json() as BotDirectory : null);
      } catch { /* the Bots frame keeps its last roster */ }
      finally { if (!abort.signal.aborted) timer = setTimeout(() => void refresh(), 5000); }
    };
    void refresh();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [watching]);

  // the cards a list shows on screen, as the browser sees them scroll by
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const listElement = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = listElement.current;
    if (!list || !root) return;
    const observer = new IntersectionObserver((changes) => setSeen((current) => {
      const next = new Set(current);
      for (const change of changes) { const key = (change.target as HTMLElement).dataset["key"]; if (key) { if (change.isIntersecting) next.add(key); else next.delete(key); } }
      return next;
    }), { root });
    for (const card of root.querySelectorAll("[data-key]")) observer.observe(card);
    return () => observer.disconnect();
  }, [list, model]);
  usePreviews(model, (card) => list ? seen.has(card.key) : shown.z >= PREVIEW_MIN_ZOOM && onScreen(card.rect, shown, size.w, size.h), setPreviews);

  // ---- panning and zooming the board ----
  const pan = useRef<{ id: number; from: Point; view: View; moved: boolean } | null>(null);
  const onBoardDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest(".canvas-frame, .canvas-tools")) return;
    pan.current = { id: event.pointerId, from: { x: event.clientX, y: event.clientY }, view: shown, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onBoardMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const p = pan.current;
    if (!p || p.id !== event.pointerId) return;
    const dx = event.clientX - p.from.x, dy = event.clientY - p.from.y;
    if (!p.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    p.moved = true;
    setView({ ...p.view, x: p.view.x + dx, y: p.view.y + dy });
  };
  const onBoardUp = (event: ReactPointerEvent<HTMLDivElement>) => { if (pan.current?.id === event.pointerId) pan.current = null; };
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    // a wheel pans; with Ctrl or ⌘ (and a trackpad's pinch, which browsers send as Ctrl) it zooms at the pointer
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      setView((current) => {
        const base = current ?? fitView(model.bounds, box.width, box.height);
        if (event.ctrlKey || event.metaKey) return zoomAt(base, Math.exp(-event.deltaY * 0.01), { x: event.clientX - box.left, y: event.clientY - box.top });
        return { ...base, x: base.x - event.deltaX, y: base.y - event.deltaY };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [model.bounds]);
  const zoomBy = (factor: number) => setView(zoomAt(shown, factor, { x: size.w / 2, y: size.h / 2 }));
  const fit = () => { setView(null); remember({ view: null }); };
  const resetLayout = () => { remember({ frames: {}, view: null }); setView(null); };
  // the first frame moved pins every frame where the screen had put it, and the view where it is,
  // so the rest stays put instead of being laid out again around it
  const pinned = () => Object.keys(saved.frames).length > 0 ? saved.frames
    : Object.fromEntries(model.machines.flatMap((box) => box.frames.map((frame) => [frame.key, { x: frame.rect.x, y: frame.rect.y }])));
  const pin = () => { if (view === null) setView(shown); const frames = pinned(); if (frames !== saved.frames) remember({ frames }); return frames; };

  // ---- moving a frame by its header ----
  const drag = useRef<{ id: number; key: string; from: Point; origin: Point; moved: boolean; frames: Record<string, Point> } | null>(null);
  const onFrameDown = (event: ReactPointerEvent<HTMLElement>, key: string, rect: Rect) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    drag.current = { id: event.pointerId, key, from: { x: event.clientX, y: event.clientY }, origin: { x: rect.x, y: rect.y }, moved: false, frames: saved.frames };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onFrameMove = (event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    const dx = event.clientX - d.from.x, dy = event.clientY - d.from.y;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    if (!d.moved) d.frames = pin();
    d.moved = true;
    setMoving({ key: d.key, at: { x: Math.round(d.origin.x + dx / shown.z), y: Math.round(d.origin.y + dy / shown.z) } });
  };
  const onFrameUp = (event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    if (d.moved && moving) remember({ frames: { ...d.frames, [moving.key]: moving.at } });
    setMoving(null);
  };
  // the keyboard moves a focused frame header with the arrows, 24 units a press
  const onFrameKey = (event: ReactKeyboardEvent<HTMLElement>, key: string, rect: Rect) => {
    const step = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] }[event.key];
    if (!step) return;
    event.preventDefault();
    remember({ frames: { ...pin(), [key]: { x: rect.x + step[0]!, y: rect.y + step[1]! } } });
  };

  const openBot = (card: Extract<CardModel, { kind: "bot" }>) => {
    window.history.pushState(null, "", `/dsh?${new URLSearchParams({ runtime: card.runtimeId, bot: card.botId }).toString()}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };

  const cardsByKey = new Map(model.machines.flatMap((box) => box.frames.flatMap((frame) => frame.cards.map((card) => [card.key, card] as const))));
  const botWords: Record<BotStatus, string> = { attention: t("Needs attention"), working: t("Working"), waiting: t("Waiting"), available: t("Available"), unknown: t("Status unavailable") };
  const live = (machine: Machine) => machine.state === "connected";
  const empty = model.machines.every((box) => box.frames.length === 0);

  return <section ref={page} className="canvas-view" role="main" aria-label={t("Canvas")}>
    <header className="canvas-tools">
      <h2 className="canvas-title"><LayoutDashboard aria-hidden="true" />{t("Canvas")}</h2>
      <span className="canvas-hint">{!list && t("Drag a frame by its name. Scroll to pan, Ctrl+scroll to zoom.")}</span>
      <div className="canvas-actions">
        {!list && <>
        <button type="button" className="icon-button" aria-label={t("Zoom the canvas out")} title={t("Zoom the canvas out")} onClick={() => zoomBy(1 / 1.2)}><ZoomOut aria-hidden="true" /></button>
        <span className="canvas-zoom" aria-live="polite">{Math.round(shown.z * 100)}%</span>
        <button type="button" className="icon-button" aria-label={t("Zoom the canvas in")} title={t("Zoom the canvas in")} onClick={() => zoomBy(1.2)}><ZoomIn aria-hidden="true" /></button>
        <button type="button" className="icon-button" aria-label={t("Fit everything")} title={t("Fit everything")} onClick={fit}><Scan aria-hidden="true" /></button>
        <button type="button" className="icon-button" aria-label={t("Reset layout")} title={t("Reset layout")} onClick={resetLayout}><RotateCcw aria-hidden="true" /></button>
        </>}
        <button type="button" className="icon-button" aria-label={t("Close canvas")} title={t("Close canvas")} onClick={onClose}><X aria-hidden="true" /></button>
      </div>
    </header>
    <div ref={viewport} className={`canvas-board${pan.current?.moved ? " is-panning" : ""}`} hidden={list} onPointerDown={onBoardDown} onPointerMove={onBoardMove} onPointerUp={onBoardUp} onPointerCancel={onBoardUp}>
      {empty && <p className="canvas-empty">{machines.length === 0 ? t("Waiting for your PCs…") : t("No workspaces to show yet.")}</p>}
      <div className="canvas-world" style={{ transform: `translate(${shown.x}px, ${shown.y}px) scale(${shown.z})` }}>
        {model.machines.map(({ machine, rect }) => <div key={machine.id} className={`canvas-machine${live(machine) ? "" : " is-away"}`} style={place(rect)}>
          <span className="canvas-machine-name">{machine.name}</span>
          {!live(machine) && <span className="canvas-machine-state">{machine.state}</span>}
        </div>)}
        <svg className="canvas-links" aria-hidden="true">
          {model.links.map(({ from, to }) => {
            const a = cardsByKey.get(from), b = cardsByKey.get(to);
            if (!a || !b) return null;
            const [p, q] = [centre(a.rect), centre(b.rect)];
            return <line key={`${from}>${to}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} />;
          })}
        </svg>
        {model.machines.flatMap(({ machine, frames: shownFrames }) => shownFrames.map((frame) => <div key={frame.key} className={`canvas-frame is-${frame.kind}${moving?.key === frame.key ? " is-moving" : ""}`} style={place(frame.rect)}>
          <div className="canvas-frame-head" role="button" tabIndex={0} aria-label={t("Move {name}", { name: frame.label })}
            onPointerDown={(event) => onFrameDown(event, frame.key, frame.rect)} onPointerMove={onFrameMove} onPointerUp={onFrameUp} onPointerCancel={onFrameUp}
            onKeyDown={(event) => onFrameKey(event, frame.key, frame.rect)}>
            {frame.kind === "bots" && <Bot aria-hidden="true" />}
            <span>{frame.label}</span>
          </div>
          {frame.cards.map((card) => card.kind === "pane"
            ? <PaneCard key={card.key} card={card} preview={previews.get(card.key)} online={live(machine)} onOpen={() => onOpenPane(machine.id, card.pane.pane_id)} origin={frame.rect} />
            : <BotCard key={card.key} card={card} directory={bots} words={botWords} onOpen={() => openBot(card)} origin={frame.rect} />)}
        </div>))}
      </div>
    </div>
    {list && <div ref={listElement} className="canvas-list">
      {empty && <p className="canvas-empty">{machines.length === 0 ? t("Waiting for your PCs…") : t("No workspaces to show yet.")}</p>}
      {model.machines.filter((box) => box.frames.length > 0).map(({ machine, frames: shownFrames }) => <section key={machine.id} className={`canvas-list-machine${live(machine) ? "" : " is-away"}`} aria-label={machine.name}>
        <h3 className="canvas-machine-name">{machine.name}{!live(machine) && <span className="canvas-machine-state">{machine.state}</span>}</h3>
        {shownFrames.map((frame) => <section key={frame.key} className={`canvas-frame is-${frame.kind}`} aria-label={frame.label}>
          <h4 className="canvas-frame-head">{frame.kind === "bots" && <Bot aria-hidden="true" />}<span>{frame.label}</span></h4>
          <div className="canvas-list-cards">
            {frame.cards.map((card) => card.kind === "pane"
              ? <PaneCard key={card.key} card={card} preview={previews.get(card.key)} online={live(machine)} onOpen={() => onOpenPane(machine.id, card.pane.pane_id)} />
              : <BotCard key={card.key} card={card} directory={bots} words={botWords} onOpen={() => openBot(card)} />)}
          </div>
        </section>)}
      </section>)}
    </div>}
  </section>;
}

const place = (rect: Rect) => ({ left: rect.x, top: rect.y, width: rect.w, height: rect.h });
const inFrame = (rect: Rect, origin: Rect) => ({ left: rect.x - origin.x, top: rect.y - origin.y, width: rect.w, height: rect.h });
const centre = (rect: Rect): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });

function PaneCard({ card, preview, online, onOpen, origin }: { card: Extract<CardModel, { kind: "pane" }>; preview: string | undefined; online: boolean; onOpen(): void; origin?: Rect }) {
  const t = useT();
  const { pane } = card;
  const title = pane.label?.trim() || pane.title?.trim() || displayPaneTitle(pane);
  const role = pane.display_agent?.match(/^(agent|reviewer)(?=\s|$)/)?.[1];
  const progress = typeof pane.tokens?.progress === "string" ? pane.tokens.progress : null;
  return <button type="button" className={`canvas-card is-pane is-${pane.agent_status}`} data-key={card.key} style={origin && inFrame(card.rect, origin)} onClick={onOpen} title={t("Open {name}", { name: title })}>
    <span className="canvas-card-head">
      {pane.agent && hasAgentMark(pane.agent) && <AgentMark agent={pane.agent} size={16} />}
      <span className="canvas-card-title">{title}</span>
      {role && <span className="canvas-chip">{role === "agent" ? t("Worker") : t("Reviewer")}</span>}
      {pane.agent && <StatusBadge status={pane.agent_status} compact />}
    </span>
    {(pane.display_agent || progress) && <span className="canvas-card-sub">{[pane.display_agent, progress].filter(Boolean).join(" · ")}</span>}
    <pre className="canvas-preview">{online ? preview ?? "" : ""}</pre>
  </button>;
}

function BotCard({ card, directory, words, onOpen, origin }: { card: Extract<CardModel, { kind: "bot" }>; directory: BotDirectory | null; words: Record<BotStatus, string>; onOpen(): void; origin?: Rect }) {
  const bot = directory?.bots.find((candidate) => candidate.id === card.botId);
  if (!bot) return null;
  const status = directory?.state === "online" ? bot.status : "unknown";
  return <button type="button" className={`canvas-card is-bot is-${status}`} style={origin && inFrame(card.rect, origin)} onClick={onOpen} title={bot.role}>
    <span className="canvas-card-head"><Bot aria-hidden="true" /><span className="canvas-card-title">{bot.name}</span></span>
    <span className="canvas-card-sub">{words[status]}</span>
  </button>;
}

type PaneCardModel = Extract<CardModel, { kind: "pane" }>;
/** Reads the last lines of the pane cards on screen (`shows`), a few at a time, while the page is visible. */
function usePreviews(model: CanvasModel, shows: (card: PaneCardModel) => boolean, set: (update: (current: ReadonlyMap<string, string>) => ReadonlyMap<string, string>) => void) {
  const latest = useRef({ model, shows });
  latest.current = { model, shows };
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const { model: m, shows: wanted } = latest.current;
      let read = 0;
      if (document.visibilityState === "visible") {
        const cards = m.machines.filter((box) => box.machine.state === "connected").flatMap((box) => box.frames.flatMap((frame) => frame.cards))
          .filter((card): card is PaneCardModel => card.kind === "pane" && wanted(card)).slice(0, 24);
        read = cards.length;
        for (let at = 0; at < cards.length && !stopped; at += 3) {
          const read = await Promise.all(cards.slice(at, at + 3).map(async (card) => {
            try { return [card.key, lastLines((await fetchPaneTranscript(card.pane.pane_id, PREVIEW_LINES * 4, card.machineId)).text)] as const; }
            catch { return null; }
          }));
          if (!stopped) set((current) => { const next = new Map(current); for (const entry of read) if (entry) next.set(entry[0], entry[1]); return next; });
        }
      }
      // nothing on screen yet (the board not measured, the roster not in): look again soon
      if (!stopped) timer = setTimeout(() => void tick(), read > 0 ? PREVIEW_EVERY_MS : 500);
    };
    void tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [set]);
}

/** The last PREVIEW_LINES lines that say something: a pane's screen ends in blank rows. */
export function lastLines(text: string): string {
  const lines = text.replace(/\s+$/, "").split("\n");
  return lines.slice(-PREVIEW_LINES).join("\n");
}

/** The sidebar's way to the canvas, beside Bots. */
export function CanvasLauncher() {
  const t = useT();
  const active = useSyncExternalStore(subscribeLocation, isCanvasPage);
  return <section className="agent-list bot-navigation" aria-label={t("Canvas")}>
    <a href="/canvas" className="btn btn-ghost" aria-current={active ? "page" : undefined} onClick={(event) => { if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); navigateCanvas(true); } }}><LayoutDashboard aria-hidden="true" />{t("Canvas")}</a>
  </section>;
}
const subscribeLocation = (notify: () => void) => { window.addEventListener("popstate", notify); return () => window.removeEventListener("popstate", notify); };
