import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { APP_VERSION, DEFAULT_BROKERS, audioUrl, instrumentalCorsUrl, joinUrl, vocalsUrl } from '../lib/config';
import { fetchBuildStatus, fetchLibrary } from '../lib/github';
import { loadLyrics } from '../lib/lyrics';
import { RoomLink, type ConnStatus } from '../lib/mqtt';
import type { Command, HistoryItem, KaraokeState, Library, PendingItem, PreparedLyrics, QueueItem, Song, TvDiag } from '../lib/types';
import { clamp, formatTime, hashAdminKey, makeRoomCode, moduleRoom, uid } from '../lib/util';
import { Icon, QrCode } from '../lib/ui';
import { LyricsView } from './LyricsView';

const EMPTY_LYRICS: PreparedLyrics = { mode: 'none', lines: [], plainLines: [], hasWordSync: false };
const EMPTY_STATE: KaraokeState = {
  v: 1,
  rev: 0,
  updatedAt: 0,
  tvName: 'TV',
  queue: [],
  current: null,
  playing: false,
  position: 0,
  duration: 0,
  volume: 1,
  guide: 0,
  lyricsOffset: 0,
  admin: null,
  queueLocked: false,
  pausedByAdmin: false,
  pauseAtEnd: false,
  adminPauseMessage: '',
  tvMessage: null,
  tvDiag: null,
  tvDiagHidden: false,
  history: [],
  pending: [],
  error: null,
};

/** Délai de l'écran « Au tour de … » (décompte 3-2-1) entre deux chansons. */
const COUNTDOWN_MS = 3000;
/** Commandes de lecture bloquées pendant la pause générale (l'admin doit d'abord l'arrêter). */
const PAUSE_BLOCKED_CMDS = new Set(['play', 'pause', 'toggle', 'next', 'playNow', 'playSong']);

/** Niveau de la voix guide : 0 (instrumental seul) à 1. Tolère une valeur absente ou invalide. */
function normGuide(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, 0, 1) : 0;
}
/** Décalage des paroles en secondes : -2 à +2 (positif = paroles affichées plus tard). */
function normOffset(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(clamp(n, -2, 2) * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}
/** Durée minimale d'un blanc instrumental (secondes) pour montrer ♪ sur la TV : 1 à 8 s, 2,5 s par défaut. */
const DEFAULT_INTERLUDE_SEC = 2.5;
function normInterlude(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return DEFAULT_INTERLUDE_SEC;
  return Math.round(clamp(n, 1, 8) * 2) / 2;
}
/** Compensation manuelle de la voix guide en ms : -800 à +800 (positif = voix entendue plus tard). */
function normGuideOffset(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(clamp(n, -800, 800) / 10) * 10;
  return Object.is(r, -0) ? 0 : r;
}

const TV_DIAG_KEY = 'km.tv.diag.v1';

/** Avance du départ planifié de la voix (secondes) : laisse au navigateur TV le temps de préparer la source sans retarder le départ. */
const VOCAL_START_LEAD = 0.03;
/** On ne recale pas tant que l'écart estimé reste sous ce seuil (secondes). */
const VOCAL_DEADBAND = 0.045;
/** Délai minimal entre deux recalages automatiques (secondes) pour éviter tout pompage. */
const VOCAL_COOLDOWN = 2;
/** Nombre maximal de recalages automatiques par chanson : au-delà, on laisse le réglage manuel agir. */
const VOCAL_MAX_AUTO = 12;

/** Latence de sortie estimée du mélange Web Audio (secondes) : sortie audio + latence de base du contexte. */
function outputLatencyOf(ctx: AudioContext): number {
  const c = ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
  const out = typeof c.outputLatency === 'number' && isFinite(c.outputLatency) ? c.outputLatency : 0;
  const base = typeof c.baseLatency === 'number' && isFinite(c.baseLatency) ? c.baseLatency : 0;
  return Math.max(0, out > 0 ? out : base);
}

function latencyDetail(ctx: AudioContext): string {
  const c = ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
  const out = typeof c.outputLatency === 'number' && isFinite(c.outputLatency) ? c.outputLatency : 0;
  const base = typeof c.baseLatency === 'number' && isFinite(c.baseLatency) ? c.baseLatency : 0;
  return `${Math.round(outputLatencyOf(ctx) * 1000)} ms (sortie ${Math.round(out * 1000)} · base ${Math.round(base * 1000)})`;
}

/** TV Samsung/Tizen : on décode les deux pistes en mono pour diviser par deux la mémoire AudioBuffer. */
function isTvTizen(): boolean {
  try {
    return /Tizen|SMART-TV|SmartTV|SamsungBrowser/i.test(navigator.userAgent || '');
  } catch {
    return false;
  }
}

/** TV Amazon Fire TV (navigateur Silk, Chromium Android) : aucune limite Tizen, on garde le moteur standard. */
function isTvFire(): boolean {
  try {
    return /Fire TV|AFT[A-Z0-9]{2,}|Silk\//i.test(navigator.userAgent || '');
  } catch {
    return false;
  }
}

/** Plafond mémoire de préparation à l'avance sur Fire TV : 185 Mo (Stick 1 Go), 280 Mo (Stick 4K Max / 2 Go et plus). */
function firePrepareMaxBytes(): number {
  try {
    const dm = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    if (typeof dm === 'number' && isFinite(dm) && dm >= 2) return 280 * 1024 * 1024;
  } catch {
    /* navigateur sans deviceMemory : plafond prudent */
  }
  return FIRE_PREPARE_MAX_BYTES;
}

type RemoteAction = 'ok' | 'back' | 'playPause' | 'play' | 'pause' | 'stop' | 'next' | 'prev' | 'left' | 'right' | 'up' | 'down' | 'fullscreen';

/** Touches de la télécommande Fire TV (Silk, Chromium Android) et Samsung/Tizen, avec les codes clavier de chaque système. */
function remoteKeyAction(e: KeyboardEvent): RemoteAction | null {
  const k = e.key || '';
  const c = e.keyCode || 0;
  if (k === 'Enter' || k === 'Select' || k === 'OK' || c === 13 || c === 23) return 'ok';
  if (k === 'GoBack' || k === 'BrowserBack' || k === 'Escape' || k === 'Backspace' || c === 4 || c === 8 || c === 27 || c === 461 || c === 10009) return 'back';
  if (k === 'MediaPlayPause' || c === 179 || c === 85 || c === 10252) return 'playPause';
  if (k === 'MediaPlay' || c === 126 || c === 415) return 'play';
  if (k === 'MediaPause' || c === 127 || c === 19) return 'pause';
  if (k === 'MediaStop' || c === 178 || c === 86 || c === 413) return 'stop';
  if (k === 'MediaTrackNext' || c === 176 || c === 87 || c === 10233) return 'next';
  if (k === 'MediaTrackPrevious' || c === 177 || c === 88 || c === 10232) return 'prev';
  if (k === 'ArrowLeft' || c === 37) return 'left';
  if (k === 'ArrowRight' || c === 39) return 'right';
  if (k === 'ArrowUp' || c === 38) return 'up';
  if (k === 'ArrowDown' || c === 40) return 'down';
  if (k === 'f' || k === 'F') return 'fullscreen';
  return null;
}

/** Bascule le plein écran de la page TV (touche F ou touche « Plein écran » de Silk). */
function toggleTvFullscreen() {
  try {
    const doc = document as Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
    const active = document.fullscreenElement || doc.webkitFullscreenElement;
    if (active) {
      if (document.exitFullscreen) void document.exitFullscreen().catch(() => undefined);
      else if (doc.webkitExitFullscreen) void doc.webkitExitFullscreen();
      return;
    }
    if (el.requestFullscreen) void el.requestFullscreen().catch(() => logTv('plein écran refusé par le navigateur'));
    else if (el.webkitRequestFullscreen) void el.webkitRequestFullscreen();
    else logTv('plein écran indisponible dans ce navigateur');
  } catch {
    /* plein écran facultatif */
  }
}

const MEDIA_UNLOCK_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
/** Version du cache audio : changer le nom abandonne les anciennes entrées (dont une entrée abîmée par un crash). */
const AUDIO_CACHE = 'km-audio-v3';
const OLD_AUDIO_CACHE = 'km-audio-v2';
if (typeof caches !== 'undefined') {
  try {
    void caches.delete(OLD_AUDIO_CACHE).catch(() => undefined);
  } catch {
    /* ignore */
  }
}
/** PCM décodé estimé (instrumental stéréo + voix mono, Float32 à 44,1 kHz) : octets par seconde de chanson. */
const PCM_BYTES_PER_SEC = 44100 * 4 * 3;
/** Plafond mémoire Fire TV : au-delà, la chanson suivante n'est pas décodée pendant la chanson en cours. */
const FIRE_PREPARE_MAX_BYTES = 185 * 1024 * 1024;
/** Tizen : contexte à 44,1 kHz, le débit natif des MP3, pour éviter un rééchantillonnage coûteux au décodage.
 *  (Un contexte à 32 kHz réduisait la mémoire mais ralentissait le décodage d'environ 2x sur CPU bridé.) */
const TIZEN_SAMPLE_RATE = 44100;
type PlayMode = 'none' | 'media' | 'webaudio';
const audioCacheStats = { hits: 0, misses: 0 };

/**
 * Télécharge un MP3 (ou le lit dans le cache). L'écriture en cache est différée APRÈS
 * le décodage et le démarrage : mesurée sur CPU bridé, l'écriture simultanée ralentissait
 * fortement decodeAudioData (et donc le démarrage de la musique).
 */
async function readAudioCached(url: string): Promise<{ ab: ArrayBuffer; store: () => void; bytes: number; cached: boolean }> {
  let cache: Cache | null = null;
  try {
    if (typeof caches !== 'undefined') cache = await caches.open(AUDIO_CACHE);
  } catch {
    cache = null;
  }
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        const ab = await hit.arrayBuffer();
        const declared = Number(hit.headers.get('X-Audio-Size') || 0);
        // Entrée tronquée ou corrompue (crash du navigateur pendant l'écriture) : on la jette et on retélécharge.
        if (ab.byteLength > 1000 && (!declared || declared === ab.byteLength)) {
          audioCacheStats.hits += 1;
          logTv('cache audio :', url.split('/').pop());
          return { ab, store: () => undefined, bytes: ab.byteLength, cached: true };
        }
        logTv('cache audio invalide, entrée supprimée :', url.split('/').pop());
        await cache.delete(url);
      } else {
        audioCacheStats.hits += 0;
      }
    } catch {
      /* cache illisible : on repasse par le réseau */
    }
  }
  audioCacheStats.misses += 1;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ab = await res.arrayBuffer();
  let copy: ArrayBuffer | null = null;
  if (cache) {
    try {
      copy = ab.slice(0);
    } catch {
      copy = null;
    }
  }
  let stored = false;
  const store = () => {
    if (stored || !cache || !copy) return;
    stored = true;
    const c = cache;
    const data = copy;
    copy = null;
    window.setTimeout(() => {
      try {
        void c
          .put(
            url,
            new Response(data, {
              headers: {
                'Content-Type': 'audio/mpeg',
                'X-Audio-Size': String(data.byteLength),
              },
            }),
          )
          .then(() => pruneAudioCache(c))
          .catch(() => undefined);
      } catch {
        /* cache facultatif */
      }
    }, 2500);
  };
  return { ab, store, bytes: ab.byteLength, cached: false };
}

async function evictAudioCache(url: string): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(AUDIO_CACHE);
    await cache.delete(url);
  } catch {
    /* ignore */
  }
}

async function pruneAudioCache(cache: Cache): Promise<void> {
  try {
    const keys = await cache.keys();
    const maxEntries = 16;
    if (keys.length > maxEntries) {
      for (const k of keys.slice(0, keys.length - maxEntries)) await cache.delete(k);
    }
  } catch {
    /* ignore */
  }
}

/** Précharge un MP3 dans le cache sans le décoder (chanson suivante). */
async function prefetchAudioUrl(url: string): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(AUDIO_CACHE);
    const hit = await cache.match(url);
    if (hit) return;
    const res = await fetch(url);
    if (!res.ok) return;
    await cache.put(url, res);
    await pruneAudioCache(cache);
  } catch {
    /* préchargement facultatif */
  }
}

type TrackTiming = { bytes: number; fetchMs: number; decodeMs: number; cached: boolean; prepared: boolean };
type PrepResult = { buffer: AudioBuffer | null; timing?: TrackTiming; error?: string };
/** Chanson suivante téléchargée et décodée à l'avance (musique + voix) pour un départ simultané. */
type PreparedSong = {
  songId: string;
  title: string;
  music: AudioBuffer | null;
  voice: AudioBuffer | null;
  musicTiming?: TrackTiming;
  voiceTiming?: TrackTiming;
  ready: boolean;
  musicP: Promise<PrepResult>;
  voiceP: Promise<PrepResult>;
};

const EMPTY_DIAG: TvDiag = { ctx: '-', engine: '-', vocal: '-', playback: '-', gain: '-', level: '-', voicePos: '-', latency: '-', corrections: '-', audio: '-', perf: '-', tracks: '-', prep: '-', status: '-' };

/** Trace claire des événements audio de la TV (console du navigateur TV). */
function logTv(...args: unknown[]) {
  console.log('[karaoke-tv]', ...args);
}

const TV_ROOM_KEY = 'km.tv.room.v1';
const TV_STATE_KEY = 'km.tv.state.v1';

function loadTvState(): KaraokeState {
  try {
    const raw = localStorage.getItem(TV_STATE_KEY);
    if (raw) {
      const s = JSON.parse(raw) as KaraokeState;
      if (s && s.v === 1) {
        return {
          ...EMPTY_STATE,
          ...s,
          guide: normGuide((s as Partial<KaraokeState>).guide),
          lyricsOffset: normOffset((s as Partial<KaraokeState>).lyricsOffset),
          interludeSec: normInterlude((s as Partial<KaraokeState>).interludeSec),
          guideOffset: normGuideOffset((s as Partial<KaraokeState>).guideOffset),
          // L'admin et la pause générale survivent à un rafraîchissement / relancement de la TV.
          admin: s.admin && typeof s.admin.id === 'string' && s.admin.id ? { id: s.admin.id, name: String(s.admin.name || 'Admin'), since: Number(s.admin.since) || Date.now() } : null,
          queueLocked: !!s.queueLocked,
          pausedByAdmin: !!s.pausedByAdmin,
          pauseAtEnd: !!s.pauseAtEnd,
          adminPauseMessage: typeof s.adminPauseMessage === 'string' ? s.adminPauseMessage.slice(0, 240) : '',
          tvMessage: s.tvMessage && s.tvMessage.text ? { id: String(s.tvMessage.id || 'm'), text: String(s.tvMessage.text).slice(0, 240), mode: s.tvMessage.mode === 'fullscreen' ? 'fullscreen' : 'banner', at: Number(s.tvMessage.at) || Date.now() } : null,
          // Le réglage « bouton Diagnostic masqué » survit à un rechargement ; le diagnostic est recalculé après démarrage.
          tvDiagHidden: !!s.tvDiagHidden,
          tvDiag: null,
          // Au chargement de la page TV, on retente la voix guide (utile après une mise à jour).
          guideAvailable: true,
          guideError: null,
          guideNeedsGesture: false,
          playing: false,
          current: s.current ? { ...s.current } : null,
          error: null,
          queue: Array.isArray(s.queue) ? s.queue : [],
          pending: Array.isArray(s.pending) ? s.pending : [],
          history: Array.isArray(s.history) ? s.history : [],
        };
      }
    }
  } catch {
    /* état local illisible */
  }
  return { ...EMPTY_STATE };
}

function saveTvState(s: KaraokeState) {
  try {
    localStorage.setItem(TV_STATE_KEY, JSON.stringify({ ...s, updatedAt: Date.now() }));
  } catch {
    /* ignore */
  }
}

function hashHue(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 360;
  return h;
}

export default function TVScreen({ roomParam }: { roomParam: string }) {
  const [room] = useState<string>(() => {
    const fromUrl = moduleRoom(roomParam);
    if (fromUrl) return fromUrl;
    let saved = '';
    try {
      saved = moduleRoom(localStorage.getItem(TV_ROOM_KEY) || '');
    } catch {
      /* ignore */
    }
    const code = saved || makeRoomCode();
    try {
      localStorage.setItem(TV_ROOM_KEY, code);
    } catch {
      /* ignore */
    }
    return code;
  });

  const [state, setState] = useState<KaraokeState | null>(null);
  const [started, setStarted] = useState(false);
  const [time, setTime] = useState(0);
  // Écran entre deux chansons : « Au tour de <prénom> » + décompte 3-2-1.
  const [countdown, setCountdown] = useState<{ item: QueueItem; endsAt: number } | null>(null);
  const countdownRef = useRef<{ item: QueueItem; endsAt: number } | null>(null);
  const [cdNow, setCdNow] = useState(() => Date.now());
  const [lyrics, setLyrics] = useState<PreparedLyrics>(EMPTY_LYRICS);
  const [conn, setConn] = useState<ConnStatus>({ connected: 0, total: 0, brokers: [] });
  const [now, setNow] = useState(() => new Date());
  // Paroles mot-à-mot : 10 images/s. Paroles ligne par ligne / non synchronisées : 5 images/s suffisent
  // (la barre de progression est lissée par sa transition CSS et les lignes changent rarement).
  const wordSyncRef = useRef(false);
  wordSyncRef.current = lyrics.mode === 'synced' && lyrics.hasWordSync;
  const lastTimeTickRef = useRef(0);

  const stateRef = useRef<KaraokeState | null>(null);
  const linkRef = useRef<RoomLink | null>(null);
  const guideActiveRef = useRef(false);
  const guideSupportedRef = useRef(true);
  const guideLoadTokenRef = useRef(0);
  const guideLoadMsgRef = useRef('aucune piste');
  const guideNeedsGestureRef = useRef(false);
  const desiredPlayingRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  // Instrumental ET voix passent par le même AudioContext (même latence de sortie).
  const musicVolumeRef = useRef<GainNode | null>(null);
  const musicBufferRef = useRef<{ songId: string; buffer: AudioBuffer } | null>(null);
  const musicSourceRef = useRef<{ src: AudioBufferSourceNode; gain: GainNode } | null>(null);
  const musicAnchorRef = useRef<{ buf: number; ctx: number } | null>(null);
  const musicLoadTokenRef = useRef(0);
  const pausedPosRef = useRef(0);
  const musicEndedRef = useRef(false);
  const decodeQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const onEndedRef = useRef<() => void>(() => undefined);
  const playNextRef = useRef<(completed: boolean) => void>(() => undefined);
  const maybeStartVocalRef = useRef<() => void>(() => undefined);
  const musicPositionRef = useRef<() => number>(() => 0);
  const vocalGainRef = useRef<GainNode | null>(null);
  const vocalBufferRef = useRef<{ songId: string; buffer: AudioBuffer } | null>(null);
  // Source voix unique + son gain propre (pour les fondus croisés) ; l'ancre donne la position
  // du tampon au temps du contexte.
  const vocalVoiceRef = useRef<{ src: AudioBufferSourceNode; gain: GainNode } | null>(null);
  const vocalAnchorRef = useRef<{ buf: number; ctx: number; rate: number } | null>(null);
  const vocalStatsRef = useRef({ starts: 0, hard: 0, lastHardAt: -99, driftMs: 0 });
  const [guideNeedsGesture, setGuideNeedsGesture] = useState(false);
  const [diagOpen, setDiagOpen] = useState(() => {
    try {
      return localStorage.getItem(TV_DIAG_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [diag, setDiag] = useState<TvDiag>(EMPTY_DIAG);
  const diagOpenRef = useRef(diagOpen);
  const remoteActionRef = useRef<(a: RemoteAction) => void>(() => undefined);
  const libraryRef = useRef<Map<string, Song>>(new Map());
  const currentUidRef = useRef<string | null>(null);
  const startedRef = useRef(false);
  const applyRef = useRef<(c: Command) => void>(() => undefined);
  const skipTimerRef = useRef<number | null>(null);
  const resolvingRef = useRef<Set<string>>(new Set());
  // Transport TV : « media » = <audio> léger quand la voix guide est à 0 %,
  // « webaudio » = instrumental + voix décodés dans le même contexte dès que la jauge monte.
  const modeRef = useRef<PlayMode>('none');
  const mediaElRef = useRef<HTMLAudioElement | null>(null);
  const mediaSongIdRef = useRef<string | null>(null);
  const mediaLoadTokenRef = useRef(0);
  const musicDecodeGateRef = useRef<Promise<unknown>>(Promise.resolve());
  const musicLoadingRef = useRef<{ token: number; songId: string } | null>(null);
  const guideLoadingRef = useRef<{ token: number; songId: string } | null>(null);
  const prefetchingRef = useRef<Set<string>>(new Set());
  const perfRef = useRef<{ clickAt: number; musicStartMs: number | null; voiceStartMs: number | null }>({
    clickAt: 0,
    musicStartMs: null,
    voiceStartMs: null,
  });
  // Temps de téléchargement / décodage de la chanson en cours (affichés dans le diagnostic).
  const trackTimingsRef = useRef<{ music?: TrackTiming; voice?: TrackTiming }>({});
  // Chanson suivante préparée à l'avance (musique + voix décodées) pour démarrer sans attente.
  const preparedRef = useRef<PreparedSong | null>(null);
  // Dernière chanson dont la préparation à l'avance a été différée faute de mémoire (log une seule fois).
  const prepareDeferredRef = useRef<string | null>(null);
  // Dernier instantané de diagnostic publié dans l'état (évite de republier un état identique).
  const lastDiagSentRef = useRef('');

  const saveAndSet = useCallback((next: KaraokeState) => {
    stateRef.current = next;
    setState(next);
    saveTvState(next);
  }, []);

  const publish = useCallback((next: KaraokeState) => {
    linkRef.current?.publishState(next);
  }, []);

  const syncAudio = useCallback((s: KaraokeState) => {
    if (s.current) {
      s.position = Math.max(0, musicPositionRef.current());
      s.playing = desiredPlayingRef.current;
      const dur = musicBufferRef.current?.buffer.duration;
      if (dur && isFinite(dur) && dur > 0) s.duration = dur;
    } else {
      s.position = 0;
      s.playing = false;
    }
  }, []);

  const commit = useCallback(
    (mutate: (draft: KaraokeState) => void) => {
      const prev = stateRef.current ?? { ...EMPTY_STATE };
      const next: KaraokeState = { ...prev };
      mutate(next);
      next.rev = prev.rev + 1;
      next.updatedAt = Date.now();
      syncAudio(next);
      saveAndSet(next);
      publish(next);
    },
    [publish, saveAndSet, syncAudio],
  );

  // ---------------------------------------------------------------------------
  // Moteur audio unique (Web Audio) : instrumental ET voix guide sont téléchargés,
  // décodés dans des AudioBuffer du MÊME AudioContext puis lus par deux
  // AudioBufferSourceNode. Aucun élément <audio> n'est utilisé : les deux pistes
  // ont donc exactement la même latence de sortie, même si le chemin média de la
  // TV Samsung/Tizen est très en retard. Sur Tizen, les deux pistes sont décodées
  // en mono pour limiter la mémoire.
  // ---------------------------------------------------------------------------

  const initAudioEngine = useCallback(() => {
    if (audioCtxRef.current) {
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => undefined);
      }
      return audioCtxRef.current;
    }
    const AC: typeof AudioContext | undefined =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    try {
      // Tizen : 44,1 kHz (débit natif des MP3, décodage sans rééchantillonnage). Repli silencieux sinon.
      // Fire TV : même fréquence native 44,1 kHz (le décodage ne rééchantillonne plus vers 48 kHz).
      let ctx: AudioContext;
      if (isTvTizen()) {
        try {
          ctx = new AC({ sampleRate: TIZEN_SAMPLE_RATE, latencyHint: 'playback' });
        } catch {
          ctx = new AC();
        }
      } else if (isTvFire()) {
        try {
          ctx = new AC({ sampleRate: TIZEN_SAMPLE_RATE });
        } catch {
          ctx = new AC();
        }
      } else {
        ctx = new AC();
      }
      const musicVol = ctx.createGain();
      musicVol.gain.value = clamp(stateRef.current?.volume ?? 1, 0, 1);
      musicVol.connect(ctx.destination);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(ctx.destination);
      audioCtxRef.current = ctx;
      musicVolumeRef.current = musicVol;
      vocalGainRef.current = gain;
      if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
      return ctx;
    } catch (err) {
      logTv('Web Audio indisponible :', err);
      return null;
    }
  }, []);

  /** Volume de l'instrumental (gain maître Web Audio). */
  const applyMusicVolume = useCallback(() => {
    const v = clamp(stateRef.current?.volume ?? 1, 0, 1);
    const g = musicVolumeRef.current;
    if (g) {
      try {
        g.gain.value = v;
      } catch {
        /* ignore */
      }
    }
    const el = mediaElRef.current;
    if (el) {
      try {
        el.volume = v;
      } catch {
        /* ignore */
      }
    }
  }, []);

  /** Décode un MP3 dans un AudioBuffer. Tizen : un seul décodage à la fois (mémoire maîtrisée).
   *  Fire TV / autres : décodages en parallèle (musique et voix en même temps). */
  const decodeAudioBuffer = useCallback((ctx: AudioContext, ab: ArrayBuffer, opts?: { mono?: boolean }): Promise<AudioBuffer> => {
    const mono = !!opts?.mono || isTvTizen();
    const task = () =>
      new Promise<AudioBuffer>((resolve, reject) => {
        let settled = false;
        const ok = (b: AudioBuffer) => {
          if (!settled) {
            settled = true;
            resolve(b);
          }
        };
        const ko = (e: unknown) => {
          if (!settled) {
            settled = true;
            reject(e instanceof Error ? e : new Error('décodage impossible'));
          }
        };
        try {
          const p = ctx.decodeAudioData(ab, ok, ko);
          if (p && typeof p.then === 'function') p.then(ok, ko);
        } catch (e) {
          ko(e);
        }
      }).then((buffer) => {
        // Mixage mono demandé (Tizen, ou voix guide sur Fire TV) : deux fois moins de mémoire.
        // Boucle déroulée pour 2 canaux : beaucoup plus rapide sur le CPU lent de la TV.
        if (mono && buffer.numberOfChannels > 1) {
          const mono = ctx.createBuffer(1, buffer.length, buffer.sampleRate);
          const out = mono.getChannelData(0);
          if (buffer.numberOfChannels === 2) {
            const l = buffer.getChannelData(0);
            const r = buffer.getChannelData(1);
            for (let i = 0; i < out.length; i++) out[i] = (l[i] + r[i]) * 0.5;
          } else {
            const chans: Float32Array[] = [];
            for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
            const inv = 1 / chans.length;
            for (let i = 0; i < out.length; i++) {
              let sum = 0;
              for (let c = 0; c < chans.length; c++) sum += chans[c][i];
              out[i] = sum * inv;
            }
          }
          return mono;
        }
        return buffer;
      });
    if (isTvTizen()) {
      const p = decodeQueueRef.current.then(task, task);
      decodeQueueRef.current = p.then(() => undefined, () => undefined);
      return p;
    }
    return task();
  }, []);

  /** Télécharge et décode une piste ; si une entrée de cache est corrompue, l'efface et réessaie une fois par le réseau. */
  const decodeTrack = useCallback(
    async (ctx: AudioContext, url: string, opts?: { mono?: boolean; prepared?: boolean }): Promise<{ buffer: AudioBuffer; timing: TrackTiming }> => {
      const t0 = performance.now();
      let r = await readAudioCached(url);
      const t1 = performance.now();
      let buffer: AudioBuffer;
      try {
        buffer = await decodeAudioBuffer(ctx, r.ab, { mono: !!opts?.mono });
      } catch (err) {
        await evictAudioCache(url);
        if (!r.cached) throw err;
        logTv('cache audio corrompu, nouvel essai réseau :', url.split('/').pop());
        r = await readAudioCached(url);
        buffer = await decodeAudioBuffer(ctx, r.ab, { mono: !!opts?.mono });
      }
      const t2 = performance.now();
      r.store();
      return {
        buffer,
        timing: {
          bytes: r.bytes,
          fetchMs: Math.max(0, Math.round(t1 - t0)),
          decodeMs: Math.max(0, Math.round(t2 - t1)),
          cached: r.cached,
          prepared: !!opts?.prepared,
        },
      };
    },
    [decodeAudioBuffer],
  );

  /** Position (secondes) de l'instrumental, quel que soit le transport (média ou Web Audio). */
  const musicPosition = useCallback((): number => {
    if (modeRef.current === 'media') {
      const el = mediaElRef.current;
      if (el) {
        const t = el.currentTime || 0;
        const d = el.duration;
        return Math.max(0, isFinite(d) && d > 0 ? Math.min(t, d) : t);
      }
      return pausedPosRef.current;
    }
    const ctx = audioCtxRef.current;
    const anchor = musicAnchorRef.current;
    if (ctx && anchor && musicSourceRef.current) {
      const dur = musicBufferRef.current?.buffer.duration ?? Infinity;
      // Position exacte sur l'horloge (peut être légèrement négative dans les 30 ms qui précèdent le départ planifié).
      return Math.min(dur, anchor.buf + (ctx.currentTime - anchor.ctx));
    }
    const el = mediaElRef.current;
    // Bascule média → Web Audio en cours de chargement : le média continue d'avancer.
    if (el && !el.paused && !el.ended) return Math.max(0, el.currentTime || 0);
    if (musicEndedRef.current && musicBufferRef.current) return musicBufferRef.current.buffer.duration;
    return pausedPosRef.current;
  }, []);

  /** Arrête la source de l'instrumental ; `fade` > 0 : petit fondu de sortie sans clic. */
  const stopMusicSource = useCallback((fade = 0) => {
    const m = musicSourceRef.current;
    const anchor = musicAnchorRef.current;
    const ctx = audioCtxRef.current;
    if (m && anchor && ctx) {
      const dur = musicBufferRef.current?.buffer.duration ?? Infinity;
      pausedPosRef.current = clamp(anchor.buf + Math.max(0, ctx.currentTime - anchor.ctx), 0, dur);
    }
    musicSourceRef.current = null;
    musicAnchorRef.current = null;
    if (!m) return;
    try {
      m.src.onended = null;
    } catch {
      /* ignore */
    }
    try {
      if (fade > 0 && ctx) {
        const now = ctx.currentTime;
        const g = Math.max(0, m.gain.gain.value);
        m.gain.gain.cancelScheduledValues(now);
        m.gain.gain.setValueAtTime(g, now);
        m.gain.gain.linearRampToValueAtTime(0, now + fade);
        m.src.stop(now + fade + 0.02);
        window.setTimeout(() => {
          try {
            m.gain.disconnect();
          } catch {
            /* ignore */
          }
        }, Math.ceil((fade + 0.06) * 1000));
        return;
      }
      m.src.stop();
    } catch {
      /* ignore */
    }
    try {
      m.gain.disconnect();
    } catch {
      /* ignore */
    }
  }, []);

  /** Élément <audio> unique et réutilisé pour le mode rapide (jauge voix à 0 %). */
  const ensureMediaEl = useCallback(() => {
    let el = mediaElRef.current;
    if (el) return el;
    el = new Audio();
    el.preload = 'auto';
    el.setAttribute('playsinline', '');
    el.addEventListener('playing', () => {
      if (perfRef.current.clickAt > 0 && perfRef.current.musicStartMs == null) {
        perfRef.current.musicStartMs = Math.round(performance.now() - perfRef.current.clickAt);
        logTv(modeRef.current === 'webaudio' ? 'instrumental démarré (média TV, pré-roll)' : 'instrumental démarré (média TV)');
      }
    });
    mediaElRef.current = el;
    return el;
  }, []);

  /** Met en pause / libère l'élément média (sans jamais toucher au Web Audio). */
  const stopMediaPlayback = useCallback((clear = false) => {
    const el = mediaElRef.current;
    if (!el) return;
    try {
      if (modeRef.current === 'media' || clear) pausedPosRef.current = Math.max(0, el.currentTime || 0);
      el.pause();
    } catch {
      /* ignore */
    }
    if (clear) {
      mediaSongIdRef.current = null;
      try {
        el.onended = null;
        el.onerror = null;
        el.removeAttribute('src');
        el.load();
      } catch {
        /* ignore */
      }
    }
  }, []);

  /** Démarre l'instrumental à `offset` secondes, dans le même contexte que la voix. */
  const startMusicAt = useCallback(
    (offset: number) => {
      const ctx = audioCtxRef.current;
      const master = musicVolumeRef.current;
      const mb = musicBufferRef.current;
      if (!ctx || !master || !mb) return false;
      stopMusicSource();
      try {
        if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
        const src = ctx.createBufferSource();
        const g = ctx.createGain();
        src.buffer = mb.buffer;
        src.connect(g);
        g.connect(master);
        const now = ctx.currentTime;
        const when = now + VOCAL_START_LEAD;
        const safe = clamp(offset, 0, Math.max(0, mb.buffer.duration - 0.02));
        src.start(when, safe);
        musicSourceRef.current = { src, gain: g };
        musicAnchorRef.current = { buf: safe, ctx: when };
        musicEndedRef.current = false;
        pausedPosRef.current = safe;
        desiredPlayingRef.current = true;
        src.onended = () => {
          if (musicSourceRef.current?.src === src) {
            musicSourceRef.current = null;
            musicAnchorRef.current = null;
            musicEndedRef.current = true;
            onEndedRef.current();
          }
        };
        logTv('instrumental démarré (Web Audio) à', safe.toFixed(2), 's');
        if (perfRef.current.musicStartMs == null) perfRef.current.musicStartMs = Math.round(performance.now() - perfRef.current.clickAt);
        maybeStartVocalRef.current();
        return true;
      } catch (err) {
        logTv('échec du démarrage de l’instrumental :', err);
        return false;
      }
    },
    [stopMusicSource],
  );

  const failMusic = useCallback(
    (reason: string) => {
      const s = stateRef.current;
      if (!s || !s.current) return;
      const failed = s.current;
      desiredPlayingRef.current = false;
      musicLoadTokenRef.current += 1;
      stopMusicSource();
      stopMediaPlayback(true);
      logTv('lecture instrumentale impossible :', reason);
      commit((d) => {
        d.error = `Impossible de lire « ${failed.title} » (${reason}).`;
        d.playing = false;
      });
      if (skipTimerRef.current) window.clearTimeout(skipTimerRef.current);
      skipTimerRef.current = window.setTimeout(() => {
        const now = stateRef.current;
        if (now && now.current && now.current.uid === failed.uid) playNextRef.current(false);
      }, 3500);
    },
    [commit, stopMediaPlayback, stopMusicSource],
  );

  /** Lecture rapide de l'instrumental seul via l'élément <audio> (aucun décodage, mémoire minimale). */
  const startMediaFor = useCallback(
    (item: QueueItem, token: number, opts?: { preroll?: boolean }) => {
      const preroll = !!opts?.preroll;
      const el = ensureMediaEl();
      const url = audioUrl(item.songId);
      logTv(preroll ? 'pré-roll média rapide :' : 'lecture média rapide :', url);
      try {
        if (!preroll) modeRef.current = 'media';
        mediaSongIdRef.current = item.songId;
        el.onended = () => {
          if (mediaLoadTokenRef.current !== token || currentUidRef.current !== item.uid) return;
          // En pré-roll, si le Web Audio a déjà pris le relais, c'est sa source qui gère la fin.
          if (preroll && musicSourceRef.current) return;
          musicEndedRef.current = true;
          onEndedRef.current();
        };
        el.onerror = () => {
          if (mediaLoadTokenRef.current !== token || currentUidRef.current !== item.uid) return;
          const code = el.error ? el.error.code : 0;
          logTv('échec lecture média TV (code', code, ')');
          // En pré-roll, le Web Audio peut encore réussir : on ne bloque pas la chanson.
          if (preroll) return;
          failMusic(`erreur du lecteur média (code ${code})`);
        };
        el.muted = false;
        el.volume = clamp(stateRef.current?.volume ?? 1, 0, 1);
        el.src = url;
        el.load();
        try {
          el.currentTime = 0;
        } catch {
          /* ignore */
        }
        const p = el.play();
        if (p && typeof p.catch === 'function') {
          p.catch((err) => {
            if (mediaLoadTokenRef.current !== token || currentUidRef.current !== item.uid) return;
            const msg = (err as Error)?.message || 'lecture refusée';
            logTv('lecture média refusée :', msg);
            if (!preroll) failMusic(msg);
          });
        }
      } catch (err) {
        if (!preroll) failMusic((err as Error)?.message || 'lecture média impossible');
      }
    },
    [ensureMediaEl, failMusic],
  );

  /** Charge et décode l'instrumental de la chanson dans le contexte Web Audio. */
  const loadMusicFor = useCallback(
    (item: QueueItem, token: number) => {
      const ctx = initAudioEngine();
      if (!ctx) {
        failMusic('Web Audio indisponible');
        return;
      }
      const existing = musicBufferRef.current;
      if (existing && existing.songId === item.songId) {
        logTv('instrumental déjà en mémoire :', item.songId);
        musicDecodeGateRef.current = Promise.resolve();
        if (desiredPlayingRef.current && !musicSourceRef.current) {
          let pos = pausedPosRef.current;
          const el = mediaElRef.current;
          if (el && !el.paused && !el.ended) {
            pos = el.currentTime;
            try {
              el.pause();
            } catch {
              /* ignore */
            }
          }
          startMusicAt(pos);
        }
        return;
      }
      musicBufferRef.current = null;
      stopMusicSource();
      musicLoadingRef.current = { token, songId: item.songId };
      const url = instrumentalCorsUrl(item.songId);
      logTv('chargement de l’instrumental :', url);
      // Prépare à l'avance (ou déjà prête) : on réutilise son téléchargement et son décodage.
      // Sinon : téléchargement puis décodage. Sur Fire TV / navigateur récent, la voix ne bloque
      // plus l'instrumental : les deux se décodent en parallèle (sur Tizen, la voix attend toujours).
      const prep = preparedRef.current && preparedRef.current.songId === item.songId ? preparedRef.current : null;
      const fromPrep = prep
        ? prep.musicP.then((res) => (res.buffer ? { buffer: res.buffer, timing: res.timing as TrackTiming } : null))
        : Promise.resolve(null);
      const chain = fromPrep
        .then((res) => res ?? decodeTrack(ctx, url))
        .then(({ buffer, timing }) => {
          trackTimingsRef.current.music = timing;
          if (musicLoadingRef.current?.token === token) musicLoadingRef.current = null;
          if (token !== musicLoadTokenRef.current || currentUidRef.current !== item.uid) return;
          musicBufferRef.current = { songId: item.songId, buffer };
          pausedPosRef.current = 0;
          logTv('instrumental prêt (Web Audio) :', buffer.duration.toFixed(1), 's', buffer.numberOfChannels, 'canal(aux)', Math.round(buffer.sampleRate / 1000), 'kHz');
          if (desiredPlayingRef.current) {
            // Bascule depuis le média (jauge voix montée en cours de chanson) : on reprend la
            // position exacte du média, puis on l'arrête pour ne pas jouer deux fois la musique.
            let pos = pausedPosRef.current;
            const el = mediaElRef.current;
            if (el && !el.paused && !el.ended) {
              pos = el.currentTime;
              try {
                el.pause();
              } catch {
                /* ignore */
              }
            }
            startMusicAt(pos);
          }
        })
        .catch((err: unknown) => {
          if (musicLoadingRef.current?.token === token) musicLoadingRef.current = null;
          if (token !== musicLoadTokenRef.current || currentUidRef.current !== item.uid) return;
          const msg = (err as Error)?.message || 'erreur réseau';
          logTv('échec chargement instrumental :', msg);
          failMusic(msg);
        });
      musicDecodeGateRef.current = chain.then(
        () => undefined,
        () => undefined,
      );
    },
    [decodeTrack, failMusic, initAudioEngine, startMusicAt, stopMusicSource],
  );

  // Niveau de la piste voix : volume TV × jauge « Voix guide ». Ne touche QUE le gain de la voix.
  const applyGuideVolume = useCallback(() => {
    const gain = vocalGainRef.current;
    if (!gain) return;
    const s = stateRef.current;
    const master = clamp(s?.volume ?? 1, 0, 1);
    const level = normGuide(s?.guide);
    const active = guideActiveRef.current && guideSupportedRef.current;
    const target = active ? clamp(master * level, 0, 1) : 0;
    try {
      gain.gain.value = target;
    } catch {
      /* ignore */
    }
  }, []);

  /** Arrête la source voix. `fade` > 0 : petit fondu de sortie pour éviter tout clic. */
  const stopVocalSource = useCallback((fade = 0) => {
    const voice = vocalVoiceRef.current;
    vocalVoiceRef.current = null;
    vocalAnchorRef.current = null;
    if (!voice) return;
    const ctx = audioCtxRef.current;
    try {
      voice.src.onended = null;
    } catch {
      /* ignore */
    }
    try {
      if (fade > 0 && ctx) {
        const now = ctx.currentTime;
        const g = Math.max(0, voice.gain.gain.value);
        voice.gain.gain.cancelScheduledValues(now);
        voice.gain.gain.setValueAtTime(g, now);
        voice.gain.gain.linearRampToValueAtTime(0, now + fade);
        voice.src.stop(now + fade + 0.02);
        window.setTimeout(() => {
          try {
            voice.gain.disconnect();
          } catch {
            /* ignore */
          }
        }, Math.ceil((fade + 0.06) * 1000));
        return;
      }
      voice.src.stop();
    } catch {
      /* ignore */
    }
    try {
      voice.gain.disconnect();
    } catch {
      /* ignore */
    }
  }, []);

  /** Position (secondes) de la voix dans le tampon, au temps courant du contexte audio. */
  const vocalPosition = useCallback((): number | null => {
    const ctx = audioCtxRef.current;
    const anchor = vocalAnchorRef.current;
    if (!ctx || !anchor || !vocalVoiceRef.current) return null;
    return anchor.buf + (ctx.currentTime - anchor.ctx) * anchor.rate;
  }, []);

  const hasVocalsFor = useCallback(
    (item: QueueItem) => !!(item.hasVocals || libraryRef.current.get(item.songId)?.hasVocals),
    [],
  );

  /**
   * Démarre la voix pour être entendue au même instant que l'instrumental.
   * `musicTime` = position actuelle de l'instrumental (audio.currentTime).
   * On planifie le départ dans VOCAL_START_LEAD secondes à un instant exact du contexte,
   * et on compense la latence de sortie audio pour que « entendu » = « position musique ».
   * Avec `fade`, la nouvelle source démarre en fondu croisé pendant que l'ancienne s'éteint
   * (utilisé pour les grands recals : aucun trou, aucun clic).
   */
  const startVocalAt = useCallback(
    (musicTime: number, opts?: { fade?: number }) => {
      const ctx = audioCtxRef.current;
      const master = vocalGainRef.current;
      const vb = vocalBufferRef.current;
      if (!ctx || !master || !vb) return false;
      const fade = Math.max(0, opts?.fade ?? 0);
      const old = fade > 0 ? vocalVoiceRef.current : null;
      if (!old) stopVocalSource();
      let oldStopped = false;
      try {
        if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
        const src = ctx.createBufferSource();
        const voiceGain = ctx.createGain();
        src.buffer = vb.buffer;
        src.playbackRate.value = 1;
        voiceGain.gain.value = old ? 0 : 1;
        src.connect(voiceGain);
        voiceGain.connect(master);
        const now = ctx.currentTime;
        const when = now + VOCAL_START_LEAD;
        // Instrumental et voix passent par le même contexte : même latence de sortie, rien à compenser.
        // On calcule la position EXACTE de l'instrumental à l'instant `now` (même lecture de l'horloge)
        // pour que le départ planifié de la voix tombe sur la même position au même instant `when`.
        // Compensation manuelle : positive = voix entendue plus tard (on recule sa position).
        const manual = normGuideOffset(stateRef.current?.guideOffset) / 1000;
        const mAnchor = musicAnchorRef.current;
        const mDur = musicBufferRef.current?.buffer.duration ?? Infinity;
        const musicNow = mAnchor ? Math.min(mDur, mAnchor.buf + (now - mAnchor.ctx)) : musicTime;
        const raw = musicNow + (when - now) - manual;
        const safe = clamp(raw, 0, Math.max(0, vb.buffer.duration - 0.02));
        src.start(when, safe);
        if (old) {
          try {
            voiceGain.gain.setValueAtTime(0, when);
            voiceGain.gain.linearRampToValueAtTime(1, when + fade);
            const oldGain = old.gain.gain;
            oldGain.cancelScheduledValues(when);
            oldGain.setValueAtTime(1, when);
            oldGain.linearRampToValueAtTime(0, when + fade);
            old.src.onended = () => {
              try {
                old.gain.disconnect();
              } catch {
                /* ignore */
              }
            };
            old.src.stop(when + fade + 0.02);
            oldStopped = true;
          } catch {
            /* l'ancienne source s'arrêtera via stopVocalSource plus bas si besoin */
          }
        }
        vocalVoiceRef.current = { src, gain: voiceGain };
        vocalAnchorRef.current = { buf: safe, ctx: when, rate: 1 };
        vocalStatsRef.current.starts += 1;
        if (perfRef.current.voiceStartMs == null) {
          perfRef.current.voiceStartMs = Math.round(performance.now() - perfRef.current.clickAt + VOCAL_START_LEAD * 1000);
        }
        src.onended = () => {
          if (vocalVoiceRef.current?.src === src) {
            vocalVoiceRef.current = null;
            vocalAnchorRef.current = null;
          }
        };
        if (old && !oldStopped) {
          try {
            old.src.onended = null;
            old.src.stop();
            old.gain.disconnect();
          } catch {
            /* ignore */
          }
        }
        return true;
      } catch (err) {
        logTv('échec du démarrage de la voix :', err);
        return false;
      }
    },
    [stopVocalSource],
  );

  /** La TV ne peut pas lire la piste voix : on désactive proprement la jauge, sans bloquer l'instrumental. */
  const failGuide = useCallback(
    (reason: string) => {
      guideSupportedRef.current = false;
      guideActiveRef.current = false;
      guideLoadTokenRef.current += 1;
      guideNeedsGestureRef.current = false;
      guideLoadMsgRef.current = reason;
      setGuideNeedsGesture(false);
      stopVocalSource();
      const gain = vocalGainRef.current;
      if (gain) {
        try {
          gain.gain.value = 0;
        } catch {
          /* ignore */
        }
      }
      logTv('voix guide désactivée :', reason);
      commit((d) => {
        d.guideAvailable = false;
        d.guideError = reason;
        d.guideNeedsGesture = false;
      });
    },
    [commit, stopVocalSource],
  );

  const markGuideOk = useCallback(() => {
    guideSupportedRef.current = true;
    const s = stateRef.current;
    const changed = !!s && (s.guideAvailable === false || !!s.guideError || !!s.guideNeedsGesture);
    if (guideNeedsGestureRef.current) {
      guideNeedsGestureRef.current = false;
      setGuideNeedsGesture(false);
    }
    if (changed) {
      commit((d) => {
        d.guideAvailable = true;
        d.guideError = null;
        d.guideNeedsGesture = false;
      });
    }
  }, [commit]);

  /** Démarre la voix si le tampon de la chanson courante est chargé et que l'instrumental avance. */
  const maybeStartVocal = useCallback(() => {
    const s = stateRef.current;
    const vb = vocalBufferRef.current;
    if (!s || !s.current || !vb || vb.songId !== s.current.songId) return;
    if (!guideActiveRef.current || !guideSupportedRef.current) return;
    if (!desiredPlayingRef.current || !musicSourceRef.current) return;
    if (vocalVoiceRef.current) return;
    if (startVocalAt(musicPosition())) {
      guideLoadMsgRef.current = `en lecture (${vb.buffer.duration.toFixed(1)} s)`;
      markGuideOk();
      applyGuideVolume();
    }
  }, [applyGuideVolume, markGuideOk, musicPosition, startVocalAt]);
  maybeStartVocalRef.current = maybeStartVocal;
  musicPositionRef.current = musicPosition;

  /** Refus / suspension du contexte audio : un appui sur l'écran TV débloque la voix. */
  const requireGuideGesture = useCallback(() => {
    if (guideNeedsGestureRef.current) return;
    guideNeedsGestureRef.current = true;
    setGuideNeedsGesture(true);
    commit((d) => {
      d.guideNeedsGesture = true;
      d.guideError = null;
    });
  }, [commit]);

  /** Charge et décode la piste voix de la chanson (Web Audio). */
  const loadVocalsFor = useCallback(
    (item: QueueItem, token: number) => {
      const ctx = initAudioEngine();
      if (!ctx) {
        failGuide('Web Audio indisponible sur ce navigateur TV.');
        return;
      }
      const existing = vocalBufferRef.current;
      if (existing && existing.songId === item.songId) {
        guideLoadMsgRef.current = `chargée (${existing.buffer.duration.toFixed(1)} s)`;
        maybeStartVocal();
        return;
      }
      if (guideLoadingRef.current?.token === token) return;
      vocalBufferRef.current = null;
      stopVocalSource();
      guideLoadingRef.current = { token, songId: item.songId };
      const url = vocalsUrl(item.songId);
      const gate = musicDecodeGateRef.current;
      guideLoadMsgRef.current = 'chargement…';
      logTv('chargement de la piste voix :', url);
      // Voix déjà téléchargée et décodée à l'avance : on la prend telle quelle.
      // Sinon : téléchargement immédiat ; sur Tizen le décodage attend l'instrumental,
      // sur Fire TV / navigateur récent musique et voix se décodent en parallèle.
      const prep = preparedRef.current && preparedRef.current.songId === item.songId ? preparedRef.current : null;
      const decodeOnce = async (retry: boolean): Promise<{ buffer: AudioBuffer; timing: TrackTiming } | null> => {
        const t0 = performance.now();
        let r = await readAudioCached(url);
        const t1 = performance.now();
        if (isTvTizen()) await gate;
        if (token !== guideLoadTokenRef.current || currentUidRef.current !== item.uid) return null;
        const tD0 = performance.now();
        let buffer: AudioBuffer;
        try {
          // Voix guide en mono sur Fire TV : moitié moins de mémoire et de travail de mixage.
          buffer = await decodeAudioBuffer(ctx, r.ab, { mono: isTvFire() });
        } catch (err) {
          await evictAudioCache(url);
          if (!r.cached || retry) throw err;
          logTv('cache audio corrompu, nouvel essai réseau :', url.split('/').pop());
          return decodeOnce(true);
        }
        const t2 = performance.now();
        r.store();
        return {
          buffer,
          timing: {
            bytes: r.bytes,
            fetchMs: Math.max(0, Math.round(t1 - t0)),
            decodeMs: Math.max(0, Math.round(t2 - tD0)),
            cached: r.cached,
            prepared: false,
          },
        };
      };
      const run = async (): Promise<{ buffer: AudioBuffer; timing: TrackTiming } | null> => {
        if (prep) {
          const res = await prep.voiceP;
          if (res.buffer) return { buffer: res.buffer, timing: res.timing as TrackTiming };
          // Préparation en échec : on retente directement ci-dessous.
        }
        return decodeOnce(false);
      };
      void run()
        .then((res) => {
          if (guideLoadingRef.current?.token === token) guideLoadingRef.current = null;
          if (!res || token !== guideLoadTokenRef.current || currentUidRef.current !== item.uid) return;
          const { buffer, timing } = res;
          trackTimingsRef.current.voice = timing;
          vocalBufferRef.current = { songId: item.songId, buffer };
          guideLoadMsgRef.current = `chargée (${buffer.duration.toFixed(1)} s)`;
          logTv('piste voix prête (Web Audio) :', buffer.duration.toFixed(1), 's', buffer.numberOfChannels, 'canal(aux)', Math.round(buffer.sampleRate / 1000), 'kHz');
          maybeStartVocal();
        })
        .catch((err: unknown) => {
          if (guideLoadingRef.current?.token === token) guideLoadingRef.current = null;
          if (token !== guideLoadTokenRef.current || currentUidRef.current !== item.uid) return;
          const msg = (err as Error)?.message || 'erreur réseau';
          logTv('échec chargement piste voix :', msg);
          failGuide(`La TV n'a pas pu charger la piste voix (${msg}).`);
        });
    },
    [decodeAudioBuffer, failGuide, initAudioEngine, maybeStartVocal, stopVocalSource],
  );

  /** Télécharge et décode à l'avance musique + voix de la chanson suivante (Fire TV, hors Tizen). */
  const prepareSongFor = useCallback(
    (item: QueueItem) => {
      if (isTvTizen()) return;
      if (!hasVocalsFor(item)) return;
      if (musicBufferRef.current?.songId === item.songId && vocalBufferRef.current?.songId === item.songId) return;
      const existing = preparedRef.current;
      if (existing && existing.songId === item.songId) return;
      // Fire TV : ne jamais garder deux grosses chansons décodées en mémoire à la fois (Silk peut être tué
      // par manque de mémoire). Si la chanson en cours + la suivante dépassent le plafond, la suivante
      // sera préparée pendant les 3 secondes du décompte, une fois les tampons de la chanson en cours libérés.
      if (isTvFire()) {
        const curBytes =
          (musicBufferRef.current?.buffer.duration ?? 0) * 44100 * 4 * 2 +
          (vocalBufferRef.current?.buffer.duration ?? 0) * 44100 * 4;
        const durNext = Number(item.duration) || libraryRef.current.get(item.songId)?.duration || 0;
        const nextBytes = durNext * PCM_BYTES_PER_SEC;
        const fireBudget = firePrepareMaxBytes();
        if (curBytes > 0 && curBytes + nextBytes > fireBudget) {
          if (prepareDeferredRef.current !== item.songId) {
            prepareDeferredRef.current = item.songId;
            logTv(
              'préparation à l’avance différée (mémoire Fire TV) :',
              item.title,
              `~${Math.round((curBytes + nextBytes) / 1048576)} Mo`,
            );
          }
          return;
        }
      }
      const ctx = initAudioEngine();
      if (!ctx) return;
      logTv('préparation à l’avance de la chanson suivante :', item.title);
      const safe = (p: Promise<{ buffer: AudioBuffer; timing: TrackTiming }>): Promise<PrepResult> =>
        p.then(({ buffer, timing }) => ({ buffer, timing })).catch((err: unknown) => ({ buffer: null, error: (err as Error)?.message || 'erreur' }));
      const entry: PreparedSong = {
        songId: item.songId,
        title: item.title,
        music: null,
        voice: null,
        ready: false,
        musicP: Promise.resolve({ buffer: null }),
        voiceP: Promise.resolve({ buffer: null }),
      };
      // Remplace une éventuelle préparation précédente (la file a changé).
      preparedRef.current = entry;
      entry.musicP = safe(decodeTrack(ctx, instrumentalCorsUrl(item.songId), { prepared: true })).then((res) => {
        entry.music = res.buffer;
        entry.musicTiming = res.timing;
        return res;
      });
      entry.voiceP = safe(decodeTrack(ctx, vocalsUrl(item.songId), { mono: isTvFire(), prepared: true })).then((res) => {
        entry.voice = res.buffer;
        entry.voiceTiming = res.timing;
        return res;
      });
      void Promise.all([entry.musicP, entry.voiceP]).then(([m, v]) => {
        entry.ready = !!(m.buffer && v.buffer);
        if (preparedRef.current === entry) {
          logTv(entry.ready ? 'chanson prête à l’avance :' : 'préparation incomplète :', item.title, entry.ready ? '' : m.error || v.error || '');
        }
      });
    },
    [decodeTrack, hasVocalsFor, initAudioEngine],
  );

  /** Relance la voix depuis l'écran TV (appelé dans un vrai geste utilisateur). */
  const activateGuideFromGesture = useCallback(() => {
    const ctx = initAudioEngine();
    if (ctx) ctx.resume().catch(() => undefined);
    guideNeedsGestureRef.current = false;
    setGuideNeedsGesture(false);
    maybeStartVocal();
    applyGuideVolume();
    if (ctx && guideActiveRef.current && guideSupportedRef.current && desiredPlayingRef.current && musicSourceRef.current && vocalVoiceRef.current) {
      logTv('voix guide activée par geste TV');
      markGuideOk();
    }
  }, [applyGuideVolume, initAudioEngine, markGuideOk, maybeStartVocal]);

  /** Aligne / lance / arrête UNIQUEMENT la piste voix (l'instrumental n'est jamais touché ici). */
  const syncGuide = useCallback(
    (opts?: { align?: boolean; play?: boolean; pause?: boolean }) => {
      if (!guideActiveRef.current || !guideSupportedRef.current) {
        applyGuideVolume();
        return;
      }
      applyGuideVolume();
      if (opts?.pause) {
        stopVocalSource(0.03);
        return;
      }
      if (opts?.play) {
        const vb = vocalBufferRef.current;
        const s = stateRef.current;
        // On ne démarre la voix que quand l'instrumental joue réellement.
        if (desiredPlayingRef.current && musicSourceRef.current && !vocalVoiceRef.current && vb && s?.current && vb.songId === s.current.songId) {
          if (startVocalAt(musicPosition())) {
            guideLoadMsgRef.current = `en lecture (${vb.buffer.duration.toFixed(1)} s)`;
            markGuideOk();
            applyGuideVolume();
          }
        }
      }
    },
    [applyGuideVolume, markGuideOk, musicPosition, startVocalAt, stopVocalSource],
  );

  const stopAudio = useCallback(
    (clearSrc = false) => {
      desiredPlayingRef.current = false;
      guideLoadTokenRef.current += 1;
      stopVocalSource();
      stopMusicSource(0.02);
      stopMediaPlayback(clearSrc);
      if (clearSrc) {
        modeRef.current = 'none';
        musicLoadTokenRef.current += 1;
        musicBufferRef.current = null;
        pausedPosRef.current = 0;
        musicEndedRef.current = false;
        guideActiveRef.current = false;
        vocalBufferRef.current = null;
        guideLoadMsgRef.current = 'aucune piste';
        const gain = vocalGainRef.current;
        if (gain) {
          try {
            gain.gain.value = 0;
          } catch {
            /* ignore */
          }
        }
      }
    },
    [stopMediaPlayback, stopMusicSource, stopVocalSource],
  );

  /** Bascule à chaud du média rapide vers le moteur Web Audio (jauge voix qui monte). */
  const ensureWebAudioForCurrent = useCallback(() => {
    const s = stateRef.current;
    const item = s?.current;
    if (!item || modeRef.current === 'webaudio' || modeRef.current === 'none') return;
    if (!hasVocalsFor(item) || !guideSupportedRef.current) return;
    logTv('bascule en Web Audio (voix guide active)');
    modeRef.current = 'webaudio';
    guideActiveRef.current = true;
    guideLoadMsgRef.current = 'chargement…';
    const el = mediaElRef.current;
    const wasPlaying = !!el && !el.paused && !el.ended;
    if (el) pausedPosRef.current = Math.max(0, el.currentTime || 0);
    desiredPlayingRef.current = wasPlaying || !!s?.playing;
    const ctx = initAudioEngine();
    if (!ctx) {
      failGuide('Web Audio indisponible sur ce navigateur TV.');
      return;
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
    stopVocalSource();
    const musicToken = ++musicLoadTokenRef.current;
    const voiceToken = ++guideLoadTokenRef.current;
    loadMusicFor(item, musicToken);
    loadVocalsFor(item, voiceToken);
    applyGuideVolume();
  }, [applyGuideVolume, failGuide, hasVocalsFor, initAudioEngine, loadMusicFor, loadVocalsFor, stopVocalSource]);

  /** Relance la lecture (média rapide ou Web Audio) selon le transport courant. */
  const resumeMusic = useCallback(() => {
    const s = stateRef.current;
    const item = s?.current;
    if (!item) return;
    desiredPlayingRef.current = true;
    if (modeRef.current === 'media') {
      const el = ensureMediaEl();
      if (mediaSongIdRef.current !== item.songId || !el.src) {
        startMediaFor(item, ++mediaLoadTokenRef.current);
        return;
      }
      const p = el.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err) => {
          if (currentUidRef.current !== item.uid) return;
          logTv('reprise média refusée :', (err as Error)?.message || err);
        });
      }
      return;
    }
    initAudioEngine();
    if (audioCtxRef.current?.state === 'suspended') audioCtxRef.current.resume().catch(() => undefined);
    if (musicSourceRef.current) {
      /* déjà en lecture */
    } else if (musicBufferRef.current?.songId === item.songId) {
      let pos = pausedPosRef.current;
      const el = mediaElRef.current;
      if (el && !el.paused && !el.ended) {
        pos = el.currentTime;
        try {
          el.pause();
        } catch {
          /* ignore */
        }
      }
      startMusicAt(pos);
    } else if (musicLoadingRef.current?.songId !== item.songId) {
      loadMusicFor(item, ++musicLoadTokenRef.current);
    }
    if (
      guideActiveRef.current &&
      guideSupportedRef.current &&
      vocalBufferRef.current?.songId !== item.songId &&
      guideLoadingRef.current?.songId !== item.songId
    ) {
      loadVocalsFor(item, ++guideLoadTokenRef.current);
    }
    syncGuide({ align: true, play: true });
  }, [ensureMediaEl, initAudioEngine, loadMusicFor, loadVocalsFor, startMediaFor, startMusicAt, syncGuide]);

  /** Met la lecture en pause sans perdre la position (média rapide ou Web Audio). */
  const pauseMusic = useCallback(() => {
    desiredPlayingRef.current = false;
    if (modeRef.current === 'media') {
      const el = mediaElRef.current;
      if (el) {
        pausedPosRef.current = Math.max(0, el.currentTime || 0);
        try {
          el.pause();
        } catch {
          /* ignore */
        }
      }
      return;
    }
    const el = mediaElRef.current;
    if (el && !el.paused) {
      pausedPosRef.current = Math.max(0, el.currentTime || 0);
      try {
        el.pause();
      } catch {
        /* ignore */
      }
    }
    stopMusicSource(0.02);
    syncGuide({ align: true, pause: true });
  }, [stopMusicSource, syncGuide]);

  // Bibliothèque en cache (pour savoir si une chanson a une piste voix même si la file vient d'un ancien téléphone)
  useEffect(() => {
    const load = async () => {
      if (document.hidden) return;
      try {
        const lib = await fetchLibrary();
        libraryRef.current = new Map(lib.songs.map((x) => [x.id, x]));
      } catch {
        /* on réessaiera */
      }
    };
    load();
    const id = window.setInterval(load, 300000);
    return () => window.clearInterval(id);
  }, []);

  const startItem = useCallback(
    (item: QueueItem, opts?: { historyFrom?: QueueItem | null; completed?: boolean }) => {
      const s = stateRef.current ?? { ...EMPTY_STATE };
      const history: HistoryItem[] = opts?.historyFrom
        ? [
            {
              uid: opts.historyFrom.uid,
              songId: opts.historyFrom.songId,
              title: opts.historyFrom.title,
              artist: opts.historyFrom.artist,
              singer: opts.historyFrom.singer,
              playedAt: Date.now(),
              completed: !!opts.completed,
            },
            ...s.history,
          ].slice(0, 80)
        : s.history;
      const next: KaraokeState = {
        ...s,
        rev: s.rev + 1,
        updatedAt: Date.now(),
        current: item,
        history,
        playing: true,
        position: 0,
        duration: item.duration || 0,
        error: null,
        guideNeedsGesture: false,
      };
      desiredPlayingRef.current = true;
      guideNeedsGestureRef.current = false;
      setGuideNeedsGesture(false);
      saveAndSet(next);
      publish(next);
      currentUidRef.current = item.uid;
      setTime(0);
      setLyrics(EMPTY_LYRICS);
      // Version = date d'ajout dans la bibliothèque : une chanson reconstruite recharge ses nouvelles paroles.
      const lyricsVersion = libraryRef.current.get(item.songId)?.addedAt;
      loadLyrics(item.songId, lyricsVersion).then((l) => {
        if (currentUidRef.current === item.uid) {
          const marked = { ...l, hasWordSync: l.hasWordSync || !!item.hasWordSync };
          setLyrics(marked);
        }
      });
      // Jauge voix à 0 % : lecture média rapide (aucun décodage, mémoire minimale).
      // Jauge > 0 % et piste voix disponible : même moteur Web Audio pour l'instrumental et la voix.
      const level = normGuide(s.guide);
      const hasVocals = hasVocalsFor(item) && guideSupportedRef.current;
      const wantVoice = hasVocals && level > 0;
      modeRef.current = wantVoice ? 'webaudio' : 'media';
      guideActiveRef.current = wantVoice;
      perfRef.current = { clickAt: performance.now(), musicStartMs: null, voiceStartMs: null };
      trackTimingsRef.current = {};
      stopVocalSource();
      vocalStatsRef.current = { starts: 0, hard: 0, lastHardAt: -99, driftMs: 0 };
      musicLoadingRef.current = null;
      guideLoadingRef.current = null;
      stopMusicSource();
      stopMediaPlayback(true);
      pausedPosRef.current = 0;
      musicEndedRef.current = false;
      if (!wantVoice) {
        // On libère les tampons Web Audio de la chanson précédente et toute préparation.
        musicBufferRef.current = null;
        vocalBufferRef.current = null;
        preparedRef.current = null;
        guideLoadMsgRef.current = hasVocals ? 'jauge à 0 % — lecture média rapide' : 'pas de piste voix pour cette chanson';
        if (audioCtxRef.current && audioCtxRef.current.state === 'running') audioCtxRef.current.suspend().catch(() => undefined);
        startMediaFor(item, ++mediaLoadTokenRef.current);
      } else {
        const voiceToken = ++guideLoadTokenRef.current;
        const musicToken = ++musicLoadTokenRef.current;
        initAudioEngine();
        const prep = preparedRef.current;
        const prepMatch = prep && prep.songId === item.songId ? prep : null;
        // Une autre chanson était préparée : on libère ses tampons (la file a changé).
        if (prep && !prepMatch) preparedRef.current = null;
        if (prepMatch && prepMatch.music && prepMatch.voice) {
          // Chanson préparée à l'avance (pendant la chanson précédente ou le décompte) :
          // musique et voix démarrent ensemble, sans pré-roll ni décodage d'attente.
          preparedRef.current = null;
          musicBufferRef.current = { songId: item.songId, buffer: prepMatch.music };
          vocalBufferRef.current = { songId: item.songId, buffer: prepMatch.voice };
          trackTimingsRef.current.music = prepMatch.musicTiming;
          trackTimingsRef.current.voice = prepMatch.voiceTiming;
          guideLoadMsgRef.current = `chargée (${prepMatch.voice.duration.toFixed(1)} s)`;
          logTv('chanson préparée à l’avance : démarrage direct musique + voix');
          startMusicAt(0);
        } else {
          // Pré-roll : la musique démarre tout de suite en média pendant que le Web Audio décode
          // l'instrumental ; dès qu'il est prêt, les deux pistes passent dans le même moteur.
          // Instrumental déjà décodé par la préparation : pas besoin de pré-roll.
          if (!(prepMatch && prepMatch.music)) startMediaFor(item, ++mediaLoadTokenRef.current, { preroll: true });
          loadMusicFor(item, musicToken);
          loadVocalsFor(item, voiceToken);
        }
      }
      applyMusicVolume();
      applyGuideVolume();
    },
    [
      applyGuideVolume,
      applyMusicVolume,
      commit,
      hasVocalsFor,
      initAudioEngine,
      loadMusicFor,
      loadVocalsFor,
      publish,
      saveAndSet,
      startMediaFor,
      startMusicAt,
      stopMediaPlayback,
      stopMusicSource,
      stopVocalSource,
    ],
  );

  const finishToIdle = useCallback(
    (cur: QueueItem | null, completed: boolean) => {
      currentUidRef.current = null;
      desiredPlayingRef.current = false;
      stopAudio(true);
      setLyrics(EMPTY_LYRICS);
      setTime(0);
      commit((d) => {
        if (cur) {
          d.history = [
            { uid: cur.uid, songId: cur.songId, title: cur.title, artist: cur.artist, singer: cur.singer, playedAt: Date.now(), completed },
            ...d.history,
          ].slice(0, 80);
        }
        d.current = null;
        d.position = 0;
        d.duration = 0;
        d.playing = false;
        d.error = null;
      });
    },
    [commit, stopAudio],
  );

  const clearCountdown = useCallback(() => {
    countdownRef.current = null;
    setCountdown(null);
  }, []);

  const beginCountdown = useCallback(
    (item: QueueItem) => {
      // Le décompte profite aussi à la préparation : la chanson suivante est téléchargée et
      // décodée pendant les 3 secondes si elle ne l'était pas déjà.
      prepareSongFor(item);
      const cd = { item, endsAt: Date.now() + COUNTDOWN_MS };
      countdownRef.current = cd;
      setCountdown(cd);
      setCdNow(Date.now());
    },
    [prepareSongFor],
  );

  const playNext = useCallback(
    (completed: boolean) => {
      const s = stateRef.current;
      if (!s) return;
      if (s.pausedByAdmin) return;
      const cur = s.current;
      if (s.queue.length) {
        const nxt = s.queue[0];
        // La chanson suivante reste en tête de file pendant l'écran « Au tour de … ».
        finishToIdle(cur, completed);
        if (startedRef.current) beginCountdown(nxt);
      } else if (cur) {
        finishToIdle(cur, completed);
      }
    },
    [beginCountdown, finishToIdle],
  );
  playNextRef.current = playNext;

  // Décompte 3-2-1 entre deux chansons : lance la suivante quand le temps est écoulé
  // (ou l'abandonne si la file a changé ou si l'admin a mis la soirée en pause).
  useEffect(() => {
    if (!countdown) return;
    let lastLeft = -1;
    const tick = () => {
      const now = Date.now();
      const left = Math.max(0, Math.ceil((countdown.endsAt - now) / 1000));
      // L'écran n'affiche que des secondes entières : un seul rendu par seconde au lieu de 10.
      if (left !== lastLeft) {
        lastLeft = left;
        setCdNow(now);
      }
      if (now < countdown.endsAt) return;
      const s = stateRef.current;
      countdownRef.current = null;
      setCountdown(null);
      if (!s || s.pausedByAdmin) return;
      const nxt = s.queue[0];
      if (!nxt || nxt.uid !== countdown.item.uid) return;
      stateRef.current = { ...s, queue: s.queue.slice(1) };
      startItem(nxt);
    };
    tick();
    const id = window.setInterval(tick, 100);
    return () => window.clearInterval(id);
  }, [countdown, startItem]);

  const startNow = useCallback(
    (item: QueueItem) => {
      const s = stateRef.current;
      if (!s) return;
      startItem(item, { historyFrom: s.current, completed: false });
    },
    [startItem],
  );

  const removeQueuedUid = useCallback((itemUid: string) => {
    const s = stateRef.current;
    if (s) stateRef.current = { ...s, queue: s.queue.filter((q) => q.uid !== itemUid) };
  }, []);

  const resolvePendingItem = useCallback(
    (pendingId: string, song: Song) => {
      const s = stateRef.current;
      if (!s) return;
      const p = s.pending.find((x) => x.id === pendingId);
      if (!p) return;
      const item: QueueItem = {
        uid: uid('q'),
        songId: song.id,
        title: song.title,
        artist: song.artist,
        duration: song.duration || 0,
        singer: p.singer,
        addedBy: p.requestedBy,
        addedAt: Date.now(),
        hasLyrics: song.hasLyrics,
        hasWordSync: song.hasWordSync,
        hasVocals: song.hasVocals,
      };
      const pending = s.pending.filter((x) => x.id !== pendingId);
      const history = p.playNow && s.current
        ? [
            { uid: s.current.uid, songId: s.current.songId, title: s.current.title, artist: s.current.artist, singer: s.current.singer, playedAt: Date.now(), completed: false },
            ...s.history,
          ].slice(0, 80)
        : s.history;
      if (s.pausedByAdmin || countdownRef.current) {
        // Pendant la pause générale ou l'écran « Au tour de … », on ajoute sans lancer.
        commit((d) => {
          d.pending = pending;
          d.queue = [...d.queue, item];
        });
      } else if (!s.current || p.playNow) {
        stateRef.current = { ...s, pending, history };
        startItem(item);
      } else {
        commit((d) => {
          d.pending = pending;
          d.queue = [...d.queue, item];
        });
      }
    },
    [commit, startItem],
  );

  // ---- Liaison temps réel -------------------------------------------------
  useEffect(() => {
    const list = (DEFAULT_BROKERS.length ? DEFAULT_BROKERS : []).slice();
    const link = new RoomLink({
      room,
      role: 'tv',
      deviceName: 'TV',
      brokers: list,
      handlers: {
        onCmd: (c) => applyRef.current(c),
        onStatus: (st) => setConn(st),
      },
    });
    linkRef.current = link;
    const restored = loadTvState();
    restored.updatedAt = Date.now();
    restored.rev = Math.max(restored.rev || 0, 0);
    stateRef.current = restored;
    setState(restored);
    link.start();
    return () => {
      link.stop();
      linkRef.current = null;
    };
  }, [room]);

  // Republication périodique de l'état (au cas où un broker a perdu le message retenu)
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = stateRef.current;
      if (!s) return;
      linkRef.current?.publishState(s);
    }, 20000);
    return () => window.clearInterval(id);
  }, []);

  // Horloge de l'écran d'accueil (pas de re-rendu pendant une chanson).
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!stateRef.current?.current) setNow(new Date());
    }, 15000);
    return () => window.clearInterval(id);
  }, []);

  // Position pour les paroles et la barre de progression : 10 images/s au maximum,
  // sans requestAnimationFrame ni mise à jour React à chaque image (Tizen fluide).
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = stateRef.current;
      if (!s?.current || !desiredPlayingRef.current) return;
      if (modeRef.current === 'media') {
        const el = mediaElRef.current;
        if (!el || el.paused || el.ended) return;
      } else if (!musicSourceRef.current && !(mediaElRef.current && !mediaElRef.current.paused)) return;
      const tickNow = performance.now();
      if (!wordSyncRef.current && tickNow - lastTimeTickRef.current < 200) return;
      lastTimeTickRef.current = tickNow;
      const pos = Math.max(0, musicPositionRef.current());
      setTime((prev) => (Math.abs(prev - pos) > 0.07 ? pos : prev));
    }, 100);
    return () => window.clearInterval(id);
  }, []);

  // Asservissement de la piste voix (Web Audio). Instrumental et voix partagent la même
  // horloge et la même sortie : l'écart doit rester proche de zéro. La vitesse de la voix
  // reste à 1 (aucun pompage de hauteur). Sous 45 ms, on ne fait rien ; au-delà, un seul
  // fondu croisé court recale la voix (délai minimal entre deux recalages).
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = stateRef.current;
      if (!s || !s.current) return;
      if (!guideActiveRef.current || !guideSupportedRef.current) return;
      const vb = vocalBufferRef.current;
      if (!vb || vb.songId !== s.current.songId) return;
      if (guideNeedsGestureRef.current) return;
      if (!desiredPlayingRef.current || !musicSourceRef.current) {
        if (vocalVoiceRef.current) stopVocalSource(0.02);
        return;
      }
      if (!vocalVoiceRef.current) {
        maybeStartVocal();
        return;
      }
      const ctx = audioCtxRef.current;
      const voice = vocalVoiceRef.current;
      const anchor = vocalAnchorRef.current;
      if (!ctx || !voice || !anchor) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => undefined);
        requireGuideGesture();
        return;
      }
      if (ctx.state !== 'running') return;
      const manual = normGuideOffset(s.guideOffset) / 1000;
      const musicT = musicPosition();
      const nominal = anchor.buf + (ctx.currentTime - anchor.ctx) * anchor.rate;
      const drift = nominal - musicT + manual; // > 0 : la voix est en avance
      const stats = vocalStatsRef.current;
      stats.driftMs = drift * 1000;
      if (Math.abs(drift) > VOCAL_DEADBAND && stats.hard < VOCAL_MAX_AUTO && ctx.currentTime - stats.lastHardAt > VOCAL_COOLDOWN) {
        logTv('voix recalée en fondu croisé (écart', Math.round(drift * 1000), 'ms)');
        stats.hard += 1;
        stats.lastHardAt = ctx.currentTime;
        startVocalAt(musicT, { fade: 0.06 });
        applyGuideVolume();
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [applyGuideVolume, maybeStartVocal, musicPosition, requireGuideGesture, startVocalAt, stopVocalSource]);

  // Battement de cœur : position publiée toutes les 2 s (sans re-rendu local de la TV).
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = stateRef.current;
      if (!s || !s.current || !desiredPlayingRef.current) return;
      const media = modeRef.current === 'media';
      const el = mediaElRef.current;
      const active = media ? !!el && !el.paused && !el.ended : !!musicSourceRef.current;
      if (!active) return;
      s.position = Math.max(0, musicPositionRef.current());
      s.playing = true;
      const dur = media ? el?.duration : musicBufferRef.current?.buffer.duration;
      if (dur && isFinite(dur) && dur > 0) s.duration = dur;
      s.updatedAt = Date.now();
      linkRef.current?.publishState(s);
    }, 2000);
    return () => window.clearInterval(id);
  }, []);

  // Préchargement de la chanson suivante (dans le cache, sans décodage) en Web Audio.
  useEffect(() => {
    const s = state;
    if (!s || !s.current || !s.playing || normGuide(s.guide) <= 0) return;
    const next = s.queue[0];
    if (!next && s.queue.length === 0) return;
    const nextItem = next;
    if (!nextItem) return;
    const delay = window.setTimeout(() => {
      if (prefetchingRef.current.has(nextItem.songId)) return;
      const hasV = !!(nextItem.hasVocals || libraryRef.current.get(nextItem.songId)?.hasVocals);
      // Hors Tizen, la préparation (décodage à l'avance) télécharge déjà les deux pistes :
      // inutile de les retélécharger ici.
      if (hasV && !isTvTizen()) return;
      prefetchingRef.current.add(nextItem.songId);
      logTv('préchargement de la chanson suivante :', nextItem.title);
      const jobs = [prefetchAudioUrl(instrumentalCorsUrl(nextItem.songId))];
      if (hasV) jobs.push(prefetchAudioUrl(vocalsUrl(nextItem.songId)));
      Promise.all(jobs).finally(() => prefetchingRef.current.delete(nextItem.songId));
    }, 2500);
    return () => window.clearTimeout(delay);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.current?.uid, state?.queue?.[0]?.songId, state?.playing, state?.guide]);

  // Préparation (téléchargement + décodage) de la chanson suivante à l'avance sur Fire TV et
  // navigateurs récents : quand elle est prête, musique et voix démarrent ensemble.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (isTvTizen()) return;
      const s = stateRef.current;
      if (!s || !startedRef.current || s.pausedByAdmin) return;
      if (!guideSupportedRef.current || normGuide(s.guide) <= 0) return;
      const cd = countdownRef.current;
      if (cd) {
        prepareSongFor(cd.item);
        return;
      }
      // Libère une préparation devenue inutile (chanson retirée de la file).
      const prepNow = preparedRef.current;
      if (prepNow) {
        const wanted = s.queue[0]?.songId;
        if (prepNow.songId !== wanted && prepNow.songId !== s.current?.songId) preparedRef.current = null;
      }
      const cur = s.current;
      if (!cur) {
        if (s.queue.length) prepareSongFor(s.queue[0]);
        else if (preparedRef.current) {
          preparedRef.current = null;
          logTv('préparation à l’avance libérée (file vide)');
        }
        return;
      }
      // On n'anticipe que lorsque la chanson en cours joue déjà en Web Audio (musique + voix
      // prêtes), pour ne pas ralentir son propre démarrage.
      if (!musicSourceRef.current || !desiredPlayingRef.current) return;
      if (musicBufferRef.current?.songId !== cur.songId) return;
      if (vocalBufferRef.current?.songId !== cur.songId) return;
      const next = s.queue[0];
      if (next) prepareSongFor(next);
    }, 1500);
    return () => window.clearInterval(id);
  }, [prepareSongFor]);

  // Diagnostic TV : petit bouton en bas ou touche « d » / « 0 » de la télécommande.
  const closeDiag = useCallback(() => {
    diagOpenRef.current = false;
    try {
      localStorage.setItem(TV_DIAG_KEY, '0');
    } catch {
      /* ignore */
    }
    setDiagOpen(false);
  }, []);
  const toggleDiag = useCallback(() => {
    setDiagOpen((v) => {
      const next = !v;
      diagOpenRef.current = next;
      try {
        localStorage.setItem(TV_DIAG_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'd' && e.key !== 'D' && e.key !== '0') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      toggleDiag();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleDiag]);

  useEffect(() => {
    const refresh = () => {
      const s = stateRef.current;
      const ctx = audioCtxRef.current;
      const vb = vocalBufferRef.current;
      const voice = vocalVoiceRef.current;
      const anchor = vocalAnchorRef.current;
      const gain = vocalGainRef.current;
      const pos = vocalPosition();
      const cur = s?.current;
      const bufReady = !!(cur && vb && vb.songId === cur.songId);
      const stats = vocalStatsRef.current;
      const manualMs = normGuideOffset(s?.guideOffset);
      const mode = modeRef.current;
      const mediaEl = mediaElRef.current;
      const mediaOn = !!mediaEl && !mediaEl.paused && !mediaEl.ended;
      const preroll = mode === 'webaudio' && !musicSourceRef.current && mediaOn;
      const musicT = musicPosition();
      const musicShown = Math.max(0, musicT);
      const musicPlaying = mode === 'media' ? mediaOn : (desiredPlayingRef.current && !!musicSourceRef.current) || mediaOn;
      const driftMs = pos != null && mode === 'webaudio' && musicPlaying ? Math.round((pos - musicT) * 1000 + manualMs) : null;
      const mMs = perfRef.current.musicStartMs;
      const vMs = perfRef.current.voiceStartMs;
      const rate = ctx ? Math.round(ctx.sampleRate / 1000) : 0;
      const timingM = trackTimingsRef.current.music;
      const timingV = trackTimingsRef.current.voice;
      const fmtTrack = (label: string, t?: TrackTiming) => {
        if (!t) return `${label} —`;
        const mb = (t.bytes / 1048576).toFixed(1).replace('.', ',');
        return `${label} ${mb} Mo · téléch. ${t.fetchMs} ms · décodage ${t.decodeMs} ms${t.cached ? ' (cache)' : ''}${t.prepared ? ' (préparée à l’avance)' : ''}`;
      };
      const prepNow = preparedRef.current;
      const nextQ = s?.queue?.[0];
      const prepText = prepNow
        ? `${prepNow.title} : ${prepNow.ready ? 'prête (musique + voix)' : `en cours…${prepNow.music ? ' · musique ok' : ''}${prepNow.voice ? ' · voix ok' : ''}`}`
        : prepareDeferredRef.current && nextQ && prepareDeferredRef.current === nextQ.songId && nextQ.songId !== s?.current?.songId
          ? `${nextQ.title} : préparation à l'avance différée (mémoire Fire TV)`
          : 'aucune';
      const snap: TvDiag = {
        at: Date.now(),
        ctx: ctx ? `${ctx.state} · ${rate} kHz` : 'absent',
        engine:
          mode === 'media'
            ? 'média TV rapide (instrumental seul, jauge voix 0 %) — la voix guide passe par le même moteur Web Audio dès que la jauge monte'
            : preroll
              ? 'pré-roll média TV rapide (instrumental seul) — bascule vers le même moteur Web Audio dès que l’instrumental est prêt'
              : `même moteur Web Audio (instrumental + voix, latence commune)${isTvTizen() ? ` · décodage mono TV ${rate || TIZEN_SAMPLE_RATE / 1000} kHz` : isTvFire() ? ' · Fire TV (Silk)' : ' · stéréo'} · compensation manuelle ${manualMs >= 0 ? '+' : ''}${manualMs} ms`,
        vocal:
          mode === 'media'
            ? guideLoadMsgRef.current
            : bufReady
              ? `${vb!.buffer.numberOfChannels} canal(aux) · ${vb!.buffer.duration.toFixed(1)} s`
              : guideLoadMsgRef.current,
        playback:
          voice && pos != null
            ? `en lecture · ${pos.toFixed(2)} s · ${stats.starts} démarrage${stats.starts > 1 ? 's' : ''} de source`
            : `arrêtée · ${stats.starts} démarrage${stats.starts > 1 ? 's' : ''} de source`,
        gain: mode === 'media' ? (mediaEl ? mediaEl.volume.toFixed(2) : '-') : gain ? gain.gain.value.toFixed(2) : '-',
        level: `${Math.round(normGuide(s?.guide) * 100)} % · volume TV ${Math.round(clamp(s?.volume ?? 1, 0, 1) * 100)} %`,
        voicePos: driftMs != null ? `${driftMs} ms` : '-',
        latency: ctx ? latencyDetail(ctx) : '-',
        corrections: `Recalages : ${stats.hard} (fondu croisé court) · vitesse voix : ${anchor && Math.abs(anchor.rate - 1) > 0.0005 ? anchor.rate.toFixed(3) : '1.000 (normale)'}`,
        audio: cur ? `${musicPlaying ? 'lecture' : 'arrêtée'} · ${musicShown.toFixed(2)} s` : 'absent',
        perf: `Démarrage : musique ${mMs != null ? mMs + ' ms' : '-'} · voix ${
          mode === 'media' ? 'non chargée (jauge 0 %)' : vMs != null ? vMs + ' ms' : 'en chargement'
        } · cache ${audioCacheStats.hits} lecture(s)`,
        tracks: `${fmtTrack('musique', timingM)} · ${fmtTrack('voix', timingV)}`,
        prep: prepText,
        status: `voix guide ${guideActiveRef.current ? 'active' : 'inactive'}${guideSupportedRef.current ? '' : ' (désactivée)'}${s?.guideError ? ' — ' + s.guideError : ''}${
          guideNeedsGesture ? ' — appui requis' : ''
        }`,
      };
      if (diagOpenRef.current) setDiag(snap);
      // Publie l'instantané dans l'état TV pour que le téléphone admin le voie en direct (même canal que le reste).
      const sig = JSON.stringify({ ...snap, at: 0 });
      if (lastDiagSentRef.current !== sig) {
        lastDiagSentRef.current = sig;
        const live = stateRef.current;
        if (live) {
          live.tvDiag = snap;
          live.updatedAt = Date.now();
          linkRef.current?.publishState(live);
        }
      }
    };
    refresh();
    const id = window.setInterval(refresh, 1200);
    return () => window.clearInterval(id);
  }, [diagOpen, guideNeedsGesture, musicPosition, vocalPosition]);
  // Suivi des demandes en préparation (fichier status/ sur le dépôt)
  useEffect(() => {
    const id = window.setInterval(async () => {
      const s = stateRef.current;
      if (!s) return;
      const building = s.pending.filter((p) => p.status === 'building' && !resolvingRef.current.has(p.id));
      if (!building.length) return;
      for (const p of building) {
        resolvingRef.current.add(p.id);
        try {
          const st = await fetchBuildStatus(p.songId);
          if (st?.status === 'error') {
            applyRef.current({
              id: uid('c'),
              ts: Date.now(),
              from: 'tv',
              type: 'pendingStatus',
              payload: { id: p.id, status: 'error', error: st.message || 'La préparation a échoué.' },
            });
          } else if (st?.status === 'ready') {
            const lib: Library = await fetchLibrary();
            const song = lib.songs.find((x) => x.id === p.songId);
            if (song) resolvePendingItem(p.id, song);
          }
        } catch {
          /* on réessaiera */
        } finally {
          resolvingRef.current.delete(p.id);
        }
      }
    }, 4000);
    return () => window.clearInterval(id);
  }, [resolvePendingItem]);

  // ---- Application des commandes -----------------------------------------
  applyRef.current = (c: Command) => {
    const s = stateRef.current;
    if (!s) return;
    const p = c.payload || {};
    const admin = !!s.admin && typeof p.adminKey === 'string' && p.adminKey.length > 0 && hashAdminKey(p.adminKey) === s.admin.id;
    const ownsQueueItem = (item: QueueItem | undefined): boolean => !!item && (item.addedBy === c.from || item.singer === c.from);
    // Pause générale : tout est bloqué jusqu'à ce que l'admin l'arrête (même les commandes admin).
    if (s.pausedByAdmin && PAUSE_BLOCKED_CMDS.has(c.type)) return;
    switch (c.type) {
      case 'adminClaim': {
        const key = typeof p.key === 'string' ? p.key.trim() : '';
        if (key.length < 4) return;
        const id = hashAdminKey(key);
        if (s.admin) return; // déjà un admin : seul lui peut agir (ou se retirer)
        commit((d) => {
          d.admin = { id, name: String(p.name || 'Admin').trim().slice(0, 24) || 'Admin', since: Date.now() };
        });
        return;
      }
      case 'adminRelease': {
        if (!admin) return;
        const wasPaused = !!s.pausedByAdmin;
        clearCountdown();
        if (wasPaused && s.current) {
          desiredPlayingRef.current = true;
          resumeMusic();
        }
        commit((d) => {
          d.admin = null;
          d.queueLocked = false;
          d.pausedByAdmin = false;
          d.pauseAtEnd = false;
          d.adminPauseMessage = '';
          d.tvMessage = null;
        });
        if (wasPaused && !s.current && s.queue.length && startedRef.current) playNext(false);
        return;
      }
      case 'adminPause': {
        if (!admin) return;
        const msg = typeof p.message === 'string' ? p.message.trim().slice(0, 200) : '';
        if (p.active === true) {
          // Pause immédiate (ou simple mise à jour du message si déjà en pause).
          clearCountdown();
          if (!s.pausedByAdmin) pauseMusic();
          commit((d) => {
            d.pausedByAdmin = true;
            d.pauseAtEnd = false;
            d.playing = false;
            d.adminPauseMessage = msg || d.adminPauseMessage || 'Momentanément en pause';
          });
          return;
        }
        if (p.atEnd === true) {
          if (s.pausedByAdmin) return;
          if (s.current) {
            commit((d) => {
              d.pauseAtEnd = true;
              d.adminPauseMessage = msg || d.adminPauseMessage || 'Momentanément en pause';
            });
          } else {
            clearCountdown();
            commit((d) => {
              d.pausedByAdmin = true;
              d.pauseAtEnd = false;
              d.playing = false;
              d.adminPauseMessage = msg || d.adminPauseMessage || 'Momentanément en pause';
            });
          }
          return;
        }
        if (p.cancelAtEnd === true) {
          commit((d) => {
            d.pauseAtEnd = false;
          });
          return;
        }
        if (p.active === false) {
          const hadCurrent = !!s.current;
          if (hadCurrent) desiredPlayingRef.current = true;
          commit((d) => {
            d.pausedByAdmin = false;
            d.pauseAtEnd = false;
            d.adminPauseMessage = '';
          });
          if (hadCurrent) {
            resumeMusic();
          } else if (s.queue.length && startedRef.current) {
            playNext(false);
          }
          return;
        }
        return;
      }
      case 'adminLock': {
        if (!admin) return;
        commit((d) => {
          d.queueLocked = !!p.locked;
        });
        return;
      }
      case 'tvDiagHidden': {
        if (!admin) return;
        const hidden = !!p.hidden;
        commit((d) => {
          d.tvDiagHidden = hidden;
        });
        // Masqué : on ferme le panneau s'il était ouvert. Les touches 0 / d et F restent actives.
        if (hidden) closeDiag();
        return;
      }
      case 'tvMessage': {
        if (!admin) return;
        if (p.clear || !String(p.text || '').trim()) {
          commit((d) => {
            d.tvMessage = null;
          });
          return;
        }
        commit((d) => {
          d.tvMessage = {
            id: uid('m'),
            text: String(p.text).trim().slice(0, 240),
            mode: p.mode === 'fullscreen' ? 'fullscreen' : 'banner',
            at: Date.now(),
          };
        });
        return;
      }
      case 'adminClearHistory': {
        if (!admin) return;
        commit((d) => {
          d.history = [];
        });
        return;
      }
      case 'add': {
        if (s.queueLocked && !admin) return;
        const items: QueueItem[] = Array.isArray(p.items) ? p.items : [];
        const known = new Set(s.queue.map((q) => q.uid));
        const fresh = items.filter((it) => it && it.uid && !known.has(it.uid) && (!s.current || s.current.uid !== it.uid));
        if (!fresh.length) return;
        if (!s.current && startedRef.current && !s.pausedByAdmin && !countdownRef.current) {
          const [first, ...rest] = fresh;
          stateRef.current = { ...s, queue: [...s.queue, ...rest] };
          startItem(first);
        } else {
          commit((d) => {
            d.queue = [...d.queue, ...fresh];
          });
        }
        return;
      }
      case 'playNow': {
        if (s.queueLocked && !admin) return;
        const item = p.item as QueueItem | undefined;
        if (!item) return;
        clearCountdown();
        if (!startedRef.current) {
          commit((d) => {
            d.queue = [item, ...d.queue.filter((q) => q.uid !== item.uid)];
          });
          return;
        }
        startNow(item);
        return;
      }
      case 'playSong': {
        if (s.queueLocked && !admin) return;
        const item: QueueItem = {
          uid: uid('q'),
          songId: p.songId,
          title: p.title || 'Sans titre',
          artist: p.artist || '',
          duration: p.duration || 0,
          singer: p.singer || '',
          addedBy: p.addedBy || c.from || '',
          addedAt: Date.now(),
          hasLyrics: p.hasLyrics,
          hasWordSync: p.hasWordSync,
          hasVocals: p.hasVocals,
        };
        clearCountdown();
        if (!startedRef.current) {
          commit((d) => {
            d.queue = [item, ...d.queue];
          });
          return;
        }
        startNow(item);
        return;
      }
      case 'remove': {
        const item = s.queue.find((q) => q.uid === p.uid);
        if (!item) return;
        // Retirer la chanson d'un autre : réservé à l'admin (et impossible à tous si la file est verrouillée).
        if (!admin) {
          if (s.queueLocked) return;
          if (!ownsQueueItem(item)) return;
        }
        if (countdownRef.current) clearCountdown();
        commit((d) => {
          d.queue = d.queue.filter((q) => q.uid !== p.uid);
        });
        return;
      }
      case 'move': {
        const idx = s.queue.findIndex((q) => q.uid === p.uid);
        if (idx < 0) return;
        if (!admin) {
          if (s.queueLocked) return;
          if (!ownsQueueItem(s.queue[idx])) return;
        }
        const to = p.dir === 'top' ? 0 : p.dir === 'bottom' ? s.queue.length - 1 : idx + (p.dir === 'up' ? -1 : 1);
        if (to < 0 || to >= s.queue.length || to === idx) return;
        if (countdownRef.current) clearCountdown();
        commit((d) => {
          const q = [...d.queue];
          const [it] = q.splice(idx, 1);
          q.splice(to, 0, it);
          d.queue = q;
        });
        return;
      }
      case 'clear': {
        if (!admin) return;
        clearCountdown();
        commit((d) => {
          d.queue = [];
        });
        return;
      }
      case 'next': {
        const cd = countdownRef.current;
        if (cd) {
          // Pendant l'écran « Au tour de … », « suivant » lance tout de suite la chanson annoncée.
          clearCountdown();
          const nxt = s.queue[0];
          if (nxt && nxt.uid === cd.item.uid) {
            stateRef.current = { ...s, queue: s.queue.slice(1) };
            startItem(nxt);
          }
          return;
        }
        if (s.current) playNext(false);
        else if (s.queue.length && startedRef.current) playNext(false);
        return;
      }
      case 'play':
        if (countdownRef.current) return;
        if (!s.current) {
          if (s.queue.length && startedRef.current) playNext(false);
          return;
        }
        resumeMusic();
        commit((d) => {
          d.playing = true;
          d.error = null;
        });
        return;
      case 'pause':
        pauseMusic();
        commit((d) => {
          d.playing = false;
        });
        return;
      case 'toggle':
        if (countdownRef.current) return;
        if (s.current) {
          if (!desiredPlayingRef.current) {
            resumeMusic();
            commit((d) => {
              d.playing = true;
              d.error = null;
            });
          } else {
            pauseMusic();
            commit((d) => {
              d.playing = false;
            });
          }
        } else if (!s.current && s.queue.length && startedRef.current) {
          playNext(false);
        }
        return;
      case 'volume': {
        const v = clamp(Number(p.value), 0, 1);
        commit((d) => {
          d.volume = v;
        });
        applyMusicVolume();
        // La voix guide suit le volume de la TV (volume de la voix uniquement, aucun play/pause).
        applyGuideVolume();
        return;
      }
      case 'guide': {
        const g = normGuide(p.value);
        const prev = normGuide(s.guide);
        commit((d) => {
          d.guide = g;
        });
        // À 0 %, la musique reste en lecture média rapide. Dès que la jauge monte,
        // on bascule à chaud vers le moteur Web Audio (musique + voix alignées).
        applyGuideVolume();
        if (g > 0 && prev <= 0 && modeRef.current === 'media') ensureWebAudioForCurrent();
        logTv('jauge voix guide :', Math.round(g * 100) + '%, gain', (vocalGainRef.current?.gain.value ?? 0).toFixed(2));
        return;
      }
      case 'lyricsOffset': {
        const off = normOffset(p.value);
        commit((d) => {
          d.lyricsOffset = off;
        });
        return;
      }
      case 'interlude': {
        const sec = normInterlude(p.value);
        commit((d) => {
          d.interludeSec = sec;
        });
        logTv('blancs instrumentaux (♪) à partir de', sec, 's');
        return;
      }
      case 'guideOffset': {
        const ms = normGuideOffset(p.value);
        commit((d) => {
          d.guideOffset = ms;
        });
        // Le réglage s'applique tout de suite à la chanson en cours, par un fondu croisé court
        // (aucun arrêt de la musique, aucun trou dans la voix).
        if (guideActiveRef.current && guideSupportedRef.current && desiredPlayingRef.current && musicSourceRef.current && vocalBufferRef.current && vocalVoiceRef.current) {
          startVocalAt(musicPosition(), { fade: 0.06 });
          applyGuideVolume();
        }
        logTv('compensation voix guide :', ms, 'ms');
        return;
      }
      case 'request': {
        if (s.queueLocked && !admin) return;
        const raw = p.item as PendingItem | undefined;
        if (!raw || !raw.id || !raw.songId) return;
        if (s.pending.some((x) => x.songId === raw.songId || x.id === raw.id)) return;
        const item: PendingItem = { ...raw, status: 'waiting', error: undefined };
        commit((d) => {
          d.pending = [...d.pending, item].slice(-20);
        });
        return;
      }
      case 'pendingStatus': {
        const id = p.id as string;
        commit((d) => {
          d.pending = d.pending.map((x) => (x.id === id ? { ...x, status: (p.status as PendingItem['status']) || x.status, error: p.error || undefined } : x));
        });
        return;
      }
      case 'retryPending': {
        const id = p.id as string;
        commit((d) => {
          d.pending = d.pending.map((x) => (x.id === id ? { ...x, status: 'waiting', error: undefined } : x));
        });
        return;
      }
      case 'dismissPending': {
        const id = p.id as string;
        commit((d) => {
          d.pending = d.pending.filter((x) => x.id !== id);
        });
        return;
      }
      case 'resolvePending': {
        const id = p.id as string;
        const song = p.song as Song | undefined;
        if (id && song && song.id) resolvePendingItem(id, song);
        return;
      }
      default:
        return;
    }
  };

  const handleStart = () => {
    // Un clic sur le bouton Démarrer remonte aussi au div parent : on ignore le second appel
    // (sinon le déblocage média réinitialise le pré-roll qui vient de démarrer).
    if (startedRef.current) return;
    // Débloque le Web Audio et l'élément média dans le geste utilisateur (télécommande OK / clic).
    logTv('Démarrer : déblocage du moteur Web Audio et du lecteur média');
    const ctx = initAudioEngine();
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => undefined);
    try {
      const el = ensureMediaEl();
      el.muted = true;
      el.src = MEDIA_UNLOCK_WAV;
      const done = () => {
        if (el.src.startsWith('data:audio/wav')) {
          try {
            el.pause();
            el.removeAttribute('src');
            el.load();
          } catch {
            /* ignore */
          }
          el.muted = false;
        }
      };
      const p = el.play();
      if (p && typeof p.then === 'function') p.then(done).catch(() => {
        if (el.src.startsWith('data:audio/wav')) el.muted = false;
      });
      else done();
    } catch {
      /* le lecteur média sera débloqué au premier morceau */
    }
    startedRef.current = true;
    setStarted(true);
    const s = stateRef.current;
    if (!s || s.pausedByAdmin) return;
    if (!s.current && s.queue.length && !countdownRef.current) {
      const [first, ...rest] = s.queue;
      stateRef.current = { ...s, queue: rest };
      startItem(first);
    } else if (s.current && !s.playing) {
      desiredPlayingRef.current = true;
      resumeMusic();
      commit((d) => {
        d.playing = true;
        d.error = null;
      });
    }
  };

  // Télécommande TV (Fire TV / Silk et Samsung/Tizen) : D-pad, OK, lecture/pause, suivant/précédent, retour.
  // Les commandes passent par le même chemin que celles du téléphone (pause générale et déverrouillage respectés).
  remoteActionRef.current = (act) => {
    const s = stateRef.current;
    if (!s) return;
    const cmd = (type: string, payload?: Record<string, unknown>) =>
      applyRef.current({ id: uid('c'), ts: Date.now(), from: 'tv', type, payload: payload || {} });
    const volume = () => clamp(stateRef.current?.volume ?? 1, 0, 1);
    switch (act) {
      case 'ok':
        if (!startedRef.current) {
          if (!stateRef.current?.pausedByAdmin) handleStart();
        } else if (guideNeedsGestureRef.current) {
          activateGuideFromGesture();
        } else {
          cmd('toggle');
        }
        return;
      case 'play':
        cmd('play');
        return;
      case 'pause':
      case 'stop':
        cmd('pause');
        return;
      case 'playPause':
        cmd('toggle');
        return;
      case 'next':
      case 'right':
        cmd('next');
        return;
      case 'prev':
      case 'left': {
        const cur = stateRef.current;
        if (cur?.current && !cur.pausedByAdmin && !countdownRef.current) startItem(cur.current);
        return;
      }
      case 'up':
        cmd('volume', { value: clamp(volume() + 0.05, 0, 1) });
        return;
      case 'down':
        cmd('volume', { value: clamp(volume() - 0.05, 0, 1) });
        return;
      case 'back':
        if (diagOpenRef.current) toggleDiag();
        return;
      case 'fullscreen':
        toggleTvFullscreen();
        return;
      default:
        return;
    }
  };

  useEffect(() => {
    const onRemoteKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const act = remoteKeyAction(e);
      if (!act) return;
      // OK sur un bouton déjà focalisé (Démarrer, Diagnostic, Activer la voix guide) : on laisse le clic natif agir.
      if (act === 'ok' && t && (t.tagName === 'BUTTON' || t.tagName === 'A')) return;
      // Retour : ferme le diagnostic s'il est ouvert ; sinon le navigateur / la TV garde la main (quitter, changer d'app).
      if (act === 'back' && !diagOpenRef.current) return;
      e.preventDefault();
      logTv('télécommande :', act, `(touche ${e.key || e.keyCode})`);
      remoteActionRef.current(act);
    };
    window.addEventListener('keydown', onRemoteKey);
    return () => window.removeEventListener('keydown', onRemoteKey);
  }, []);

  const handleEnded = () => {
    desiredPlayingRef.current = false;
    const s = stateRef.current;
    const cur = s?.current;
    // Pause générale programmée pour la fin de la chanson en cours.
    if (s && cur && (s.pauseAtEnd || s.pausedByAdmin)) {
      currentUidRef.current = null;
      clearCountdown();
      stopAudio(true);
      setLyrics(EMPTY_LYRICS);
      setTime(0);
      commit((d) => {
        d.history = [
          { uid: cur.uid, songId: cur.songId, title: cur.title, artist: cur.artist, singer: cur.singer, playedAt: Date.now(), completed: true },
          ...d.history,
        ].slice(0, 80);
        d.current = null;
        d.position = 0;
        d.duration = 0;
        d.playing = false;
        d.error = null;
        d.pausedByAdmin = true;
        d.pauseAtEnd = false;
        if (!d.adminPauseMessage) d.adminPauseMessage = 'Momentanément en pause';
      });
      return;
    }
    playNext(true);
  };
  onEndedRef.current = handleEnded;

  const current = state?.current ?? null;
  const lyricsOffset = normOffset(state?.lyricsOffset);
  const hue = useMemo(() => hashHue(current?.songId || room), [current?.songId, room]);
  const progress = current && (state?.duration || current.duration) > 0 ? clamp(time / (state!.duration || current.duration), 0, 1) : 0;

  const countdownLeft = countdown ? clamp(Math.ceil((countdown.endsAt - cdNow) / 1000), 1, 3) : 0;

  return (
    <div
      className={`tv ${current ? 'tv-playing' : ''} ${state?.pausedByAdmin ? 'tv-admin-paused' : ''}`}
      style={{ ['--hue' as string]: hue }}
      onClick={!started && !state?.pausedByAdmin ? handleStart : undefined}
    >
      {/* Jauge voix 0 % : lecteur média rapide. Jauge > 0 % : instrumental + voix dans le même moteur Web Audio. */}

      <div className="tv-bg" aria-hidden="true">
        <div className="blob blob-1" />
        <div className="blob blob-2" />
        <div className="blob blob-3" />
        <div className="tv-grain" />
      </div>

      {state?.pausedByAdmin ? (
        <AdminPauseScreen message={state.adminPauseMessage || 'Momentanément en pause'} adminName={state.admin?.name || ''} room={room} />
      ) : !started ? (
        <StartGate room={room} conn={conn} onStart={handleStart} />
      ) : countdown && !current ? (
        <CountdownScreen item={countdown.item} left={countdownLeft} room={room} />
      ) : !current ? (
        <IdleScreen room={room} state={state} conn={conn} now={now} />
      ) : (
        <div className="tv-stage">
          <header className="tv-head">
            <div className="tv-song">
              <div className="tv-song-title">{current.title}</div>
              <div className="tv-song-artist">{current.artist}</div>
            </div>
            {current.singer ? (
              <div className="tv-singer">
                <Icon name="mic" size={26} />
                <span>{current.singer}</span>
              </div>
            ) : null}
          </header>

          <main className="tv-lyrics-wrap">
            <LyricsView lyrics={lyrics} time={time - lyricsOffset} title={current.title} interludeSec={normInterlude(state?.interludeSec)} />
          </main>

          <footer className="tv-foot">
            <div className="tv-progress">
              <span className="tv-time">{formatTime(time)}</span>
              <div className="tv-bar">
                <div className="tv-bar-fill" style={{ transform: `scaleX(${progress})` }} />
              </div>
              <span className="tv-time">{formatTime(state?.duration || current.duration || 0)}</span>
            </div>
            <div className="tv-nextup">
              {state && state.queue.length > 0 ? (
                <>
                  <span className="tv-nextup-label">
                    Ensuite{state.queue.length > 1 ? ` · ${state.queue.length} chansons` : ''}
                  </span>
                  <div className="tv-nextup-list">
                    {state.queue.slice(0, 3).map((q, i) => (
                      <div className="tv-nextup-item" key={q.uid}>
                        <span className="tv-nextup-pos">{i + 1}</span>
                        <span className="tv-nextup-title">{q.title}</span>
                        <span className="tv-nextup-artist">
                          {q.artist}
                          {q.singer ? ` · ${q.singer}` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                  {state.queue.length > 3 ? <span className="tv-nextup-more">+ {state.queue.length - 3} autres</span> : null}
                </>
              ) : (
                <span className="tv-nextup-empty">Tape sur ton téléphone pour ajouter la suite…</span>
              )}
            </div>
          </footer>

          {state?.error ? (
            <div className="tv-error">
              <Icon name="alert" size={28} />
              <span>{state.error}</span>
            </div>
          ) : null}
          {!state?.playing && !state?.error ? (
            <div className="tv-paused">
              <Icon name="pause" size={30} />
              <span>En pause</span>
            </div>
          ) : null}
          {guideNeedsGesture && guideActiveRef.current && state?.playing && !state?.error ? (
            <button type="button" className="tv-guide-unlock" onClick={activateGuideFromGesture}>
              <Icon name="mic" size={26} />
              <span>Activer la voix guide</span>
            </button>
          ) : null}
          {started ? (
            <div className="tv-diag-zone">
              {state?.tvDiagHidden ? null : (
                <button type="button" className="tv-diag-toggle" onClick={toggleDiag} aria-label="Afficher ou masquer le diagnostic voix guide">
                  {diagOpen ? 'Masquer le diagnostic' : 'Diagnostic'}
                </button>
              )}
              {diagOpen ? (
                <div className="tv-diag" role="status">
                  <div className="tv-diag-title">Diagnostic voix guide TV</div>
                  <div>Mélange : {diag.ctx}</div>
                  <div>Moteur audio : {diag.engine}</div>
                  <div>{diag.perf}</div>
                  <div>Temps pistes : {diag.tracks}</div>
                  <div>Préparation : {diag.prep}</div>
                  <div>Piste voix : {diag.vocal}</div>
                  <div>Lecture voix : {diag.playback}</div>
                  <div>Gain voix : {diag.gain} ({diag.level})</div>
                  <div>Écart voix / musique : {diag.voicePos}</div>
                  <div>Latence sortie : {diag.latency}</div>
                  <div>{diag.corrections}</div>
                  <div>Musique : {diag.audio}</div>
                  <div>{diag.status}</div>
                </div>
              ) : null}
            </div>
          ) : null}
          {state && state.queue.length === 0 && !state.error && state.playing ? (
            <div className="tv-lastcall">Dernière chanson</div>
          ) : null}
        </div>
      )}
      {state?.tvMessage ? (
        state.tvMessage.mode === 'fullscreen' ? (
          <div className="tv-fullmsg" role="status">
            <div className="tv-fullmsg-card">
              <div className="tv-fullmsg-label">Message de l'admin</div>
              <div className="tv-fullmsg-text">{state.tvMessage.text}</div>
            </div>
          </div>
        ) : (
          <div className="tv-banner-msg" role="status">
            <Icon name="message" size={22} />
            <span>{state.tvMessage.text}</span>
          </div>
        )
      ) : null}
    </div>
  );
}

function CountdownScreen({ item, left, room }: { item: QueueItem; left: number; room: string }) {
  const singer = (item.singer || '').trim();
  return (
    <div className="tv-countdown">
      <div className="tv-countdown-label">
        {singer ? (
          <>
            Au tour de <span className="tv-countdown-singer">{singer}</span>
          </>
        ) : (
          'Chanson suivante'
        )}
      </div>
      <div className="tv-countdown-num" key={left}>
        {left}
      </div>
      <div className="tv-countdown-song">
        <span className="tv-countdown-title">{item.title}</span>
        <span className="tv-countdown-artist">{item.artist}</span>
      </div>
      <div className="tv-countdown-hint">Prépare-toi… Soirée {room}</div>
    </div>
  );
}

function AdminPauseScreen({ message, adminName, room }: { message: string; adminName: string; room: string }) {
  return (
    <div className="tv-adminpause">
      <div className="tv-adminpause-card">
        <div className="tv-adminpause-icon">
          <Icon name="pause" size={44} />
        </div>
        <div className="tv-adminpause-title">Momentanément en pause</div>
        <div className="tv-adminpause-msg">{message}</div>
        <div className="tv-adminpause-sub">
          La soirée reprendra dès que l'admin l'aura décidé{adminName ? ` (admin : ${adminName})` : ''}.
        </div>
        <div className="tv-adminpause-room">Soirée {room}</div>
      </div>
    </div>
  );
}

function StartGate({ room, conn, onStart }: { room: string; conn: ConnStatus; onStart: () => void }) {
  return (
    <div className="tv-gate">
      <div className="tv-brand">
        <div className="brand-mark brand-mark-lg">K</div>
        <div className="tv-brand-name">Karaoké Maison</div>
      </div>
      <button className="tv-start-btn" onClick={(e) => { e.stopPropagation(); onStart(); }} autoFocus>
        <Icon name="play" size={44} />
        <span>Démarrer</span>
      </button>
      <p className="tv-gate-hint">Appuie sur OK de la télécommande (ou touche l'écran) pour activer le son de la TV.</p>
      <div className="tv-gate-room">
        <span className="tv-gate-label">Code de la soirée</span>
        <span className="tv-room-code">{room}</span>
      </div>
      <p className="tv-gate-foot">Le code et le QR code s'affichent ensuite pour tes téléphones.</p>
      <p className="tv-gate-foot">
        Télécommande : OK lecture/pause · ◀ recommencer · ▶ suivante · ▲▼ volume · F plein écran
      </p>
      <ConnDots conn={conn} />
    </div>
  );
}

function ConnDots({ conn }: { conn: ConnStatus }) {
  return (
    <div className={`conn-dots ${conn.connected > 0 ? 'ok' : 'ko'}`} title="Connexion au service de synchronisation">
      {conn.brokers.map((b, i) => (
        <span key={i} className="conn-dot" />
      ))}
      {conn.total === 0 ? <span className="conn-dot" /> : null}
      <span className="conn-label">{conn.connected > 0 ? (conn.connected > 1 ? 'Synchronisation active' : 'Synchronisation active') : 'Connexion…'}</span>
    </div>
  );
}

function IdleScreen({ room, state, conn, now }: { room: string; state: KaraokeState | null; conn: ConnStatus; now: Date }) {
  const join = joinUrl(room);
  const queue = state?.queue ?? [];
  const pending = state?.pending ?? [];
  const timeStr = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return (
    <div className="tv-idle">
      <div className="tv-idle-left">
        <div className="tv-brand">
          <div className="brand-mark brand-mark-lg">K</div>
          <div>
            <div className="tv-brand-name">Karaoké Maison</div>
            <div className="tv-brand-sub">La scène est à toi · {timeStr}</div>
          </div>
        </div>

        <div className="tv-idle-hero">
          <h1>
            Personne ne chante
            <br />
            pour l'instant<span className="tv-dot">.</span>
          </h1>
          <p>Scanne le QR code avec ton téléphone, choisis une chanson et elle démarre ici.</p>
        </div>

        <div className="tv-idle-steps">
          <div className="tv-step">
            <span className="tv-step-n">1</span>
            <span>Scanne le QR code</span>
          </div>
          <div className="tv-step">
            <span className="tv-step-n">2</span>
            <span>Choisis une chanson</span>
          </div>
          <div className="tv-step">
            <span className="tv-step-n">3</span>
            <span>Chante !</span>
          </div>
        </div>

        <ConnDots conn={conn} />
      </div>

      <div className="tv-idle-right">
        <div className="tv-join-card">
          <QrCode text={join} size={340} className="qr-lg" />
          <div className="tv-join-code">
            <span className="tv-join-code-label">Code de la soirée</span>
            <span className="tv-room-code">{room}</span>
          </div>
        </div>
        {queue.length > 0 || pending.length > 0 ? (
          <div className="tv-idle-queue">
            <div className="tv-idle-queue-title">
              <Icon name="queue" size={22} /> À suivre
            </div>
            {queue.slice(0, 4).map((q, i) => (
              <div className="tv-idle-qitem" key={q.uid}>
                <span className="tv-idle-qnum">{i + 1}</span>
                <span className="tv-idle-qtitle">{q.title}</span>
                <span className="tv-idle-qartist">{q.artist}</span>
              </div>
            ))}
            {queue.length > 4 ? <div className="tv-idle-qmore">+ {queue.length - 4} autres</div> : null}
            {pending.map((p) => (
              <div className="tv-idle-qitem pending" key={p.id}>
                <span className="tv-idle-qnum">
                  <Icon name="sparkles" size={18} />
                </span>
                <span className="tv-idle-qtitle">{p.title}</span>
                <span className="tv-idle-qartist">{p.status === 'waiting' ? 'en attente de préparation' : 'en préparation…'}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="tv-idle-empty">La file d'attente est vide. À toi de lancer la soirée !</div>
        )}
        <div className="tv-version">v{APP_VERSION}</div>
      </div>
    </div>
  );
}

