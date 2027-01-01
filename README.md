# Karaoké Maison 🎤

Le karaoké de la famille : **un téléphone pour choisir les chansons, la TV (Samsung ou Amazon Fire TV) pour chanter**.
Gratuit, sans compte payant, sans carte bancaire, sans publicité.

- **Dashboard (téléphone, tablette, PC)** : `https://fifoudu388.github.io/karaoke-maison/`
- **Écran TV** : `https://fifoudu388.github.io/karaoke-maison/#/tv`
- **Code de la soirée** : affiché en grand sur la TV (et un QR code à scanner). Chaque téléphone rejoint la soirée avec ce code ou en scannant le QR.

Les deux écrans sont synchronisés en temps réel : ce que tu ajoutes ou contrôles sur le téléphone s'applique aussitôt sur la TV.

---

## 1. Lancer la soirée (5 minutes la première fois)

### Sur la TV Samsung
1. Ouvre le navigateur Internet de la TV.
2. Tape l'adresse : `https://fifoudu388.github.io/karaoke-maison/#/tv`
3. Appuie sur **Démarrer** (obligatoire : la TV a besoin d'un geste pour autoriser le son).
4. La TV affiche le **code de la soirée** (5 lettres) et un **QR code**.
5. Bouton de la télécommande pour le plein écran (en général l'icône « écran » ou le menu du navigateur → Plein écran).
6. Astuce : ajoute la page aux favoris du navigateur de la TV pour la retrouver chaque soirée.

### Sur la Fire TV (Amazon, navigateur Silk)
1. Ouvre le navigateur **Silk** sur la Fire TV (installé d'origine ; sinon cherche « Silk Browser » dans l'Appstore Amazon, gratuit).
2. Dans la barre d'adresse de Silk, tape `https://fifoudu388.github.io/karaoke-maison/#/tv` puis valide avec **OK**.
3. Appuie sur **OK** sur **Démarrer** (obligatoire : la TV a besoin d'un geste pour autoriser le son).
4. La TV affiche le **code de la soirée** et le **QR code** : scanne-les avec les téléphones comme d'habitude.
5. Plein écran : menu de Silk (touche menu de la télécommande) → **Plein écran**, ou touche **F** si tu utilises un clavier. La page se met à l'échelle de l'écran.
6. Aucune application Android (APK) n'est nécessaire : la vue `#/tv` fonctionne dans un navigateur Chromium récent (Silk) sans partie spécifique à Samsung. Une APK n'apporterait que le lancement direct et le plein écran automatique.

### Télécommande de la TV (Fire TV et Samsung)
Le téléphone reste la télécommande principale (file, volume, voix guide, pause, messages). En dépannage, la télécommande de la TV pilote aussi l'écran TV :
- **OK / Select** : Démarrer au début, puis lecture/pause (ou active « Activer la voix guide » si le bouton est affiché).
- **◀ / touche précédente** : recommence la chanson en cours depuis le début.
- **▶ / touche suivante** : passe à la chanson suivante.
- **▲ / ▼** : volume + / − (par pas de 5 %).
- **Retour / GoBack / Échap** : ferme le diagnostic s'il est ouvert ; sinon le navigateur ou la TV garde la main.
- **touches média** (lecture/pause, lecture, pause, stop, suivant, précédent) : mêmes actions si Silk les transmet.
- **0 ou d** : diagnostic voix guide ; **F** : plein écran.

Ces touches sont reconnues par leur nom clavier (`Enter`, `GoBack`, `MediaPlayPause`, `MediaTrackNext`, `MediaTrackPrevious`, flèches…) et par les codes des télécommandes Android/Silk et Samsung/Tizen. Le téléphone et la télécommande agissent sur le même état de soirée : pause générale, verrouillage de file et commandes admin s'appliquent de la même façon.

### Sur ton iPhone (ou n'importe quel téléphone)
1. Scanne le QR code affiché sur la TV, **ou** ouvre `https://fifoudu388.github.io/karaoke-maison/` et tape le code de la soirée.
2. Écris ton prénom → **Entrer dans la soirée**.
3. Cherche une chanson, appuie sur **+** pour l'ajouter à la file. Dès que la TV est libre, elle se lance toute seule.
4. Le lecteur en bas de l'écran contrôle la TV : lecture/pause, volume, chanson suivante.

Les autres personnes de la famille font pareil avec leur téléphone (même code ou même QR) : tout le monde partage la même file d'attente. Chaque chanson peut être associée à un chanteur (ton prénom, ou celui d'un autre).

### Dans le Dashboard
- **File d'attente** : ajouter, réordonner (↑ ↓), retirer (✕), **Chanter maintenant** (⚡), **Vider**, Demande en préparation. Onglet **Historique** : les chansons déjà passées, avec un bouton pour les remettre dans la file.
- **Chercher** : recherche instantanée dans toute la bibliothèque (titre ou artiste), tri par titre / artiste / récent, boutons ⚡ (chanter maintenant), + (ajouter), ♥ (favori), playlist.
- **Ajouter une chanson** (encadré violet en haut de la recherche) : demande une nouvelle chanson (artiste + titre, ou un lien YouTube Music / YouTube). La voix est retirée automatiquement (elle est gardée à part comme **voix guide** réglable), puis la chanson rejoint la bibliothèque et la file. Dans Actions, il suffit de coller **un ou plusieurs liens** YouTube Music ou YouTube (un par ligne) : l'identifiant unique, le titre et l'artiste sont déduits tout seuls, et les liens sont préparés **l'un après l'autre** dans le même run. La carte **File d'ajouts** (onglets Chercher et File) affiche pour chaque lien son état : En attente, En cours, Prêt, Échec, Déjà présente ou Doublon.
- **Favoris**, **Playlists** (créer, renommer, supprimer, ajouter les chansons une par une ou « Tout ajouter » à la file).
- **Soirée** : QR code et code à partager, lien à copier.
- **Réglages** : prénom, code de la soirée, **jauge « Voix guide »** (0 à 100 %, avec un bouton d'essai), **décalage des paroles** (−2 s à +2 s par pas de 0,1 s), jeton GitHub (facultatif, voir plus bas), conseils TV.

### Voix guide : aider ceux qui ont un peu de mal
Chaque chanson récente a **deux pistes** : l'instrumental et la voix du chanteur isolée par Demucs (la « voix guide »). Sur la TV, les deux pistes sont lues **en même temps**, au même départ, et la voix est dosée par la jauge **Voix guide** :
- **Réglages → Voix guide** sur n'importe quel téléphone : une jauge de **0 à 100 %** (0 par défaut = instrumental seul, comme avant ; 10 % = la voix s'entend doucement derrière ; 100 % = voix à fond). Le pourcentage s'affiche à côté de la jauge.
- Le dosage tient compte du **volume de la TV** : à 10 % avec le volume à 50 %, la voix est à 5 % du maximum. Il s'applique **tout de suite**, même au milieu d'une chanson ou de la soirée.
- Le réglage est **partagé** : celui qui bouge la jauge met la TV à jour, et tous les autres téléphones de la soirée voient la nouvelle valeur. Il reste mémorisé sur la TV et sur le téléphone.
- **Écouter un essai** joue 7 secondes de l'instrumental et de la voix, au niveau choisi, directement sur le téléphone (si une chanson avec voix guide est dans la bibliothèque).
- Une chanson **sans piste voix** (les anciennes, importées avant cette version) reste lisible normalement : la jauge ne fait simplement rien pour elle, sans erreur. La TV l'indique dans les Réglages : « « titre » n'a pas de piste voix ».
- **Moteur audio de la TV (Samsung/Tizen)** : deux modes selon la jauge « Voix guide ».
  - **Jauge voix à 0 % (par défaut)** : l'instrumental est lu directement par un seul élément `<audio>` (fichier de la release `library`). Aucun décodage, presque aucune mémoire : la musique démarre en moins d'une seconde (mesuré ~0,8–1 s en Tizen simulé avec CPU bridé ×6) et la lecture reste fluide. La limite Tizen d'une seule piste à la fois n'est pas touchée (un seul flux).
  - **Jauge voix > 0 % et piste voix disponible** : l'instrumental **et** la voix guide passent par le **même moteur Web Audio**, dans le même `AudioContext` : les deux pistes (`<id>.mp3` et `<id>.vocals.mp3`, servies avec CORS depuis la branche `audio`) sont téléchargées puis décodées en `AudioBuffer` et lues par deux `AudioBufferSourceNode`. La musique démarre tout de suite en **pré-roll média** (lecture directe de l'instrumental) pendant que le Web Audio décode l'instrumental et la voix ; dès que l'instrumental est prêt, la musique bascule dans le Web Audio à la position courante (continuité, même sans la voix), puis la voix se décode et rejoint la musique à la position exacte. Sur Tizen, les pistes sont décodées en **mono** (deux fois moins de mémoire, ~50 Mo par piste de 5 min) au débit natif **44,1 kHz** pour ne pas rééchantillonner au décodage. Sur **Fire TV (Silk)**, le contexte est aussi en **44,1 kHz** (comme les MP3), l'instrumental et la voix se décodent **en parallèle** (la voix n'attend plus la fin du décodage de l'instrumental) et la voix guide est décodée en **mono** ; l'instrumental reste en stéréo. Si la chanson n'a pas pu être préparée à l'avance, la musique démarre quand même en pré-roll média pendant le décodage, puis la voix rejoint la musique dès que les deux pistes sont prêtes. Si la jauge monte en cours de chanson, la TV bascule à chaud du média vers le Web Audio à la position courante, sans couper la musique ; si elle redescend à 0 %, le morceau continue en Web Audio et le suivant repart en média rapide.
  - **Préparation à l'avance (Fire TV et navigateurs récents, hors Tizen)** : pendant qu'une chanson joue en Web Audio, la **chanson suivante** de la file est téléchargée et **décodée entièrement à l'avance** (instrumental + voix, en parallèle) et gardée en mémoire. Au décompte « Au tour de … » (ou dès que la suivante est connue), elle est déjà prête : à son lancement, musique et voix démarrent **ensemble et tout de suite** (sans pré-roll ni attente de décodage). Une chanson ajoutée juste avant son tour profite aussi des 3 secondes du décompte. Pour la toute première chanson (ou un « Lancer maintenant » sans préparation), le décodage parallèle réduit l'attente et la musique démarre tout de suite en pré-roll média. Sur Tizen, ce décodage à l'avance n'est pas activé (mémoire limitée) : seul le préchargement compressé dans le cache reste actif.
  - **Cache et préchargement** : les MP3 Web Audio sont mis en cache (Cache API, 16 entrées max, écriture différée après démarrage pour ne pas ralentir le décodage) ; en Web Audio, la chanson suivante de la file est préchargée en arrière-plan dans le cache (sur Tizen). Une chanson déjà vue redémarre sans réseau (mesuré ~1,8 s pour le premier son en Tizen bridé ×6, contre ~4,8 s avant).
  - La jauge ne change que le gain de la voix. L'alignement est planifié sur l'horloge du contexte ; la vitesse de la voix reste fixe à **1.000** (aucun pompage). Si un écart dépasse **45 ms**, un seul **fondu croisé court de 60 ms** recale la voix (2 s minimum entre deux, 12 max par chanson) ; en lecture normale il n'y en a aucun. **Réglages → Décalage de la voix guide** (−800 à +800 ms, positif = voix plus tard) compense un éventuel écart constant par un fondu croisé immédiat.
  - **Fluidité Tizen** : les paroles et la barre de progression ne se mettent à jour que 10 fois par seconde au maximum (plus de re-rendu React à 60 images/s), la barre utilise `transform: scaleX`, les fonds sont statiques sans flou GPU ni animations continues, les transitions se limitent à `transform`/`opacity`. Les tampons de la chanson précédente sont libérés, la voix n'est décodée que si la jauge est > 0 %, le diagnostic ne se rafraîchit que lorsqu'il est ouvert (1,2 s) et le suivi de synchronisation tourne toutes les 500 ms.
  - Le **Diagnostic** (bouton en bas de l'écran TV ou touche **0** / **d**) affiche : contexte et fréquence, **moteur audio** (média TV rapide ou même moteur Web Audio mono/stéréo), **démarrage** (temps jusqu'à la musique et jusqu'à la voix, lectures en cache), **temps pistes** (taille en Mo, durée de téléchargement, durée de décodage de la musique et de la voix, avec la mention « préparée à l'avance »), **préparation** (titre de la chanson suivante et son état : en cours / prête), piste voix, lecture voix, gain, écart voix/musique estimé, latence de sortie, recalages et vitesse. Les traces restent dans la console, préfixées `[karaoke-tv]`.
- Pour obtenir la piste voix sur les 24 chansons existantes : lancer **Actions → Reconstruire depuis YouTube Music** (le workflow republie l'instrumental **et** la voix). Les nouvelles chansons préparées avec le jeton ou **Ajouter une chanson** ont la voix guide automatiquement.

### Décalage des paroles
Un petit décalage peut rester entre les paroles et la musique (version légèrement différente, temps de réponse de la TV).
- **Réglages → Décalage des paroles** sur n'importe quel téléphone : de **−2 s à +2 s**, par pas de **0,1 s**.
- **−** (paroles plus tôt) si les paroles s'allument trop tard ; **+** (paroles plus tard) si elles s'allument trop tôt. La valeur s'affiche à côté de la jauge.
- Le réglage est **partagé** comme le volume et la voix guide : il s'applique tout de suite sur la TV et tous les téléphones de la soirée voient la même valeur.
- **Remettre à 0 s** annule le décalage. Le réglage est mémorisé sur la TV et sur le téléphone.

### Décalage de la voix guide
Si un léger décalage constant restait entre la voix guide et l'instrumental sur une TV (par exemple parce que la sortie audio de la TV a un retard imprévu), il se rattrape sans toucher aux chansons :
- **Réglages → Décalage de la voix guide** sur n'importe quel téléphone : de **−800 ms à +800 ms**, par pas de **10 ms** (0 par défaut).
- **+** retarde la voix (si elle s'entend trop tôt), **−** l'avance (si elle s'entend trop tard). La valeur s'affiche à côté de la jauge et la TV la reçoit immédiatement par un fondu croisé court.
- **Remettre à 0 ms** annule la compensation. Le réglage est partagé et mémorisé sur la TV et sur le téléphone ; le Diagnostic TV affiche « compensation manuelle +X ms ».

### Sur l'écran TV
- La page est prévue pour une TV Samsung ou une Fire TV (Silk) : sur Fire TV, le contexte Web Audio est en 44,1 kHz, l'instrumental reste en stéréo, la voix guide est décodée en mono, et la chanson suivante est préparée à l'avance (téléchargée et décodée pendant la chanson en cours) pour que musique et voix démarrent ensemble.
- Pendant une chanson : le titre et l'artiste en haut, le prénom du chanteur, les **paroles mot à mot** (le mot en cours s'allume, la ligne suivante est annoncée), la barre de progression, et en bas à droite **la chanson suivante**. Les paroles sont rechargées dès qu'une chanson est reconstruite (jamais de vieilles paroles en cache). Fond animé aux couleurs de la chanson. La voix guide (si présente) est jouée en même temps que l'instrumental, calée sur le même temps ; le reste de l'écran ne change pas.
- Quand la file est vide : QR code + code de la soirée pour que les téléphones rejoignent.
- Sans paroles synchronisées : l'instrumental défile avec le titre (ou les paroles seules si la source n'a que le texte).

---

## 2. Comment ça marche (et pourquoi c'est gratuit)

On ne lit pas YouTube en direct (les pubs s'incrusteraient). Chaque chanson est fabriquée **une seule fois** par GitHub Actions (gratuit) :

1. **Source audio : catalogue YouTube Music uniquement (version studio officielle).** Avec le secret `YT_COOKIES` (cookies d'un navigateur connecté à YouTube, voir § 3), la recherche interroge **YouTube Music**, récupère pour chaque candidat l'artiste, l'album, le titre et la durée, puis n'accepte que : chaîne officielle de l'artiste, label, ou chaîne « Artiste - Topic » ; titre exact ; durée à ±5 secondes de la version studio attendue. Le nom de la chaîne doit correspondre à l'artiste demandé (ou à son label) : les uploads de fans, compilations, chaînes de reprises, vidéos « paroles » tierces, remixes, lives, versions film, versions 2019 et autres réenregistrements sont refusés. **Aucun repli sur YouTube classique ni sur SoundCloud** : si aucune version officielle ne correspond, la chanson garde sa version actuelle et est marquée **« à fournir »** dans `library/index.json` (`needsOfficialSource: true`, `officialSourceStatus: "a_fournir"`) et `library/status/<id>.json`. Un **lien fourni à la main** (YouTube Music ou YouTube) est prioritaire : il reconstruit exactement cette vidéo, sans recherche automatique. Le job installe aussi le fournisseur **gratuit et open source de jeton PO token `bgutil-ytdlp-pot-provider`** (plugin yt-dlp + serveur Node local sur `127.0.0.1:4416`) : sans ce jeton, YouTube peut ne renvoyer que des storyboards sans flux audio depuis une adresse IP de datacenter, même avec des cookies valides. Les erreurs distinguent désormais un jeton PO token absent/refusé d'un problème de cookies `YT_COOKIES`.
2. **Séparation voix / instrumental** avec **Demucs** (modèle `htdemucs`) : on garde l'instrumental **et** la piste voix (voix guide, encodée à part en MP3 128 kbit/s ; elle a exactement la même durée et le même départ que l'instrumental).
3. **Paroles synchronisées** depuis **LRCLIB** (gratuit, sans compte), avec **secours gratuit lrc.red** (`https://lrc.red/`, API publique sans clé, créditée dans ce README) quand LRCLIB n'a pas de mot-à-mot qui colle à la durée de l'audio. La recherche LRCLIB élargit aux albums proches de la durée, à l'artiste réel de l'audio (chaîne « Artiste - Topic ») et à la durée exacte ; on choisit l'entrée **dont la durée est la plus proche de l'audio (écart max ~2 s, tolérance 2,5 s pour les métadonnées arrondies)** : elle **préfère toujours le mot-à-mot** (LRCLIB d'abord, puis lrc.red) quand il colle à la durée, sinon une entrée ligne par ligne dont les horaires de la première et de la dernière ligne tombent dans la durée réelle de la chanson. lrc.red est interrogé par titre (et artiste + titre, 2 pages max, User-Agent identifiable) puis via ses fichiers `.lyricsfile.yaml` / `.lrc` (mêmes lignes et mots que LRCLIB). Une entrée lrc.red sans horaires (`sync: none`) n'est jamais utilisée à la place de paroles synchronisées. Les syllabes du mot-à-mot sont regroupées en mots entiers. Si aucun fournisseur n'a de mot-à-mot, les mots sont estimés à partir des horaires de chaque ligne ; sinon les paroles texte simple ; sinon rien.
4. **Publication** : l'instrumental (`<id>.mp3`) et la voix guide (`<id>.vocals.mp3`) sont stockés dans la release GitHub `library` et copiés dans la branche `audio` (servie avec CORS pour la lecture TV en Web Audio), les paroles dans `library/lyrics/`, et la chanson est ajoutée à `library/index.json` (champ `hasVocals` = `true` quand la voix guide existe). L'application n'a pas besoin d'être reconstruite pour voir la nouvelle chanson.

Tout est stocké dans ce dépôt public :
- `library/index.json` : la liste des chansons disponibles.
- `library/lyrics/<id>.json` : les paroles (mots et horaires).
- `library/status/<id>.json` : l'état de préparation (en cours / prête / erreur).
- Release **library** : les instrumentaux `<id>.mp3`.

La synchronisation téléphone ↔ TV passe par des serveurs **MQTT publics gratuits** (EMQX et HiveMQ), sans compte. La TV est la référence : elle garde l'état de la soirée (file, lecture, volume, historique) et le republie ; les téléphones envoient des commandes.

---

## 3. Ajouter des chansons à la bibliothèque

### Facile : depuis le téléphone, avec un jeton GitHub (facultatif, une fois)
Sans jeton, tout fonctionne (file, lecture, favoris, playlists…) **sauf** le lancement automatique des nouvelles chansons : la demande reste « en attente » jusqu'à ce qu'un appareil administrateur soit ouvert.

Pour que ton téléphone (ou ton PC) soit administrateur :
1. Sur GitHub (connecté à ton compte), va dans **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. **Token name** : `karaoke-maison` — **Expiration** : 1 an (ou plus).
3. **Repository access** : *Only select repositories* → `Fifoudu388/karaoke-maison`.
4. **Permissions → Repository permissions** : **Actions : Read and write** (c'est tout ; Contents reste en lecture).
5. **Generate token**, copie-le (`github_pat_…`).
6. Dans l'application : **Réglages → Jeton GitHub**, colle-le, **Enregistrer**. Le badge passe à « administrateur ».

Ensuite, quand une chanson est demandée (par toi ou par quelqu'un d'autre via son téléphone), ton appareil administrateur ouvert lance tout seul la préparation sur GitHub Actions. La TV affiche « Préparation en cours » puis lance la chanson dès qu'elle est prête (compte 2 à 6 minutes). En cas d'erreur, la demande passe en erreur avec le message et un bouton **Réessayer**.

### À la main : depuis GitHub, sans jeton (un ou plusieurs liens à la fois)
Onglet **Actions** du dépôt → **Ajouter une chanson** → **Run workflow** : colle dans `query` **un ou plusieurs liens YouTube Music ou YouTube**, un par ligne (ou séparés par des espaces, des virgules ou des points-virgules), puis lance le workflow. **C'est le seul champ obligatoire** : l'identifiant unique (`artiste-titre`, suffixé `-2`, `-3`… s'il existe déjà dans la bibliothèque ou la release), le titre et l'artiste sont déduits automatiquement de chaque lien. Les champs `id`, `title` et `artist` restent facultatifs et ne s'appliquent que s'il y a un seul lien.

Les liens sont traités **l'un après l'autre, chacun son tour, dans le même run** : les outils (yt-dlp, Demucs) sont installés une seule fois, puis chaque lien est préparé et publié avant de passer au suivant. Chaque lien a son état dans la file d'ajouts :
- **En attente** : le lien est dans la file, pas encore commencé.
- **En cours** : préparation en cours (téléchargement, séparation de la voix, paroles, publication).
- **Prêt** : la chanson est dans la bibliothèque (≈ 2 à 6 minutes par lien).
- **Échec** : le lien n'a pas pu être préparé (lien invalide, privé, cookies expirés…). Le message d'erreur est affiché et le lien suivant continue quand même.
- **Déjà présente** : la chanson est déjà dans la bibliothèque (même lien ou même titre + artiste) ; elle n'est pas retéléchargée.
- **Doublon** : le même lien apparaît plusieurs fois dans le lot ; seule la première occurrence est traitée.

La file est enregistrée dans `library/add-queue.json` (les 72 dernières heures, 40 derniers ajouts terminés + les ajouts en cours). Elle est visible dans l'application : carte **File d'ajouts** en haut de **Chercher** et dans **File d'attente**, avec l'état de chaque lien et un bouton pour actualiser. La chanson apparaît aussi dans la bibliothèque dès que son état est **Prêt** (rechargement automatique).

**Durée et limite GitHub** : chaque lien prend 2 à 6 minutes. Un run dure au maximum 6 heures (limite GitHub) ; le script s'arrête proprement au bout de **320 minutes** et marque les liens non traités en **Échec** avec « limite de temps du run atteinte ». Pour un gros lot, découpe en plusieurs runs (par exemple 10 à 15 liens par run). Un run commencé peut être annulé : les liens déjà prêts restent dans la bibliothèque, et les liens restés **En attente** peuvent être relancés dans un nouveau run (colle-les à nouveau) ou retirés par le prochain lot.

L'onglet **Actions** permet aussi de suivre chaque étape dans le journal et de lire les erreurs détaillées.

### Importer la sélection de départ
Onglet **Actions** → **Importer la sélection de départ** → **Run workflow** : `start` (index de départ, 0 pour commencer) et `count` (nombre de chansons, 6 par défaut). La liste des 24 classiques (français et internationaux) est dans `scripts/seed_songs.json`. Les chansons déjà présentes sont ignorées ; les échecs sont listés dans le journal du run.

### YouTube Music : le secret `YT_COOKIES` (recommandé, une seule étape pour toi)
Depuis les serveurs GitHub, YouTube répond « Sign in to confirm you're not a bot » à toutes les méthodes publiques (yt-dlp à jour, tous les clients de lecture, jeton PO, instances Invidious/Piped : testé, rien ne passe sans cookies). Pour avoir les **vraies versions studio de YouTube Music**, il faut donc donner à GitHub les cookies de ton navigateur. C'est gratuit et ça se fait en 3 minutes depuis ton PC Windows, sans terminal :

1. Sur ton PC Windows, dans Chrome, Edge ou Firefox, installe l'extension **« Get cookies.txt LOCALLY »** (magasin d'extensions du navigateur).
2. Ouvre `https://www.youtube.com` et connecte-toi à ton compte Google (un compte secondaire suffit).
3. Clique sur l'icône de l'extension → **Export** (format Netscape) → le fichier `cookies.txt` est téléchargé.
4. Dans GitHub, ouvre le dépôt `Fifoudu388/karaoke-maison` → **Settings → Secrets and variables → Actions → New repository secret**.
   - **Name** : `YT_COOKIES`
   - **Secret** : ouvre `cookies.txt` avec le Bloc-notes, copie **tout** le contenu, colle-le ici → **Add secret**.

Ensuite, chaque chanson demandée (depuis le téléphone avec le jeton, ou via **Actions → Ajouter une chanson**) est prise sur **YouTube Music** en version officielle. Si les cookies sont expirés, la demande passe en erreur avec un message qui le dit : il suffit de refaire les étapes 2 à 4. Ne partage jamais ce secret ni le fichier `cookies.txt` (c'est l'accès à ton compte YouTube) ; tu peux supprimer le secret à tout moment depuis la même page.

Tant qu'aucun secret `YT_COOKIES` n'est configuré, la recherche YouTube Music ne peut pas lire les métadonnées des vidéos : la chanson n'est pas publiée. Ajoute `YT_COOKIES` puis relance. C'est volontaire : mieux vaut aucune chanson qu'un upload de fan ou un remix.

### Refaire les 24 chansons existantes depuis YouTube Music
Une fois le secret `YT_COOKIES` en place :
1. Onglet **Actions** du dépôt → **Reconstruire depuis YouTube Music** → **Run workflow**.
2. Laisse `start` à `0` et `count` à `0` pour refaire les 24 chansons d'un coup (environ 30 à 45 minutes), ou découpe en lots : `start` `0` `count` `6`, puis `6`, `12`, `18` (chaque lot prend 8 à 12 minutes). Tu peux aussi viser des titres précis avec le champ `ids` (ex. `toto-africa,indochine-laventurier`).
3. Chaque chanson reconstruite remplace l'ancien MP3 (même identifiant, mêmes paroles si elles collent à la nouvelle durée), republie **l'instrumental et la voix guide** (`<id>.vocals.mp3`, champ `hasVocals` dans `library/index.json`), est reprise dans `library/index.json` (champ `source` = `YouTube Music`, avec le titre et la chaîne d'origine), et son état est écrit dans `library/status/<id>.json`. Si aucune version officielle n'est trouvée, la chanson n'est pas modifiée : elle est marquée **« à fournir »** (`needsOfficialSource`, `officialSourceStatus: "a_fournir"`, raison dans `needsOfficialReason`) et listée à la fin du run. Un échec technique n'arrête pas le lot : il est listé et marqué `error`.
4. **Donner un lien YouTube Music pour un titre « à fournir »** : relance **Reconstruire depuis YouTube Music** avec le champ `ids` (ex. `abba-dancing-queen`) et le champ `urls` au format `abba-dancing-queen=https://music.youtube.com/watch?v=...` (un par ligne ou séparés par des virgules). Un lien fourni est prioritaire et reconstruit exactement cette vidéo, sans recherche automatique. Si `ids` est vide et `urls` est rempli, seuls les titres présents dans `urls` sont reconstruits.
5. La bibliothèque se met à jour toute seule côté application : recharge simplement la page du téléphone.

---

## 4. Ce qui reste à tester à la maison

- **TV Samsung** : ouverture de `https://fifoudu388.github.io/karaoke-maison/#/tv` dans le navigateur de la TV, autorisation du son après **Démarrer**, plein écran, fluidité des animations et synchronisation des paroles avec le son. Les navigateurs de TV sont plus lents qu'un ordinateur : si ça saccade, la qualité audio reste la même, seules les animations ralentissent.
- **Fire TV (Silk)** : ouverture de `https://fifoudu388.github.io/karaoke-maison/#/tv` dans Silk, **OK** sur Démarrer, plein écran, puis essai de la télécommande : OK lecture/pause, ◀ recommencer, ▶ suivante, ▲▼ volume, Retour pour fermer le diagnostic, et touches média si Silk les transmet. **Voix guide** : mets la jauge au-dessus de 0 %, mets au moins deux chansons avec voix dans la file, puis ouvre le Diagnostic. Pendant la première chanson, « Préparation » doit passer à « prête (musique + voix) » ; à la chanson suivante, « Démarrage » doit afficher musique et voix à quelques dizaines de ms l'une de l'autre (voix quasi immédiate) et « Lecture voix » doit rester à 1 démarrage de source. Pour la toute première chanson sans préparation, la voix peut arriver après la musique : « Temps pistes » indique alors la taille, le téléchargement et le décodage de chaque piste. À vérifier aussi sur la vraie Fire TV : le son, la synchronisation des paroles et le comportement exact des touches (Silk peut renvoyer des codes différents selon la version de Fire OS).
- **iPhone** : ouvrir l'adresse dans Safari, la mettre sur l'écran d'accueil (icône karaoké), rejoindre avec le code / QR et vérifier que la TV réagit bien en direct.
- **Synchronisation réelle** : téléphone en 4G/5G ou Wi-Fi et TV sur le Wi-Fi de la maison (les deux passent par Internet, pas besoin d'être sur le même réseau… mais le Wi-Fi de la TV doit avoir Internet).
- **Reconstruction depuis YouTube Music (l'étape importante)** : ajoute d'abord le secret `YT_COOKIES` (§ 3), puis lance **Actions → Reconstruire depuis YouTube Music**. Les 24 chansons existantes (dont « Africa », qui était un remix SoundCloud) sont remplacées par les versions studio officielles de YouTube Music, avec les mêmes identifiants. Vérifie ensuite sur le téléphone que « Africa » dure bien ≈ 4 min 55, puis contrôle 3 ou 4 autres titres (le champ `source` de `library/index.json` indique `YouTube Music`).
- **Lecture audio et mot-à-mot** : la bibliothèque contient 24 classiques prêts à chanter (21 en mot-à-mot, 3 en paroles ligne par ligne avec mot-à-mot estimé : Claude François, Tryo et Partenaire Particulier). Lance une chanson depuis le téléphone et vérifie sur la TV que le son sort, que les paroles défilent en rythme et que le chanteur s'affiche.
- **Ajout d'une nouvelle chanson** : demande par exemple « Goldman – Quand la musique est bonne » depuis le téléphone avec le jeton GitHub (voir § 3) et vérifie qu'elle se prépare puis se lance toute seule (2 à 8 minutes). Le journal (onglet Actions) doit indiquer la version retenue (chaîne « Artiste - Topic », durée).
- **Paroles et décalage sur la TV Samsung** : avec « Africa » reconstruite, vérifie que chaque mot s'allume au bon moment (par exemple « echoing » vers 0:32, « whispers » vers 0:36), que la pause puis la reprise gardent le bon mot, et qu'un changement de chanson recharge bien les paroles. Ouvre **Réglages → Décalage des paroles**, mets par exemple +1,0 s : les paroles doivent s'afficher plus tard sur la TV ; vérifie qu'un deuxième téléphone voit la même valeur, puis remets à 0 s.
- **Voix guide sur la TV Samsung** : après la reconstruction depuis YouTube Music (ou avec une nouvelle chanson), lance une chanson avec voix guide depuis le téléphone. Sur la TV, si un bouton **« Activer la voix guide »** apparaît, appuie dessus avec la télécommande. Ouvre **Réglages → Voix guide** sur le téléphone : le message de la carte doit indiquer que la voix fonctionne (pas de message grisé). Mets par exemple 10 % puis 30 % en bougeant la jauge : la voix doit s'entendre doucement derrière l'instrumental, bien calée sur le même temps (pas d'écho), **sans jamais arrêter ni figer la musique**. Vérifie que 0 % redonne l'instrumental seul, que la musique ne bouge pas quand tu déplaces la jauge plusieurs fois, que la pause puis reprise (bouton lecture/pause du téléphone) relance les deux, et que la chanson suivante repart avec la voix. Ouvre le **Diagnostic** en bas de l'écran TV (ou touche **0** / **d** de la télécommande) : tu dois voir le mélange Web Audio « running », la piste voix chargée, la lecture voix « en lecture » avec un écart voix/musique de quelques millisecondes (sous ~30 ms), une latence de sortie estimée, et un nombre de recalages qui peut monter doucement sans que la voix ne s'arrête (le nombre de démarrages de source doit rester à 1 pendant une chanson). Si la carte Réglages affiche un message gris « La TV n'a pas pu lire la piste voix… », note le détail affiché : c'est le diagnostic de la TV.
- **Veille** : le navigateur de la TV peut se mettre en veille ; garde la page ouverte pendant la soirée.

## 5. Limites connues

- **Séparation de la voix imparfaite** : Demucs retire bien la voix sur la plupart des titres, mais il peut rester des chœurs ou une voix résiduelle, et certains morceaux très compressés (live, reprises) sonnent moins bien. Ce n'est pas un vrai instrumental studio : c'est gratuit.
- **Source audio** : seul le catalogue YouTube Music est accepté (chaîne officielle de l'artiste, label ou « Artiste - Topic » ; titre exact ; durée studio). Il exige le secret `YT_COOKIES` depuis les serveurs GitHub (YouTube bloque les adresses des serveurs : testé avec yt-dlp à jour, tous les clients de lecture, le jeton PO et les instances Invidious/Piped publiques, aucun ne passe sans cookies). Les cookies expirent au bout de quelques semaines ou mois : il faut alors les réexporter et remplacer le secret. Depuis un datacenter, YouTube exige aussi un **jeton PO token** : les workflows lancent automatiquement le fournisseur gratuit `bgutil-ytdlp-pot-provider` (serveur Node local, port 4416). Si le message dit que le jeton PO token est absent ou refusé, ce n'est pas forcément `YT_COOKIES` : lis le détail dans le journal Actions. Aucun repli SoundCloud ni YouTube classique : si un titre n'a pas de version officielle dans Music, il est marqué **« à fournir »** et tu peux donner son lien YouTube Music via le champ `urls` du workflow de reconstruction.
- **Titres « à fournir »** : quelques classiques n'ont pas de version studio officielle dans le catalogue YouTube Music (ou seulement un upload de fan / une reprise / un live). Ils gardent leur audio actuel et sont marqués dans `library/index.json` (`needsOfficialSource: true`) ; le run de reconstruction les liste à la fin. Donne le lien YouTube Music exact via `urls` pour les remplacer par la bonne version.
- **Paroles** : issues de LRCLIB, avec secours lrc.red, parfois absentes, incomplètes ou approximatives. Le mot-à-mot est exact quand le fournisseur le donne pour une entrée qui colle à la durée de l'audio (±2 s environ), sinon il est **estimé** à partir des horaires de ligne (répartition proportionnelle à la longueur des mots) : c'est fluide, mais pas au centième de seconde. Un petit décalage résiduel se rattrape avec **Réglages → Décalage des paroles**. Les chansons reconstruites pendant qu'un ancien run de reconstruction tournait peuvent avoir gardé une entrée ligne par ligne : relancer **Actions → Reconstruire depuis YouTube Music** (ou la chanson seule via `ids`) remet les paroles à jour avec le nouveau choix. Les fournisseurs de paroles sont gratuits et sans carte : LRCLIB et lrc.red (API publique, financée par dons ; merci à lrc.red pour ce service).
- **Délai de préparation** : chaque nouvelle chanson prend 2 à 6 minutes (téléchargement + Demucs + envoi). Pas de lecture immédiate d'une chanson inconnue. Un lot de plusieurs liens est traité l'un après l'autre dans le même run : compte 2 à 6 minutes par lien, et la limite GitHub de 6 h par run (le script coupe proprement à 320 minutes, les liens restants sont marqués en échec « limite de temps » et à relancer dans un nouveau run).
- **Voix guide** : c'est la voix isolée par Demucs, pas l'enregistrement original complet : sur certains titres elle contient des chœurs ou des résidus d'instruments, et à 100 % le rendu est moins fidèle qu'un vrai duo. À 0 %, rien ne change par rapport à avant (instrumental seul). Les chansons importées avant cette version n'ont pas de piste voix tant qu'elles n'ont pas été reconstruites (**Actions → Reconstruire depuis YouTube Music**) ; la jauge ne fait alors rien pour elles, sans erreur.
- **File d'attente partagée par la soirée** : l'état vit sur la TV. Si la TV est fermée, la file et la soirée s'arrêtent ; le Dashboard affiche « TV hors ligne ». Rouvrir la TV avec la même soirée (même code tant que le navigateur se souvient de la soirée) suffit.
- **Serveurs MQTT publics** : gratuits et sans compte, donc parfois un peu lents (une commande met en général moins d'une seconde) et sans garantie de disponibilité. Deux serveurs sont utilisés en parallèle pour limiter le risque.
- **Stockage** : les MP3 sont dans la release `library` : l'instrumental (`<id>.mp3`, environ 3 à 5 Mo) et la voix guide (`<id>.vocals.mp3`, environ 1 Mo). GitHub gratuit convient pour des centaines de chansons ; au-delà, il faudra un autre stockage.
- **Droits des œuvres** : les fichiers téléchargés restent dans un dépôt public. Pour un usage familial privé, le plus simple est de garder le dépôt privé (Settings → General → Change visibility → Private : GitHub Pages reste public, mais la bibliothèque et les MP3 deviennent privés, l'application ne pourra plus les lire sans adaptation).

## 6. Dépannage

- **« TV hors ligne » sur le téléphone** : la TV a mis la page en pause ou perdu Internet. Recharge la page TV (`#/tv`), le code de la soirée est normalement le même.
- **Pas de son sur la TV** : appuie sur **Démarrer** sur la page TV (le navigateur exige un geste), vérifie le volume de la TV et celui du lecteur du téléphone.
- **La voix guide ne s'entend pas** : vérifie que la jauge **Réglages → Voix guide** est au-dessus de 0 % et que le volume de la TV n'est pas à zéro (la voix est à « volume TV × pourcentage »). Si la chanson est une ancienne sans piste voix, les Réglages l'indiquent : il faut reconstruire la bibliothèque depuis YouTube Music pour obtenir la voix guide. **Sur une TV Samsung** : recharge la page TV après la mise à jour (la TV garde l'ancienne page en cache), puis relance une chanson avec voix guide. Si un bouton **« Activer la voix guide »** s'affiche sur la TV, appuie dessus avec la télécommande. Ouvre le **Diagnostic** sur l'écran TV (bouton en bas ou touche **0** / **d**) : il indique l'état du mélange (contexte, moteur audio — média TV rapide à 0 % ou Web Audio commun instrumental + voix —, temps de démarrage musique/voix et lectures en cache, temps pistes — taille, téléchargement et décodage de la musique et de la voix, mention « préparée à l'avance » —, préparation de la chanson suivante, piste voix chargée ou erreur, lecture voix et démarrages de source, gain, écart voix/musique estimé en millisecondes, latence de sortie, recalages par fondu croisé et vitesse de la voix). **Si la voix arrive encore en retard sur la Fire TV** : regarde « Temps pistes » (un décodage très long explique l'attente), « Préparation » (doit être « prête » avant la fin de la chanson précédente) et « Démarrage » (voix proche de la musique si la suivante était préparée). Si un léger écart constant reste audible alors que le Diagnostic affiche ~0 ms, ajuste **Réglages → Décalage de la voix guide**. Si la carte **Réglages → Voix guide** sur le téléphone affiche « La TV n'a pas pu lire la piste voix… » (jauge grisée), la musique continue en instrumental seul et le détail du message + le diagnostic TV permettent de comprendre (Web Audio indisponible, piste voix inaccessible ou erreur de décodage).
- **La chanson demandée reste « en attente »** : aucun appareil administrateur n'est ouvert (voir § 3, jeton GitHub), ou il faut lancer **Ajouter une chanson** dans Actions.
- **Un lien de la File d'ajouts reste « En attente » ou « En cours »** : le run Actions est encore en cours (chaque lien attend son tour) ; s'il a été annulé, relance les liens restants dans un nouveau run. Si le run a dépassé 320 minutes, les liens non traités passent en **Échec** avec le message « limite de temps du run atteinte » : relance-les dans un run séparé.
- **La chanson demandée passe en erreur** : le message affiché sur le téléphone dit généralement quoi faire. S'il parle de `YT_COOKIES` ou de cookies expirés : refais l'export `cookies.txt` et remplace le secret (§ 3). S'il dit qu'aucune version ne correspond : ouvre l'onglet **Actions** du dépôt et lis le run *Ajouter une chanson* (étape « Préparer la chanson » : les candidats et les raisons de rejet y sont listés), puis **Réessayer** depuis le téléphone, ou donne un lien YouTube précis dans le champ requête.
- **« Africa » est encore un remix** : le secret `YT_COOKIES` n'était pas encore en place lors de l'import. Lance **Actions → Reconstruire depuis YouTube Music** (voir § 3).
- **Paroles décalées** : vérifie d'abord que la TV a rechargé la page après une reconstruction (les nouvelles paroles sont sinon rechargées seules au prochain lancement de la chanson). Pour un petit écart, ouvre **Réglages → Décalage des paroles** et ajuste par pas de 0,1 s : **+** si les paroles s'allument trop tôt, **−** si elles s'allument trop tard. Pour un gros écart, la chanson a peut-être été construite avec une autre version : relance **Actions → Reconstruire depuis YouTube Music** avec l'identifiant (`ids`) pour reprendre l'entrée LRCLIB ou lrc.red la plus proche de la durée réelle.

## 7. Pour aller plus loin (développement)

- Application : Vite + React + TypeScript (`src/`), MQTT (`src/lib/mqtt.ts`), écran TV (`src/tv/`), dashboard (`src/dashboard/`).
- Pipeline : `scripts/build_song.py` (source, paroles, séparation), `scripts/publish_song.py` (release + index), `scripts/status.py` (état), `scripts/add_batch.py` (file d'ajouts multi-liens : découpage, doublons, traitement l'un après l'autre, `library/add-queue.json`).
- Workflows : `.github/workflows/deploy.yml` (Pages), `add-song.yml` (un ou plusieurs liens, l'un après l'autre), `rebuild-library.yml` (refaire la bibliothèque depuis YouTube Music), `seed-library.yml` (sélection de départ).
- Variables facultatives à la construction (`VITE_BROKERS`, `VITE_LIBRARY_BASE`, `VITE_RELEASE_BASE`) pour utiliser d'autres serveurs MQTT ou un autre stockage.

Bonne soirée ! 🎶
