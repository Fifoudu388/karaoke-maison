import { useEffect, useState } from 'react';
import { APP_VERSION, DEFAULT_BROKERS, OWNER, REPO, repoUrl, tvUrl } from '../lib/config';
import { checkToken } from '../lib/github';
import { Icon, toast } from '../lib/ui';
import type { Dash } from './shared';

export function SettingsTab({ dash }: { dash: Dash }) {
  const { settings, updateSettings } = dash;
  const [token, setToken] = useState(settings.token);
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [roomDraft, setRoomDraft] = useState(settings.room);

  useEffect(() => {
    setRoomDraft(settings.room);
  }, [settings.room]);

  const saveToken = async () => {
    const t = token.trim();
    updateSettings({ token: t });
    if (!t) {
      toast('Jeton retiré de cet appareil', 'ok');
      return;
    }
    setTesting(true);
    try {
      const me = await checkToken(t);
      toast(`Jeton valide — compte @${me.login}`, 'ok');
    } catch (e) {
      toast((e as Error).message, 'error', 5000);
    } finally {
      setTesting(false);
    }
  };

  const testToken = async () => {
    if (!token.trim()) return;
    setTesting(true);
    try {
      const me = await checkToken(token.trim());
      toast(`Jeton valide — compte @${me.login}`, 'ok');
    } catch (e) {
      toast((e as Error).message, 'error', 5000);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="settings-tab">
      <section className="settings-card">
        <h3 className="settings-title">Profil</h3>
        <label className="field">
          <span className="field-label">Ton prénom (affiché sur la TV pendant que tu chantes)</span>
          <div className="field-input">
            <Icon name="mic" size={18} />
            <input
              value={settings.name}
              onChange={(e) => updateSettings({ name: e.target.value })}
              placeholder="Ex : Rafael"
              maxLength={24}
            />
          </div>
        </label>
      </section>

      <section className="settings-card">
        <h3 className="settings-title">Soirée</h3>
        <label className="field">
          <span className="field-label">Code de la soirée rejointe</span>
          <div className="field-input field-code">
            <Icon name="qr" size={18} />
            <input
              value={roomDraft}
              onChange={(e) => setRoomDraft(e.target.value.toUpperCase())}
              maxLength={8}
              className="code-input"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="btn btn-small btn-ghost"
              disabled={!roomDraft.trim() || roomDraft.trim().toUpperCase() === settings.room}
              onClick={() => {
                const r = roomDraft.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
                if (r.length >= 3) {
                  updateSettings({ room: r });
                  toast('Soirée changée', 'ok');
                }
              }}
            >
              Rejoindre
            </button>
          </div>
        </label>
        <div className="settings-row">
          <span className="settings-row-text">Écran TV de cette soirée</span>
          <a className="btn-text" href={tvUrl(settings.room)} target="_blank" rel="noreferrer">
            Ouvrir la TV <Icon name="chevronRight" size={16} />
          </a>
        </div>
      </section>

      <section className="settings-card">
        <h3 className="settings-title">
          Jeton GitHub <span className="badge badge-accent">administrateur</span>
        </h3>
        <p className="settings-text">
          Il sert uniquement à lancer la préparation des nouvelles chansons (téléchargement, retrait de la voix, paroles). Il reste stocké
          uniquement sur cet appareil. Sans jeton, tu peux quand même tout faire : chercher, ajouter à la file, piloter la TV.
        </p>
        <label className="field">
          <span className="field-label">Jeton personnel GitHub (fine-grained)</span>
          <div className="field-input">
            <Icon name="check" size={18} />
            <input
              type={showToken ? 'text' : 'password'}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="github_pat_…"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
            />
            <button type="button" className="btn-text" onClick={() => setShowToken((v) => !v)}>
              {showToken ? 'Masquer' : 'Voir'}
            </button>
          </div>
        </label>
        <div className="settings-actions">
          <button type="button" className="btn btn-primary btn-small" onClick={saveToken} disabled={testing}>
            <Icon name="check" size={16} /> {testing ? 'Vérification…' : 'Enregistrer le jeton'}
          </button>
          <button type="button" className="btn btn-ghost btn-small" onClick={testToken} disabled={testing || !token.trim()}>
            Tester
          </button>
          <a className="btn-text" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
            Créer un jeton <Icon name="chevronRight" size={14} />
          </a>
        </div>
        <details className="settings-help">
          <summary>Comment créer le jeton (3 minutes, depuis le navigateur)</summary>
          <ol>
            <li>
              Ouvre <strong>github.com/settings/personal-access-tokens/new</strong> (bouton « Créer un jeton » ci-dessus).
            </li>
            <li>
              Nom : <em>Karaoké Maison</em>. Expiration : <em>Pas d'expiration</em> (ou 1 an).
            </li>
            <li>
              Accès aux dépôts : <strong>Only select repositories</strong> → <code>{OWNER}/{REPO}</code>.
            </li>
            <li>
              Permissions du dépôt → <strong>Actions : Read and write</strong> (Contents : Read and write en plus, facultatif).
            </li>
            <li>
              Clique sur <strong>Generate token</strong>, copie le jeton (<code>github_pat_…</code>) et colle-le ici.
            </li>
          </ol>
        </details>
        <label className="switch-row">
          <span>
            <strong>Préparer automatiquement les demandes</strong>
            <small>Quand cet appareil voit une demande en attente, il lance la préparation sur GitHub.</small>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={settings.autoPrepare}
            onChange={(e) => updateSettings({ autoPrepare: e.target.checked })}
            disabled={!settings.token}
          />
        </label>
      </section>

      <section className="settings-card">
        <h3 className="settings-title">Avancé</h3>
        <label className="field">
          <span className="field-label">Serveurs de synchronisation (MQTT, séparés par des virgules)</span>
          <div className="field-input">
            <Icon name="wifi" size={18} />
            <input
              value={settings.brokers}
              onChange={(e) => updateSettings({ brokers: e.target.value })}
              placeholder={DEFAULT_BROKERS.join(', ')}
              spellCheck={false}
              autoCapitalize="none"
            />
          </div>
        </label>
        <p className="settings-text">
          Laisse vide pour utiliser les serveurs publics gratuits par défaut. La TV et les téléphones doivent utiliser les mêmes serveurs (en
          pratique : ne touche à ce champ que si la synchronisation ne passe pas chez toi).
        </p>
        <div className="settings-row">
          <span className="settings-row-text">Tout réinitialiser sur cet appareil (favoris, playlists, jeton)</span>
          <button
            type="button"
            className="btn btn-small btn-ghost danger"
            onClick={() => {
              if (!window.confirm('Effacer les favoris, playlists et le jeton GitHub de cet appareil ?')) return;
              try {
                ['km.favorites.v1', 'km.playlists.v1', 'km.settings.v1'].forEach((k) => localStorage.removeItem(k));
              } catch {
                /* ignore */
              }
              window.location.reload();
            }}
          >
            Réinitialiser
          </button>
        </div>
        <button type="button" className="btn btn-ghost btn-small leave-btn" onClick={dash.leaveRoom}>
          <Icon name="chevronLeft" size={16} /> Changer de soirée
        </button>
      </section>

      <div className="settings-foot">
        <div>
          Karaoké Maison v{APP_VERSION} · 100 % gratuit, sans publicité, sans compte payant.
        </div>
        <div>
          <a href={repoUrl()} target="_blank" rel="noreferrer">
            Code source sur GitHub
          </a>{' '}
          · Bibliothèque : <code>library/index.json</code>
        </div>
      </div>
    </div>
  );
}
