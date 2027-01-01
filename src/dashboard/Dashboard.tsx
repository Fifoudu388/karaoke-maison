import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_BROKERS, WORKFLOWS } from '../lib/config';
import { dispatchAddSong, fetchAddQueue, fetchLibrary } from '../lib/github';
import { RoomLink } from '../lib/mqtt';
import type { AddQueueEntry, KaraokeState, Library, PendingItem, Playlist, Settings, Song } from '../lib/types';
import { Icon, toast, Toaster, type IconName } from '../lib/ui';
import {
  clamp, clearAdminKey, deviceLabel, hashAdminKey, loadAdminKey, loadFavorites, loadPlaylists, loadSettings, makeAdminKey,
  moduleRoom, normalize, navigate, parseHash, saveAdminKey, saveFavorites, savePlaylists, saveSettings, uid,
} from '../lib/util';
import AdminTab from './AdminTab';
import JoinScreen from './JoinScreen';
import { SettingsTab } from './SettingsTab';
import { AddSongModal, PlaylistChooser } from './SongRow';
import { FavoritesTab, HistoryList, PartyTab, PlaylistsTab, QueueList, SearchTab } from './Tabs';
import type { Dash, NewSongRequest, RemoteState, TabId } from './shared';

const EMPTY_LIBRARY: Library = { version: 1, songs: [] };

function loadCachedLibrary(): Library {
  try {
    const raw = localStorage.getItem('km.library.v1');
    if (raw) {
      const lib = JSON.parse(raw) as Library;
      if (lib && Array.isArray(lib.songs)) return lib;
    }
  } catch {
    /* ignore */
  }
  return EMPTY_LIBRARY;
}

function slugify(s: string): string {
  return normalize(s)
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 36);
}

const TAB_META: Record<TabId, { title: string; sub: string; icon: IconName }> = {
  queue: { title: "File d'attente", sub: 'Ce qui passe maintenant et après', icon: 'queue' },
  search: { title: 'Chercher', sub: 'Toute la musique de la maison', icon: 'search' },
  favorites: { title: 'Favoris', sub: 'Tes chansons préférées', icon: 'heart' },
  playlists: { title: 'Playlists', sub: 'Des listes prêtes pour les soirées', icon: 'playlist' },
  history: { title: 'Historique', sub: 'Les chansons déjà chantées', icon: 'history' },
  party: { title: 'Soirée', sub: 'Faire rejoindre les téléphones', icon: 'party' },
  settings: { title: 'Réglages', sub: 'Profil, jeton GitHub, avancé', icon: 'settings' },
  admin: { title: 'Administration', sub: 'Piloter la soirée', icon: 'shield' },
};

const NAV_MAIN: TabId[] = ['queue', 'search', 'favorites', 'playlists'];
const NAV_MOBILE: TabId[] = ['queue', 'search', 'favorites', 'playlists', 'party', 'settings'];
const NAV_LABEL: Record<TabId, string> = {
  queue: 'File',
  search: 'Chercher',
  favorites: 'Favoris',
  playlists: 'Playlists',
  history: 'Historique',
  party: 'Soirée',
  settings: 'Réglages',
  admin: 'Admin',
};

export default function Dashboard({ initialRoom, onRoomConsumed }: { initialRoom: string; onRoomConsumed?: () => void }) {
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const [room, setRoom] = useState<string>(() => {
    const s = loadSettings();
    // Sans prénom enregistré, on passe toujours par l'écran de connexion (avec le code prérempli)
    if (!s.name.trim()) return '';
    return moduleRoom(initialRoom) || s.room;
  });
  const [tab, setTab] = useState<TabId>('queue');
  const [queueView, setQueueView] = useState<'queue' | 'history'>('queue');
  const [openPlaylistId, setOpenPlaylistId] = useState<string | null>(null);
  const [remote, setRemote] = useState<RemoteState | null>(null);
  const [tvOnline, setTvOnline] = useState(false);
  const [connected, setConnected] = useState(0);
  const [library, setLibrary] = useState<Library>(loadCachedLibrary);
  const [libraryLoading, setLibraryLoading] = useState(true);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [addQueue, setAddQueue] = useState<AddQueueEntry[]>([]);
  const [favorites, setFavorites] = useState<string[]>(loadFavorites);
  const [playlists, setPlaylists] = useState<Playlist[]>(loadPlaylists);
  const [addModal, setAddModal] = useState<{ open: boolean; prefill?: { artist?: string; title?: string; link?: string } }>({ open: false });
  const [chooserSong, setChooserSong] = useState<Song | null>(null);
  const [tick, setTick] = useState(() => Date.now());

  const linkRef = useRef<RoomLink | null>(null);
  const dispatchingRef = useRef<Set<string>>(new Set());
  const myName = settings.name.trim() || deviceLabel(settings.deviceId);

  // ---- Admin de la soirée (clé gardée sur ce téléphone, par soirée) --------
  const [adminKeys, setAdminKeys] = useState<Record<string, string>>(() => {
    const s = loadSettings();
    const r = moduleRoom(initialRoom) || s.room;
    return r && loadAdminKey(r) ? { [r]: loadAdminKey(r) } : {};
  });
  const adminKey = room ? adminKeys[room] || loadAdminKey(room) : '';
  const adminKeyRef = useRef(adminKey);
  adminKeyRef.current = adminKey;
  const remoteStateRef = useRef<KaraokeState | null>(null);
  // Alerte « C'est bientôt ton tour » : ne pas alerter au premier état reçu.
  const alertsReadyRef = useRef(false);
  const lastCurrentUidRef = useRef<string | null>(null);
  const lastNextUidRef = useRef<string | null>(null);

  // Si un code de soirée arrive par l'URL (QR code) et qu'un prénom est déjà connu, on rejoint directement
  useEffect(() => {
    const r = moduleRoom(initialRoom);
    if (!r) return;
    if (loadSettings().name.trim()) {
      updateSettings({ room: r });
      onRoomConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  // ---- Horloge locale (position fluide) -----------------------------------
  useEffect(() => {
    const id = window.setInterval(() => setTick(Date.now()), 400);
    return () => window.clearInterval(id);
  }, []);

  // ---- Liaison temps réel --------------------------------------------------
  useEffect(() => {
    if (!room) return;
    const brokers = settings.brokers.trim()
      ? settings.brokers.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
      : DEFAULT_BROKERS;
    setRemote(null);
    setTvOnline(false);
    setConnected(0);
    const link = new RoomLink({
      room,
      role: 'remote',
      deviceName: myName,
      brokers,
      handlers: {
        onState: (s) => setRemote({ state: s, at: Date.now() }),
        onPresence: (on) => setTvOnline(on),
        onStatus: (st) => setConnected(st.connected),
      },
    });
    linkRef.current = link;
    link.start();
    return () => {
      link.stop();
      linkRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, myName, settings.brokers]);

  // Chaque commande part avec la clé admin quand ce téléphone la possède ; la TV
  // ne l'accepte que si elle correspond à l'admin de la soirée (sinon elle ignore
  // les actions réservées : retirer/déplacer/vider, verrou, pause générale, message…).
  const send = useCallback((type: string, payload?: unknown) => {
    let p = payload;
    const key = adminKeyRef.current;
    if (key) {
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) p = { ...(payload as Record<string, unknown>), adminKey: key };
      else if (payload === undefined) p = { adminKey: key };
    }
    linkRef.current?.send(type, p);
  }, []);

  const claimAdmin = useCallback(
    async (name?: string, code?: string): Promise<boolean> => {
      if (!room) return false;
      const key = (code || '').trim().toUpperCase() || makeAdminKey();
      const id = hashAdminKey(key);
      linkRef.current?.send('adminClaim', { key, name: (name || myName).trim().slice(0, 24) || 'Admin' });
      const sleep = (ms: number) => new Promise<void>((res) => window.setTimeout(res, ms));
      for (let i = 0; i < 16; i++) {
        await sleep(200);
        const st = remoteStateRef.current;
        if (!st) continue;
        if (st.admin?.id === id) {
          saveAdminKey(room, key);
          setAdminKeys((prev) => ({ ...prev, [room]: key }));
          toast(st.admin.name === (name || myName).trim() ? 'Tu es admin de la soirée' : 'Mode admin récupéré', 'ok');
          return true;
        }
        if (st.admin && st.admin.id !== id) {
          toast('Un autre téléphone est déjà admin de cette soirée.', 'error', 4500);
          return false;
        }
      }
      toast('Impossible de devenir admin : vérifie que la TV est allumée et connectée.', 'error', 4500);
      return false;
    },
    [myName, room],
  );

  const releaseAdmin = useCallback(() => {
    if (!room || !adminKeyRef.current) return;
    linkRef.current?.send('adminRelease', { adminKey: adminKeyRef.current });
    clearAdminKey(room);
    setAdminKeys((prev) => {
      const next = { ...prev };
      delete next[room];
      return next;
    });
    toast('Mode admin quitté. La file est de nouveau ouverte à tous.', 'info', 4000);
  }, [room]);

  // ---- Bibliothèque --------------------------------------------------------
  const refreshLibrary = useCallback(async () => {
    try {
      const lib = await fetchLibrary();
      setLibrary(lib);
      setLibraryError(null);
      try {
        localStorage.setItem('km.library.v1', JSON.stringify(lib));
      } catch {
        /* ignore */
      }
    } catch (e) {
      setLibraryError((e as Error).message || 'Bibliothèque indisponible');
    } finally {
      setLibraryLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshLibrary();
    const id = window.setInterval(refreshLibrary, 45000);
    return () => window.clearInterval(id);
  }, [refreshLibrary]);

  // ---- File d'ajouts (liens collés dans Actions → Ajouter une chanson) ----
  const refreshAddQueue = useCallback(async () => {
    setAddQueue(await fetchAddQueue());
  }, []);

  useEffect(() => {
    refreshAddQueue();
    const id = window.setInterval(refreshAddQueue, 15000);
    return () => window.clearInterval(id);
  }, [refreshAddQueue]);

  // Dès qu'un ajout de la file est prêt, recharge la bibliothèque pour le voir tout de suite.
  useEffect(() => {
    const readyIds = addQueue.filter((e) => e.status === 'ready' && e.id).map((e) => e.id as string);
    if (!readyIds.length) return;
    const known = new Set(library.songs.map((s) => s.id));
    if (readyIds.some((id) => !known.has(id))) {
      const t = window.setTimeout(() => refreshLibrary(), 400);
      return () => window.clearTimeout(t);
    }
  }, [addQueue, library, refreshLibrary]);

  const state = remote?.state ?? null;
  remoteStateRef.current = state;
  const isRoomAdmin = !!adminKey && !!state?.admin && state.admin.id === hashAdminKey(adminKey);

  // « C'est bientôt ton tour » : vibration + alerte quand ma chanson passe en suivant puis en cours.
  useEffect(() => {
    if (!state) return;
    const me = myName.trim().toLowerCase();
    const mine = (q: { singer?: string; addedBy?: string } | null | undefined) =>
      !!q && !!me && ((q.singer || '').trim().toLowerCase() === me || (q.addedBy || '').trim().toLowerCase() === me);
    const cur = state.current;
    const next = state.queue[0] ?? null;
    const vibrate = (pattern: number[]) => {
      try {
        if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
      } catch {
        /* vibration non supportée */
      }
    };
    if (!alertsReadyRef.current) {
      alertsReadyRef.current = true;
      lastCurrentUidRef.current = cur?.uid ?? null;
      lastNextUidRef.current = next?.uid ?? null;
      return;
    }
    if (cur && cur.uid !== lastCurrentUidRef.current && mine(cur)) {
      toast(`C'est ton tour de chanter : « ${cur.title} » !`, 'ok', 6000);
      vibrate([300, 120, 300, 120, 500]);
    }
    if (next && next.uid !== lastNextUidRef.current && (!cur || cur.uid !== next.uid) && mine(next)) {
      toast(`C'est bientôt ton tour : « ${next.title} »`, 'info', 5000);
      vibrate([200, 100, 200]);
    }
    lastCurrentUidRef.current = cur?.uid ?? null;
    lastNextUidRef.current = next?.uid ?? null;
  }, [state, myName]);

  // Recharge la bibliothèque si une chanson de la file / des demandes manque
  useEffect(() => {
    if (!state) return;
    const ids = [
      ...(state.current ? [state.current.songId] : []),
      ...state.queue.map((q) => q.songId),
      ...state.pending.map((p) => p.songId),
    ];
    const known = new Set(library.songs.map((s) => s.id));
    if (ids.some((id) => !known.has(id))) {
      const t = window.setTimeout(() => refreshLibrary(), 350);
      return () => window.clearTimeout(t);
    }
  }, [state, library, refreshLibrary]);

  // ---- Préparation automatique des demandes (administrateur) --------------
  useEffect(() => {
    if (!settings.token || !settings.autoPrepare || !remote) return;
    const waiting = remote.state.pending.filter((p) => p.status === 'waiting' && !dispatchingRef.current.has(p.id));
    if (!waiting.length) return;
    const p = waiting[0];
    dispatchingRef.current.add(p.id);
    // On marque tout de suite « en préparation » pour éviter un double lancement
    send('pendingStatus', { id: p.id, status: 'building' });
    dispatchAddSong(settings.token, { id: p.songId, title: p.title, artist: p.artist, query: p.query })
      .catch((e: Error) => {
        send('pendingStatus', { id: p.id, status: 'error', error: e.message || 'GitHub a refusé la demande.' });
      })
      .finally(() => {
        window.setTimeout(() => dispatchingRef.current.delete(p.id), 600);
      });
  }, [remote, settings.token, settings.autoPrepare, send]);

  // ---- Actions -------------------------------------------------------------
  const toQueueItem = useCallback(
    (song: Song): import('../lib/types').QueueItem => ({
      uid: uid('q'),
      songId: song.id,
      title: song.title,
      artist: song.artist,
      duration: song.duration || 0,
      singer: myName,
      addedBy: myName,
      addedAt: Date.now(),
      hasLyrics: song.hasLyrics,
      hasWordSync: song.hasWordSync,
      hasVocals: song.hasVocals,
    }),
    [myName],
  );

  const addToQueue = useCallback(
    (song: Song, opts?: { playNow?: boolean }) => {
      if (state?.queueLocked && !isRoomAdmin) {
        toast('File verrouillée par l’admin : impossible d’ajouter pour le moment.', 'error', 4000);
        return;
      }
      const item = toQueueItem(song);
      if (!tvOnline) toast('TV hors ligne : allume l’écran TV pour que la chanson parte.', 'error');
      if (opts?.playNow) {
        send('playNow', { item });
        toast(`« ${song.title} » passe maintenant`, 'ok');
      } else {
        send('add', { items: [item] });
        toast(`« ${song.title} » ajouté à la file`, 'ok');
      }
    },
    [send, toQueueItem, tvOnline, state?.queueLocked, isRoomAdmin],
  );

  const playNow = useCallback(
    (song: Song) => {
      if (state?.queueLocked && !isRoomAdmin) {
        toast('File verrouillée par l’admin : impossible de lancer une chanson.', 'error', 4000);
        return;
      }
      if (!tvOnline) toast('TV hors ligne : allume l’écran TV pour lancer la chanson.', 'error');
      send('playNow', { item: toQueueItem(song) });
      toast(`« ${song.title} » arrive tout de suite`, 'ok');
    },
    [send, toQueueItem, tvOnline, state?.queueLocked, isRoomAdmin],
  );

  const isFavorite = useCallback((id: string) => favorites.includes(id), [favorites]);
  const toggleFavorite = useCallback((id: string) => {
    setFavorites((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev];
      saveFavorites(next);
      return next;
    });
  }, []);

  // Playlists
  const persistPlaylists = useCallback((updater: (prev: Playlist[]) => Playlist[]) => {
    setPlaylists((prev) => {
      const next = updater(prev);
      savePlaylists(next);
      return next;
    });
  }, []);

  const createPlaylist = useCallback(
    (name: string): Playlist => {
      const p: Playlist = { id: uid('pl'), name: name.trim(), songIds: [], createdAt: Date.now() };
      persistPlaylists((prev) => [...prev, p]);
      toast(`Playlist « ${p.name} » créée`, 'ok');
      return p;
    },
    [persistPlaylists],
  );

  const deletePlaylist = useCallback(
    (id: string) => {
      persistPlaylists((prev) => prev.filter((p) => p.id !== id));
      toast('Playlist supprimée');
    },
    [persistPlaylists],
  );

  const renamePlaylist = useCallback(
    (id: string, name: string) => {
      persistPlaylists((prev) => prev.map((p) => (p.id === id ? { ...p, name } : p)));
    },
    [persistPlaylists],
  );

  const togglePlaylistSong = useCallback(
    (playlistId: string, songId: string) => {
      let added = false;
      persistPlaylists((prev) =>
        prev.map((p) => {
          if (p.id !== playlistId) return p;
          if (p.songIds.includes(songId)) return { ...p, songIds: p.songIds.filter((x) => x !== songId) };
          added = true;
          return { ...p, songIds: [...p.songIds, songId] };
        }),
      );
      const song = library.songs.find((s) => s.id === songId);
      const pl = playlists.find((p) => p.id === playlistId);
      if (song && pl) toast(added ? `« ${song.title} » ajouté à « ${pl.name} »` : `« ${song.title} » retiré de « ${pl.name} »`, added ? 'ok' : 'info');
    },
    [library, persistPlaylists, playlists],
  );

  const queuePlaylist = useCallback(
    (playlist: Playlist) => {
      const songs = playlist.songIds.map((id) => library.songs.find((s) => s.id === id)).filter(Boolean) as Song[];
      if (!songs.length) {
        toast('Cette playlist est vide.', 'error');
        return;
      }
      if (state?.queueLocked && !isRoomAdmin) {
        toast('File verrouillée par l’admin : impossible d’ajouter pour le moment.', 'error', 4000);
        return;
      }
      if (!tvOnline) toast('TV hors ligne : allume l’écran TV pour que ça parte.', 'error');
      send('add', { items: songs.map((s) => toQueueItem(s)) });
      toast(`${songs.length} chanson${songs.length > 1 ? 's' : ''} ajoutée${songs.length > 1 ? 's' : ''} à la file`, 'ok');
      setTab('queue');
      setQueueView('queue');
    },
    [library, send, toQueueItem, tvOnline, state?.queueLocked, isRoomAdmin],
  );

  const retryPending = useCallback(
    (item: PendingItem) => {
      dispatchingRef.current.delete(item.id);
      send('retryPending', { id: item.id });
      toast('Nouvelle tentative de préparation');
    },
    [send],
  );

  const dismissPending = useCallback(
    (item: PendingItem) => {
      send('dismissPending', { id: item.id });
    },
    [send],
  );

  const requestNewSong = useCallback(
    async (req: NewSongRequest) => {
      if (state?.queueLocked && !isRoomAdmin) {
        toast('File verrouillée par l’admin : impossible d’ajouter une chanson.', 'error', 4000);
        return;
      }
      const link = req.query || req.title;
      const isLink = /^https?:\/\//i.test(link);
      const title = isLink ? '' : req.title.trim();
      const artist = req.artist.trim();
      const query = isLink ? link.trim() : [artist, title].filter(Boolean).join(' ');
      if (!query) return;

      // Déjà dans la bibliothèque ?
      const existing = library.songs.find(
        (s) => normalize(s.title) === normalize(title) && (!artist || normalize(s.artist) === normalize(artist)),
      );
      if (existing) {
        addToQueue(existing, { playNow: req.playNow });
        return;
      }
      // Déjà en préparation ?
      const dup = (state?.pending ?? []).find((p) => (isLink ? p.query === query : normalize(`${p.artist} ${p.title}`) === normalize(`${artist} ${title}`)));
      if (dup) {
        toast('Cette chanson est déjà en préparation.', 'info');
        return;
      }
      const base = `${slugify(artist)}-${slugify(title || 'chanson')}`.replace(/^-+|-+$/g, '') || 'chanson';
      const songId = `${base.slice(0, 42)}-${Math.random().toString(36).slice(2, 6)}`;
      const item: PendingItem = {
        id: uid('p'),
        songId,
        title: title || artist || 'Nouvelle chanson',
        artist: title ? artist : '',
        query,
        singer: req.singer || myName,
        requestedBy: myName,
        createdAt: Date.now(),
        status: 'waiting',
        playNow: req.playNow,
      };
      send('request', { item });
      if (settings.token && settings.autoPrepare && tvOnline) {
        toast('Demande envoyée — préparation en cours…', 'ok');
      } else if (!tvOnline) {
        toast('TV hors ligne : impossible d’envoyer la demande pour le moment.', 'error', 4500);
      } else if (settings.token && settings.autoPrepare) {
        toast('Demande envoyée — préparation en cours…', 'ok');
      } else {
        toast('Demande envoyée. Un appareil administrateur doit être ouvert pour lancer la préparation.', 'info', 4500);
      }
    },
    [addToQueue, library, myName, send, settings.token, settings.autoPrepare, state, tvOnline, isRoomAdmin],
  );

  const openAddSong = useCallback((prefill?: { artist?: string; title?: string; link?: string }) => {
    let p = prefill;
    if (p?.title && !p.artist && !/^https?:\/\//i.test(p.title)) {
      const m = p.title.match(/^(.+?)\s[-–—]\s(.+)$/);
      if (m) p = { artist: m[1].trim(), title: m[2].trim() };
    }
    if (p && /^https?:\/\//i.test(p.title || '')) p = { ...p, link: p.title, title: '' };
    setAddModal({ open: true, prefill: p });
  }, []);

  const leaveRoom = useCallback(() => {
    try {
      localStorage.removeItem('km.room.v1');
    } catch {
      /* ignore */
    }
    setRoom('');
    setRemote(null);
    setTvOnline(false);
    updateSettings({ room: '' });
    setTab('queue');
    navigate('#/');
  }, [updateSettings]);

  const handleJoin = useCallback(
    (r: string, name: string) => {
      updateSettings({ room: r, name: name || settings.name });
      setRoom(r);
      navigate('#/');
    },
    [settings.name, updateSettings],
  );

  const dash: Dash = useMemo(
    () => ({
      settings,
      myName,
      library,
      libraryLoading,
      libraryError,
      refreshLibrary,
      addQueue,
      refreshAddQueue,
      remote,
      tvOnline,
      connected,
      favorites,
      playlists,
      isAdmin: isRoomAdmin,
      adminKey,
      claimAdmin,
      releaseAdmin,
      send,
      isFavorite,
      toggleFavorite,
      addToQueue,
      playNow,
      requestNewSong,
      retryPending,
      dismissPending,
      createPlaylist,
      deletePlaylist,
      renamePlaylist,
      togglePlaylistSong,
      queuePlaylist,
      refreshPlaylists: () => setPlaylists(loadPlaylists()),
      openAddSong,
      openPlaylistChooser: (song) => setChooserSong(song),
      goTo: (t: TabId) => {
        setTab(t);
        if (t !== 'playlists') setOpenPlaylistId(null);
      },
      updateSettings,
      leaveRoom,
      openPlaylistId,
      setOpenPlaylistId,
    }),
    [
      settings, myName, library, libraryLoading, libraryError, refreshLibrary, addQueue, refreshAddQueue, remote, tvOnline, connected, favorites, playlists,
      isRoomAdmin, adminKey, claimAdmin, releaseAdmin, send,
      isFavorite, toggleFavorite, addToQueue, playNow, requestNewSong, retryPending, dismissPending, createPlaylist, deletePlaylist,
      renamePlaylist, togglePlaylistSong, queuePlaylist, openAddSong, updateSettings, leaveRoom, openPlaylistId,
    ],
  );

  if (!room) {
    return (
      <>
        <JoinScreen initialRoom={moduleRoom(initialRoom) || settings.room} initialName={settings.name} onJoin={handleJoin} />
        <Toaster />
      </>
    );
  }

  const isTokenAdmin = !!settings.token.trim();
  const current = state?.current ?? null;
  const queueLen = state?.queue.length ?? 0;
  const pendingLen = state?.pending.length ?? 0;
  const meta = TAB_META[tab];

  const navBtn = (id: TabId, mobile = false) => {
    const active = tab === id || (id === 'queue' && tab === 'history');
    return (
      <button key={(mobile ? 'm-' : 'd-') + id} className={`nav-item ${active ? 'on' : ''}`} onClick={() => dash.goTo(id)} aria-current={active ? 'page' : undefined}>
        <span className="nav-icon">
          <Icon name={TAB_META[id].icon} size={mobile ? 22 : 20} />
          {id === 'queue' && queueLen + pendingLen > 0 ? <span className="nav-badge">{queueLen + pendingLen}</span> : null}
        </span>
        <span className="nav-label">{mobile ? NAV_LABEL[id] : TAB_META[id].title}</span>
      </button>
    );
  };

  return (
    <div className="dash">
      <aside className="sidebar">
        <div className="brand-row">
          <div className="brand-mark">K</div>
          <div>
            <div className="brand-name">Karaoké Maison</div>
            <div className="brand-tag">Soirée {room}</div>
          </div>
        </div>
        <nav className="side-nav" aria-label="Navigation principale">
          {NAV_MAIN.map((id) => navBtn(id))}
          {navBtn('history')}
          <div className="side-divider" />
          {isRoomAdmin ? navBtn('admin') : null}
          {navBtn('party')}
          {navBtn('settings')}
        </nav>
        <div className="side-foot">
          <div className={`side-status ${tvOnline ? 'on' : 'off'}`}>
            <span className="status-dot" />
            <div>
              <strong>{tvOnline ? 'TV connectée' : 'TV hors ligne'}</strong>
              <small>{tvOnline ? 'Prête à jouer' : 'Ouvre l’écran TV'}</small>
            </div>
          </div>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <div className="topbar-brand">
            <div className="brand-mark brand-mark-sm">K</div>
            <span className="topbar-name">Karaoké Maison</span>
          </div>
          <div className="topbar-right">
            {isRoomAdmin ? (
              <button className="tv-chip admin-chip" onClick={() => dash.goTo('admin')} title="Panneau d'administration de la soirée">
                <Icon name="shield" size={16} />
                <span>Admin</span>
              </button>
            ) : null}
            <button className={`tv-chip ${tvOnline ? 'on' : 'off'}`} onClick={() => dash.goTo('party')} title="Voir l'état de la soirée">
              <Icon name="tv" size={16} />
              <span>{tvOnline ? 'TV connectée' : 'TV hors ligne'}</span>
            </button>
            <button className="room-chip" onClick={() => dash.goTo('party')} title="Code de la soirée">
              <Icon name="qr" size={14} /> {room}
            </button>
          </div>
        </header>

        {!tvOnline ? (
          <div className="offline-banner">
            <Icon name="tv" size={18} />
            <div>
              <strong>La TV n’est pas connectée.</strong> Ouvre l’écran TV (lien dans « Soirée ») et touche « Démarrer » pour lancer la musique.
            </div>
            <button className="btn btn-small btn-ghost" onClick={() => dash.goTo('party')}>
              Voir
            </button>
          </div>
        ) : null}

        {state?.queueLocked && !isRoomAdmin ? (
          <div className="offline-banner lock-banner">
            <Icon name="lock" size={18} />
            <div>
              <strong>File verrouillée par l’admin.</strong> Tu peux encore regarder la file et la soirée, mais pas ajouter, retirer ou déplacer une chanson.
            </div>
          </div>
        ) : null}
        {state?.pausedByAdmin && (
          <div className="offline-banner pause-banner">
            <Icon name="pause" size={18} />
            <div>
              <strong>Soirée en pause par l’admin.</strong> La musique reprendra dès qu’il l’aura décidé.
              {state.adminPauseMessage ? <> « {state.adminPauseMessage} »</> : null}
            </div>
          </div>
        )}

        <main className={`content content-${tab}`}>
          <div className="page-head">
            <h1>{tab === 'queue' ? (queueView === 'history' && window.innerWidth < 960 ? 'Historique' : meta.title) : meta.title}</h1>
            <p>{tab === 'queue' && queueView === 'history' ? 'Les chansons déjà chantées' : meta.sub}</p>
          </div>

          {tab === 'queue' || tab === 'history' ? (
            <>
              <div className="segmented queue-seg">
                <button
                  className={tab === 'queue' && queueView === 'queue' ? 'on' : ''}
                  onClick={() => {
                    setTab('queue');
                    setQueueView('queue');
                  }}
                >
                  <Icon name="queue" size={16} /> File d’attente
                  {queueLen + pendingLen > 0 ? <span className="seg-count">{queueLen + pendingLen}</span> : null}
                </button>
                <button
                  className={tab === 'history' || (tab === 'queue' && queueView === 'history') ? 'on' : ''}
                  onClick={() => {
                    setTab('queue');
                    setQueueView('history');
                  }}
                >
                  <Icon name="history" size={16} /> Historique
                </button>
                <button className="seg-add" onClick={() => dash.goTo('search')}>
                  <Icon name="plus" size={16} /> Ajouter
                </button>
              </div>
              {tab === 'queue' && queueView === 'queue' ? <QueueList dash={dash} admin={isTokenAdmin || isRoomAdmin} /> : null}
              {tab === 'history' || (tab === 'queue' && queueView === 'history') ? <HistoryList dash={dash} /> : null}
            </>
          ) : null}

          {tab === 'search' ? <SearchTab dash={dash} /> : null}
          {tab === 'favorites' ? <FavoritesTab dash={dash} /> : null}
          {tab === 'playlists' ? <PlaylistsTab dash={dash} /> : null}
          {tab === 'party' ? <PartyTab dash={dash} /> : null}
          {tab === 'settings' ? <SettingsTab dash={dash} /> : null}
          {tab === 'admin' ? <AdminTab dash={dash} /> : null}
        </main>
      </div>

      <PlayerBar remote={remote} tvOnline={tvOnline} tick={tick} send={send} />

      <nav className="bottom-nav" aria-label="Navigation">
        {NAV_MOBILE.map((id) => navBtn(id, true))}
      </nav>

      <AddSongModal
        open={addModal.open}
        prefill={addModal.prefill}
        myName={myName}
        isAdmin={isTokenAdmin}
        library={library.songs}
        onClose={() => setAddModal({ open: false })}
        onSubmit={requestNewSong}
      />
      <PlaylistChooser
        open={!!chooserSong}
        song={chooserSong}
        playlists={playlists}
        onClose={() => setChooserSong(null)}
        onToggle={(id) => {
          if (chooserSong) togglePlaylistSong(id, chooserSong.id);
        }}
        onCreate={(name) => {
          const p = createPlaylist(name);
          if (chooserSong) togglePlaylistSong(p.id, chooserSong.id);
        }}
      />
      <Toaster />
      {current && pendingLen === 0 && queueLen === 0 ? <div className="sr-only">Dernière chanson en cours</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Barre de lecture
// ---------------------------------------------------------------------------
function PlayerBar({
  remote,
  tvOnline,
  tick,
  send,
}: {
  remote: RemoteState | null;
  tvOnline: boolean;
  tick: number;
  send: (type: string, payload?: unknown) => void;
}) {
  const state: KaraokeState | null = remote?.state ?? null;
  const cur = state?.current ?? null;
  const [volOpen, setVolOpen] = useState(false);
  const [volDraft, setVolDraft] = useState<number | null>(null);
  const volTimer = useRef<number | null>(null);

  const livePos = useMemo(() => {
    if (!state) return 0;
    const p = state.position + (state.playing && tvOnline ? Math.max(0, tick - (remote?.at ?? tick)) / 1000 : 0);
    return clamp(p, 0, state.duration || cur?.duration || 1e9);
  }, [state, tick, tvOnline, remote?.at, cur?.duration]);

  const dur = state?.duration || cur?.duration || 0;
  const pct = dur > 0 ? clamp((livePos / dur) * 100, 0, 100) : 0;
  const volume = volDraft ?? state?.volume ?? 1;
  const playing = !!state?.playing;

  const onVolume = (v: number) => {
    setVolDraft(v);
    if (volTimer.current) window.clearTimeout(volTimer.current);
    volTimer.current = window.setTimeout(() => {
      send('volume', { value: v });
      volDraftFallback();
    }, 140);
  };
  const volDraftFallback = () => {
    window.setTimeout(() => setVolDraft(null), 600);
  };

  return (
    <div className={`playerbar ${cur ? 'has-song' : ''}`}>
      <div className="player-progress" aria-hidden="true">
        <div className="player-progress-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="player-body">
        <div className={`player-art ${playing ? 'spinning' : ''}`}>
          {cur ? <Icon name="disc" size={22} /> : <Icon name="music" size={20} />}
        </div>
        <div className="player-info">
          {cur ? (
            <>
              <div className="player-title">{cur.title}</div>
              <div className="player-sub">
                {cur.artist}
                {cur.singer ? (
                  <>
                    {' '}
                    · <span className="player-singer">{cur.singer}</span>
                  </>
                ) : null}
                <span className="player-time">
                  {' '}
                  · {Math.floor(livePos / 60)}:{String(Math.floor(livePos % 60)).padStart(2, '0')}
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="player-title player-title-empty">Aucune chanson en cours</div>
              <div className="player-sub">{tvOnline ? 'Ajoute une chanson pour lancer la TV' : 'TV hors ligne'}</div>
            </>
          )}
        </div>
        <div className="player-controls">
          <button
            className={`icon-btn ${volOpen ? 'on' : ''}`}
            onClick={() => setVolOpen((v) => !v)}
            aria-label="Volume"
            title="Volume"
          >
            <Icon name={volume <= 0.01 ? 'volumeOff' : 'volume'} size={20} />
          </button>
          <button
            className="play-btn"
            onClick={() => send('toggle')}
            disabled={!cur}
            aria-label={playing ? 'Pause' : 'Lecture'}
            title={playing ? 'Pause' : 'Lecture'}
          >
            <Icon name={playing ? 'pause' : 'play'} size={22} />
          </button>
          <button className="icon-btn" onClick={() => send('next')} disabled={!cur && !(state?.queue.length ?? 0)} aria-label="Chanson suivante" title="Passer au suivant">
            <Icon name="next" size={22} />
          </button>
        </div>
      </div>
      {volOpen ? (
        <div className="volume-row">
          <Icon name="volumeOff" size={16} />
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(volume * 100)}
            onChange={(e) => onVolume(Number(e.target.value) / 100)}
            aria-label="Volume de la TV"
          />
          <Icon name="volume" size={16} />
          <span className="volume-val">{Math.round(volume * 100)} %</span>
        </div>
      ) : null}
    </div>
  );
}

export { parseHash, WORKFLOWS };
