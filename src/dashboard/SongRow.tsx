import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, toast } from '../lib/ui';
import { formatTime, anyUrl } from '../lib/util';
import type { Song } from '../lib/types';
import type { NewSongRequest } from './shared';

export function SongRow({
  song,
  favorite,
  onAdd,
  onPlayNow,
  onToggleFavorite,
  onPickPlaylist,
  onRemove,
  index,
}: {
  song: Song;
  favorite: boolean;
  onAdd: () => void;
  onPlayNow: () => void;
  onToggleFavorite: () => void;
  onPickPlaylist?: () => void;
  onRemove?: () => void;
  index?: number;
}) {
  return (
    <div className="song-row">
      {typeof index === 'number' ? <div className="song-index">{index}</div> : null}
      <div className="song-art" aria-hidden="true">
        <Icon name="music" size={20} />
      </div>
      <div className="song-main">
        <div className="song-title">{song.title}</div>
        <div className="song-meta">
          <span className="song-artist">{song.artist}</span>
          <span className="dot">·</span>
          <span>{formatTime(song.duration || 0)}</span>
          {song.hasWordSync ? (
            <span className="badge badge-word" title="Paroles synchronisées mot à mot">
              <Icon name="sparkles" size={11} /> mot à mot
            </span>
          ) : song.hasLyrics ? (
            <span className="badge badge-lyrics">paroles synchro</span>
          ) : (
            <span className="badge badge-muted">instrumental</span>
          )}
        </div>
      </div>
      <div className="song-actions">
        <button className="icon-btn" onClick={onPlayNow} title="Chanter maintenant" aria-label={`Chanter ${song.title} maintenant`}>
          <Icon name="zap" size={19} />
        </button>
        <button className="icon-btn" onClick={onAdd} title="Ajouter à la file" aria-label={`Ajouter ${song.title} à la file`}>
          <Icon name="plus" size={21} />
        </button>
        <button
          className={`icon-btn ${favorite ? 'is-fav' : ''}`}
          onClick={onToggleFavorite}
          title={favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
          aria-label={favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
        >
          <Icon name={favorite ? 'heartFill' : 'heart'} size={19} />
        </button>
        {onPickPlaylist ? (
          <button className="icon-btn" onClick={onPickPlaylist} title="Ajouter à une playlist" aria-label="Ajouter à une playlist">
            <Icon name="listPlus" size={19} />
          </button>
        ) : null}
        {onRemove ? (
          <button className="icon-btn danger" onClick={onRemove} title="Retirer" aria-label="Retirer">
            <Icon name="x" size={18} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function AddSongModal({
  open,
  prefill,
  myName,
  isAdmin,
  library,
  onClose,
  onSubmit,
}: {
  open: boolean;
  prefill?: { artist?: string; title?: string; link?: string };
  myName: string;
  isAdmin: boolean;
  library: Song[];
  onClose: () => void;
  onSubmit: (req: NewSongRequest) => Promise<void>;
}) {
  const [artist, setArtist] = useState('');
  const [title, setTitle] = useState('');
  const [link, setLink] = useState('');
  const [singer, setSinger] = useState(myName);
  const [playNow, setPlayNow] = useState(false);
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setArtist(prefill?.artist ?? '');
    setTitle(prefill?.title ?? '');
    setLink(prefill?.link ?? '');
    setSinger(myName);
    setPlayNow(false);
    setBusy(false);
    window.setTimeout(() => firstRef.current?.focus(), 80);
  }, [open, prefill, myName]);

  const linkIsUrl = anyUrl(link.trim() || title.trim());
  const existing = useMemo(() => {
    const a = artist.trim().toLowerCase();
    const t = title.trim().toLowerCase();
    if (!a && !t) return null;
    return (
      library.find((s) => {
        const sa = s.artist.toLowerCase();
        const st = s.title.toLowerCase();
        return (t && st === t && (!a || sa === a || sa.includes(a) || a.includes(sa))) || (a && t && sa === a && st === t);
      }) || null
    );
  }, [artist, title, library]);

  const canSubmit = (title.trim().length > 0 || linkIsUrl) && !existing && !busy;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    let a = artist.trim();
    let t = title.trim();
    let q = '';
    if (linkIsUrl) {
      q = link.trim() || t; // le champ Titre (ou le lien prérempli) contient l'URL
      if (anyUrl(q)) t = ''; // le titre et l'artiste réels seront lus dans la vidéo
    } else {
      q = [a, t].filter(Boolean).join(' ');
    }
    setBusy(true);
    try {
      await onSubmit({ artist: a, title: t, query: q || t, singer: singer.trim() || myName, playNow });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="modal modal-sheet" onSubmit={submit} role="dialog" aria-modal="true" aria-label="Ajouter une chanson">
        <div className="modal-head">
          <div>
            <h3>Ajouter une chanson</h3>
            <p className="modal-sub">La voix est retirée automatiquement, puis la chanson rejoint la bibliothèque.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fermer">
            <Icon name="x" size={20} />
          </button>
        </div>

        <div className="modal-body">
          <p className="modal-note">
            Plusieurs liens d'un coup ? Dans GitHub : onglet Actions → Ajouter une chanson, colle tous les liens (un par ligne).
            Ils sont préparés l'un après l'autre et suivis dans « File d'ajouts ».
          </p>
          <label className="field">
            <span className="field-label">Artiste</span>
            <div className="field-input">
              <Icon name="mic" size={18} />
              <input ref={firstRef} value={artist} onChange={(e) => setArtist(e.target.value)} placeholder="Ex : Indochine" maxLength={80} />
            </div>
          </label>

          <label className="field">
            <span className="field-label">Titre <span className="field-hint">ou lien YouTube Music / YouTube</span></span>
            <div className="field-input">
              <Icon name={linkIsUrl ? 'link' : 'music'} size={18} />
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex : L'aventurier — ou https://youtu.be/…"
                maxLength={300}
              />
            </div>
          </label>

          {existing ? (
            <div className="notice notice-ok">
              <Icon name="check" size={18} />
              <div>
                <strong>Déjà dans la bibliothèque :</strong> {existing.title} — {existing.artist}.
                <button
                  type="button"
                  className="btn btn-small btn-primary"
                  onClick={() => {
                    onSubmit({ artist: existing.artist, title: existing.title, query: '', singer: singer.trim() || myName, playNow });
                    onClose();
                  }}
                >
                  L'ajouter à la file
                </button>
              </div>
            </div>
          ) : null}

          <label className="field">
            <span className="field-label">Qui chante ?</span>
            <div className="field-input">
              <Icon name="mic" size={18} />
              <input value={singer} onChange={(e) => setSinger(e.target.value)} placeholder="Ton prénom" maxLength={24} />
            </div>
          </label>

          <label className="switch-row">
            <span>
              <strong>Chanter maintenant</strong>
              <small>Passe devant tout le monde dès que c'est prêt.</small>
            </span>
            <input type="checkbox" checked={playNow} onChange={(e) => setPlayNow(e.target.checked)} className="switch" />
          </label>

          <div className="notice">
            <Icon name="info" size={18} />
            <div>
              {isAdmin ? (
                <>
                  La préparation se lance automatiquement (2 à 5 min environ). La chanson s'ajoutera à la file dès qu'elle est prête.
                </>
              ) : (
                <>
                  Un appareil administrateur (avec le jeton GitHub dans ses réglages) doit être ouvert pour lancer la préparation. Sinon, la
                  demande reste en attente.
                </>
              )}
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
            {busy ? 'Envoi…' : playNow ? 'Préparer et chanter' : 'Envoyer en préparation'}
            {!busy ? <Icon name="sparkles" size={18} /> : null}
          </button>
        </div>
      </form>
    </div>
  );
}

export function PlaylistChooser({
  open,
  song,
  playlists,
  onClose,
  onToggle,
  onCreate,
}: {
  open: boolean;
  song: Song | null;
  playlists: { id: string; name: string; songIds: string[] }[];
  onClose: () => void;
  onToggle: (playlistId: string) => void;
  onCreate: (name: string) => void;
}) {
  const [name, setName] = useState('');
  useEffect(() => {
    if (open) setName('');
  }, [open]);
  if (!open || !song) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal-sheet" role="dialog" aria-modal="true" aria-label="Ajouter à une playlist">
        <div className="modal-head">
          <div>
            <h3>Ajouter à une playlist</h3>
            <p className="modal-sub">
              {song.title} — {song.artist}
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Fermer">
            <Icon name="x" size={20} />
          </button>
        </div>
        <div className="modal-body">
          {playlists.length === 0 ? <p className="empty-small">Aucune playlist pour le moment. Crée la première :</p> : null}
          <div className="chooser-list">
            {playlists.map((p) => {
              const has = p.songIds.includes(song.id);
              return (
                <button key={p.id} className={`chooser-item ${has ? 'on' : ''}`} onClick={() => onToggle(p.id)}>
                  <span className={`check-box ${has ? 'on' : ''}`}>{has ? <Icon name="check" size={14} /> : null}</span>
                  <span className="chooser-name">{p.name}</span>
                  <span className="chooser-count">{p.songIds.length} titre{p.songIds.length > 1 ? 's' : ''}</span>
                </button>
              );
            })}
          </div>
          <form
            className="chooser-new"
            onSubmit={(e) => {
              e.preventDefault();
              const n = name.trim();
              if (!n) return;
              onCreate(n);
              setName('');
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nouvelle playlist…" maxLength={40} />
            <button className="btn btn-small btn-primary" type="submit" disabled={!name.trim()}>
              <Icon name="plus" size={16} /> Créer
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = async (text: string, label = 'Lien copié') => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        /* ignore */
      }
      document.body.removeChild(ta);
    }
    setCopied(true);
    toast(label, 'ok');
    window.setTimeout(() => setCopied(false), 1500);
  };
  return { copied, copy };
}
