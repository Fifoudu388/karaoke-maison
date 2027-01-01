export const OWNER: string = (import.meta.env.VITE_GITHUB_OWNER as string | undefined) ?? 'Fifoudu388';
export const REPO: string = (import.meta.env.VITE_GITHUB_REPO as string | undefined) ?? 'karaoke-maison';

/** Brokers MQTT publics gratuits (sans compte). Les deux côtés se connectent à tous ceux qui répondent. */
const ENV_BROKERS = (import.meta.env.VITE_BROKERS as string | undefined)?.split(',').map((s) => s.trim()).filter(Boolean);
export const DEFAULT_BROKERS = ENV_BROKERS && ENV_BROKERS.length ? ENV_BROKERS : ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];

const ENV_LIB = (import.meta.env.VITE_LIBRARY_BASE as string | undefined)?.replace(/\/$/, '');

/** Dépôt brut contenant index.json, lyrics/ et status/. */
export const LIBRARY_BASE = ENV_LIB ?? `https://raw.githubusercontent.com/${OWNER}/${REPO}/main/library`;

const ENV_RELEASE = (import.meta.env.VITE_RELEASE_BASE as string | undefined)?.replace(/\/$/, '');

/** Release GitHub contenant les instrumentaux MP3. */
export const RELEASE_BASE = ENV_RELEASE ?? `https://github.com/${OWNER}/${REPO}/releases/download/library`;

export const WORKFLOWS = { addSong: 'add-song.yml', repairLyrics: 'repair-lyrics.yml' };

export const APP_VERSION = '1.0.0';

export function audioUrl(songId: string): string {
  return `${RELEASE_BASE}/${encodeURIComponent(songId)}.mp3`;
}

const ENV_AUDIO_BASE = (import.meta.env.VITE_AUDIO_BASE as string | undefined)?.replace(/\/$/, '');

/**
 * Piste voix guide (voix isolée par Demucs), même durée et même départ que l'instrumental.
 * Servie depuis la branche « audio » du dépôt (raw.githubusercontent.com), qui autorise
 * le CORS : c'est nécessaire pour que la TV Samsung/Tizen décode et mélange la voix
 * par Web Audio (elle ne peut pas lire deux éléments <audio> en même temps).
 */
export const AUDIO_BASE = ENV_AUDIO_BASE ?? `https://raw.githubusercontent.com/${OWNER}/${REPO}/audio`;

export function vocalsUrl(songId: string): string {
  return `${AUDIO_BASE}/${encodeURIComponent(songId)}.vocals.mp3`;
}

/**
 * Instrumental servi depuis la même branche CORS que la voix. La TV décode les deux
 * pistes dans le même contexte Web Audio (AudioBuffer) : elles ont alors exactement
 * la même latence de sortie, indispensable sur Tizen.
 */
export function instrumentalCorsUrl(songId: string): string {
  return `${AUDIO_BASE}/${encodeURIComponent(songId)}.mp3`;
}

export function lyricsUrl(songId: string): string {
  return `${LIBRARY_BASE}/lyrics/${encodeURIComponent(songId)}.json`;
}

export function statusUrl(songId: string): string {
  return `${LIBRARY_BASE}/status/${encodeURIComponent(songId)}.json?t=${Date.now()}`;
}

export function libraryIndexUrl(): string {
  return `${LIBRARY_BASE}/index.json?t=${Date.now()}`;
}

export function addQueueUrl(): string {
  return `${LIBRARY_BASE}/add-queue.json?t=${Date.now()}`;
}

export function appBaseUrl(): string {
  return window.location.origin + window.location.pathname;
}

export function tvUrl(room: string): string {
  return `${appBaseUrl()}#/tv?room=${encodeURIComponent(room)}`;
}

export function joinUrl(room: string): string {
  return `${appBaseUrl()}#/?room=${encodeURIComponent(room)}`;
}

export function repoUrl(): string {
  return `https://github.com/${OWNER}/${REPO}`;
}
