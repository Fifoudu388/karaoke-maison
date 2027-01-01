import { useState } from 'react';
import { dispatchRepairLyrics } from '../lib/github';
import { clamp } from '../lib/util';
import { Icon, toast } from '../lib/ui';
import type { Dash } from './shared';

function normOffset(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(clamp(n, -2, 2) * 10) / 10;
}

function normGuideOffset(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(clamp(n, -800, 800) / 10) * 10;
}

function normGuide(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, 0, 1) : 0;
}

function formatMin(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function AdminTab({ dash }: { dash: Dash }) {
  const state = dash.remote?.state ?? null;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [pauseMsg, setPauseMsg] = useState('Momentanément en pause');
  const [tvMsg, setTvMsg] = useState('');
  const [tvMode, setTvMode] = useState<'banner' | 'fullscreen'>('banner');
  const [showKey, setShowKey] = useState(false);
  const [repairBusy, setRepairBusy] = useState(false);
  const weakLyrics = dash.library.songs.filter(
    (s) => !s.hasWordSync || typeof s.lyricsQuality !== 'number' || s.lyricsQuality < 70,
  );

  const repairLyrics = async (ids?: string) => {
    const token = dash.settings.token.trim();
    if (!token) {
      toast('Ajoute un jeton GitHub dans Réglages pour lancer la réparation des paroles.', 'error', 4500);
      return;
    }
    setRepairBusy(true);
    try {
      await dispatchRepairLyrics(token, { ids: ids || '', autoAlign: 'true' });
      toast(ids ? 'Réparation des paroles lancée sur GitHub Actions.' : 'Réparation des paroles faibles lancée sur GitHub Actions.', 'ok', 5000);
    } catch (e) {
      toast((e as Error).message || 'GitHub a refusé la demande.', 'error', 6000);
    } finally {
      setRepairBusy(false);
    }
  };

  const claim = async (withCode: boolean) => {
    setBusy(true);
    const ok = await dash.claimAdmin(undefined, withCode ? code : undefined);
    setBusy(false);
    if (ok) setCode('');
  };

  if (!dash.isAdmin) {
    const admin = state?.admin ?? null;
    return (
      <div className="admin-tab">
        <section className="admin-card admin-locked-card">
          <div className="admin-locked-icon">
            <Icon name="shield" size={34} />
          </div>
          <h2>Panneau d'administration</h2>
          <p className="settings-text">
            Ce panneau sert à piloter toute la soirée : file d'attente, musique, pause générale, messages sur la TV. Il est réservé à l'admin de
            la soirée. La clé admin reste sur le téléphone qui l'a activée ; la TV refuse les actions des autres téléphones.
          </p>
          {admin ? (
            <>
              <p className="settings-text">
                Admin actuel : <strong>{admin.name}</strong>. Si c'est toi sur un autre téléphone, entre le code admin (affiché dans le panneau
                admin de ton téléphone habituel).
              </p>
              <div className="admin-claim-row">
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder="Code admin"
                  maxLength={16}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <button className="btn btn-primary btn-small" disabled={busy || code.trim().length < 4} onClick={() => claim(true)}>
                  <Icon name="check" size={16} /> {busy ? 'Vérification…' : 'Reprendre la main'}
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="settings-text">
                Personne n'est encore admin pour cette soirée. Le premier téléphone qui active le mode admin le devient, et peut ensuite le
                transmettre avec son code admin.
              </p>
              <button className="btn btn-primary" disabled={busy || !dash.tvOnline} onClick={() => claim(false)}>
                <Icon name="shield" size={18} /> {busy ? 'Connexion…' : 'Devenir admin de la soirée'}
              </button>
              {!dash.tvOnline ? <p className="settings-hint">La TV doit être allumée et connectée pour activer le mode admin.</p> : null}
            </>
          )}
        </section>
      </div>
    );
  }

  const cur = state?.current ?? null;
  const queue = state?.queue ?? [];
  const pending = state?.pending ?? [];
  const paused = !!state?.pausedByAdmin;
  const scheduled = !!state?.pauseAtEnd;
  const locked = !!state?.queueLocked;
  const volume = Math.round(clamp(Number(state?.volume ?? 1), 0, 1) * 100);
  const guide = Math.round(normGuide(state?.guide) * 100);
  const lyricsOffset = normOffset(state?.lyricsOffset);
  const guideOffset = normGuideOffset(state?.guideOffset);
  const tvMessage = state?.tvMessage ?? null;
  const tvDiag = state?.tvDiag ?? null;
  const diagHidden = !!state?.tvDiagHidden;

  const setVol = (v: number) => dash.send('volume', { value: clamp(v, 0, 100) / 100 });
  const setGuide = (v: number) => dash.send('guide', { value: clamp(v, 0, 100) / 100 });
  const setLyricsOff = (v: number) => dash.send('lyricsOffset', { value: normOffset(v) });
  const setGuideOff = (v: number) => dash.send('guideOffset', { value: normGuideOffset(v) });

  const pauseNow = () => {
    dash.send('adminPause', { active: true, message: pauseMsg.trim() || 'Momentanément en pause' });
    toast('Pause générale activée', 'ok');
  };
  const pauseAtEnd = () => {
    dash.send('adminPause', { atEnd: true, message: pauseMsg.trim() || 'Momentanément en pause' });
    toast('Pause programmée à la fin de la chanson', 'ok');
  };
  const resume = () => {
    dash.send('adminPause', { active: false });
    toast('Pause générale arrêtée : la soirée reprend', 'ok');
  };

  const sendTvMessage = () => {
    const text = tvMsg.trim();
    if (!text) return;
    dash.send('tvMessage', { text, mode: tvMode });
    toast('Message envoyé sur la TV', 'ok');
    setTvMsg('');
  };

  const copyKey = async () => {
    try {
      await navigator.clipboard.writeText(dash.adminKey);
      toast('Code admin copié', 'ok');
    } catch {
      toast('Copie impossible : sélectionne le code à la main.', 'error');
    }
  };

  return (
    <div className="admin-tab">
      <section className={`admin-card admin-hero ${paused ? 'paused' : ''}`}>
        <div className="admin-hero-row">
          <div className="admin-hero-icon">
            <Icon name={paused ? 'pause' : 'shield'} size={26} />
          </div>
          <div className="admin-hero-text">
            <strong>{paused ? 'Soirée en pause générale' : `Admin : ${state?.admin?.name || 'toi'}`}</strong>
            <span>
              {paused
                ? 'Tout est arrêté sur la TV. Personne ne peut relancer tant que tu n’arrêtes pas la pause.'
                : `Tu contrôles la soirée ${dash.settings.room}. Les autres téléphones ne peuvent pas contourner tes actions.`}
            </span>
          </div>
          <button className="btn btn-ghost btn-small" onClick={() => dash.releaseAdmin()}>
            Quitter l'admin
          </button>
        </div>
        <details className="settings-help admin-key-help">
          <summary>Code admin (pour reprendre la main sur un autre téléphone)</summary>
          <div className="admin-key-row">
            <code>{showKey ? dash.adminKey : '••••••••••'}</code>
            <button className="btn-text" onClick={() => setShowKey((v) => !v)}>
              {showKey ? 'Masquer' : 'Voir'}
            </button>
            <button className="btn-text" onClick={copyKey}>
              <Icon name="copy" size={14} /> Copier
            </button>
          </div>
        </details>
      </section>

      <section className={`admin-card admin-pause-card ${paused ? 'is-paused' : ''}`}>
        <h3 className="settings-title">
          <Icon name="pause" size={18} /> Pause générale
        </h3>
        {paused ? (
          <>
            <p className="settings-text">
              La TV affiche « Momentanément en pause » et rien ne reprend (musique, paroles, file) avant que tu arrêtes cette pause. Les autres
              téléphones ne peuvent ni relancer, ni passer, ni contourner.
            </p>
            <label className="field">
              <span className="field-label">Message affiché sur la TV pendant la pause</span>
              <div className="field-input">
                <Icon name="message" size={18} />
                <input value={pauseMsg} onChange={(e) => setPauseMsg(e.target.value)} maxLength={200} placeholder="Momentanément en pause" />
                <button
                  type="button"
                  className="btn-text"
                  onClick={() => dash.send('adminPause', { active: true, message: pauseMsg.trim() || 'Momentanément en pause' })}
                >
                  Mettre à jour
                </button>
              </div>
            </label>
            <button className="btn btn-primary btn-lg admin-resume-btn" onClick={resume}>
              <Icon name="play" size={20} /> Arrêter la pause et reprendre la soirée
            </button>
          </>
        ) : (
          <>
            <p className="settings-text">
              « Pause maintenant » arrête tout de suite la musique et les paroles. « À la fin de la chanson » laisse finir la chanson en cours,
              puis la TV affiche l'écran de pause. Dans les deux cas, rien ne reprend avant que tu arrêtes la pause.
            </p>
            {scheduled ? (
              <div className="notice notice-warn admin-notice">
                <Icon name="clock" size={18} />
                <div>
                  Pause programmée à la fin de {cur ? `« ${cur.title} »` : 'la chanson en cours'}.
                  <button className="btn-text" onClick={() => dash.send('adminPause', { cancelAtEnd: true })}>
                    Annuler la pause programmée
                  </button>
                </div>
              </div>
            ) : null}
            <label className="field">
              <span className="field-label">Message affiché sur la TV pendant la pause</span>
              <div className="field-input">
                <Icon name="message" size={18} />
                <input value={pauseMsg} onChange={(e) => setPauseMsg(e.target.value)} maxLength={200} placeholder="Momentanément en pause" />
              </div>
            </label>
            <div className="admin-btn-row">
              <button className="btn btn-primary" onClick={pauseNow}>
                <Icon name="pause" size={18} /> Pause maintenant
              </button>
              <button className="btn btn-ghost" disabled={!cur || scheduled} onClick={pauseAtEnd}>
                <Icon name="clock" size={18} /> À la fin de la chanson
              </button>
            </div>
            {!cur ? <p className="settings-hint">Aucune chanson en cours : seul « Pause maintenant » est utile.</p> : null}
          </>
        )}
      </section>

      <section className="admin-card">
        <h3 className="settings-title">
          <Icon name="play" size={18} /> Lecture et son de la TV
        </h3>
        <div className="admin-now-card">
          {cur ? (
            <>
              <div className="admin-now-title">{cur.title}</div>
              <div className="admin-now-meta">
                {cur.artist}
                {cur.singer ? ` · chante : ${cur.singer}` : ''}
                {cur.addedBy ? ` · ajouté par ${cur.addedBy}` : ''}
                {state?.playing ? ' · en lecture' : paused ? ' · en pause générale' : ' · en pause'}
              </div>
            </>
          ) : (
            <div className="admin-now-empty">Aucune chanson en cours</div>
          )}
        </div>
        <div className="admin-btn-row">
          <button
            className="btn btn-ghost btn-small"
            disabled={!cur || paused}
            onClick={() => dash.send(state?.playing ? 'pause' : 'play')}
          >
            <Icon name={state?.playing ? 'pause' : 'play'} size={16} /> {state?.playing ? 'Pause' : 'Reprendre'}
          </button>
          <button className="btn btn-ghost btn-small" disabled={(!cur && queue.length === 0) || paused} onClick={() => dash.send('next')}>
            <Icon name="next" size={16} /> Chanson suivante
          </button>
        </div>

        <div className="admin-sliders">
          <label className="admin-slider-row">
            <span>
              <Icon name="volume" size={16} /> Volume TV <b>{volume} %</b>
            </span>
            <input type="range" min={0} max={100} value={volume} onChange={(e) => setVol(Number(e.target.value))} aria-label="Volume de la TV" />
          </label>
          <label className="admin-slider-row">
            <span>
              <Icon name="mic" size={16} /> Voix guide <b>{guide} %</b>
            </span>
            <input type="range" min={0} max={100} value={guide} onChange={(e) => setGuide(Number(e.target.value))} aria-label="Voix guide" />
          </label>
          <label className="admin-slider-row">
            <span>
              <Icon name="clock" size={16} /> Décalage paroles <b>{lyricsOffset > 0 ? '+' : ''}{lyricsOffset.toFixed(1)} s</b>
            </span>
            <input
              type="range"
              min={-2}
              max={2}
              step={0.1}
              value={lyricsOffset}
              onChange={(e) => setLyricsOff(Number(e.target.value))}
              aria-label="Décalage des paroles"
            />
          </label>
          <label className="admin-slider-row">
            <span>
              <Icon name="mic" size={16} /> Décalage voix guide <b>{guideOffset > 0 ? '+' : ''}{guideOffset} ms</b>
            </span>
            <input
              type="range"
              min={-800}
              max={800}
              step={10}
              value={guideOffset}
              onChange={(e) => setGuideOff(Number(e.target.value))}
              aria-label="Décalage de la voix guide"
            />
          </label>
        </div>
      </section>

      <section className="admin-card">
        <h3 className="settings-title">
          <Icon name="message" size={18} /> Message sur la TV
        </h3>
        <div className="field-input">
          <Icon name="message" size={18} />
          <input value={tvMsg} onChange={(e) => setTvMsg(e.target.value)} maxLength={240} placeholder="Ex : Joyeux anniversaire Mamie !" />
          <button type="button" className="btn btn-primary btn-small" disabled={!tvMsg.trim()} onClick={sendTvMessage}>
            Afficher
          </button>
        </div>
        <div className="admin-btn-row">
          <button className={`chip ${tvMode === 'banner' ? 'on' : ''}`} onClick={() => setTvMode('banner')}>
            Bandeau en haut
          </button>
          <button className={`chip ${tvMode === 'fullscreen' ? 'on' : ''}`} onClick={() => setTvMode('fullscreen')}>
            Plein écran
          </button>
        </div>
        {tvMessage ? (
          <div className="admin-tvmsg-current">
            <div>
              <strong>Message affiché ({tvMessage.mode === 'fullscreen' ? 'plein écran' : 'bandeau'}) :</strong> {tvMessage.text}
            </div>
            <button className="btn btn-ghost btn-small" onClick={() => dash.send('tvMessage', { clear: true })}>
              <Icon name="x" size={16} /> Effacer
            </button>
          </div>
        ) : (
          <p className="settings-hint">Aucun message affiché sur la TV pour le moment.</p>
        )}
      </section>

      <section className="admin-card">
        <h3 className="settings-title">
          <Icon name="info" size={18} /> Diagnostic de la TV
        </h3>
        <label className="switch-row">
          <span>
            <strong>Afficher le bouton « Diagnostic » sur l'écran TV</strong>
            <small>
              Désactive-le pour que le bouton ne gêne pas l'image. Le diagnostic reste visible ici en direct. Les touches 0 / d et F de la
              télécommande restent actives.
            </small>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={!diagHidden}
            onChange={(e) => {
              const hidden = !e.target.checked;
              dash.send('tvDiagHidden', { hidden });
              toast(hidden ? 'Bouton Diagnostic masqué sur la TV' : 'Bouton Diagnostic affiché sur la TV', 'ok');
            }}
          />
        </label>
        {tvDiag ? (
          <>
            <p className="settings-hint">
              Valeurs envoyées par la TV{tvDiag.at ? ` à ${new Date(tvDiag.at).toLocaleTimeString('fr-FR')}` : ''}.
            </p>
            <div className="admin-diag">
              <div><span>Mélange :</span> {tvDiag.ctx}</div>
              <div><span>Moteur audio :</span> {tvDiag.engine}</div>
              <div>{tvDiag.perf}</div>
              <div><span>Temps pistes :</span> {tvDiag.tracks}</div>
              <div><span>Préparation :</span> {tvDiag.prep}</div>
              <div><span>Piste voix :</span> {tvDiag.vocal}</div>
              <div><span>Lecture voix :</span> {tvDiag.playback}</div>
              <div><span>Gain voix :</span> {tvDiag.gain} ({tvDiag.level})</div>
              <div><span>Écart voix / musique :</span> {tvDiag.voicePos}</div>
              <div><span>Latence sortie :</span> {tvDiag.latency}</div>
              <div><span>{tvDiag.corrections}</span></div>
              <div><span>Musique :</span> {tvDiag.audio}</div>
              <div><span>{tvDiag.status}</span></div>
            </div>
          </>
        ) : (
          <p className="settings-hint">
            Aucun diagnostic reçu de la TV pour le moment. Recharge la page TV après la mise à jour pour qu'elle envoie son diagnostic.
          </p>
        )}
      </section>

      <section className="admin-card">
        <div className="admin-card-head">
          <h3 className="settings-title">
            <Icon name="queue" size={18} /> File d'attente ({queue.length})
          </h3>
          <div className="admin-btn-row">
            <button className={`btn btn-small ${locked ? 'btn-primary' : 'btn-ghost'}`} onClick={() => dash.send('adminLock', { locked: !locked })}>
              <Icon name={locked ? 'lock' : 'unlock'} size={16} /> {locked ? 'File verrouillée' : 'Verrouiller la file'}
            </button>
            <button className="btn btn-ghost btn-small" onClick={() => dash.openAddSong()}>
              <Icon name="plus" size={16} /> Ajouter une chanson
            </button>
          </div>
        </div>
        <p className="settings-text">
          {locked
            ? 'File verrouillée : personne d’autre que toi ne peut ajouter, retirer, déplacer ou vider une chanson.'
            : 'File ouverte : chacun peut ajouter ses chansons et gérer les siennes. Toi, tu peux tout gérer.'}
        </p>

        {queue.length === 0 ? (
          <p className="settings-hint">La file est vide. Ajoute une chanson ou laisse les téléphones en proposer.</p>
        ) : (
          <div className="admin-queue-list">
            {queue.map((q, i) => (
              <div className="admin-queue-item" key={q.uid}>
                <div className="admin-queue-pos">{i + 1}</div>
                <div className="admin-queue-main">
                  <div className="admin-queue-title">{q.title}</div>
                  <div className="admin-queue-meta">
                    {q.artist}
                    {q.singer ? ` · chante : ${q.singer}` : ''}
                    {q.addedBy ? ` · ajouté par ${q.addedBy}` : ''} · {formatMin(q.duration || 0)}
                  </div>
                </div>
                <div className="admin-queue-actions">
                  <button className="icon-btn" title="Monter" disabled={i === 0} onClick={() => dash.send('move', { uid: q.uid, dir: 'up' })} aria-label="Monter">
                    <Icon name="up" size={17} />
                  </button>
                  <button
                    className="icon-btn"
                    title="Descendre"
                    disabled={i === queue.length - 1}
                    onClick={() => dash.send('move', { uid: q.uid, dir: 'down' })}
                    aria-label="Descendre"
                  >
                    <Icon name="down" size={17} />
                  </button>
                  <button
                    className="icon-btn accent"
                    title="Chanter maintenant"
                    onClick={() => {
                      dash.send('remove', { uid: q.uid });
                      dash.send('playNow', { item: q });
                    }}
                    aria-label="Chanter maintenant"
                  >
                    <Icon name="zap" size={17} />
                  </button>
                  <button className="icon-btn danger" title="Retirer" onClick={() => dash.send('remove', { uid: q.uid })} aria-label="Retirer">
                    <Icon name="x" size={17} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {queue.length > 0 ? (
          <button
            className="btn btn-ghost btn-small danger"
            onClick={() => {
              if (window.confirm("Vider toute la file d'attente ?")) dash.send('clear');
            }}
          >
            <Icon name="trash" size={16} /> Vider la file
          </button>
        ) : null}
      </section>

      {pending.length > 0 ? (
        <section className="admin-card">
          <h3 className="settings-title">
            <Icon name="sparkles" size={18} /> Demandes en préparation ({pending.length})
          </h3>
          <div className="admin-queue-list">
            {pending.map((p) => (
              <div className="admin-queue-item" key={p.id}>
                <div className="admin-queue-main">
                  <div className="admin-queue-title">{p.title || p.query}</div>
                  <div className="admin-queue-meta">
                    {p.artist ? `${p.artist} · ` : ''}
                    {p.singer ? `chante : ${p.singer} · ` : ''}
                    {p.requestedBy ? `demandé par ${p.requestedBy} · ` : ''}
                    {p.status === 'waiting' ? 'en attente' : p.status === 'building' ? 'en préparation…' : `échec${p.error ? ` : ${p.error}` : ''}`}
                  </div>
                </div>
                <div className="admin-queue-actions">
                  {p.status === 'error' ? (
                    <button className="icon-btn" title="Réessayer" onClick={() => dash.retryPending(p)} aria-label="Réessayer">
                      <Icon name="refresh" size={17} />
                    </button>
                  ) : null}
                  <button className="icon-btn danger" title="Retirer la demande" onClick={() => dash.dismissPending(p)} aria-label="Retirer la demande">
                    <Icon name="x" size={17} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="admin-card">
        <h3 className="settings-title">
          <Icon name="music" size={18} /> Paroles de la bibliothèque
        </h3>
        <p className="settings-text">
          Relance les paroles d'une chanson ou de toutes les chansons faibles sur GitHub Actions, sans réencoder l'audio et sans cookies
          YouTube : lrc.red d'abord, LRCLIB en repli, Lyrics.ovh en dernier recours, et un alignement mot-à-mot local (faster-whisper) quand le mot-à-mot
          manque ou qu'il est moyen. Le résultat arrive dans la bibliothèque en quelques minutes.
        </p>
        {weakLyrics.length ? (
          <p className="settings-hint">
            {weakLyrics.length} chanson{weakLyrics.length > 1 ? 's' : ''} sans mot-à-mot fiable :{' '}
            {weakLyrics.slice(0, 6).map((s) => s.title).join(', ')}
            {weakLyrics.length > 6 ? `… (+${weakLyrics.length - 6})` : ''}
          </p>
        ) : (
          <p className="settings-hint">Toutes les chansons ont un mot-à-mot de bonne qualité.</p>
        )}
        {!dash.settings.token.trim() ? <p className="settings-hint">Ajoute un jeton GitHub dans Réglages pour lancer la réparation.</p> : null}
        <div className="admin-btn-row">
          <button className="btn btn-primary btn-small" disabled={repairBusy || !dash.settings.token.trim()} onClick={() => repairLyrics()}>
            <Icon name="refresh" size={16} />{' '}
            {repairBusy ? 'Envoi…' : `Reconstruire les paroles faibles${weakLyrics.length ? ` (${weakLyrics.length})` : ''}`}
          </button>
          {state?.current ? (
            <button
              className="btn btn-ghost btn-small"
              disabled={repairBusy || !dash.settings.token.trim()}
              onClick={() => repairLyrics(state.current!.songId)}
            >
              <Icon name="music" size={16} /> Réparer « {state.current.title} »
            </button>
          ) : null}
        </div>
      </section>

      <section className="admin-card">
        <h3 className="settings-title">
          <Icon name="clock" size={18} /> Historique
        </h3>
        <p className="settings-text">
          {state?.history?.length
            ? `${state.history.length} chanson${state.history.length > 1 ? 's' : ''} déjà chantée${state.history.length > 1 ? 's' : ''} depuis le début de la soirée.`
            : "Aucune chanson chantée pour l'instant."}
        </p>
        <div className="admin-btn-row">
          <button
            className="btn btn-ghost btn-small"
            onClick={() => dash.goTo('history')}
          >
            <Icon name="history" size={16} /> Voir l'historique
          </button>
          {state?.history?.length ? (
            <button
              className="btn btn-ghost btn-small danger"
              onClick={() => {
                if (window.confirm("Effacer l'historique de la soirée ?")) dash.send('adminClearHistory');
              }}
            >
              <Icon name="trash" size={16} /> Effacer l'historique
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}
