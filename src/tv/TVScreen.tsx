import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { audioUrl, APP_VERSION, DEFAULT_BROKERS, joinUrl, vocalsUrl } from '../lib/config';
import { fetchBuildStatus, fetchLibrary } from '../lib/github';
import { loadLyrics } from '../lib/lyrics';
import { RoomLink, type ConnStatus } from '../lib/mqtt';
import type { Command, HistoryItem, KaraokeState, Library, PendingItem, PreparedLyrics, QueueItem, Song } from '../lib/types';
import { clamp, formatTime, makeRoomCode, moduleRoom, uid } from '../lib/util';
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
  history: [],
  pending: [],
  error: null,
};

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
const SILENT_WAV =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';

const TV_DIAG_KEY = 'km.tv.diag.v1';

/** Avance du départ planifié de la voix (secondes) : laisse au navigateur TV le temps de préparer la source sans retarder le départ. */
const VOCAL_START_LEAD = 0.03;
/** Écart (secondes) au-delà duquel on préfère un fondu croisé vers une nouvelle source plutôt qu'un réglage de vitesse. */
const VOCAL_HARD_DRIFT = 0.45;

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
  return `${Math.round(outputLatencyOf(ctx) * 1000)} ms (sortie ${Math.round(out * 1000)} · base ${Math.round(base * 1000)} · départ +${Math.round(VOCAL_START_LEAD * 1000)})`;
}

type TvDiag = {
  ctx: string;
  vocal: string;
  playback: string;
  gain: string;
  level: string;
  voicePos: string;
  latency: string;
  corrections: string;
  audio: string;
  status: string;
};
const EMPTY_DIAG: TvDiag = { ctx: '-', vocal: '-', playback: '-', gain: '-', level: '-', voicePos: '-', latency: '-', corrections: '-', audio: '-', status: '-' };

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
  const [lyrics, setLyrics] = useState<PreparedLyrics>(EMPTY_LYRICS);
  const [conn, setConn] = useState<ConnStatus>({ connected: 0, total: 0, brokers: [] });
  const [now, setNow] = useState(() => new Date());

  const stateRef = useRef<KaraokeState | null>(null);
  const linkRef = useRef<RoomLink | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const guideActiveRef = useRef(false);
  const guideSupportedRef = useRef(true);
  const guideLoadTokenRef = useRef(0);
  const guideLoadMsgRef = useRef('aucune piste');
  const guideNeedsGestureRef = useRef(false);
  const desiredPlayingRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const vocalGainRef = useRef<GainNode | null>(null);
  const vocalBufferRef = useRef<{ songId: string; buffer: AudioBuffer } | null>(null);
  // Source voix unique + son gain propre (pour les fondus croisés) ; l'ancre donne la position
  // du tampon au temps du contexte et la vitesse courante (recalage doux par playbackRate).
  const vocalVoiceRef = useRef<{ src: AudioBufferSourceNode; gain: GainNode } | null>(null);
  const vocalAnchorRef = useRef<{ buf: number; ctx: number; rate: number } | null>(null);
  const vocalStatsRef = useRef({ starts: 0, smooth: 0, hard: 0, correcting: false, driftMs: 0 });
  const [guideNeedsGesture, setGuideNeedsGesture] = useState(false);
  const [diagOpen, setDiagOpen] = useState(() => {
    try {
      return localStorage.getItem(TV_DIAG_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [diag, setDiag] = useState<TvDiag>(EMPTY_DIAG);
  const libraryRef = useRef<Map<string, Song>>(new Map());
  const currentUidRef = useRef<string | null>(null);
  const startedRef = useRef(false);
  const applyRef = useRef<(c: Command) => void>(() => undefined);
  const skipTimerRef = useRef<number | null>(null);
  const resolvingRef = useRef<Set<string>>(new Set());

  const saveAndSet = useCallback((next: KaraokeState) => {
    stateRef.current = next;
    setState(next);
    saveTvState(next);
  }, []);

  const publish = useCallback((next: KaraokeState) => {
    linkRef.current?.publishState(next);
  }, []);

  const syncAudio = useCallback((s: KaraokeState) => {
    const a = audioRef.current;
    if (a && s.current) {
      s.position = a.currentTime || 0;
      s.playing = !a.paused && !a.ended;
      if (isFinite(a.duration) && a.duration > 0) s.duration = a.duration;
    } else if (!s.current) {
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
  // Voix guide (Web Audio) : les navigateurs de TV Samsung/Tizen ne peuvent lire
  // qu'une seule piste audio à la fois (deux <audio> se mettent en pause l'un
  // l'autre). L'instrumental reste dans l'unique élément <audio> ; la voix est
  // téléchargée puis décodée dans un AudioBuffer et mélangée par Web Audio,
  // avec le gain réglé par la jauge « Voix guide ». Un seul flux de sortie.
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
      const ctx = new AC();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(ctx.destination);
      audioCtxRef.current = ctx;
      vocalGainRef.current = gain;
      if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
      return ctx;
    } catch (err) {
      logTv('Web Audio indisponible :', err);
      return null;
    }
  }, []);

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
        const lat = outputLatencyOf(ctx);
        const raw = musicTime + (when - now) + lat;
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
    const a = audioRef.current;
    const vb = vocalBufferRef.current;
    if (!s || !s.current || !a || !vb || vb.songId !== s.current.songId) return;
    if (!guideActiveRef.current || !guideSupportedRef.current) return;
    if (a.paused || a.ended || !desiredPlayingRef.current) return;
    if (vocalVoiceRef.current) return;
    if (startVocalAt(a.currentTime || 0)) {
      guideLoadMsgRef.current = `en lecture (${vb.buffer.duration.toFixed(1)} s)`;
      markGuideOk();
      applyGuideVolume();
    }
  }, [applyGuideVolume, markGuideOk, startVocalAt]);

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
      vocalBufferRef.current = null;
      stopVocalSource();
      const url = vocalsUrl(item.songId);
      guideLoadMsgRef.current = 'chargement…';
      logTv('chargement de la piste voix :', url);
      fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.arrayBuffer();
        })
        .then(
          (ab) =>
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
            }),
        )
        .then((buffer) => {
          if (token !== guideLoadTokenRef.current || currentUidRef.current !== item.uid) return;
          vocalBufferRef.current = { songId: item.songId, buffer };
          guideLoadMsgRef.current = `chargée (${buffer.duration.toFixed(1)} s)`;
          logTv('piste voix prête (Web Audio) :', buffer.duration.toFixed(1), 's');
          maybeStartVocal();
        })
        .catch((err: unknown) => {
          if (token !== guideLoadTokenRef.current || currentUidRef.current !== item.uid) return;
          const msg = (err as Error)?.message || 'erreur réseau';
          logTv('échec chargement piste voix :', msg);
          failGuide(`La TV n'a pas pu charger la piste voix (${msg}).`);
        });
    },
    [failGuide, initAudioEngine, maybeStartVocal, stopVocalSource],
  );

  /** Relance la voix depuis l'écran TV (appelé dans un vrai geste utilisateur). */
  const activateGuideFromGesture = useCallback(() => {
    const ctx = initAudioEngine();
    if (ctx) ctx.resume().catch(() => undefined);
    guideNeedsGestureRef.current = false;
    setGuideNeedsGesture(false);
    maybeStartVocal();
    applyGuideVolume();
    const a = audioRef.current;
    if (ctx && a && guideActiveRef.current && guideSupportedRef.current && !a.paused && vocalVoiceRef.current) {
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
        const a = audioRef.current;
        const vb = vocalBufferRef.current;
        const s = stateRef.current;
        // On ne démarre la voix que quand l'instrumental joue réellement (sinon l'écart
        // dépendrait du délai de démarrage de l'élément <audio>). L'événement « playing »
        // de l'instrumental déclenche le départ aligné.
        if (a && !a.paused && vb && s?.current && vb.songId === s.current.songId) {
          if (startVocalAt(a.currentTime || 0)) {
            guideLoadMsgRef.current = `en lecture (${vb.buffer.duration.toFixed(1)} s)`;
            markGuideOk();
            applyGuideVolume();
          }
        }
      }
    },
    [applyGuideVolume, markGuideOk, startVocalAt, stopVocalSource],
  );

  const stopAudio = useCallback(
    (clearSrc = false) => {
      desiredPlayingRef.current = false;
      guideLoadTokenRef.current += 1;
      stopVocalSource();
      const a = audioRef.current;
      if (a) {
        a.pause();
        if (clearSrc) {
          a.removeAttribute('src');
          try {
            a.load();
          } catch {
            /* ignore */
          }
        }
      }
      if (clearSrc) {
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
    [stopVocalSource],
  );

  // Bibliothèque en cache (pour savoir si une chanson a une piste voix même si la file vient d'un ancien téléphone)
  useEffect(() => {
    const load = async () => {
      try {
        const lib = await fetchLibrary();
        libraryRef.current = new Map(lib.songs.map((x) => [x.id, x]));
      } catch {
        /* on réessaiera */
      }
    };
    load();
    const id = window.setInterval(load, 60000);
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
      // Piste voix guide (Web Audio) : même départ que l'instrumental, réglée par la jauge.
      // Un seul élément <audio> (l'instrumental) : les TV Samsung/Tizen ne lisent
      // qu'une seule piste média à la fois.
      const withGuide = hasVocalsFor(item) && guideSupportedRef.current;
      guideActiveRef.current = withGuide;
      stopVocalSource();
      vocalStatsRef.current = { starts: 0, smooth: 0, hard: 0, correcting: false, driftMs: 0 };
      vocalBufferRef.current = null;
      const token = ++guideLoadTokenRef.current;
      const a = audioRef.current;
      if (a) {
        a.src = audioUrl(item.songId);
        a.volume = clamp(next.volume, 0, 1);
        try {
          a.currentTime = 0;
        } catch {
          /* ignore */
        }
        if (withGuide) {
          initAudioEngine();
          loadVocalsFor(item, token);
        } else {
          guideLoadMsgRef.current = 'pas de piste voix pour cette chanson';
        }
        applyGuideVolume();
        const p = a.play();
        if (p) {
          p.then(() => {
            if (token === guideLoadTokenRef.current && currentUidRef.current === item.uid) maybeStartVocal();
          }).catch((err: unknown) => {
            const cur = stateRef.current;
            if (!cur || !cur.current || cur.current.uid !== item.uid) return;
            desiredPlayingRef.current = false;
            commit((d) => {
              d.playing = false;
              d.error = "Lecture impossible : " + ((err as Error)?.message || 'erreur inconnue');
            });
          });
        }
      }
    },
    [applyGuideVolume, commit, hasVocalsFor, initAudioEngine, loadVocalsFor, maybeStartVocal, publish, saveAndSet, stopVocalSource],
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

  const playNext = useCallback(
    (completed: boolean) => {
      const s = stateRef.current;
      if (!s) return;
      const cur = s.current;
      if (s.queue.length) {
        const [nxt, ...rest] = s.queue;
        stateRef.current = { ...s, queue: rest };
        startItem(nxt, { historyFrom: cur, completed });
      } else if (cur) {
        finishToIdle(cur, completed);
      }
    },
    [finishToIdle, startItem],
  );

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
      if (!s.current || p.playNow) {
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

  // Horloge (pour l'écran d'accueil)
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 5000);
    return () => window.clearInterval(id);
  }, []);

  // Position audio fluide (requestAnimationFrame).
  // Important TV : ce tick ne touche JAMAIS à currentTime ni à play()/pause() des pistes
  // (régler currentTime en boucle figeait la lecture sur le navigateur de la TV Samsung).
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const a = audioRef.current;
      if (a && stateRef.current?.current && !a.paused) {
        setTime((prev) => (Math.abs(prev - a.currentTime) > 0.015 ? a.currentTime : prev));
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, []);

  // Asservissement continu de la piste voix (Web Audio).
  // La source n'est JAMAIS arrêtée/relancée pour un petit écart : on ajuste doucement sa
  // vitesse (playbackRate ±4 % max) pour que l'écart audible revienne sous quelques ms.
  // Seul un très grand écart (> 0,45 s : saut de position, longue mise en tampon) déclenche
  // un fondu croisé vers une source recallee, sans trou ni clic.
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = stateRef.current;
      const a = audioRef.current;
      if (!s || !s.current || !a) return;
      if (!guideActiveRef.current || !guideSupportedRef.current) return;
      const vb = vocalBufferRef.current;
      if (!vb || vb.songId !== s.current.songId) return;
      if (guideNeedsGestureRef.current) return;
      if (a.paused || a.ended || !desiredPlayingRef.current) {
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
      const lat = outputLatencyOf(ctx);
      // Position réellement entendue de la voix = position du tampon au temps courant,
      // moins la latence de sortie du mélange Web Audio.
      const nominal = anchor.buf + (ctx.currentTime - anchor.ctx) * anchor.rate;
      const audible = nominal - lat * anchor.rate;
      const drift = audible - (a.currentTime || 0); // > 0 : la voix est en avance
      const stats = vocalStatsRef.current;
      stats.driftMs = drift * 1000;
      const absDrift = Math.abs(drift);
      if (absDrift > VOCAL_HARD_DRIFT) {
        logTv('voix recalée en fondu croisé (écart', Math.round(drift * 1000), 'ms)');
        stats.hard += 1;
        stats.correcting = false;
        startVocalAt(a.currentTime || 0, { fade: 0.07 });
        applyGuideVolume();
        return;
      }
      // Correcteur proportionnel doux : vitesse = 1 - k × écart (limité à ±3,5 %).
      // Sous ±4 ms, on ne touche pas à la vitesse (aucune variation de hauteur inutile).
      let target = 1;
      if (absDrift > 0.004) target = 1 - clamp(drift * 1.2, -0.035, 0.035);
      if (Math.abs(target - 1) > 0.0005) {
        if (!stats.correcting) {
          stats.correcting = true;
          stats.smooth += 1;
          logTv('recalage doux : écart', Math.round(drift * 1000), 'ms, vitesse', target.toFixed(4));
        }
      } else {
        stats.correcting = false;
      }
      if (Math.abs(target - anchor.rate) > 0.0004) {
        anchor.buf = nominal;
        anchor.ctx = ctx.currentTime;
        anchor.rate = target;
        try {
          voice.src.playbackRate.setTargetAtTime(target, ctx.currentTime, 0.12);
        } catch {
          /* ignore */
        }
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [applyGuideVolume, maybeStartVocal, requireGuideGesture, startVocalAt, stopVocalSource]);

  // Battement de cœur : position publiée toutes les 2 s
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = stateRef.current;
      const a = audioRef.current;
      if (!s || !s.current || !a || a.paused) return;
      s.position = a.currentTime || 0;
      s.playing = !a.paused && !a.ended;
      if (isFinite(a.duration) && a.duration > 0) s.duration = a.duration;
      s.updatedAt = Date.now();
      setState({ ...s });
      linkRef.current?.publishState(s);
    }, 2000);
    return () => window.clearInterval(id);
  }, []);

  // Diagnostic TV : petit bouton en bas ou touche « d » / « 0 » de la télécommande.
  const toggleDiag = useCallback(() => {
    setDiagOpen((v) => {
      const next = !v;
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
    if (!diagOpen) return;
    const refresh = () => {
      const s = stateRef.current;
      const a = audioRef.current;
      const ctx = audioCtxRef.current;
      const vb = vocalBufferRef.current;
      const voice = vocalVoiceRef.current;
      const anchor = vocalAnchorRef.current;
      const gain = vocalGainRef.current;
      const pos = vocalPosition();
      const cur = s?.current;
      const bufReady = !!(cur && vb && vb.songId === cur.songId);
      const stats = vocalStatsRef.current;
      const lat = ctx ? outputLatencyOf(ctx) : 0;
      const audiblePos = pos != null ? pos - lat * (anchor?.rate ?? 1) : null;
      const driftMs = audiblePos != null && a ? Math.round((audiblePos - (a.currentTime || 0)) * 1000) : null;
      setDiag({
        ctx: ctx ? `${ctx.state} · ${Math.round(ctx.sampleRate / 1000)} kHz` : 'absent',
        vocal: bufReady ? `${vb!.buffer.numberOfChannels} canaux · ${vb!.buffer.duration.toFixed(1)} s` : guideLoadMsgRef.current,
        playback:
          voice && audiblePos != null
            ? `en lecture · ${audiblePos.toFixed(2)} s · ${stats.starts} démarrage${stats.starts > 1 ? 's' : ''} de source`
            : `arrêtée · ${stats.starts} démarrage${stats.starts > 1 ? 's' : ''} de source`,
        gain: gain ? gain.gain.value.toFixed(2) : '-',
        level: `${Math.round(normGuide(s?.guide) * 100)} % · volume TV ${Math.round(clamp(s?.volume ?? 1, 0, 1) * 100)} %`,
        voicePos: driftMs != null ? `${driftMs} ms` : '-',
        latency: ctx ? latencyDetail(ctx) : '-',
        corrections: `Recalages : ${stats.smooth + stats.hard} (lisses ${stats.smooth} · fondus ${stats.hard})`,
        audio: a ? `${a.paused ? 'pause' : 'lecture'} · ${(a.currentTime || 0).toFixed(2)} s` : 'absent',
        status: `voix guide ${guideActiveRef.current ? 'active' : 'inactive'}${guideSupportedRef.current ? '' : ' (désactivée)'}${s?.guideError ? ' — ' + s.guideError : ''}${
          guideNeedsGesture ? ' — appui requis' : ''
        }`,
      });
    };
    refresh();
    const id = window.setInterval(refresh, 500);
    return () => window.clearInterval(id);
  }, [diagOpen, guideNeedsGesture, vocalPosition]);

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
    const a = audioRef.current;
    const p = c.payload || {};
    switch (c.type) {
      case 'add': {
        const items: QueueItem[] = Array.isArray(p.items) ? p.items : [];
        const known = new Set(s.queue.map((q) => q.uid));
        const fresh = items.filter((it) => it && it.uid && !known.has(it.uid) && (!s.current || s.current.uid !== it.uid));
        if (!fresh.length) return;
        if (!s.current) {
          if (startedRef.current) {
            const [first, ...rest] = fresh;
            stateRef.current = { ...s, queue: [...s.queue, ...rest] };
            startItem(first);
          } else {
            commit((d) => {
              d.queue = [...d.queue, ...fresh];
            });
          }
        } else {
          commit((d) => {
            d.queue = [...d.queue, ...fresh];
          });
        }
        return;
      }
      case 'playNow': {
        const item = p.item as QueueItem | undefined;
        if (!item) return;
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
        if (!startedRef.current) {
          commit((d) => {
            d.queue = [item, ...d.queue];
          });
          return;
        }
        startNow(item);
        return;
      }
      case 'remove':
        commit((d) => {
          d.queue = d.queue.filter((q) => q.uid !== p.uid);
        });
        return;
      case 'move': {
        const idx = s.queue.findIndex((q) => q.uid === p.uid);
        if (idx < 0) return;
        const to = p.dir === 'top' ? 0 : idx + (p.dir === 'up' ? -1 : 1);
        if (to < 0 || to >= s.queue.length || to === idx) return;
        commit((d) => {
          const q = [...d.queue];
          const [it] = q.splice(idx, 1);
          q.splice(to, 0, it);
          d.queue = q;
        });
        return;
      }
      case 'clear':
        commit((d) => {
          d.queue = [];
        });
        return;
      case 'next':
        if (s.current) playNext(false);
        else if (s.queue.length && startedRef.current) playNext(false);
        return;
      case 'play':
        if (!s.current) {
          if (s.queue.length && startedRef.current) playNext(false);
          return;
        }
        if (a) {
          desiredPlayingRef.current = true;
          // Recale la voix sur l'instrumental (en pause) puis relance les deux.
          syncGuide({ align: true, play: true });
          a.play()
            .then(() => commit((d) => { d.playing = true; d.error = null; }))
            .catch(() => undefined);
        }
        return;
      case 'pause':
        desiredPlayingRef.current = false;
        if (a) a.pause();
        syncGuide({ align: true, pause: true });
        commit((d) => {
          d.playing = false;
        });
        return;
      case 'toggle':
        if (s.current && a) {
          if (a.paused) {
            desiredPlayingRef.current = true;
            syncGuide({ align: true, play: true });
            a.play()
              .then(() => commit((d) => { d.playing = true; d.error = null; }))
              .catch(() => undefined);
          } else {
            desiredPlayingRef.current = false;
            a.pause();
            syncGuide({ align: true, pause: true });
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
        if (a) a.volume = v;
        commit((d) => {
          d.volume = v;
        });
        // La voix guide suit le volume de la TV (volume de la voix uniquement, aucun play/pause).
        applyGuideVolume();
        return;
      }
      case 'guide': {
        const g = normGuide(p.value);
        commit((d) => {
          d.guide = g;
        });
        // Bouger la jauge ne change QUE le gain de la voix :
        // jamais de play(), pause() ni currentTime() ici (la musique ne bouge pas).
        applyGuideVolume();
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
      case 'request': {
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
    // Débloque l'audio dans le geste utilisateur (télécommande OK / clic) :
    // l'instrumental (un seul élément <audio>) et le contexte Web Audio de la voix.
    const a = audioRef.current;
    logTv('Démarrer : déblocage de l’audio et du mélange Web Audio');
    initAudioEngine();
    if (a) {
      try {
        a.src = SILENT_WAV;
        a.volume = 0;
        const pr = a.play();
        if (pr) {
          pr.then(() => {
            // Si une chanson a déjà démarré, ne pas mettre l'instrumental en pause !
            if (a.src !== SILENT_WAV) return;
            a.pause();
            a.volume = clamp(stateRef.current?.volume ?? 1, 0, 1);
            if (startedRef.current) {
              const s = stateRef.current;
              if (s && !s.current && s.queue.length) {
                const [first, ...rest] = s.queue;
                stateRef.current = { ...s, queue: rest };
                startItem(first);
              }
            }
          }).catch(() => undefined);
        }
      } catch {
        /* ignore */
      }
    }
    startedRef.current = true;
    setStarted(true);
    const s = stateRef.current;
    if (s && !s.current && s.queue.length) {
      const [first, ...rest] = s.queue;
      stateRef.current = { ...s, queue: rest };
      startItem(first);
    }
  };

  const handleEnded = () => {
    desiredPlayingRef.current = false;
    playNext(true);
  };

  /** L'instrumental se met en pause : la voix s'arrête aussi (elle repart sur « playing »). */
  const handleMainPause = () => {
    const a = audioRef.current;
    if (!a || a.paused) stopVocalSource(0.03);
  };

  /** L'instrumental démarre ou reprend : on aligne la voix si elle est prête. */
  const handleMainPlaying = () => {
    maybeStartVocal();
  };

  const handleError = () => {
    const s = stateRef.current;
    if (!s || !s.current) return;
    const failed = s.current;
    desiredPlayingRef.current = false;
    commit((d) => {
      d.error = `Impossible de lire « ${failed.title} ».`;
      d.playing = false;
    });
    if (skipTimerRef.current) window.clearTimeout(skipTimerRef.current);
    skipTimerRef.current = window.setTimeout(() => {
      const now = stateRef.current;
      if (now && now.current && now.current.uid === failed.uid) playNext(false);
    }, 3500);
  };

  const current = state?.current ?? null;
  const lyricsOffset = normOffset(state?.lyricsOffset);
  const hue = useMemo(() => hashHue(current?.songId || room), [current?.songId, room]);
  const progress = current && (state?.duration || current.duration) > 0 ? clamp(time / (state!.duration || current.duration), 0, 1) : 0;

  return (
    <div className={`tv ${current ? 'tv-playing' : ''}`} style={{ ['--hue' as string]: hue }} onClick={!started ? handleStart : undefined}>
      <audio ref={audioRef} preload="auto" onEnded={handleEnded} onError={handleError} onPause={handleMainPause} onPlaying={handleMainPlaying} />
      {/* Piste voix guide : mélangée par Web Audio (pas de 2e <audio>, limite des TV Samsung/Tizen) */}

      <div className="tv-bg" aria-hidden="true">
        <div className="blob blob-1" />
        <div className="blob blob-2" />
        <div className="blob blob-3" />
        <div className="tv-grain" />
      </div>

      {!started ? (
        <StartGate room={room} conn={conn} onStart={handleStart} />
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
            <LyricsView lyrics={lyrics} time={time - lyricsOffset} title={current.title} />
          </main>

          <footer className="tv-foot">
            <div className="tv-progress">
              <span className="tv-time">{formatTime(time)}</span>
              <div className="tv-bar">
                <div className="tv-bar-fill" style={{ width: `${progress * 100}%` }} />
              </div>
              <span className="tv-time">{formatTime(state?.duration || current.duration || 0)}</span>
            </div>
            <div className="tv-nextup">
              {state && state.queue.length > 0 ? (
                <>
                  <span className="tv-nextup-label">Ensuite</span>
                  <span className="tv-nextup-title">{state.queue[0].title}</span>
                  <span className="tv-nextup-artist">{state.queue[0].artist}</span>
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
              <button type="button" className="tv-diag-toggle" onClick={toggleDiag} aria-label="Afficher ou masquer le diagnostic voix guide">
                {diagOpen ? 'Masquer le diagnostic' : 'Diagnostic'}
              </button>
              {diagOpen ? (
                <div className="tv-diag" role="status">
                  <div className="tv-diag-title">Diagnostic voix guide TV</div>
                  <div>Mélange : {diag.ctx}</div>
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
      <button className="tv-start-btn" onClick={onStart} autoFocus>
        <Icon name="play" size={44} />
        <span>Démarrer</span>
      </button>
      <p className="tv-gate-hint">Appuie sur OK (ou touche l'écran) pour activer le son de la TV.</p>
      <div className="tv-gate-room">
        <span className="tv-gate-label">Code de la soirée</span>
        <span className="tv-room-code">{room}</span>
      </div>
      <p className="tv-gate-foot">Le code et le QR code s'affichent ensuite pour tes téléphones.</p>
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

