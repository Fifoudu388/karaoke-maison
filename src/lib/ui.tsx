import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';

type IconName =
  | 'play' | 'pause' | 'next' | 'prev' | 'plus' | 'heart' | 'heartFill' | 'trash' | 'up' | 'down'
  | 'search' | 'queue' | 'playlist' | 'party' | 'settings' | 'history' | 'volume' | 'volumeOff' | 'x'
  | 'zap' | 'check' | 'tv' | 'sparkles' | 'music' | 'link' | 'copy' | 'refresh' | 'listPlus' | 'clock'
  | 'chevronRight' | 'chevronLeft' | 'info' | 'alert' | 'wifi' | 'edit' | 'qr' | 'mic' | 'disc' | 'more'
  | 'shield' | 'lock' | 'unlock' | 'message';

const PATHS: Record<IconName, string> = {
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
  next: 'M6 5l10 7-10 7zM17 5h2v14h-2z',
  prev: 'M18 5L8 12l10 7zM5 5h2v14H5z',
  plus: 'M12 5v14M5 12h14',
  heart: 'M12 20s-7.5-4.6-9.3-9.1C1.4 7.6 3.7 4.5 7 4.5c2 0 3.6 1 5 2.6 1.4-1.6 3-2.6 5-2.6 3.3 0 5.6 3.1 4.3 6.4C19.5 15.4 12 20 12 20z',
  heartFill: 'M12 20s-7.5-4.6-9.3-9.1C1.4 7.6 3.7 4.5 7 4.5c2 0 3.6 1 5 2.6 1.4-1.6 3-2.6 5-2.6 3.3 0 5.6 3.1 4.3 6.4C19.5 15.4 12 20 12 20z',
  trash: 'M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4',
  queue: 'M4 6h12M4 12h12M4 18h8M18 15l3 3-3 3',
  playlist: 'M4 6h12M4 12h12M4 18h7M18 12v9M18 12l4-1.5',
  party: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8zM5 2l.6 1.6L7 4.2 5.6 4.8 5 6.5l-.6-1.7L3 4.2l1.4-.6z',
  settings: 'M12 9a3 3 0 100 6 3 3 0 000-6zM19.4 13.5l1.7 1.3-1.7 3-2-.7a7.6 7.6 0 01-1.7 1l-.3 2.1h-3.4l-.3-2.1a7.6 7.6 0 01-1.7-1l-2 .7-1.7-3 1.7-1.3a7 7 0 010-2L4 11.2l1.7-3 2 .7a7.6 7.6 0 011.7-1l.3-2.1h3.4l.3 2.1a7.6 7.6 0 011.7 1l2-.7 1.7 3-1.7 1.3a7 7 0 010 2z',
  history: 'M3 12a9 9 0 109-9M3 12l3-3M3 12l3 3M12 7v5l3.5 2',
  volume: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4 4 0 010 6M18 6.5a7.5 7.5 0 010 11',
  volumeOff: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM16 9.5l5 5M21 9.5l-5 5',
  x: 'M6 6l12 12M18 6L6 18',
  zap: 'M13 2.5L5 13.5h6l-1 8 8-11h-6z',
  check: 'M4.5 12.5l5 5 10-11',
  tv: 'M3 5h18v12H3zM8 21h8M12 17v4',
  sparkles: 'M11 3l1.6 4.4L17 9l-4.4 1.6L11 15l-1.6-4.4L5 9l4.4-1.6zM18.5 14l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z',
  music: 'M9 18V5.5l11-2V16M9 18a3 3 0 11-6 0 3 3 0 016 0zM20 16a3 3 0 11-6 0 3 3 0 016 0z',
  link: 'M10 14a4.5 4.5 0 006.4 0l3-3a4.5 4.5 0 00-6.4-6.4l-1.2 1.2M14 10a4.5 4.5 0 00-6.4 0l-3 3a4.5 4.5 0 006.4 6.4l1.2-1.2',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  refresh: 'M20 11a8 8 0 00-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0014.5 4.5L20 16M20 20v-4h-4',
  listPlus: 'M4 6h12M4 12h12M4 18h7M18 13v7M14.5 16.5h7',
  clock: 'M12 4a8 8 0 100 16 8 8 0 000-16zM12 8v4l2.5 2.5',
  chevronRight: 'M9 5l7 7-7 7',
  chevronLeft: 'M15 5l-7 7 7 7',
  info: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v6M12 7.5v.5',
  alert: 'M12 3l10 18H2zM12 10v5M12 18v.5',
  wifi: 'M2.5 9a14 14 0 0119 0M5.5 12.5a9.5 9.5 0 0113 0M8.5 16a5 5 0 017 0M12 19.5v.5',
  edit: 'M4 20h4L20 8l-4-4L4 16zM13.5 6.5l4 4',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5zM14 19h2M19 14h1',
  mic: 'M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM5.5 11.5a6.5 6.5 0 0013 0M12 18v3M8.5 21h7',
  disc: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 10a2 2 0 100 4 2 2 0 000-4zM12 7.5v.5M12 16v.5',
  more: 'M5 12h.5M12 12h.5M19 12h.5',
  shield: 'M12 3l7.5 3v5.5c0 4.6-3.2 8.4-7.5 9.5-4.3-1.1-7.5-4.9-7.5-9.5V6zM9 12l2.2 2.2L15.5 10',
  lock: 'M6.5 10.5h11V20h-11zM8.5 10.5V8a3.5 3.5 0 017 0v2.5M12 14v2.5',
  unlock: 'M6.5 10.5h11V20h-11zM8.5 10.5V8a3.5 3.5 0 016.7-1.4M12 14v2.5',
  message: 'M4 5.5h16v11H9l-5 4zM8 9.5h8M8 12.5h5',
};

export function Icon({ name, size = 22, filled, className, strokeWidth = 1.9 }: { name: IconName; size?: number; filled?: boolean; className?: string; strokeWidth?: number }) {
  const solid = filled || name === 'play' || name === 'pause' || name === 'next' || name === 'prev' || name === 'zap' || name === 'heartFill';
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={solid ? 'currentColor' : 'none'}
      stroke={solid && name !== 'heartFill' ? 'none' : 'currentColor'}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function QrCode({ text, size = 220, className }: { text: string; size?: number; className?: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(text, { margin: 1, width: Math.max(480, size * 2), errorCorrectionLevel: 'M', color: { dark: '#0b0a12', light: '#ffffff' } })
      .then((url) => {
        if (alive) setSrc(url);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [text, size]);
  return (
    <div className={`qr ${className ?? ''}`} style={{ width: size, height: size }}>
      {src ? <img src={src} alt="QR code" width={size} height={size} draggable={false} /> : null}
    </div>
  );
}

// ---- Toasts ---------------------------------------------------------------
type ToastItem = { id: number; msg: string; kind: 'info' | 'ok' | 'error' };
let toastSeq = 0;
const toastListeners = new Set<(items: ToastItem[]) => void>();
let toastItems: ToastItem[] = [];

export function toast(msg: string, kind: ToastItem['kind'] = 'info', ms = 3200): void {
  const item: ToastItem = { id: ++toastSeq, msg, kind };
  toastItems = [...toastItems.slice(-2), item];
  toastListeners.forEach((l) => l(toastItems));
  window.setTimeout(() => {
    toastItems = toastItems.filter((t) => t.id !== item.id);
    toastListeners.forEach((l) => l(toastItems));
  }, ms);
}

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>(toastItems);
  useEffect(() => {
    toastListeners.add(setItems);
    return () => {
      toastListeners.delete(setItems);
    };
  }, []);
  return (
    <div className="toaster" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          {t.msg}
        </div>
      ))}
    </div>
  );
}

export function Modal({ open, title, onClose, children, wide }: { open: boolean; title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" ref={ref}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Fermer">
            <Icon name="x" size={20} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export { PATHS as _ICON_PATHS };
export type { IconName };
