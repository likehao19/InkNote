import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Plus, X } from "lucide-react";
import type { TabDoc } from "../store/useTabsStore";
import { basename } from "../lib/paths";
import { t, type Locale } from "../lib/i18n";
import ContextMenu from "./ContextMenu";

function insertionSlot(list: HTMLElement, x: number, y: number) {
  const bounds = list.getBoundingClientRect();
  if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return -1;
  for (let i = 0; i < list.children.length; i++) {
    const rect = list.children[i].getBoundingClientRect();
    if (x < rect.left + rect.width / 2) return i;
  }
  return list.children.length;
}

export default function DocumentTabs({ tabs, activeId, locale, onSelect, onBack, onMove, onClose, onCloseMany, onNew, onCopyPath }: {
  tabs: TabDoc[];
  activeId: string;
  locale: Locale;
  onSelect: (id: string) => void;
  onBack?: () => void;
  onMove: (id: string, beforeId: string | null) => void;
  onClose: (id: string) => void;
  onCloseMany: (ids: string[]) => void;
  onNew: () => void;
  onCopyPath: (path: string) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const [slot, setSlot] = useState(-1);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const menuIndex = menu ? tabs.findIndex((tab) => tab.id === menu.id) : -1;
  const closeMenu = () => setMenu(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  const overStrip = slot >= 0;
  useEffect(() => {
    const list = strip.current;
    if (!overStrip || !list || list.scrollWidth <= list.clientWidth) return;
    const timer = window.setInterval(() => {
      const pointer = drag.current;
      if (!pointer) return;
      const { left, right } = list.getBoundingClientRect();
      const step = pointer.x < left + 24 ? -12 : pointer.x > right - 24 ? 12 : 0;
      if (step) {
        list.scrollLeft += step;
        setSlot(insertionSlot(list, pointer.x, pointer.y));
      }
    }, 32);
    return () => window.clearInterval(timer);
  }, [overStrip]);

  function endDrag(pointerId: number) {
    if (drag.current?.pointerId !== pointerId) return;
    drag.current = null;
    setSlot(-1);
  }
  return <div className="document-tabs">
    {onBack && <button type="button" className="document-tab-new" onClick={onBack}
      aria-label={t(locale, "tabs.linkBack")} title={t(locale, "tabs.linkBack")}><ArrowLeft size={16} /></button>}
    <div ref={strip} role="tablist" aria-label={t(locale, "tabs.documents")} className="document-tab-list" onScroll={closeMenu}>
      {tabs.map((tab, index) => {
        const name = tab.path ? basename(tab.path) : t(locale, "title.untitled");
        return <div key={tab.id} className={`document-tab${tab.id === activeId ? " is-active" : ""}`}
          data-drop-edge={slot === index ? "left" : slot === tabs.length && index === slot - 1 ? "right" : undefined}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu({ id: tab.id, x: event.clientX || rect.left, y: event.clientY || rect.bottom });
          }}>
          <button type="button" role="tab" id={`tab-${tab.id}`} aria-controls={`panel-${tab.id}`}
            aria-selected={tab.id === activeId} tabIndex={tab.id === activeId ? 0 : -1}
            title={tab.path ?? name}
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              dragged.current = false;
              if (tabs.length < 2) return;
              const { pointerId, clientX: x, clientY: y } = event;
              drag.current = { pointerId, startX: x, startY: y, x, y };
              event.currentTarget.setPointerCapture(pointerId);
            }}
            onPointerMove={(event) => {
              const pointer = drag.current;
              if (!pointer || pointer.pointerId !== event.pointerId || !strip.current) return;
              pointer.x = event.clientX;
              pointer.y = event.clientY;
              if (!dragged.current && Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) < 5) return;
              dragged.current = true;
              setSlot(insertionSlot(strip.current, pointer.x, pointer.y));
            }}
            onPointerUp={(event) => {
              if (drag.current?.pointerId !== event.pointerId) return;
              if (dragged.current && strip.current) {
                const index = insertionSlot(strip.current, event.clientX, event.clientY);
                if (index >= 0) onMove(tab.id, tabs[index]?.id ?? null);
              }
              endDrag(event.pointerId);
            }}
            onPointerCancel={(event) => endDrag(event.pointerId)}
            onLostPointerCapture={(event) => endDrag(event.pointerId)}
            onClick={(event) => { if (!dragged.current || event.detail === 0) onSelect(tab.id); }}
            onKeyDown={(event) => {
              let next: number;
              if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
              else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = tabs.length - 1;
              else return;
              event.preventDefault();
              onSelect(tabs[next].id);
              requestAnimationFrame(() => (strip.current?.querySelectorAll('[role="tab"]')[next] as HTMLElement)?.focus());
            }}>
            <span className="document-tab-name">{name}</span>
            {tab.externalStatus && <span className="document-tab-error" aria-label={t(locale, tab.externalStatus === "conflict" ? "error.externalConflict" : "error.externalFileMissing")}>●</span>}
            {tab.dirty && <span className="document-tab-dirty" aria-label={t(locale, "tabs.unsaved")}>●</span>}
          </button>
          <button type="button" className="document-tab-close" aria-label={t(locale, "tabs.close", { name })}
            onClick={() => onClose(tab.id)}><X size={13} /></button>
        </div>;
      })}
    </div>
    <button type="button" className="document-tab-new" aria-label={t(locale, "tabs.new")} title={t(locale, "tabs.new")} onClick={onNew}><Plus size={16} /></button>
    {menu && menuIndex >= 0 && createPortal(<ContextMenu x={menu.x} y={menu.y} onClose={closeMenu} items={[
      { label: t(locale, "tree.copyAbsolutePath"), disabled: !tabs[menuIndex].path,
        onClick: () => { const path = tabs[menuIndex].path; if (path) onCopyPath(path); } },
      { label: "", separator: true },
      { label: t(locale, "tabs.closeCurrent"), onClick: () => onClose(menu.id) },
      { label: t(locale, "tabs.closeOthers"), disabled: tabs.length <= 1,
        onClick: () => onCloseMany(tabs.filter((tab) => tab.id !== menu.id).map((tab) => tab.id)) },
      { label: t(locale, "tabs.closeLeft"), disabled: menuIndex === 0,
        onClick: () => onCloseMany(tabs.slice(0, menuIndex).map((tab) => tab.id)) },
      { label: t(locale, "tabs.closeRight"), disabled: menuIndex === tabs.length - 1,
        onClick: () => onCloseMany(tabs.slice(menuIndex + 1).map((tab) => tab.id)) },
      { label: "", separator: true },
      { label: t(locale, "tabs.closeAll"), onClick: () => onCloseMany(tabs.map((tab) => tab.id)) },
    ]} />, document.body)}
  </div>;
}
