import { useState } from 'react';
import { APP_VERSION } from '../lib/config';
import { Icon } from '../lib/ui';
import { moduleRoom } from '../lib/util';

export default function JoinScreen({
  initialRoom,
  initialName,
  onJoin,
}: {
  initialRoom: string;
  initialName: string;
  onJoin: (room: string, name: string) => void;
}) {
  const [room, setRoom] = useState(initialRoom);
  const [name, setName] = useState(initialName);
  const [error, setError] = useState('');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const r = moduleRoom(room);
    if (r.length < 3) {
      setError('Le code de soirée fait au moins 3 caractères.');
      return;
    }
    onJoin(r, name.trim());
  };

  return (
    <div className="join-page">
      <div className="join-bg" aria-hidden="true">
        <div className="blob blob-1" />
        <div className="blob blob-2" />
      </div>
      <form className="join-card" onSubmit={submit}>
        <div className="brand-row">
          <div className="brand-mark">K</div>
          <div>
            <div className="brand-name">Karaoké Maison</div>
            <div className="brand-tag">La scène de la famille</div>
          </div>
        </div>

        <h1 className="join-title">
          Rejoins la <span>soirée</span>.
        </h1>
        <p className="join-text">
          Le code de la soirée s'affiche sur la TV. Une fois connecté, tu choisis les chansons et tu contrôles la musique depuis ton téléphone.
        </p>

        <label className="field">
          <span className="field-label">Ton prénom</span>
          <div className="field-input">
            <Icon name="mic" size={20} />
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Rafael, Léa, Mamie…"
              autoComplete="given-name"
              maxLength={24}
              enterKeyHint="next"
            />
          </div>
        </label>

        <label className="field">
          <span className="field-label">Code de la soirée</span>
          <div className="field-input field-code">
            <Icon name="tv" size={20} />
            <input
              value={room}
              onChange={(e) => {
                setRoom(e.target.value.toUpperCase());
                setError('');
              }}
              placeholder="EX : K7M2P"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={8}
              enterKeyHint="go"
              className="code-input"
            />
          </div>
        </label>

        {error ? (
          <div className="field-error">
            <Icon name="alert" size={16} /> {error}
          </div>
        ) : null}

        <button className="btn btn-primary btn-lg btn-block" type="submit">
          Entrer dans la soirée
          <Icon name="chevronRight" size={20} />
        </button>

        <div className="join-help">
          <Icon name="info" size={16} />
          <span>
            Tu es sur la TV ? Ouvre <code>#/tv</code> sur l'écran de la TV : le code et le QR code s'affichent tout seuls.
          </span>
        </div>
        <div className="join-version">v{APP_VERSION} · 100 % gratuit, sans pub</div>
      </form>
    </div>
  );
}
