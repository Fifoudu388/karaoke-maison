export type Song = {
  id: string;
  title: string;
  artist: string;
  duration: number;
  audioFile?: string;
  lyricsFile?: string;
  hasLyrics?: boolean;
  hasWordSync?: boolean;
  hasVocals?: boolean;
  vocalsFile?: string;
  source?: string;
  sourceUrl?: string;
  addedAt?: string;
  sizeBytes?: number;
};

export type Library = {
  version: number;
  updatedAt?: string;
  songs: Song[];
};

export type QueueItem = {
  uid: string;
  songId: string;
  title: string;
  artist: string;
  duration: number;
  singer: string;
  addedBy: string;
  addedAt: number;
  hasLyrics?: boolean;
  hasWordSync?: boolean;
  hasVocals?: boolean;
};

export type HistoryItem = {
  uid: string;
  songId: string;
  title: string;
  artist: string;
  singer: string;
  playedAt: number;
  completed: boolean;
};

export type PendingStatus = 'waiting' | 'building' | 'error';

export type PendingItem = {
  id: string;
  songId: string;
  title: string;
  artist: string;
  query: string;
  singer: string;
  requestedBy: string;
  createdAt: number;
  status: PendingStatus;
  playNow?: boolean;
  error?: string;
};

export type KaraokeState = {
  v: 1;
  rev: number;
  updatedAt: number;
  tvName: string;
  queue: QueueItem[];
  current: QueueItem | null;
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  /** Niveau de la voix guide, de 0 (instrumental seul) à 1 (voix seule au volume de la TV). */
  guide: number;
  /** Décalage des paroles en secondes (-2 à +2) : positif = paroles affichées plus tard. */
  lyricsOffset: number;
  /** Compensation manuelle de la voix guide en millisecondes (-800 à +800) : positif = voix plus tard. */
  guideOffset?: number;
  /** Voix guide côté TV : false = cette TV n'a pas pu lire la deuxième piste (jauge désactivée). */
  guideAvailable?: boolean;
  /** Détail lisible de l'échec de la voix guide sur la TV (pour diagnostiquer). */
  guideError?: string | null;
  /** La TV attend un appui sur son écran pour autoriser la piste voix (politique d'autoplay). */
  guideNeedsGesture?: boolean;
  history: HistoryItem[];
  pending: PendingItem[];
  error?: string | null;
};

export type Command = {
  id: string;
  ts: number;
  from: string;
  type: string;
  payload?: any;
};

export type RawWord = { text: string; start: number; end?: number };
export type RawLine = { text: string; start: number; end: number; words?: RawWord[] | null };
export type RawLyrics = {
  source?: string | null;
  hasLyrics?: boolean;
  hasWordSync?: boolean;
  lines?: RawLine[];
  plain?: string;
};

export type TimedWord = { text: string; start: number; end: number };
export type TimedLine = { text: string; start: number; end: number; words: TimedWord[] };

export type PreparedLyrics = {
  mode: 'synced' | 'plain' | 'none';
  lines: TimedLine[];
  plainLines: string[];
  hasWordSync: boolean;
};

export type Settings = {
  name: string;
  room: string;
  token: string;
  autoPrepare: boolean;
  brokers: string;
  deviceId: string;
};

export type Playlist = {
  id: string;
  name: string;
  songIds: string[];
  createdAt: number;
};
