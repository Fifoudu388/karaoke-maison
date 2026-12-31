# Karaoké Maison 🎤

Le karaoké de la famille : **un téléphone pour choisir les chansons, la TV Samsung pour chanter**.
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

### Sur ton iPhone (ou n'importe quel téléphone)
1. Scanne le QR code affiché sur la TV, **ou** ouvre `https://fifoudu388.github.io/karaoke-maison/` et tape le code de la soirée.
2. Écris ton prénom → **Entrer dans la soirée**.
3. Cherche une chanson, appuie sur **+** pour l'ajouter à la file. Dès que la TV est libre, elle se lance toute seule.
4. Le lecteur en bas de l'écran contrôle la TV : lecture/pause, volume, chanson suivante.

Les autres personnes de la famille font pareil avec leur téléphone (même code ou même QR) : tout le monde partage la même file d'attente. Chaque chanson peut être associée à un chanteur (ton prénom, ou celui d'un autre).

### Dans le Dashboard
- **File d'attente** : ajouter, réordonner (↑ ↓), retirer (✕), **Chanter maintenant** (⚡), **Vider**, Demande en préparation. Onglet **Historique** : les chansons déjà passées, avec un bouton pour les remettre dans la file.
- **Chercher** : recherche instantanée dans toute la bibliothèque (titre ou artiste), tri par titre / artiste / récent, boutons ⚡ (chanter maintenant), + (ajouter), ♥ (favori), playlist.
- **Ajouter une chanson** (encadré violet en haut de la recherche) : demande une nouvelle chanson (artiste + titre, ou un lien YouTube / SoundCloud). La voix est retirée automatiquement, puis la chanson rejoint la bibliothèque et la file.
- **Favoris**, **Playlists** (créer, renommer, supprimer, ajouter les chansons une par une ou « Tout ajouter » à la file).
- **Soirée** : QR code et code à partager, lien à copier.
- **Réglages** : prénom, code de la soirée, jeton GitHub (facultatif, voir plus bas), test d'un son, conseils TV.

### Sur l'écran TV
- Pendant une chanson : le titre et l'artiste en haut, le prénom du chanteur, les **paroles mot à mot** (le mot en cours s'allume, la ligne suivante est annoncée), la barre de progression, et en bas à droite **la chanson suivante**. Fond animé aux couleurs de la chanson.
- Quand la file est vide : QR code + code de la soirée pour que les téléphones rejoignent.
- Sans paroles synchronisées : l'instrumental défile avec le titre (ou les paroles seules si la source n'a que le texte).

---

## 2. Comment ça marche (et pourquoi c'est gratuit)

On ne lit pas YouTube en direct (les pubs s'incrusteraient). Chaque chanson est fabriquée **une seule fois** par GitHub Actions (gratuit) :

1. **Source audio** : YouTube (si le secret `YT_COOKIES` est renseigné, voir plus bas), sinon URL fournie, sinon instances Invidious publiques, sinon **recherche SoundCloud** (choisie selon le titre, l'artiste et la durée attendue).
2. **Séparation voix / instrumental** avec **Demucs** (modèle `htdemucs`) : on garde l'instrumental.
3. **Paroles synchronisées** depuis **LRCLIB** (gratuit, sans compte). Si LRCLIB fournit le mot-à-mot, on l'utilise tel quel ; sinon les mots sont estimés à partir des horaires de chaque ligne ; sinon les paroles texte simple ; sinon rien.
4. **Publication** : le MP3 est stocké dans la release GitHub `library`, les paroles dans `library/lyrics/`, et la chanson est ajoutée à `library/index.json`. L'application n'a pas besoin d'être reconstruite pour voir la nouvelle chanson.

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

### À la main : depuis GitHub, sans jeton
Onglet **Actions** du dépôt → **Ajouter une chanson** → **Run workflow** :
- `id` : identifiant court sans espace ni accent (ex. `indochine-laventurier`) ;
- `title`, `artist` : titre et artiste ;
- `query` : `artiste titre` (recherche SoundCloud/YouTube) ou une URL.

La chanson apparaît dans l'application dès que la publication est finie (≈ 2 à 6 minutes). L'onglet **Actions** permet aussi de suivre chaque étape et de lire les erreurs.

### Importer la sélection de départ
Onglet **Actions** → **Importer la sélection de départ** → **Run workflow** : `start` (index de départ, 0 pour commencer) et `count` (nombre de chansons, 6 par défaut). La liste des 24 classiques (français et internationaux) est dans `scripts/seed_songs.json`. Les chansons déjà présentes sont ignorées ; les échecs sont listés dans le journal du run.

### Meilleure source : YouTube (facultatif)
Depuis un serveur GitHub, YouTube demande une preuve de connexion (« Sign in to confirm you're not a bot »). Sans cookie, l'application bascule sur SoundCloud (souvent très bien, parfois une cover ou une version live). Pour privilégier YouTube :
1. Exporte les cookies YouTube de ton navigateur avec une extension de type « Get cookies.txt LOCALLY » (format Netscape `cookies.txt`).
2. Dans le dépôt : **Settings → Secrets and variables → Actions → New repository secret** → nom `YT_COOKIES`, valeur = contenu du fichier.
3. Les préparations suivantes essaient YouTube en premier (qualité généralement supérieure). Secret facultatif : si YouTube bloque quand même, le repli SoundCloud fonctionne comme avant. Les cookies expirent au bout de quelques semaines/mois.

---

## 4. Ce qui reste à tester à la maison

- **TV Samsung** : ouverture de `https://fifoudu388.github.io/karaoke-maison/#/tv` dans le navigateur de la TV, autorisation du son après **Démarrer**, plein écran, fluidité des animations et synchronisation des paroles avec le son. Les navigateurs de TV sont plus lents qu'un ordinateur : si ça saccade, la qualité audio reste la même, seules les animations ralentissent.
- **iPhone** : ouvrir l'adresse dans Safari, la mettre sur l'écran d'accueil (icône karaoké), rejoindre avec le code / QR et vérifier que la TV réagit bien en direct.
- **Synchronisation réelle** : téléphone en 4G/5G ou Wi-Fi et TV sur le Wi-Fi de la maison (les deux passent par Internet, pas besoin d'être sur le même réseau… mais le Wi-Fi de la TV doit avoir Internet).
- **Lecture audio et mot-à-mot** : la bibliothèque contient déjà 24 classiques prêts à chanter (17 en mot-à-mot exact, 7 en paroles ligne par ligne avec mot-à-mot estimé). Lance une chanson depuis le téléphone et vérifie sur la TV que le son sort, que les paroles défilent en rythme et que le chanteur s'affiche.
- **Ajout d'une nouvelle chanson** : demande par exemple « Goldman – Quand la musique est bonne » depuis le téléphone avec le jeton GitHub (voir § 3) et vérifie qu'elle se prépare puis se lance toute seule (2 à 6 minutes).
- **Veille** : le navigateur de la TV peut se mettre en veille ; garde la page ouverte pendant la soirée.

## 5. Limites connues

- **Séparation de la voix imparfaite** : Demucs retire bien la voix sur la plupart des titres, mais il peut rester des chœurs ou une voix résiduelle, et certains morceaux très compressés (live, reprises) sonnent moins bien. Ce n'est pas un vrai instrumental studio : c'est gratuit.
- **Source audio variable** : sans `YT_COOKIES`, les chansons viennent souvent de SoundCloud (qualité variable, parfois une reprise ou une version live si la recherche ne trouve pas l'original). Les échecs sont signalés dans l'historique de la demande.
- **Paroles** : issues de LRCLIB, parfois absentes, incomplètes, mal calées ou approximatives. Le mot-à-mot est exact quand LRCLIB le fournit, sinon il est **estimé** à partir des horaires de ligne (répartition proportionnelle à la longueur des mots) : c'est fluide et agréable, mais pas au centième de seconde.
- **Délai de préparation** : chaque nouvelle chanson prend 2 à 6 minutes (téléchargement + Demucs + envoi). Pas de lecture immédiate d'une chanson inconnue.
- **Pas de voix guide** : seul l'instrumental est conservé, la TV ne chante pas à ta place.
- **File d'attente partagée par la soirée** : l'état vit sur la TV. Si la TV est fermée, la file et la soirée s'arrêtent ; le Dashboard affiche « TV hors ligne ». Rouvrir la TV avec la même soirée (même code tant que le navigateur se souvient de la soirée) suffit.
- **Serveurs MQTT publics** : gratuits et sans compte, donc parfois un peu lents (une commande met en général moins d'une seconde) et sans garantie de disponibilité. Deux serveurs sont utilisés en parallèle pour limiter le risque.
- **Stockage** : les MP3 sont dans la release `library` (environ 3 à 5 Mo par chanson). GitHub gratuit convient pour des centaines de chansons ; au-delà, il faudra un autre stockage.
- **Droits des œuvres** : les fichiers téléchargés restent dans un dépôt public. Pour un usage familial privé, le plus simple est de garder le dépôt privé (Settings → General → Change visibility → Private : GitHub Pages reste public, mais la bibliothèque et les MP3 deviennent privés, l'application ne pourra plus les lire sans adaptation).

## 6. Dépannage

- **« TV hors ligne » sur le téléphone** : la TV a mis la page en pause ou perdu Internet. Recharge la page TV (`#/tv`), le code de la soirée est normalement le même.
- **Pas de son sur la TV** : appuie sur **Démarrer** sur la page TV (le navigateur exige un geste), vérifie le volume de la TV et celui du lecteur du téléphone.
- **La chanson demandée reste « en attente »** : aucun appareil administrateur n'est ouvert (voir § 3, jeton GitHub), ou il faut lancer **Ajouter une chanson** dans Actions.
- **La chanson demandée passe en erreur** : ouvre l'onglet **Actions** du dépôt, regarde le run *Ajouter une chanson* en échec (étape « Préparer la chanson » pour la cause exacte : source introuvable, pas de paroles, etc.), puis **Réessayer** depuis le téléphone. Teste parfois avec un autre libellé (`artiste titre` plus précis) ou un lien YouTube/SoundCloud dans le champ requête.
- **Paroles décalées** : la source LRCLIB a choisi une autre version du morceau ; ce n'est pas réglable depuis l'application.

## 7. Pour aller plus loin (développement)

- Application : Vite + React + TypeScript (`src/`), MQTT (`src/lib/mqtt.ts`), écran TV (`src/tv/`), dashboard (`src/dashboard/`).
- Pipeline : `scripts/build_song.py` (source, paroles, séparation), `scripts/publish_song.py` (release + index), `scripts/status.py` (état).
- Workflows : `.github/workflows/deploy.yml` (Pages), `add-song.yml` (une chanson), `seed-library.yml` (sélection de départ).
- Variables facultatives à la construction (`VITE_BROKERS`, `VITE_LIBRARY_BASE`, `VITE_RELEASE_BASE`) pour utiliser d'autres serveurs MQTT ou un autre stockage.

Bonne soirée ! 🎶
