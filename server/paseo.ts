/**
 * Paseo (getpaseo/cli) on this PC: where its web UI answers, for the sidebar's Paseo workspace frame.
 *
 * `OVIS_PASEO_URL` names the daemon's origin (default http://127.0.0.1:6767, Paseo's own default);
 * an empty value turns the entry off. Only the origin is used and it comes from this server's own
 * environment, never from a request. Paseo keeps its own access rules; Ovis forwards nothing to it.
 */
import { jsonResponse } from "./http.ts";

export const DEFAULT_PASEO_URL = "http://127.0.0.1:6767";

export type PaseoTarget = { version: 1; state: "online" | "offline" | "not_configured"; openUrl: string | null };

export function paseoOrigin(value: string | undefined): URL | null {
  const raw = value ?? DEFAULT_PASEO_URL;
  if (raw.trim() === "") return null;
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    return new URL(url.origin + "/");
  } catch { return null; }
}

export class PaseoService {
  private cached: PaseoTarget | null = null;
  private checkedAt = 0;
  private pending: Promise<PaseoTarget> | null = null;

  constructor(private readonly options: { url?: string; fetch?: (url: URL, init: RequestInit) => Promise<Response>; now?: () => number } = {}) {}

  snapshot(): Promise<PaseoTarget> {
    const now = (this.options.now ?? Date.now)();
    if (this.cached && now - this.checkedAt < 2000) return Promise.resolve(this.cached);
    this.pending ??= this.read().then((value) => { this.checkedAt = now; this.cached = value; return value; }).finally(() => { this.pending = null; });
    return this.pending;
  }

  private async read(): Promise<PaseoTarget> {
    const origin = paseoOrigin(this.options.url);
    if (!origin) return { version: 1, state: "not_configured", openUrl: null };
    try {
      const response = await (this.options.fetch ?? fetch)(origin, { redirect: "manual", signal: AbortSignal.timeout(2000) });
      await response.body?.cancel();
      return { version: 1, state: response.ok ? "online" : "offline", openUrl: origin.href };
    } catch {
      return { version: 1, state: "offline", openUrl: origin.href };
    }
  }

  async handle(request: Request): Promise<Response> {
    if (request.method !== "GET") return jsonResponse({ error: { code: "method_not_allowed", message: "Use GET" } }, 405, { allow: "GET", "cache-control": "no-store" });
    return jsonResponse(await this.snapshot(), 200, { "cache-control": "no-store" });
  }
}
