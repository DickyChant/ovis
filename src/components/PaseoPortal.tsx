import { useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, Footprints, RotateCw, X } from "lucide-react";
import { apiFetch } from "../lib/api-request-id.ts";
import { dshPortalTarget, type DshPortalTarget } from "../lib/dshPortal.ts";
import { useT } from "../lib/i18n.ts";
import { nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import "./DshPortal.css";

type PaseoState = { state: "online" | "offline" | "not_configured"; openUrl: string | null };

/** Paseo's own web UI in a frame, like the DSH workspace: its own origin and access rules, nothing forwarded */
export function PaseoPortalLauncher() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <section className="dsh-navigation" aria-label={t("Paseo workspace")}><button type="button" className="btn btn-ghost" onClick={() => setOpen(true)} aria-haspopup="dialog"><Footprints aria-hidden="true" />{t("Open Paseo")}</button></section>
    {open && <PaseoPortal onClose={close} />}
  </>;
}

function PaseoPortal({ onClose }: { onClose(): void }) {
  const t = useT();
  const id = useId();
  const surface = useFocusTrap<HTMLElement>(true);
  usePhoneSheetBack(onClose);
  const [target, setTarget] = useState<(DshPortalTarget & { offline?: boolean }) | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      try {
        const response = await apiFetch("/api/paseo", { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]), cache: "no-store" });
        if (!response.ok) throw new Error("Paseo unavailable");
        const paseo = await response.json() as PaseoState;
        if (abort.signal.aborted) return;
        if (paseo.state === "offline") setTarget({ url: null, reason: "unavailable", offline: true });
        else setTarget(dshPortalTarget(paseo.openUrl, window.location));
      } catch { if (!abort.signal.aborted) setTarget({ url: null, reason: "unavailable" }); }
    })();
    return () => abort.abort();
  }, [revision]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || nativeModalOver(surface.current)) return;
      event.preventDefault(); event.stopPropagation(); onClose();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [onClose, surface]);

  const reason = target?.reason;
  const unavailable = target?.offline ? t("Paseo is not answering. Start it with paseo daemon start, then reload this view.")
    : reason === "remote" ? t("Open Ovis on the host, or configure a Paseo address reachable from this device.")
    : reason === "https" ? t("This secure Ovis page needs an HTTPS address for Paseo.")
    : reason === "host" ? t("Embedding needs Paseo on another port of the same host as Ovis.")
    : t("Paseo is not configured. Set OVIS_PASEO_URL and restart Ovis.");
  return createPortal(<div className="modal-scrim">
    <section ref={surface} role="dialog" aria-modal="true" aria-labelledby={id} className="modal dsh-portal" tabIndex={-1}>
      <header className="modal-header">
        <h2 className="modal-title" id={id}>{t("Paseo workspace")}</h2>
        <div className="dsh-portal-actions">
          <button type="button" className="icon-button" aria-label={t("Reload Paseo")} title={t("Reload Paseo")} onClick={() => setRevision((value) => value + 1)}><RotateCw aria-hidden="true" /></button>
          {target?.url && <a className="icon-button" href={target.url} target="_blank" rel="noopener noreferrer" aria-label={t("Open Paseo in a new tab")} title={t("Open Paseo in a new tab")}><ExternalLink aria-hidden="true" /></a>}
          <button type="button" className="icon-button" aria-label={t("Close Paseo")} title={t("Close Paseo")} onClick={onClose}><X aria-hidden="true" /></button>
        </div>
      </header>
      {target?.url ? <iframe key={`${target.url}:${revision}`} src={target.url} title={t("Paseo workspace")} className="dsh-portal-frame" referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads" />
        : <p className="dsh-portal-notice" role="status">{target ? unavailable : t("Loading Paseo…")}</p>}
    </section>
  </div>, document.body);
}
