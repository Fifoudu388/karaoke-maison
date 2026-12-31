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
  const vocalsRef = useRef<HTMLAudioElement | null>(null);
  const guideActiveRef = useRef(false);
  const guideSupportedRef = useRef(true);
  const guideLoadTokenRef = useRef(0);
  const guidePlayAttemptRef = useRef(0);
  const guidePlayStartRef = useRef(0);
  const guideStartedUidRef = useRef<string | null>(null);
  const guideNeedsGestureRef = useRef(false);
  const desiredPlayingRef = useRef(false);
  const [guideNeedsGesture, setGuideNeedsGesture] = useState(false);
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

  // Niveau de la piste voix : volume TV × jauge « Voix guide ».
  // Ne touche QUE le volume / mute de la piste voix, jamais l'instrumental.
  const applyGuideVolume = useCallback(() => {
    const v = vocalsRef.current;
    if (!v) return;
    const s = stateRef.current;
    const master = clamp(s?.volume ?? 1, 0, 1);
    const level = normGuide(s?.guide);
    const active = guideActiveRef.current && guideSupportedRef.current;
    if (!active) {
      v.muted = true;
      try {
        v.volume = 0;
      } catch {
        /* ignore */
      }
      return;
    }
    // La piste voix reste démêlée (muted=false) et c'est le volume qui tombe à 0 à 0 % :
    // changer la jauge ne fait que modifier ce volume, sans jamais relancer la lecture.
    v.muted = false;
    try {
      v.volume = clamp(master * level, 0, 1);
    } catch {
      /* ignore */
    }
  }, []);

  const hasVocalsFor = useCallback(
    (item: QueueItem) => !!(item.hasVocals || libraryRef.current.get(item.songId)?.hasVocals),
    [],
  );

  /** La TV ne peut pas lire la piste voix : on désactive proprement la jauge, sans bloquer l'instrumental. */
  const failGuide = useCallback(
    (reason: string) => {
      if (!guideSupportedRef.current && !guideNeedsGestureRef.current) return;
      guideSupportedRef.current = false;
      guideActiveRef.current = false;
      guideLoadTokenRef.current += 1;
      guideNeedsGestureRef.current = false;
      setGuideNeedsGesture(false);
      const v = vocalsRef.current;
      if (v) {
        try {
          v.pause();
          v.muted = true;
          v.volume = 0;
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
    [commit],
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

  /** Gère un refus de play() de la piste voix : geste TV demandé, ou jauge désactivée avec message clair. */
  const handleGuidePlayError = useCallback(
    (err: unknown) => {
      const name = (err as DOMException)?.name || 'Error';
      logTv('piste voix : play() refusé', name, (err as Error)?.message || '');
      // AbortError = chargement remplacé par une autre chanson : normal, on ignore.
      if (name === 'AbortError') return;
      if (name === 'NotAllowedError') {
        // Politique d'autoplay de la TV : il faut un appui sur l'écran TV pour cette piste.
        guideNeedsGestureRef.current = true;
        setGuideNeedsGesture(true);
        commit((d) => {
          d.guideNeedsGesture = true;
          d.guideError = null;
        });
        return;
      }
      failGuide(`La TV a refusé de lire la piste voix (${name}).`);
    },
    [commit, failGuide],
  );

  /** Relance la piste voix depuis l'écran TV (appelé dans un vrai geste utilisateur). */
  const activateGuideFromGesture = useCallback(() => {
    const v = vocalsRef.current;
    const a = audioRef.current;
    if (!v || !a || !guideActiveRef.current) return;
    try {
      guideNeedsGestureRef.current = false;
      setGuideNeedsGesture(false);
      v.muted = false;
      if (v.readyState >= 1) {
        try {
          v.currentTime = a.currentTime || 0;
        } catch {
          /* ignore */
        }
      }
      guidePlayStartRef.current = Date.now();
      guideStartedUidRef.current = stateRef.current?.current?.uid || null;
      const p = v.play();
      if (p) {
        p.then(() => {
          logTv('voix guide activée par geste TV');
          markGuideOk();
          applyGuideVolume();
        }).catch((err: unknown) => {
          const name = (err as DOMException)?.name;
          if (name === 'AbortError') return;
          failGuide(`La TV a refusé de lire la piste voix (${name || 'erreur'}).`);
        });
      }
    } catch (err) {
      const name = (err as DOMException)?.name;
      failGuide(`La TV a refusé de lire la piste voix (${name || 'erreur'}).`);
    }
  }, [applyGuideVolume, failGuide, markGuideOk]);

  /** Aligne / lance / arrête UNIQUEMENT la piste voix (l'instrumental n'est jamais touché ici). */
  const syncGuide = useCallback(
    (opts?: { align?: boolean; play?: boolean; pause?: boolean }) => {
      const v = vocalsRef.current;
      const a = audioRef.current;
      if (!v) return;
      if (!guideActiveRef.current || !guideSupportedRef.current) {
        v.muted = true;
        return;
      }
      if (opts?.align && a) {
        // On recale la voix sur l'instrumental seulement au démarrage, en pause ou à la reprise.
        if (v.readyState >= 1) {
          try {
            v.currentTime = a.currentTime || 0;
          } catch {
            /* ignore */
          }
        }
      }
      applyGuideVolume();
      if (opts?.pause) {
        try {
          v.pause();
        } catch {
          /* ignore */
        }
      }
      if (opts?.play) {
        guidePlayStartRef.current = Date.now();
        guideStartedUidRef.current = stateRef.current?.current?.uid || null;
        const pr = v.play();
        if (pr) {
          pr.then(() => {
            markGuideOk();
            applyGuideVolume();
          }).catch(handleGuidePlayError);
        }
      }
    },
    [applyGuideVolume, handleGuidePlayError, markGuideOk],
  );

  const stopAudio = useCallback((clearSrc = false) => {
    desiredPlayingRef.current = false;
    guideLoadTokenRef.current += 1;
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
    const v = vocalsRef.current;
    if (v) {
      v.pause();
      if (clearSrc) {
        guideActiveRef.current = false;
        v.muted = true;
        v.volume = 0;
        v.removeAttribute('src');
        try {
          v.load();
        } catch {
          /* ignore */
        }
      }
    }
  }, []);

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
      // Piste voix guide : même départ que l'instrumental, volume seul réglé par la jauge.
      // On ne touche jamais à l'instrumental ici (ni pause, ni currentTime pendant la lecture).
      const withGuide = hasVocalsFor(item) && guideSupportedRef.current;
      guideActiveRef.current = withGuide;
      const v = vocalsRef.current;
      const token = ++guideLoadTokenRef.current;
      if (v) {
        v.pause();
        if (withGuide) {
          v.muted = true;
          v.volume = 0;
          try {
            v.src = vocalsUrl(item.songId);
            v.currentTime = 0;
          } catch {
            /* ignore */
          }
          // On attend que la piste voix soit prête, on l'aligne sur l'instrumental, puis on la lance.
          let tried = false;
          const startVocals = () => {
            if (tried || token !== guideLoadTokenRef.current || currentUidRef.current !== item.uid) return;
            if (v.readyState < 1) return;
            if (!guideActiveRef.current || !guideSupportedRef.current) return;
            tried = true;
            const a2 = audioRef.current;
            try {
              if (a2) v.currentTime = a2.currentTime || 0;
            } catch {
              /* ignore */
            }
            applyGuideVolume();
            logTv('piste voix prête : lancement à', (a2?.currentTime || 0).toFixed(2), 's, volume', v.volume.toFixed(2));
            guidePlayStartRef.current = Date.now();
            guideStartedUidRef.current = item.uid;
            const pv = v.play();
            if (pv) {
              pv.then(() => {
                if (token !== guideLoadTokenRef.current) return;
                markGuideOk();
                applyGuideVolume();
              }).catch(handleGuidePlayError);
            }
          };
          v.addEventListener('loadedmetadata', startVocals, { once: true });
          v.addEventListener('canplay', startVocals, { once: true });
        } else {
          v.muted = true;
          v.volume = 0;
          v.removeAttribute('src');
          try {
            v.load();
          } catch {
            /* ignore */
          }
        }
      }
      const a = audioRef.current;
      if (a) {
        a.src = audioUrl(item.songId);
        a.volume = clamp(next.volume, 0, 1);
        try {
          a.currentTime = 0;
        } catch {
          /* ignore */
        }
        if (withGuide) applyGuideVolume();
        const p = a.play();
        if (p) {
          p.catch((err: unknown) => {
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
    [applyGuideVolume, commit, handleGuidePlayError, hasVocalsFor, markGuideOk, publish, saveAndSet],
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

  // Surveillance douce de la piste voix uniquement (jamais l'instrumental) :
  // si la TV a mis la voix en pause, on tente de la relancer au maximum une fois toutes les 1,5 s.
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = stateRef.current;
      const a = audioRef.current;
      const v = vocalsRef.current;
      if (!s || !s.current || !a || !v) return;
      if (!guideActiveRef.current || !guideSupportedRef.current) return;
      // En attente d'un appui sur l'écran TV (politique d'autoplay) : on ne réessaie pas sans geste.
      if (guideNeedsGestureRef.current) return;
      if (a.paused || !desiredPlayingRef.current) return;
      if (!v.paused && !v.ended) return;
      if (v.ended && (a.ended || a.currentTime > (a.duration || 0) - 0.4)) return;
      const now = Date.now();
      if (now - guidePlayAttemptRef.current < 1500) return;
      guidePlayAttemptRef.current = now;
      logTv('piste voix arrêtée pendant la lecture : relance douce à', (a.currentTime || 0).toFixed(2), 's');
      try {
        if (v.readyState >= 1) v.currentTime = a.currentTime || 0;
      } catch {
        /* ignore */
      }
      guidePlayStartRef.current = Date.now();
      guideStartedUidRef.current = s.current.uid;
      const p = v.play();
      if (p) {
        p.then(() => {
          markGuideOk();
          applyGuideVolume();
        }).catch(handleGuidePlayError);
      }
    }, 900);
    return () => window.clearInterval(id);
  }, [applyGuideVolume, handleGuidePlayError, markGuideOk]);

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
        // Bouger la jauge ne change QUE le volume de la piste voix :
        // jamais de play(), pause() ni currentTime() ici (c'est ce qui figeait la musique sur la TV).
        applyGuideVolume();
        logTv('jauge voix guide :', Math.round(g * 100) + '%, voix', (vocalsRef.current?.volume ?? 0).toFixed(2));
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
    // Débloque l'audio dans le geste utilisateur (télécommande OK / clic), pour l'instrumental ET la voix guide.
    // Les deux éléments sont « autorisés » par ce geste : c'est indispensable sur les navigateurs de TV.
    const a = audioRef.current;
    const v = vocalsRef.current;
    logTv('Démarrer : déblocage des deux pistes audio');
    if (v) {
      try {
        v.muted = false;
        v.volume = 0;
        v.src = SILENT_WAV;
        const pv = v.play();
        if (pv) {
          pv.then(() => {
            // Ne touche pas à la piste voix si une chanson a déjà pris sa place entre-temps.
            if (v.src !== SILENT_WAV) return;
            v.pause();
            v.muted = true;
            v.removeAttribute('src');
            try {
              v.load();
            } catch {
              /* ignore */
            }
          }).catch((err: unknown) => logTv('déblocage voix : play() refusé', (err as DOMException)?.name));
        }
      } catch {
        /* ignore */
      }
    }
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

  /**
   * Détecte le conflit des navigateurs TV qui n'acceptent qu'un seul flux audio :
   * quand la piste voix démarre et met l'instrumental en pause, on désactive la voix guide
   * et on relance l'instrumental (la musique ne reste jamais figée).
   */
  const handleMainPause = () => {
    const s = stateRef.current;
    if (!s || !s.current || !desiredPlayingRef.current) return;
    const a = audioRef.current;
    // Un pause événementiel peut arriver en retard (changement de src, fin de piste) :
    // on ne réagit que si l'instrumental est réellement en pause.
    if (!a || !a.paused) return;
    // Conflit uniquement si la voix venait juste d'être lancée pour cette chanson.
    if (guideStartedUidRef.current !== s.current.uid) return;
    if (Date.now() - guidePlayStartRef.current > 2000) return;
    const v = vocalsRef.current;
    if (guideActiveRef.current && guideSupportedRef.current && v && !v.paused && !v.ended) {
      logTv('conflit détecté : la piste voix a mis l’instrumental en pause');
      failGuide('Cette TV ne peut pas lire deux pistes audio en même temps (conflit détecté).');
      desiredPlayingRef.current = true;
      a.play()
        .then(() => commit((d) => { d.playing = true; d.error = null; }))
        .catch(() => undefined);
    }
  };

  /** Piste voix absente ou illisible pour cette chanson : l'instrumental continue, sans erreur. */
  const handleVocalsError = () => {
    const v = vocalsRef.current;
    logTv('erreur piste voix (absente ou illisible)', v?.error?.code, v?.error?.message || '');
    guideLoadTokenRef.current += 1;
    guideActiveRef.current = false;
    if (v) {
      v.muted = true;
      v.volume = 0;
      v.pause();
      v.removeAttribute('src');
      try {
        v.load();
      } catch {
        /* ignore */
      }
    }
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
      <audio ref={audioRef} preload="auto" onEnded={handleEnded} onError={handleError} onPause={handleMainPause} />
      {/* Piste voix guide : jouée en même temps que l'instrumental, au niveau de la jauge « Voix guide » */}
      <audio ref={vocalsRef} preload="auto" muted onError={handleVocalsError} />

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

