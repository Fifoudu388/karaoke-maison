import { useMemo, useState } from 'react';
import { Icon, QrCode, toast } from '../lib/ui';
import { joinUrl, tvUrl } from '../lib/config';
import type { HistoryItem, PendingItem, Playlist, Song } from '../lib/types';
import { formatTime, normalize, timeAgo } from '../lib/util';
import type { Dash } from './shared';
import { SongRow, useCopy } from './SongRow';

// ---------------------------------------------------------------------------
// File d'ajouts (liens collés dans Actions → Ajouter une chanson)
// ---------------------------------------------------------------------------
const ADDQ_LABEL: Record<string, string> = {
  waiting: 'En attente',
  building: 'En cours',
  ready: 'Prêt',
  error: 'Échec',
  already: 'Déjà présente',
  duplicate: 'Doublon',
};

export function AddQueueCard({ dash }: { dash: Dash }) {
  const entries = dash.addQueue ?? [];
  if (!entries.length) return null;
  const active = entries.filter((e) => e.status === 'waiting' || e.status === 'building');
  const finished = entries
    .filter((e) => e.status !== 'waiting' && e.status !== 'building')
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .slice(0, 6);
  const shown = [...active, ...finished];
  return (
    <div className="addq-card">
      <div className="addq-head">
        <div className="section-label">
          <Icon name="sparkles" size={15} /> File d'ajouts{' '}
          <span className="count">{active.length > 0 ? `${active.length} en cours` : shown.length}</span>
        </div>
        <button className="icon-btn" title="Actualiser la file d'ajouts" onClick={() => dash.refreshAddQueue()}>
          <Icon name="refresh" size={16} />
        </button>
      </div>
      <div className="addq-sub">Chaque lien est préparé l'un après l'autre (Actions → Ajouter une chanson).</div>
      {shown.map((e) => {
        const label = ADDQ_LABEL[e.status] || e.status;
        const name = e.title ? `${e.title}${e.artist ? ` — ${e.artist}` : ''}` : e.link;
        return (
          <div key={e.key} className={`addq-row addq-${e.status}`}>
            <span className={`addq-pill addq-pill-${e.status}`}>
              {e.status === 'building' ? <Icon name="sparkles" size={11} className="spin-slow" /> : null}
              {label}
            </span>
            <div className="addq-main">
              <div className="addq-title">{name}</div>
              {e.title ? <div className="addq-link">{e.link}</div> : null}
              {e.message ? <div className="addq-message">{e.message}</div> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// File d'attente + demandes en préparation
// ---------------------------------------------------------------------------
export function PendingCard({ item, dash, admin }: { item: PendingItem; dash: Dash; admin: boolean }) {
  const statusLabel =
    item.status === 'waiting'
      ? 'En attente de préparation'
      : item.status === 'building'
        ? 'Préparation en cours…'
        : 'Échec de la préparation';
  return (
    <div className={`pending-card pending-${item.status}`}>
      <div className="pending-icon">
        {item.status === 'error' ? <Icon name="alert" size={20} /> : <Icon name="sparkles" size={20} className="spin-slow" />}
      </div>
      <div className="pending-main">
        <div className="pending-title">{item.title || item.query}</div>
        <div className="pending-meta">
          {item.artist ? <span>{item.artist}</span> : null}
          {item.singer ? <span> · {item.singer}</span> : null}
          <span> · {statusLabel}</span>
        </div>
        {item.status === 'error' && item.error ? <div className="pending-error">{item.error}</div> : null}
        {item.status === 'waiting' && !admin ? (
          <div className="pending-hint">Un appareil administrateur doit lancer la préparation.</div>
        ) : null}
      </div>
      <div className="pending-actions">
        {admin && item.status === 'error' ? (
          <button className="icon-btn" title="Réessayer" onClick={() => dash.retryPending(item)}>
            <Icon name="refresh" size={18} />
          </button>
        ) : null}
        {admin ? (
          <button className="icon-btn danger" title="Retirer la demande" onClick={() => dash.dismissPending(item)}>
            <Icon name="x" size={18} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function QueueList({ dash, admin }: { dash: Dash; admin: boolean }) {
  const state = dash.remote?.state;
  const queue = state?.queue ?? [];
  const pending = state?.pending ?? [];
  const current = state?.current ?? null;
  const roomAdmin = !!dash.isAdmin;
  const locked = !!state?.queueLocked;
  const myName = dash.myName.trim();
  const queueSec = queue.reduce((n, q) => n + (q.duration || 0), 0);
  const currentRemaining = current ? Math.max(0, (state?.duration || current.duration || 0) - (state?.position || 0)) : 0;
  const mine = (q: { singer?: string; addedBy?: string } | null | undefined) =>
    !!q && !!myName && ((q.singer || '').trim() === myName || (q.addedBy || '').trim() === myName);
  const myIdx = queue.findIndex((q) => mine(q));
  const myWaitSec = myIdx >= 0 ? currentRemaining + queue.slice(0, myIdx).reduce((n, q) => n + (q.duration || 0), 0) : -1;
  const owns = (q: { singer?: string; addedBy?: string }) => !locked && mine(q);
  const canManage = (q: { singer?: string; addedBy?: string }) => roomAdmin || owns(q);
  const mins = (sec: number) => Math.max(1, Math.ceil(sec / 60));
  const iSingNow = mine(current);

  return (
    <div className="queue-list">
      {queue.length > 0 || current ? (
        <div className="queue-summary">
          <div className="queue-summary-main">
            <Icon name="queue" size={16} />
            <span>
              File : {queue.length} chanson{queue.length > 1 ? 's' : ''} · ~{mins(queueSec)} min
            </span>
            {locked ? (
              <span className="queue-lock-chip">
                <Icon name="lock" size={12} /> verrouillée
              </span>
            ) : null}
          </div>
          {iSingNow ? (
            <div className="queue-my-turn now">
              <Icon name="mic" size={15} /> C'est à toi de chanter !
            </div>
          ) : myWaitSec >= 0 ? (
            <div className="queue-my-turn">
              <Icon name="clock" size={15} /> Ton tour dans ~{mins(myWaitSec)} min
            </div>
          ) : null}
        </div>
      ) : null}
      <AddQueueCard dash={dash} />

      {pending.length > 0 ? (
        <div className="pending-section">
          <div className="section-label">
            <Icon name="sparkles" size={15} /> Demandes en préparation <span className="count">{pending.length}</span>
          </div>
          {pending.map((p) => (
            <PendingCard key={p.id} item={p} dash={dash} admin={admin} />
          ))}
        </div>
      ) : null}

      {queue.length === 0 ? (
        <div className="empty-card">
          <div className="empty-art">
            <Icon name="queue" size={30} />
          </div>
          <div className="empty-title">La file est vide</div>
          <div className="empty-text">Ajoute une chanson pour lancer la soirée. Elle apparaîtra sur la TV en quelques secondes.</div>
          <button className="btn btn-primary" onClick={() => dash.goTo('search')}>
            <Icon name="search" size={18} /> Chercher une chanson
          </button>
        </div>
      ) : (
        <>
          <div className="queue-head">
            <div className="section-label">
              À suivre <span className="count">{queue.length}</span>
            </div>
            {roomAdmin ? (
              <button
                className="btn-text danger"
                onClick={() => {
                  if (window.confirm('Vider toute la file d\'attente ?')) dash.send('clear');
                }}
              >
                Vider
              </button>
            ) : null}
          </div>
          <div className="queue-items">
            {queue.map((q, i) => {
              const manageable = canManage(q);
              return (
                <div className={`queue-item ${mine(q) ? 'mine' : ''}`} key={q.uid}>
                  <div className="queue-pos">{i + 1}</div>
                  <div className="queue-main">
                    <div className="queue-title">{q.title}</div>
                    <div className="queue-meta">
                      <span>{q.artist}</span>
                      {q.singer ? (
                        <>
                          <span className="dot">·</span>
                          <span className="singer-chip">
                            <Icon name="mic" size={12} /> {q.singer}
                          </span>
                        </>
                      ) : null}
                      <span className="dot q-dur">·</span>
                      <span className="q-dur">{formatTime(q.duration || 0)}</span>
                    </div>
                  </div>
                  {manageable ? (
                    <div className="queue-actions">
                      <button className="icon-btn" title="Monter" disabled={i === 0} onClick={() => dash.send('move', { uid: q.uid, dir: 'up' })} aria-label="Monter">
                        <Icon name="up" size={18} />
                      </button>
                      <button
                        className="icon-btn"
                        title="Descendre"
                        disabled={i === queue.length - 1}
                        onClick={() => dash.send('move', { uid: q.uid, dir: 'down' })}
                        aria-label="Descendre"
                      >
                        <Icon name="down" size={18} />
                      </button>
                      <button
                        className="icon-btn accent"
                        title="Chanter maintenant (passe en tête de file)"
                        aria-label="Chanter maintenant"
                        onClick={() => {
                          dash.send('remove', { uid: q.uid });
                          dash.send('playNow', { item: q });
                          toast(`« ${q.title} » passe maintenant`);
                        }}
                      >
                        <Icon name="zap" size={18} />
                      </button>
                      <button className="icon-btn danger" title="Retirer de la file" aria-label="Retirer" onClick={() => dash.send('remove', { uid: q.uid })}>
                        <Icon name="x" size={18} />
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </>
      )}
      {current && queue.length === 0 ? (
        <div className="queue-hint">
          <Icon name="info" size={16} /> Dernière chanson en cours. Ajoute la suivante depuis « Chercher ».
        </div>
      ) : null}
    </div>
  );
}

export function HistoryList({ dash }: { dash: Dash }) {
  const history: HistoryItem[] = dash.remote?.state.history ?? [];
  if (!history.length) {
    return (
      <div className="empty-card">
        <div className="empty-art">
          <Icon name="history" size={30} />
        </div>
        <div className="empty-title">Aucun historique</div>
        <div className="empty-text">Les chansons chantées pendant la soirée apparaîtront ici.</div>
      </div>
    );
  }
  return (
    <div className="history-list">
      {history.map((h) => {
        const song = dash.library.songs.find((s) => s.id === h.songId);
        return (
          <div className="history-item" key={`${h.uid}-${h.playedAt}`}>
            <div className="song-art">
              <Icon name={h.completed ? 'check' : 'next'} size={18} />
            </div>
            <div className="queue-main">
              <div className="queue-title">{h.title}</div>
              <div className="queue-meta">
                <span>{h.artist}</span>
                {h.singer ? (
                  <>
                    <span className="dot">·</span>
                    <span className="singer-chip">
                      <Icon name="mic" size={12} /> {h.singer}
                    </span>
                  </>
                ) : null}
                <span className="dot">·</span>
                <span>{timeAgo(h.playedAt)}</span>
                {!h.completed ? <span className="badge badge-muted">passée</span> : null}
              </div>
            </div>
            {song ? (
              <div className="queue-actions">
                <button className="icon-btn accent" title="Remettre dans la file" onClick={() => dash.addToQueue(song)} aria-label="Remettre dans la file">
                  <Icon name="plus" size={19} />
                </button>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Recherche
// ---------------------------------------------------------------------------
export function SearchTab({ dash }: { dash: Dash }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'title' | 'artist' | 'recent'>('title');
  const songs = dash.library.songs;

  const results = useMemo(() => {
    const words = normalize(q).split(' ').filter(Boolean);
    let list = songs.filter((s) => {
      if (!words.length) return true;
      const hay = normalize(`${s.title} ${s.artist}`);
      return words.every((w) => hay.includes(w));
    });
    list = [...list].sort((a, b) => {
      if (sort === 'artist') return a.artist.localeCompare(b.artist, 'fr') || a.title.localeCompare(b.title, 'fr');
      if (sort === 'recent') return (b.addedAt || '').localeCompare(a.addedAt || '');
      return a.title.localeCompare(b.title, 'fr');
    });
    return list;
  }, [songs, q, sort]);

  return (
    <div className="tab-search">
      <div className="search-bar">
        <Icon name="search" size={20} />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Rechercher un titre, un artiste…"
          aria-label="Rechercher dans la bibliothèque"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
        />
        {q ? (
          <button className="icon-btn" onClick={() => setQ('')} aria-label="Effacer">
            <Icon name="x" size={18} />
          </button>
        ) : null}
      </div>

      <button className="add-banner" onClick={() => dash.openAddSong(q.trim() ? { title: q.trim() } : undefined)}>
        <span className="add-banner-icon">
          <Icon name="sparkles" size={22} />
        </span>
        <span className="add-banner-text">
          <strong>{q.trim() ? `Ajouter « ${q.trim() } »` : 'Ajouter une chanson'}</strong>
          <small>Depuis YouTube Music (versions officielles) · voix retirée automatiquement</small>
        </span>
        <Icon name="chevronRight" size={20} />
      </button>

      <AddQueueCard dash={dash} />

      <div className="list-toolbar">
        <div className="list-count">
          {dash.libraryLoading && !songs.length ? 'Chargement…' : `${results.length} chanson${results.length > 1 ? 's' : ''}`}
          {songs.length > 0 ? <span className="list-total"> sur {songs.length}</span> : null}
        </div>
        <div className="sort-chips">
          {(
            [
              ['title', 'Titre'],
              ['artist', 'Artiste'],
              ['recent', 'Récent'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} className={`chip ${sort === id ? 'on' : ''}`} onClick={() => setSort(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {dash.libraryError ? (
        <div className="notice notice-warn">
          <Icon name="alert" size={18} />
          <div>
            {dash.libraryError}
            <button className="btn-text" onClick={() => dash.refreshLibrary()}>
              Réessayer
            </button>
          </div>
        </div>
      ) : null}

      {!dash.libraryLoading && songs.length === 0 ? (
        <div className="empty-card">
          <div className="empty-art">
            <Icon name="disc" size={30} />
          </div>
          <div className="empty-title">La bibliothèque est encore vide</div>
          <div className="empty-text">
            Ajoute ta première chanson : elle sera préparée automatiquement (voix retirée + paroles synchronisées) puis restera disponible pour
            toutes les soirées.
          </div>
          <button className="btn btn-primary" onClick={() => dash.openAddSong()}>
            <Icon name="sparkles" size={18} /> Ajouter une chanson
          </button>
        </div>
      ) : results.length === 0 && songs.length > 0 ? (
        <div className="empty-card empty-soft">
          <div className="empty-title">Aucun résultat pour « {q} »</div>
          <div className="empty-text">Essaie un autre mot, ou ajoute cette chanson à la bibliothèque.</div>
          <button className="btn btn-primary" onClick={() => dash.openAddSong({ title: q.trim() })}>
            <Icon name="plus" size={18} /> Ajouter « {q.trim()} »
          </button>
        </div>
      ) : (
        <div className="song-list">
          {results.map((s) => (
            <SongRow
              key={s.id}
              song={s}
              favorite={dash.isFavorite(s.id)}
              onAdd={() => dash.addToQueue(s)}
              onPlayNow={() => dash.playNow(s)}
              onToggleFavorite={() => dash.toggleFavorite(s.id)}
              onPickPlaylist={() => dash.openPlaylistChooser(s)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Favoris
// ---------------------------------------------------------------------------
export function FavoritesTab({ dash }: { dash: Dash }) {
  const songs = dash.library.songs;
  const favs = dash.favorites.map((id) => songs.find((s) => s.id === id)).filter(Boolean) as Song[];
  if (!favs.length) {
    return (
      <div className="empty-card">
        <div className="empty-art">
          <Icon name="heart" size={30} />
        </div>
        <div className="empty-title">Aucun favori</div>
        <div className="empty-text">Touche le cœur d'une chanson pour la retrouver ici en un geste.</div>
        <button className="btn btn-primary" onClick={() => dash.goTo('search')}>
          <Icon name="search" size={18} /> Parcourir la bibliothèque
        </button>
      </div>
    );
  }
  return (
    <div className="song-list">
      {favs.map((s) => (
        <SongRow
          key={s.id}
          song={s}
          favorite
          onAdd={() => dash.addToQueue(s)}
          onPlayNow={() => dash.playNow(s)}
          onToggleFavorite={() => dash.toggleFavorite(s.id)}
          onPickPlaylist={() => dash.openPlaylistChooser(s)}
        />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Playlists
// ---------------------------------------------------------------------------
export function PlaylistsTab({ dash }: { dash: Dash }) {
  const [name, setName] = useState('');
  const open = dash.openPlaylistId ? dash.playlists.find((p) => p.id === dash.openPlaylistId) ?? null : null;

  if (open) {
    const songs = open.songIds.map((id) => dash.library.songs.find((s) => s.id === id)).filter(Boolean) as Song[];
    return (
      <div className="playlists-detail">
        <button className="btn-text" onClick={() => dash.setOpenPlaylistId(null)}>
          <Icon name="chevronLeft" size={18} /> Toutes les playlists
        </button>
        <div className="playlist-head">
          <div>
            <h2 className="playlist-title">{open.name}</h2>
            <div className="playlist-sub">
              {songs.length} titre{songs.length > 1 ? 's' : ''}
            </div>
          </div>
          <div className="playlist-head-actions">
            <button
              className="btn btn-primary btn-small"
              disabled={songs.length === 0}
              onClick={() => dash.queuePlaylist(open)}
            >
              <Icon name="queue" size={16} /> Tout ajouter
            </button>
            <button
              className="icon-btn"
              title="Renommer"
              onClick={() => {
                const n = window.prompt('Nouveau nom de la playlist', open.name);
                if (n && n.trim()) dash.renamePlaylist(open.id, n.trim());
              }}
            >
              <Icon name="edit" size={18} />
            </button>
            <button
              className="icon-btn danger"
              title="Supprimer la playlist"
              onClick={() => {
                if (window.confirm(`Supprimer la playlist « ${open.name} » ?`)) {
                  dash.deletePlaylist(open.id);
                  dash.setOpenPlaylistId(null);
                }
              }}
            >
              <Icon name="trash" size={18} />
            </button>
          </div>
        </div>
        {songs.length === 0 ? (
          <div className="empty-card empty-soft">
            <div className="empty-title">Playlist vide</div>
            <div className="empty-text">Dans « Chercher », touche l'icône playlist d'une chanson pour l'ajouter ici.</div>
            <button className="btn btn-primary" onClick={() => dash.goTo('search')}>
              <Icon name="search" size={18} /> Chercher des chansons
            </button>
          </div>
        ) : (
          <div className="song-list">
            {songs.map((s) => (
              <SongRow
                key={s.id}
                song={s}
                favorite={dash.isFavorite(s.id)}
                onAdd={() => dash.addToQueue(s)}
                onPlayNow={() => dash.playNow(s)}
                onToggleFavorite={() => dash.toggleFavorite(s.id)}
                onRemove={() => dash.togglePlaylistSong(open.id, s.id)}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="playlists-tab">
      <form
        className="playlist-create"
        onSubmit={(e) => {
          e.preventDefault();
          const n = name.trim();
          if (!n) return;
          const p = dash.createPlaylist(n);
          setName('');
          dash.setOpenPlaylistId(p.id);
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nom de la nouvelle playlist…" maxLength={40} />
        <button className="btn btn-primary btn-small" type="submit" disabled={!name.trim()}>
          <Icon name="plus" size={16} /> Créer
        </button>
      </form>

      {dash.playlists.length === 0 ? (
        <div className="empty-card">
          <div className="empty-art">
            <Icon name="playlist" size={30} />
          </div>
          <div className="empty-title">Aucune playlist</div>
          <div className="empty-text">Crée des listes pour les soirées : « Années 80 », « Duos », « Les classiques de Mamie »…</div>
        </div>
      ) : (
        <div className="playlist-grid">
          {dash.playlists.map((p: Playlist, i) => {
            const first = p.songIds.map((id) => dash.library.songs.find((s) => s.id === id)).find(Boolean);
            return (
              <button key={p.id} className="playlist-card" onClick={() => dash.setOpenPlaylistId(p.id)} style={{ ['--i' as string]: i }}>
                <div className="playlist-cover">
                  <Icon name="playlist" size={26} />
                </div>
                <div className="playlist-name">{p.name}</div>
                <div className="playlist-sub">
                  {p.songIds.length} titre{p.songIds.length > 1 ? 's' : ''}
                  {first ? ` · ${first.artist}` : ''}
                </div>
                <Icon name="chevronRight" size={18} className="playlist-arrow" />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Soirée (QR code + code + lien)
// ---------------------------------------------------------------------------
export function PartyTab({ dash }: { dash: Dash }) {
  const { copy } = useCopy();
  const url = joinUrl(dash.settings.room);
  const tv = tvUrl(dash.settings.room);
  const pending = dash.remote?.state.pending ?? [];
  const stateAdmin = dash.remote?.state.admin ?? null;
  const [adminCode, setAdminCode] = useState('');
  const [adminBusy, setAdminBusy] = useState(false);

  return (
    <div className="party-tab">
      <div className="party-card">
        <div className="party-card-left">
          <div className="eyebrow">Mode soirée</div>
          <h2 className="party-title">
            Fais rejoindre <span>tout le monde</span>.
          </h2>
          <p className="party-text">Chaque personne scanne ce QR code (ou tape le code) sur son téléphone pour ajouter ses chansons dans la même file.</p>
          <div className="party-code-row">
            <div className="party-code-box">
              <span className="field-label">Code de la soirée</span>
              <span className="party-code">{dash.settings.room}</span>
            </div>
            <button className="btn btn-ghost" onClick={() => copy(dash.settings.room, 'Code copié')}>
              <Icon name="copy" size={18} /> Copier
            </button>
          </div>
          <div className="party-link-row">
            <code>{url}</code>
            <button className="btn btn-primary btn-small" onClick={() => copy(url, 'Lien copié')}>
              <Icon name="link" size={16} /> Copier le lien
            </button>
          </div>
        </div>
        <div className="party-qr">
          <QrCode text={url} size={210} />
          <span className="party-qr-caption">Scanner pour rejoindre</span>
        </div>
      </div>

      <div className="party-grid">
        <div className={`info-card admin-party-card ${dash.isAdmin ? 'is-admin' : ''}`}>
          <div className="info-card-icon">
            <Icon name="shield" size={22} />
          </div>
          <div className="info-card-title">Administration de la soirée</div>
          {dash.isAdmin ? (
            <>
              <div className="info-card-text">
                Ce téléphone est l'admin de la soirée. Tu peux gérer la file, la musique, les messages TV et la pause générale.
              </div>
              <button className="btn btn-primary btn-small" onClick={() => dash.goTo('admin')}>
                <Icon name="shield" size={16} /> Ouvrir le panneau admin
              </button>
            </>
          ) : stateAdmin ? (
            <>
              <div className="info-card-text">
                <strong>{stateAdmin.name}</strong> gère déjà cette soirée. Pour reprendre la main sur un autre téléphone, entre le code admin (visible dans le panneau admin de cet appareil).
              </div>
              <div className="admin-claim-row">
                <input
                  value={adminCode}
                  onChange={(e) => setAdminCode(e.target.value.toUpperCase())}
                  placeholder="Code admin"
                  maxLength={16}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <button
                  className="btn btn-ghost btn-small"
                  disabled={adminBusy || adminCode.trim().length < 4}
                  onClick={async () => {
                    setAdminBusy(true);
                    await dash.claimAdmin(undefined, adminCode);
                    setAdminBusy(false);
                    setAdminCode('');
                  }}
                >
                  Reprendre
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="info-card-text">
                Personne n'est encore admin. Le premier téléphone qui active ce mode devient l'admin de la soirée : c'est lui qui pourra verrouiller la file, mettre la soirée en pause et afficher des messages sur la TV.
              </div>
              <button
                className="btn btn-primary btn-small"
                disabled={adminBusy || !dash.tvOnline}
                onClick={async () => {
                  setAdminBusy(true);
                  await dash.claimAdmin();
                  setAdminBusy(false);
                }}
              >
                <Icon name="shield" size={16} /> {adminBusy ? 'Connexion…' : 'Devenir admin de la soirée'}
              </button>
              {!dash.tvOnline ? <div className="info-card-note">Allume et connecte d'abord l'écran TV pour activer le mode admin.</div> : null}
            </>
          )}
        </div>

        <div className="info-card">
          <div className="info-card-icon">
            <Icon name="tv" size={22} />
          </div>
          <div className="info-card-title">Écran TV</div>
          <div className="info-card-text">
            Sur la TV Samsung, ou sur la Fire TV avec le navigateur <strong>Silk</strong>, ouvre cette adresse et mets-la en plein écran :
          </div>
          <div className="party-link-row">
            <code>{tv}</code>
            <button className="btn btn-ghost btn-small" onClick={() => copy(tv, 'Lien TV copié')}>
              <Icon name="copy" size={16} />
            </button>
          </div>
          <a className="btn-text" href={tv} target="_blank" rel="noreferrer">
            Ouvrir l'écran TV <Icon name="chevronRight" size={16} />
          </a>
          <div className="info-card-note">
            <strong>Fire TV (Silk)</strong> : ouvre Silk, tape l'adresse ci-dessus, appuie sur <strong>OK</strong> pour « Démarrer », puis choisis
            « Plein écran » dans le menu de Silk (ou touche <strong>F</strong> si ta télécommande a un clavier). Le code de la soirée et le QR code
            s'affichent sur la TV : les téléphones restent la télécommande principale.
          </div>
          <div className="info-card-note">
            <strong>Télécommande Fire TV / Samsung</strong> : OK = lecture/pause (ou Démarrer) · ◀ = recommencer la chanson · ▶ = chanson
            suivante · ▲▼ = volume +/− · Retour = ferme le diagnostic · touches média (lecture/pause, suivant, précédent) acceptées · 0 ou d =
            diagnostic.
          </div>
        </div>

        <div className="info-card">
          <div className="info-card-icon">
            <Icon name="wifi" size={22} />
          </div>
          <div className="info-card-title">État de la connexion</div>
          <div className="status-rows">
            <div className="status-row">
              <span className={`status-dot ${dash.tvOnline ? 'ok' : 'ko'}`} />
              <span>{dash.tvOnline ? 'TV connectée' : 'TV hors ligne'}</span>
            </div>
            <div className="status-row">
              <span className={`status-dot ${dash.connected > 0 ? 'ok' : 'ko'}`} />
              <span>{dash.connected > 0 ? `Synchronisation active (${dash.connected} serveur${dash.connected > 1 ? 's' : ''})` : 'Connexion à la synchronisation…'}</span>
            </div>
            <div className="status-row">
              <span className={`status-dot ${dash.library.songs.length ? 'ok' : 'warn'}`} />
              <span>{dash.library.songs.length} chanson{dash.library.songs.length > 1 ? 's' : ''} dans la bibliothèque</span>
            </div>
            {pending.length > 0 ? (
              <div className="status-row">
                <span className="status-dot warn" />
                <span>{pending.length} demande{pending.length > 1 ? 's' : ''} en préparation</span>
              </div>
            ) : null}
          </div>
          <div className="info-card-note">Si la TV est hors ligne : vérifie qu'elle est allumée sur la page Karaoké Maison, puis touche « Démarrer ».</div>
        </div>
      </div>
    </div>
  );
}

export type { Dash };
