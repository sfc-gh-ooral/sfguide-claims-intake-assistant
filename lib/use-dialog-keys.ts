'use client';

import { useEffect, useRef } from 'react';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

export function useDialogKeys(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const topDialog = () => {
      const all = document.querySelectorAll<HTMLElement>('[role="dialog"]');
      return all[all.length - 1] ?? null;
    };
    const items = (d: HTMLElement) => Array.from(d.querySelectorAll<HTMLElement>(FOCUSABLE));
    const dlg = topDialog();
    if (dlg && !dlg.contains(document.activeElement)) {
      const first = items(dlg)[0];
      if (first) first.focus();
      else { if (!dlg.hasAttribute('tabindex')) dlg.tabIndex = -1; dlg.focus(); }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { closeRef.current(); return; }
      if (e.key !== 'Tab') return;
      const d = topDialog();
      if (!d) return;
      const list = items(d);
      if (!list.length) { e.preventDefault(); d.focus(); return; }
      const first = list[0], last = list[list.length - 1];
      const active = document.activeElement;
      if (!d.contains(active)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && (active === first || active === d)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); opener?.focus?.(); };
  }, [open]);
}
