import { useMemo, useState } from "react";
import { structuredPatch } from "diff";
import type { Locale } from "../lib/i18n";
import { t } from "../lib/i18n";

import { useModalEscape } from "../lib/useModalEscape";

interface Props {
  locale: Locale;
  path: string;
  local: string;
  disk: string;
  onReload: () => void;
  onDismiss: () => void;
}

export default function ReloadDialog({ locale, path, local, disk, onReload, onDismiss }: Props) {
  const [compare, setCompare] = useState(false);
  const patch = useMemo(() => compare && local.length + disk.length < 2_000_000
    ? structuredPatch("", "", local, disk, "", "", { context: 2, timeout: 80, maxEditLength: 2000 })
    : undefined, [compare, local, disk]);
  useModalEscape(true, onDismiss);

  return (
    <div className="modal-backdrop" onClick={onDismiss}>
      <div role="dialog" aria-modal="true" aria-labelledby="reload-title" className={compare ? "modal reload-comparison" : "modal modal-sm"} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 id="reload-title">{t(locale, "reload.title")}</h2>
        </div>
        <div className="modal-body">
          <p className="modal-text">{t(locale, "reload.body")}</p>
          {compare && <div className="reload-diff" tabIndex={0} aria-label={t(locale, "reload.compare")}>
            <strong>{path}</strong>
            {patch ? <>
              <p>− {t(locale, "reload.local")}　 + {t(locale, "reload.disk")}</p>
              {patch.hunks.map((hunk) => <pre key={hunk.oldStart}>
                <small>@@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@</small>
                {hunk.lines.map((line, i) => <span key={i} data-change={line[0]}>{line}</span>)}
              </pre>)}
            </> : <>
              <h3>{t(locale, "reload.local")}</h3><pre>{local}</pre>
              <h3>{t(locale, "reload.disk")}</h3><pre>{disk}</pre>
            </>}
          </div>}
          <div className="modal-actions">
            {!compare && <button className="btn-secondary" onClick={() => setCompare(true)}>{t(locale, "reload.compare")}</button>}
            <button className="btn-secondary" onClick={onDismiss}>
              {t(locale, "reload.keep")}
            </button>
            <button className="btn-primary" onClick={onReload}>
              {t(locale, "reload.confirm")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
