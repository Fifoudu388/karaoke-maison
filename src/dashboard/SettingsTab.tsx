import { useEffect, useRef, useState } from 'react';
import { APP_VERSION, audioUrl, DEFAULT_BROKERS, OWNER, REPO, repoUrl, tvUrl, vocalsUrl } from '../lib/config';
import { checkToken } from '../lib/github';
import { Icon, toast } from '../lib/ui';
import { clamp } from '../lib/util';
import type { Dash } from './shared';

const GUIDE_KEY = 'km.guide.v1';
const GUIDE_OFFSET_KEY = 'km.guideOffset.v1';
const OFFSET_KEY = 'km.lyricsOffset.v1';

/** Décalage de la voix guide en millisecondes, -800 à +800 par pas de 10 ms (positif = voix plus tard). */
function normGuideOffset(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(clamp(n, -800, 800) / 10) * 10;
  return Object.is(r, -0) ? 0 : r;
}

function loadLocalGuideOffset(): number {
  try {
    return normGuideOffset(localStorage.getItem(GUIDE_OFFSET_KEY));
  } catch {
    return 0;
  }
}

function formatGuideOffset(ms: number): string {
  const n = normGuideOffset(ms);
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)} ms`;
}

function loadLocalGuide(): number {
  try {
    const n = Number(localStorage.getItem(GUIDE_KEY));
    return Number.isFinite(n) ? clamp(Math.round(n), 0, 100) : 0;
  } catch {
    return 0;
  }
}

/** Décalage des paroles en secondes, -2 à +2 par pas de 0,1 s (positif = paroles plus tard). */
function normOffset(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(clamp(n, -2, 2) * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function loadLocalOffset(): number {
  try {
    return normOffset(localStorage.getItem(OFFSET_KEY));
  } catch {
    return 0;
  }
}

function formatOffset(v: number): string {
  const n = normOffset(v);
  const txt = Math.abs(n).toFixed(1).replace('.', ',');
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${txt} s`;
}

/** Durée minimale d'un blanc instrumental (secondes) pour afficher ♪ : 1 à 8 s par pas de 0,5 s, 2,5 s par défaut. */
const INTERLUDE_KEY = 'km.interlude.v1';
const INTERLUDE_DEFAULT = 2.5;
function normInterlude(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return INTERLUDE_DEFAULT;
  return Math.round(clamp(n, 1, 8) * 2) / 2;
}
function loadLocalInterlude(): number {
  try {
    const raw = localStorage.getItem(INTERLUDE_KEY);
    return raw === null ? INTERLUDE_DEFAULT : normInterlude(raw);
  } catch {
    return INTERLUDE_DEFAULT;
  }
}
function formatInterlude(v: number): string {
  return normInterlude(v).toFixed(1).replace('.', ',').replace(',0', '') + ' s';
}

export function SettingsTab({ dash }: { dash: Dash }) {
  const { settings, updateSettings } = dash;
  const [token, setToken] = useState(settings.token);
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [roomDraft, setRoomDraft] = useState(settings.room);

  // Voix guide : la valeur de la TV fait foi (partagée entre tous les téléphones) ; en attendant, on garde la valeur de cet appareil.
  const remoteGuide = dash.remote?.state?.guide;
  const [guideLocal, setGuideLocal] = useState<number>(loadLocalGuide);
  const [guideDraft, setGuideDraft] = useState<number | null>(null);
  const guideTimer = useRef<number | null>(null);
  const guidePct = typeof remoteGuide === 'number' ? Math.round(clamp(remoteGuide, 0, 1) * 100) : guideLocal;
  const shownPct = guideDraft ?? guidePct;
  const current = dash.remote?.state?.current ?? null;
  const currentSong = current ? dash.library.songs.find((s) => s.id === current.songId) : undefined;
  const currentHasVocals = !!currentSong?.hasVocals;
  const anyVocalsSong = dash.library.songs.find((s) => s.hasVocals);
  // État de la voix guide côté TV (la TV l'indique quand elle ne peut pas lire la deuxième piste).
  const tvGuideUnavailable = dash.remote?.state?.guideAvailable === false;
  const tvGuideNeedsGesture = !!dash.remote?.state?.guideNeedsGesture;
  const tvGuideError = dash.remote?.state?.guideError || '';

  useEffect(() => {
    setRoomDraft(settings.room);
  }, [settings.room]);

  const onGuide = (pct: number) => {
    if (tvGuideUnavailable) return;
    const v = clamp(Math.round(pct), 0, 100);
    setGuideDraft(v);
    setGuideLocal(v);
    try {
      localStorage.setItem(GUIDE_KEY, String(v));
    } catch {
      /* ignore */
    }
    if (guideTimer.current) window.clearTimeout(guideTimer.current);
    guideTimer.current = window.setTimeout(() => {
      dash.send('guide', { value: v / 100 });
      window.setTimeout(() => setGuideDraft(null), 700);
    }, 120);
  };

  // Décalage de la voix guide : la valeur de la TV fait foi ; en attendant, on garde la valeur de cet appareil.
  const remoteGuideOffset = dash.remote?.state?.guideOffset;
  const [guideOffsetLocal, setGuideOffsetLocal] = useState<number>(loadLocalGuideOffset);
  const [guideOffsetDraft, setGuideOffsetDraft] = useState<number | null>(null);
  const guideOffsetTimer = useRef<number | null>(null);
  const guideOffset = typeof remoteGuideOffset === 'number' ? normGuideOffset(remoteGuideOffset) : guideOffsetLocal;
  const shownGuideOffset = guideOffsetDraft ?? guideOffset;
  const onGuideOffset = (ms: number) => {
    const v = normGuideOffset(ms);
    setGuideOffsetDraft(v);
    setGuideOffsetLocal(v);
    try {
      localStorage.setItem(GUIDE_OFFSET_KEY, String(v));
    } catch {
      /* ignore */
    }
    if (guideOffsetTimer.current) window.clearTimeout(guideOffsetTimer.current);
    guideOffsetTimer.current = window.setTimeout(() => {
      dash.send('guideOffset', { value: v });
      window.setTimeout(() => setGuideOffsetDraft(null), 700);
    }, 120);
  };

  // Décalage des paroles : la valeur de la TV fait foi (partagée entre tous les téléphones) ; en attendant, on garde la valeur de cet appareil.
  const remoteOffset = dash.remote?.state?.lyricsOffset;
  const [offsetLocal, setOffsetLocal] = useState<number>(loadLocalOffset);
  const [offsetDraft, setOffsetDraft] = useState<number | null>(null);
  const offsetTimer = useRef<number | null>(null);
  const offset = typeof remoteOffset === 'number' ? normOffset(remoteOffset) : offsetLocal;
  const shownOffset = offsetDraft ?? offset;
  const onOffset = (sec: number) => {
    const v = normOffset(sec);
    setOffsetDraft(v);
    setOffsetLocal(v);
    try {
      localStorage.setItem(OFFSET_KEY, String(v));
    } catch {
      /* ignore */
    }
    if (offsetTimer.current) window.clearTimeout(offsetTimer.current);
    offsetTimer.current = window.setTimeout(() => {
      dash.send('lyricsOffset', { value: v });
      window.setTimeout(() => setOffsetDraft(null), 700);
    }, 120);
  };

  // Blancs instrumentaux (♪) : la valeur de la TV fait foi ; en attendant, on garde la valeur de cet appareil.
  const remoteInterlude = dash.remote?.state?.interludeSec;
  const [interludeLocal, setInterludeLocal] = useState<number>(loadLocalInterlude);
  const [interludeDraft, setInterludeDraft] = useState<number | null>(null);
  const interludeTimer = useRef<number | null>(null);
  const interludeSec = typeof remoteInterlude === 'number' ? normInterlude(remoteInterlude) : interludeLocal;
  const shownInterlude = interludeDraft ?? interludeSec;
  const onInterlude = (sec: number) => {
    const v = normInterlude(sec);
    setInterludeDraft(v);
    setInterludeLocal(v);
    try {
      localStorage.setItem(INTERLUDE_KEY, String(v));
    } catch {
      /* ignore */
    }
    if (interludeTimer.current) window.clearTimeout(interludeTimer.current);
    interludeTimer.current = window.setTimeout(() => {
      dash.send('interlude', { value: v });
      window.setTimeout(() => setInterludeDraft(null), 700);
    }, 120);
  };

  // Essai local : joue quelques secondes l'instrumental + la voix au niveau choisi, directement sur ce téléphone.
  const [previewing, setPreviewing] = useState(false);
  const previewRef = useRef<{ a: HTMLAudioElement; v: HTMLAudioElement; timer: number } | null>(null);
  const stopPreview = () => {
    const p = previewRef.current;
    if (p) {
      window.clearTimeout(p.timer);
      p.a.pause();
      p.v.pause();
      p.a.removeAttribute('src');
      p.v.removeAttribute('src');
    }
    previewRef.current = null;
    setPreviewing(false);
  };
  useEffect(() => {
    return () => {
      const p = previewRef.current;
      if (p) {
        window.clearTimeout(p.timer);
        p.a.pause();
        p.v.pause();
      }
      previewRef.current = null;
    };
  }, []);
  const togglePreview = () => {
    if (tvGuideUnavailable) return;
    if (previewing) {
      stopPreview();
      return;
    }
    const song = currentHasVocals ? currentSong : anyVocalsSong;
    if (!song) {
      toast('Aucune chanson avec voix guide pour le moment. Reconstruis la bibliothèque depuis YouTube Music.', 'info', 4500);
      return;
    }
    const a = new Audio(audioUrl(song.id));
    const v = new Audio(vocalsUrl(song.id));
    a.preload = 'auto';
    v.preload = 'auto';
    const pct = shownPct / 100;
    a.volume = 0.7;
    v.volume = 0.7 * pct;
    v.muted = pct <= 0;
    const entry = { a, v, timer: 0 };
    previewRef.current = entry;
    setPreviewing(true);
    const ready = (el: HTMLAudioElement) =>
      new Promise<void>((res) => {
        if (el.readyState >= 1) return res();
        el.addEventListener('loadedmetadata', () => res(), { once: true });
        el.addEventListener('error', () => res(), { once: true });
      });
    const startAt = Math.min(15, Math.max(0, (song.duration || 30) * 0.2));
    Promise.all([ready(a), ready(v)]).then(() => {
      if (previewRef.current !== entry) return;
      try {
        a.currentTime = startAt;
        v.currentTime = startAt;
      } catch {
        /* ignore */
      }
      a.play().catch(() => undefined);
      if (pct > 0) v.play().catch(() => undefined);
    });
    entry.timer = window.setTimeout(() => {
      if (previewRef.current === entry) stopPreview();
    }, 7000);
  };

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
          Voix guide <span className="badge badge-accent">{shownPct} %</span>
        </h3>
        <p className="settings-text">
          Mélange la voix du chanteur derrière l'instrumental sur la TV, pour aider ceux qui ont un peu de mal. À 0 %, tu n'entends que
          l'instrumental (comme avant). À 10 %, la voix est entendue doucement en arrière-plan. Le réglage est commun à tous les téléphones de
          la soirée et s'applique tout de suite, même au milieu d'une chanson.
        </p>
        {tvGuideUnavailable ? (
          <p className="settings-hint">
            La TV n'a pas pu lire la piste voix : la jauge est désactivée sur cette TV et la musique reste en instrumental seul.{' '}
            {tvGuideError ? <>Détail : {tvGuideError} </> : null}
Ouvre le diagnostic sur l'écran TV (petit bouton « Diagnostic » en bas, ou touche « 0 » de la télécommande) puis recharge la page TV pour réessayer.
          </p>
        ) : null}
        {!tvGuideUnavailable && tvGuideNeedsGesture ? (
          <p className="settings-hint">
            La TV attend un appui : sur l'écran TV, appuie sur « Activer la voix guide » (bouton OK de la télécommande ou clic) pour autoriser
            la voix.
          </p>
        ) : null}
        <div className="guide-row">
          <Icon name="mic" size={18} />
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={shownPct}
            onChange={(e) => onGuide(Number(e.target.value))}
            disabled={tvGuideUnavailable}
            aria-label="Niveau de la voix guide en pourcentage"
          />
          <span className="guide-val">{shownPct} %</span>
        </div>
        <div className="guide-scale">
          <span>0 % · instrumental seul</span>
          <span>100 % · voix à fond</span>
        </div>
        {current && !currentHasVocals ? (
          <p className="settings-hint">
            « {current.title} » n'a pas de piste voix : la jauge ne change rien pour cette chanson (les chansons reconstruites depuis YouTube
            Music ont une voix guide).
          </p>
        ) : null}
        {!current && !anyVocalsSong && !dash.libraryLoading ? (
          <p className="settings-hint">
            Aucune chanson de la bibliothèque n'a encore de piste voix. Reconstruis la bibliothèque depuis YouTube Music pour les obtenir.
          </p>
        ) : null}
        <div className="settings-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={togglePreview} disabled={tvGuideUnavailable}>
            <Icon name={previewing ? 'pause' : 'play'} size={16} /> {previewing ? 'Arrêter l’essai' : 'Écouter un essai'}
          </button>
          <button type="button" className="btn-text" onClick={() => onGuide(0)} disabled={shownPct === 0 || tvGuideUnavailable}>
            Remettre à 0 %
          </button>
        </div>
      </section>

      <section className="settings-card">
        <h3 className="settings-title">
          Décalage des paroles <span className="badge badge-accent">{formatOffset(shownOffset)}</span>
        </h3>
        <p className="settings-text">
          Décale les paroles affichées sur la TV par rapport à la musique. Si les paroles s'allument trop tôt, augmente le décalage ; si elles
          s'allument trop tard, baisse-le. Le réglage est commun à tous les téléphones de la soirée et s'applique tout de suite.
        </p>
        <div className="guide-row">
          <Icon name="clock" size={18} />
          <input
            type="range"
            min={-2}
            max={2}
            step={0.1}
            value={shownOffset}
            onChange={(e) => onOffset(Number(e.target.value))}
            aria-label="Décalage des paroles en secondes"
          />
          <span className="guide-val">{formatOffset(shownOffset)}</span>
        </div>
        <div className="guide-scale">
          <span>−2 s · paroles plus tôt</span>
          <span>+2 s · paroles plus tard</span>
        </div>
        <div className="settings-actions">
          <button type="button" className="btn-text" onClick={() => onOffset(0)} disabled={shownOffset === 0}>
            Remettre à 0 s
          </button>
        </div>
      </section>

      <section className="settings-card">
        <h3 className="settings-title">
          Décalage de la voix guide <span className="badge badge-accent">{formatGuideOffset(shownGuideOffset)}</span>
        </h3>
        <p className="settings-text">
          Ne touche ce réglage que si la voix guide est décalée par rapport à l'instrumental sur la TV. Si la voix arrive trop tôt,
          augmente le décalage (+) ; si elle arrive trop tard, baisse-le (−). Le réglage est commun à tous les téléphones de la soirée et
          s'applique tout de suite.
        </p>
        <div className="guide-row">
          <Icon name="mic" size={18} />
          <input
            type="range"
            min={-800}
            max={800}
            step={10}
            value={shownGuideOffset}
            onChange={(e) => onGuideOffset(Number(e.target.value))}
            aria-label="Décalage de la voix guide en millisecondes"
          />
          <span className="guide-val">{formatGuideOffset(shownGuideOffset)}</span>
        </div>
        <div className="guide-scale">
          <span>−800 ms · voix plus tôt</span>
          <span>+800 ms · voix plus tard</span>
        </div>
        <div className="settings-actions">
          <button type="button" className="btn-text" onClick={() => onGuideOffset(0)} disabled={shownGuideOffset === 0}>
            Remettre à 0 ms
          </button>
        </div>
      </section>

      <section className="settings-card">
        <h3 className="settings-title">
          Blancs instrumentaux ♪ <span className="badge badge-accent">{formatInterlude(shownInterlude)}</span>
        </h3>
        <p className="settings-text">
          Sur la TV, le symbole ♪ n'apparaît que lorsque la musique joue seule pendant au moins cette durée. En dessous, la dernière ligne
          chantée reste affichée (plus de ♪ pour un petit silence entre deux phrases). Après la dernière ligne, ♪ ne s'affiche plus : la TV
          montre « Fin de la chanson ». Le réglage est commun à tous les téléphones de la soirée.
        </p>
        <div className="guide-row">
          <Icon name="music" size={18} />
          <input
            type="range"
            min={1}
            max={8}
            step={0.5}
            value={shownInterlude}
            onChange={(e) => onInterlude(Number(e.target.value))}
            aria-label="Durée minimale d'un blanc instrumental en secondes"
          />
          <span className="guide-val">{formatInterlude(shownInterlude)}</span>
        </div>
        <div className="guide-scale">
          <span>1 s · ♪ dès les petits blancs</span>
          <span>8 s · ♪ seulement pour les longs instrumentaux</span>
        </div>
        <div className="settings-actions">
          <button
            type="button"
            className="btn-text"
            onClick={() => onInterlude(INTERLUDE_DEFAULT)}
            disabled={shownInterlude === INTERLUDE_DEFAULT}
          >
            Remettre à 2,5 s
          </button>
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
