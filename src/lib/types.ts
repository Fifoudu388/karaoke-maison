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
  /** Fournisseur des paroles (lrclib, lrc.red, lyrics.ovh…). */
  lyricsSource?: string;
  /** Score de qualité des paroles (0 à 100). */
  lyricsQuality?: number;
  lyricsGrade?: string;
  /** Alignement mot-à-mot local (ex. faster-whisper). */
  lyricsAlignedBy?: string;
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

export type AddQueueStatus = 'waiting' | 'building' | 'ready' | 'error' | 'already' | 'duplicate';

export type AddQueueEntry = {
  key: string;
  batchId?: string;
  index?: number;
  link: string;
  status: AddQueueStatus;
  message?: string;
  title?: string;
  artist?: string;
  id?: string;
  duration?: number;
  hasVocals?: boolean;
  hasLyrics?: boolean;
  hasWordSync?: boolean;
  createdAt?: string;
  updatedAt?: string;
  runUrl?: string;
};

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

export type AdminInfo = {
  /** Empreinte de la clé admin (la clé elle-même reste sur le téléphone admin). */
  id: string;
  name: string;
  since: number;
};

export type TvMessage = {
  id: string;
  text: string;
  mode: 'banner' | 'fullscreen';
  at: number;
};

/** Instantané du diagnostic TV, publié dans l'état pour que le téléphone admin le voie en direct. */
export type TvDiag = {
  /** Date du dernier calcul (ms). */
  at?: number;
  ctx: string;
  engine: string;
  vocal: string;
  playback: string;
  gain: string;
  level: string;
  voicePos: string;
  latency: string;
  corrections: string;
  audio: string;
  perf: string;
  tracks: string;
  prep: string;
  status: string;
};

export type KaraokeState = {
  v: 1;
  rev: number;
  updatedAt: number;
  tvName: string;
  /** Administrateur de la soirée (clé gardée sur son téléphone, empreinte publiée). */
  admin?: AdminInfo | null;
  /** File verrouillée : seul l'admin peut ajouter ou retirer des chansons. */
  queueLocked?: boolean;
  /** Pause générale active : musique et paroles arrêtées jusqu'à ce que l'admin l'arrête. */
  pausedByAdmin?: boolean;
  /** Pause générale programmée à la fin de la chanson en cours. */
  pauseAtEnd?: boolean;
  /** Message affiché sur l'écran « Momentanément en pause ». */
  adminPauseMessage?: string;
  /** Message envoyé par l'admin sur la TV (bandeau ou plein écran). */
  tvMessage?: TvMessage | null;
  /** Diagnostic TV en direct (publié par la TV pour le téléphone admin). */
  tvDiag?: TvDiag | null;
  /** Bouton « Diagnostic » masqué sur l'écran TV (réglage administrateur, mémorisé). */
  tvDiagHidden?: boolean;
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
  /** Durée minimale d'un blanc (secondes) pour afficher l'interlude ♪ sur la TV (1 à 8, 2,5 par défaut). */
  interludeSec?: number;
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
