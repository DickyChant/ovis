import { useEffect, useSyncExternalStore } from "react";
import { isDshWorkspace } from "./dshWorkspace.ts";

/** The canvas (`/canvas`): every PC's workspaces laid out on one board, over the pane column like /dsh. */
export const isCanvasPage = () => /^\/canvas\/?$/.test(window.location.pathname);
/** A page of its own over the pane column (the Bots workspace or the canvas): the pane's header, links and history step aside. */
export const onOwnPage = () => isDshWorkspace() || isCanvasPage();
const subscribe = (notify: () => void) => {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
};
export function useCanvasPage(setDrawerOpen: (open: boolean) => void): boolean {
  const active = useSyncExternalStore(subscribe, isCanvasPage);
  useEffect(() => { if (active) setDrawerOpen(false); }, [active, setDrawerOpen]);
  return active;
}
export function navigateCanvas(open: boolean): void {
  window.history.pushState(null, "", open ? "/canvas" : "/");
  window.dispatchEvent(new PopStateEvent("popstate"));
}
