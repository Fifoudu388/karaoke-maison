import type { AddQueueEntry, KaraokeState, Library, PendingItem, Playlist, Settings, Song } from '../lib/types';

export type RemoteState = { state: KaraokeState; at: number };

export type TabId = 'queue' | 'search' | 'favorites' | 'playlists' | 'party' | 'history' | 'settings' | 'admin';

export type NewSongRequest = {
  artist: string;
  title: string;
  query: string;
  singer: string;
  playNow: boolean;
  link?: string;
};

export type Dash = {
  settings: Settings;
  myName: string;
  library: Library;
  libraryLoading: boolean;
  libraryError: string | null;
  refreshLibrary: () => Promise<void>;
  /** File d'ajouts Actions (liens en attente / en cours / prêts / échecs). */
  addQueue: AddQueueEntry[];
  refreshAddQueue: () => Promise<void>;
  remote: RemoteState | null;
  tvOnline: boolean;
  connected: number;
  favorites: string[];
  playlists: Playlist[];
  /** Admin de la soirée (clé gardée sur ce téléphone et reconnue par la TV). */
  isAdmin: boolean;
  adminKey: string;
  claimAdmin: (name?: string, code?: string) => Promise<boolean>;
  releaseAdmin: () => void;
  send: (type: string, payload?: unknown) => void;
  isFavorite: (songId: string) => boolean;
  toggleFavorite: (songId: string) => void;
  addToQueue: (song: Song, opts?: { playNow?: boolean }) => void;
  playNow: (song: Song) => void;
  requestNewSong: (req: NewSongRequest) => Promise<void>;
  retryPending: (item: PendingItem) => void;
  dismissPending: (item: PendingItem) => void;
  createPlaylist: (name: string) => Playlist;
  deletePlaylist: (id: string) => void;
  renamePlaylist: (id: string, name: string) => void;
  togglePlaylistSong: (playlistId: string, songId: string) => void;
  queuePlaylist: (playlist: Playlist) => void;
  refreshPlaylists: () => void;
  openAddSong: (prefill?: { artist?: string; title?: string; link?: string }) => void;
  openPlaylistChooser: (song: Song) => void;
  goTo: (tab: TabId) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  leaveRoom: () => void;
  openPlaylistId: string | null;
  setOpenPlaylistId: (id: string | null) => void;
};
