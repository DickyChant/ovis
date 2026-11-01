import type { Point, View } from "./canvasLayout.ts";

/** Where this device put the canvas's frames, and its last view: per device, like the sidebar's width. */
const KEY = "ovis:canvas";
export interface CanvasState { frames: Record<string, Point>; view: View | null }

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const point = (value: unknown): value is Point => typeof value === "object" && value !== null && finite((value as Point).x) && finite((value as Point).y);

/** The stored state, or an empty one for anything unusable. */
export function parseCanvasState(stored: string | null): CanvasState {
  const empty: CanvasState = { frames: {}, view: null };
  if (stored === null) return empty;
  try {
    const value = JSON.parse(stored) as { frames?: unknown; view?: unknown };
    const frames = typeof value.frames === "object" && value.frames !== null
      ? Object.fromEntries(Object.entries(value.frames).filter((entry): entry is [string, Point] => point(entry[1])).map(([key, at]) => [key, { x: at.x, y: at.y }]))
      : {};
    const view = point(value.view) && finite((value.view as View).z) && (value.view as View).z > 0 ? { x: (value.view as View).x, y: (value.view as View).y, z: (value.view as View).z } : null;
    return { frames, view };
  } catch {
    return empty;
  }
}

export function storedCanvasState(): CanvasState {
  try {
    return parseCanvasState(window.localStorage.getItem(KEY));
  } catch {
    return parseCanvasState(null);
  }
}

/** null forgets everything: every frame goes back to its default place. */
export function storeCanvasState(state: CanvasState | null): void {
  try {
    if (state === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private mode: the layout simply is not remembered */
  }
}
