import type { Settings, Playlist } from './types';

export function uid(prefix = ''): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function formatTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function normalize(s: string): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function moduleRoom(room: string): string {
  return (room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export function makeRoomCode(len = 5): string {
  let out = '';
  for (let i = 0; i < len; i++) out += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  return out;
}

export function parseHash(): { route: string; params: URLSearchParams } {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  return { route: path || '/', params: new URLSearchParams(qs || '') };
}

export function navigate(hash: string): void {
  if (window.location.hash !== hash) window.location.hash = hash;
}

// ---- Stockage local -------------------------------------------------------
const K = {
  settings: 'km.settings.v1',
  favorites: 'km.favorites.v1',
  playlists: 'km.playlists.v1',
  room: 'km.room.v1',
};

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* stockage plein ou bloqué */
  }
}

export function loadSettings(): Settings {
  const base: Settings = { name: '', room: '', token: '', autoPrepare: true, brokers: '', deviceId: uid('d') };
  const s = { ...base, ...read<Partial<Settings>>(K.settings, {}) };
  if (!s.deviceId) s.deviceId = base.deviceId;
  if (!s.room) s.room = read<string>(K.room, '');
  return s;
}

export function saveSettings(s: Settings): void {
  write(K.settings, s);
  if (s.room) write(K.room, s.room);
}

export function loadFavorites(): string[] {
  return read<string[]>(K.favorites, []);
}

export function saveFavorites(ids: string[]): void {
  write(K.favorites, ids);
}

export function loadPlaylists(): Playlist[] {
  return read<Playlist[]>(K.playlists, []);
}

export function savePlaylists(p: Playlist[]): void {
  write(K.playlists, p);
}

export function deviceLabel(deviceId: string): string {
  const ua = navigator.userAgent;
  if (/Fire TV|AFT[A-Z0-9]{2,}|Silk\//i.test(ua)) return 'Fire TV';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'PC Windows';
  return 'Appareil ' + deviceId.slice(-3).toUpperCase();
}

export function guessArtistTitle(query: string): { artist: string; title: string } {
  const q = query.trim();
  // "Artiste - Titre" ou "Artiste – Titre"
  const m = q.match(/^(.+?)\s[-–—]\s(.+)$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { artist: '', title: q };
}

export function isYoutubeUrl(q: string): boolean {
  return /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(q.trim());
}

export function anyUrl(q: string): boolean {
  return /^https?:\/\//i.test(q.trim());
}

/** Empreinte courte et stable d'une clé admin (la clé elle-même n'est jamais publiée dans l'état de la soirée). */
export function hashAdminKey(key: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i * 17), 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** Nouvelle clé admin (gardée sur le téléphone qui devient admin). */
export function makeAdminKey(len = 10): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const arr = new Uint32Array(len);
  try {
    crypto.getRandomValues(arr);
  } catch {
    for (let i = 0; i < len; i++) arr[i] = Math.floor(Math.random() * 0xffffffff);
  }
  for (let i = 0; i < len; i++) out += alphabet[arr[i] % alphabet.length];
  return out;
}

const ADMIN_KEYS_KEY = 'km.adminKeys.v1';

function readAdminKeys(): Record<string, string> {
  try {
    const raw = localStorage.getItem(ADMIN_KEYS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function loadAdminKey(room: string): string {
  const r = moduleRoom(room);
  return r ? readAdminKeys()[r] || '' : '';
}

export function saveAdminKey(room: string, key: string): void {
  const r = moduleRoom(room);
  if (!r || !key) return;
  try {
    const all = readAdminKeys();
    all[r] = key;
    localStorage.setItem(ADMIN_KEYS_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

export function clearAdminKey(room: string): void {
  const r = moduleRoom(room);
  if (!r) return;
  try {
    const all = readAdminKeys();
    delete all[r];
    localStorage.setItem(ADMIN_KEYS_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}

export function timeAgo(ts: number): string {
  const d = Math.max(0, Date.now() - ts);
  const min = Math.floor(d / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const j = Math.floor(h / 24);
  return j === 1 ? 'hier' : `il y a ${j} jours`;
}
