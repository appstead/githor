// Pieces both tabs use: icons, a menu, a dialog, toasts, relative time.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

const PATHS: Record<string, string> = {
  chevron: 'M9 6l6 6-6 6',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  external: 'M7 17L17 7M9 7h8v8',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  terminal: 'M4 17l6-5-6-5M12 19h8',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  pull: 'M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 9v12M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 15V8a2 2 0 0 0-2-2h-5M13 3l-3 3 3 3',
  x: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10',
  stop: 'M7 7h10v10H7z',
  spark: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6',
  down: 'M6 9l6 6 6-6',
  code: 'M8 8l-4 4 4 4M16 8l4 4-4 4',
  user: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0M6.2 18.4a6 6 0 0 1 11.6 0',
  dots: 'M12 12h.01M19 12h.01M5 12h.01',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16M21 21l-4.35-4.35',
  filter: 'M3 6h18M7 12h10M10 18h4',
  done: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M16 9l-5.5 5.5L8 12',
  failed: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M15 9l-6 6M9 9l6 6',
  todo: 'M10.1 2.18a10 10 0 0 1 3.8 0M13.9 21.82a10 10 0 0 1-3.8 0M17.61 3.72a10 10 0 0 1 2.69 2.7M2.18 13.9a10 10 0 0 1 0-3.8M20.28 17.61a10 10 0 0 1-2.7 2.69M21.82 10.1a10 10 0 0 1 0 3.8M3.72 6.39a10 10 0 0 1 2.7-2.69M6.39 20.28a10 10 0 0 1-2.69-2.7',
  working: 'M12 2v4M16.2 7.8l2.9-2.9M18 12h4M16.2 16.2l2.9 2.9M12 18v4M4.9 19.1l2.9-2.9M2 12h4M4.9 4.9l2.9 2.9',
  conflict: 'M12 6h4a2 2 0 0 1 2 2v7M6 12v9M9 3 3 9M9 9 3 3M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6',
  download: 'M12 3v12m0 0-4-4m4 4 4-4M5 21h14',
  clean: 'M19 11V8a1 1 0 0 0-1-1h-3V4a3 3 0 0 0-6 0v3H6a1 1 0 0 0-1 1v3zM5 11l-2 10h18l-2-10M9 21v-4M15 21v-4',
  shield: 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1zM9 12l2 2 4-4',
};

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}

/** A button that opens a panel under it; a click outside or Escape closes it. */
export function Menu({ label, children, title, look = 'btn' }: { label: ComponentChildren; children: (close: () => void) => ComponentChildren; title?: string; look?: 'btn' | 'btn line' | 'btn ghost' | 'dots' }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const [left, setLeft] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Measured once it is drawn: it opens upwards when the window has no room under it and more above, and from its
  // button's left edge when it would run out on the left.
  useLayoutEffect(() => {
    if (!open || !panel.current || !wrap.current) return;
    const at = wrap.current.getBoundingClientRect();
    const box = panel.current.getBoundingClientRect();
    const below = window.innerHeight - at.bottom;
    setUp(box.height + 12 > below && at.top > below);
    setLeft(at.right - box.width < 8);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent): void => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const toggle = (): void => {
    if (!open) {
      setUp(false);
      setLeft(false);
    }
    setOpen(!open);
  };
  return (
    <div class="menu-wrap" ref={wrap}>
      <button class={look === 'dots' ? 'btn ghost sm icon' : `${look} sm`} onClick={toggle} aria-expanded={open} aria-haspopup="menu" title={title} {...(look === 'dots' && { 'aria-label': title })}>
        {label}
        {look !== 'dots' && <Icon name="down" size={14} />}
      </button>
      {open && (
        <div class={`menu ${up ? 'up' : ''} ${left ? 'left' : ''}`} role="menu" ref={panel}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ title, hint, disabled = false, onClick }: { title: string; hint?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button class="menu-item" role="menuitem" disabled={disabled} onClick={onClick}>
      <b>{title}</b>
      {hint && <span>{hint}</span>}
    </button>
  );
}

export function Dialog({ title, children, actions, onClose, wide = false }: { title: string; children: ComponentChildren; actions: ComponentChildren; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div class="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header>{title}</header>
        <div class="body">{children}</div>
        <footer>{actions}</footer>
      </div>
    </div>
  );
}

/** What a confirmation asks: shown by the App, answered by `confirm`'s promise. */
export interface Ask {
  title: string;
  body: ComponentChildren;
  ok: string;
  danger?: boolean;
  resolve: (yes: boolean) => void;
}

type Listener<T> = (v: T) => void;
export function channel<T>() {
  const listeners = new Set<Listener<T>>();
  return { emit: (v: T) => listeners.forEach((l) => l(v)), on: (l: Listener<T>) => (listeners.add(l), () => void listeners.delete(l)) };
}

export const asks = channel<Ask>();
export function confirm(a: Omit<Ask, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => asks.emit({ ...a, resolve }));
}

export interface Toast {
  id: number;
  kind: 'ok' | 'bad' | 'info';
  text: string;
  details?: string[];
}
export const toasts = channel<Toast>();
let toastId = 0;
export function toast(kind: Toast['kind'], text: string, details?: string[]): void {
  toasts.emit({ id: ++toastId, kind, text, ...(details && details.length && { details }) });
}

/** The page on screen is to be read again: the header's button, or the r key. */
export const reload = channel<void>();

/** A run of an agent started: its card opens and follows it. */
export const runStarted = channel<string>();

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 2) return 'yesterday';
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} days ago`;
  return new Date(iso).toLocaleDateString();
}

/** `ago` for a narrow column. */
export const since = (iso: string, now?: number): string => ago(iso, now).replace(/ ago$/, '');

export const clock = (iso: string): string => new Date(iso).toLocaleTimeString();

export function copy(text: string): void {
  void navigator.clipboard.writeText(text).then(
    () => toast('ok', `Copied ${text}`),
    () => toast('bad', 'The clipboard is not available here')
  );
}

/** Runs an action, its failure a toast: what every button does with the server's answer. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    toast('bad', e instanceof Error ? e.message : String(e));
    return undefined;
  }
}
