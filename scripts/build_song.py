#!/usr/bin/env python3
"""Construit l'instrumental et les paroles d'une chanson pour la bibliothèque karaoké.

Étapes :
  1. Cherche les paroles synchronisées en priorité sur l'API gratuite lrc.red
     (mot-à-mot ou ligne par ligne), avec repli sur LRCLIB (et la durée attendue)
     quand lrc.red n'a pas de mot-à-mot qui colle à la durée de l'audio.
  2. Télécharge l'audio uniquement dans le catalogue YouTube Music (yt-dlp,
     avec les cookies du secret YT_COOKIES s'ils sont fournis) : chaîne
     officielle de l'artiste, label ou chaîne « Artiste - Topic », titre exact
     et durée studio cohérente. Aucun repli sur YouTube classique, SoundCloud
     ou un upload de fan. Un lien YouTube Music / YouTube fourni à la main est
     prioritaire et reconstruit exactement cette vidéo, sans recherche.
  3. Sépare la voix avec Demucs (htdemucs), garde l'instrumental en MP3 et
     la piste voix (voix guide réglable sur la TV) en out/<id>.vocals.mp3.
  4. Écrit out/<id>.mp3, out/<id>.vocals.mp3 (si voix), out/<id>.json (paroles)
     et out/meta.json.

Variables d'environnement : SONG_ID, TITLE, ARTIST (facultatifs : déduits du lien QUERY
si vides), QUERY, OUT_DIR (défaut « out »), SOURCE_MODE (« auto » par défaut, ou
« youtube » : conservé pour compatibilité).
"""
from __future__ import annotations

import json
import math
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import yaml

import auto_align
from lyrics_quality import evaluate_lyrics, is_weak

UA = "KaraokeMaison/1.0 (https://github.com/Fifoudu388/karaoke-maison)"
# lrc.red demande un User-Agent qui identifie l'application et un lien de contact.
LRC_RED_UA = "KaraokeMaison/1.0 (https://fifoudu388.github.io/karaoke-maison; https://github.com/Fifoudu388/karaoke-maison)"
# Écart de durée toléré entre l'audio et une entrée de paroles (~2 s ; 2,5 s
# pour absorber les métadonnées arrondies, ex. 198 s contre 200,27 s).
LYRICS_MAX_MATCH = 2.5
WORK = Path("work")
OUT = Path(os.environ.get("OUT_DIR", "out"))


def log(*a):
    print(*a, flush=True)


def run(cmd, timeout=None, check=True, cwd=None):
    log("+", " ".join(str(c) for c in cmd))
    p = subprocess.run(
        [str(c) for c in cmd], capture_output=True, text=True, timeout=timeout, cwd=cwd
    )
    if p.stdout and p.stdout.strip():
        log(p.stdout[-2500:])
    if p.stderr and p.stderr.strip():
        print(p.stderr[-2500:], file=sys.stderr, flush=True)
    if check and p.returncode != 0:
        tail = ""
        if p.stderr and p.stderr.strip():
            lines = [l.strip() for l in p.stderr.strip().splitlines() if l.strip()]
            tail = " — " + " | ".join(lines[-2:])[:260]
        raise RuntimeError("commande échouée (%s) : %s%s" % (p.returncode, " ".join(str(c) for c in cmd[:4]), tail))
    return p


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def http_json(url, timeout=20, headers=None):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def http_text(url, timeout=20, headers=None):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/plain, */*", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


_LAST_YTDLP_ERROR = ""


def _pot_server_status() -> tuple[bool, str]:
    """Vérifie si le serveur local bgutil-ytdlp-pot-provider répond sur /ping."""
    url = os.environ.get("BGUTIL_POT_URL", "http://127.0.0.1:4416").rstrip("/") + "/ping"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=2) as r:
            body = r.read().decode("utf-8", "replace").strip()[:160]
        return True, f"serveur PO token joignable ({body})"
    except Exception as e:  # noqa: BLE001
        return False, f"serveur PO token injoignable sur {url} ({str(e)[:100]})"


def classify_ytdlp_error(stderr: str | None = None) -> str:
    """Transforme une erreur yt-dlp en message clair : cookies, jeton PO token ou vidéo."""
    text = (stderr if stderr is not None else _LAST_YTDLP_ERROR) or ""
    low = text.lower()
    pot_ok, pot_msg = _pot_server_status()
    if any(k in low for k in ("cookies are no longer valid", "rotated in the browser", "account cookies are no longer valid")):
        return (
            "YT_COOKIES invalides/expirés : YouTube indique explicitement que les cookies du compte ne "
            "sont plus valides (ils ont probablement été renouvelés dans le navigateur). Réexporte "
            "cookies.txt depuis le navigateur connecté, remplace le secret YT_COOKIES, puis relance. "
            "Le fournisseur PO token bgutil ne peut pas remplacer une session cookies invalide."
        )
    if any(k in low for k in ("not a bot", "sign in to confirm", "login_required")):
        if pot_ok:
            return (
                "Jeton PO token refusé ou adresse IP bloquée : YouTube refuse la lecture "
                "('Sign in to confirm you're not a bot') alors que "
                f"{pot_msg}. yt-dlp ne signale pas de cookies invalides ; le jeton PO token a été "
                "refusé par YouTube (ou l'IP du datacenter est bloquée avant l'étape jeton)."
            )
        return (
            "YouTube refuse la lecture ('Sign in to confirm you're not a bot') et "
            f"{pot_msg} : le jeton PO token est ABSENT. Vérifie que le plugin "
            "bgutil-ytdlp-pot-provider est installé dans yt-dlp et que son serveur Node tourne "
            "sur 127.0.0.1:4416."
        )
    if any(k in low for k in ("storyboard", "only images", "no video formats", "no audio formats", "requested format is not available")):
        if pot_ok:
            return (
                "YouTube ne renvoie que des images/storyboards sans flux audio alors que "
                f"{pot_msg} : le jeton PO token a été refusé ou l'adresse IP du datacenter est "
                "bloquée. Les cookies seuls ne suffisent pas."
            )
        return (
            "YouTube ne renvoie que des images/storyboards sans flux audio et "
            f"{pot_msg} : le jeton PO token est ABSENT. Installe et lance le serveur "
            "bgutil-ytdlp-pot-provider sur 127.0.0.1:4416."
        )
    if any(k in low for k in ("video unavailable", "private video", "has been removed", "not available in your country")):
        return "La vidéo est indisponible (privée, supprimée ou bloquée dans cette région)."
    if text.strip():
        return "Erreur yt-dlp : " + text.strip().splitlines()[-1][:350]
    return "Erreur yt-dlp inconnue (aucun détail)."


# ----------------------------------------------------------------------------
# Paroles (lrc.red prioritaire, puis LRCLIB, puis Lyrics.ovh)
# ----------------------------------------------------------------------------
def fetch_lyrics_candidates(title: str, artist: str, duration: float | None = None, seed=None, extra_artists=None):
    """Recherche LRCLIB en élargissant aux albums trouvés et aux artistes alternatifs.

    LRCLIB ne renvoie que 20 résultats par recherche (sans pagination) : une
    entrée mot-à-mot peut être plus loin dans les résultats (ex. Africa de Toto,
    id 3636036). On relance donc une recherche par album proche de la durée de
    l'audio, et une recherche exacte par durée (/api/get, ±2 s).
    ``extra_artists`` permet de chercher la chaîne réelle de l'audio (ex. une
    vidéo « - Topic » d'un cover) pour trouver la bonne entrée mot-à-mot.
    """
    cands = []
    seen = set()

    def add_all(items):
        for it in items or []:
            if not isinstance(it, dict):
                continue
            key = it.get("id") or (it.get("trackName"), it.get("artistName"), it.get("duration"))
            if key in seen:
                continue
            seen.add(key)
            cands.append(it)

    add_all(seed)
    if not seed:
        q = urllib.parse.urlencode({"track_name": title, "artist_name": artist})
        for url in (
            f"https://lrclib.net/api/search?{q}",
            "https://lrclib.net/api/search?" + urllib.parse.urlencode({"q": f"{artist} {title}"}),
        ):
            try:
                add_all(http_json(url))
            except Exception as e:  # noqa: BLE001
                log("LRCLIB échec:", url, e)
            time.sleep(0.25)
    # Artiste réel de l'audio (chaîne YouTube / Topic) s'il diffère de l'artiste demandé.
    for alt in extra_artists or []:
        if not alt or not title or norm(alt) == norm(artist):
            continue
        try:
            add_all(http_json("https://lrclib.net/api/search?" + urllib.parse.urlencode({
                "track_name": title, "artist_name": alt
            })))
        except Exception as e:  # noqa: BLE001
            log("LRCLIB échec (artiste audio):", alt, e)
        time.sleep(0.25)

    # Recherche par album : fait remonter les autres entrées du même album.
    albums: list[str] = []
    for c in cands:
        al = str(c.get("albumName") or "").strip()
        if not al or al.lower() == "null" or al in albums:
            continue
        if duration and c.get("duration"):
            try:
                if abs(float(c["duration"]) - float(duration)) > 5.0:
                    continue
            except (TypeError, ValueError):
                pass
        albums.append(al)
    for al in albums[:8]:
        try:
            add_all(http_json("https://lrclib.net/api/search?" + urllib.parse.urlencode(
                {"track_name": title, "artist_name": artist, "album_name": al}
            )))
        except Exception as e:  # noqa: BLE001
            log("LRCLIB échec (album):", al, e)
        time.sleep(0.25)

    # Recherche exacte par durée (LRCLIB accepte ±2 s autour de la durée).
    if duration and title and artist:
        try:
            add_all([http_json("https://lrclib.net/api/get?" + urllib.parse.urlencode(
                {"track_name": title, "artist_name": artist, "duration": round(float(duration), 2)}
            ))])
        except Exception:  # noqa: BLE001
            pass
    # On ne garde que les résultats qui contiennent au moins des paroles
    return [c for c in cands if c.get("syncedLyrics") or c.get("plainLyrics") or c.get("lyricsfile")]


def _lyrics_title_ok(hit_title: str, title: str) -> bool:
    """Titre strictement identique (accents/ponctuation ignorés) pour éviter les versions live/film/remix."""
    nt, ht = norm(title), norm(hit_title)
    if not nt or not ht:
        return False
    return ht == nt


def _lyrics_artist_ok(hit_artist: str, artist: str) -> bool:
    """L'artiste de l'entrée correspond-il (au moins un mot significatif commun) ?"""
    na, ha = norm(artist), norm(hit_artist)
    if not na or not ha:
        return False
    words = [w for w in na.split() if len(w) >= 2]
    if not words:
        return True
    return ha == na or any(re.search(r"(?<![a-z0-9])" + re.escape(w) + r"(?![a-z0-9])", ha) for w in words)


def fetch_lrcred_candidates(title: str, artist: str, duration: float | None = None):
    """Fournisseur de paroles par défaut, gratuit : lrc.red (API publique, sans clé).

    On interroge /search.json (par titre, puis artiste + titre, 2 pages max),
    on garde les entrées dont le titre correspond ET dont la durée colle à
    l'audio, puis on lit /s/<ISRC>.json (sync word/line/none) et
    /s/<ISRC>.lyricsfile.yaml (même format YAML que LRCLIB). Les entrées sans
    horaires (sync=none) sont ignorées : on préfère des lignes justes ou un
    mot-à-mot, jamais du texte brut à la place de paroles synchronisées.
    """
    if not title:
        return []
    queries = [title]
    if artist and norm(f"{artist} {title}") != norm(title):
        queries.append(f"{artist} {title}")
    hits = []
    seen = set()
    for q in queries:
        after = None
        for _page in range(2):
            params = {"q": q}
            if after:
                params["after"] = after
            try:
                data = http_json(
                    "https://lrc.red/search.json?" + urllib.parse.urlencode(params),
                    headers={"User-Agent": LRC_RED_UA},
                )
            except Exception as e:  # noqa: BLE001
                log("lrc.red échec (recherche):", q, e)
                break
            for h in data.get("hits") or []:
                if not isinstance(h, dict):
                    continue
                isrc = str(h.get("isrc") or "").strip()
                if not isrc or isrc in seen:
                    continue
                if not _lyrics_title_ok(h.get("title") or "", title):
                    continue
                seen.add(isrc)
                hits.append(h)
            after = data.get("next")
            if not after:
                break
            time.sleep(0.25)
        time.sleep(0.25)

    def hdiff(h):
        d = h.get("duration")
        if d is None or duration is None:
            return 99.0
        try:
            return abs(float(d) - float(duration))
        except (TypeError, ValueError):
            return 99.0

    if duration is not None:
        # Un peu de marge avant lecture des métadonnées ; le choix final applique LYRICS_MAX_MATCH.
        hits = [h for h in hits if hdiff(h) <= LYRICS_MAX_MATCH + 0.75]
    # Artiste identique d'abord ; un artiste translittéré (ex. ルノー pour Renaud) n'est
    # accepté que si la durée colle presque exactement (même enregistrement).
    hits.sort(key=lambda h: (0 if _lyrics_artist_ok(h.get("artist") or "", artist) else 1, hdiff(h)))
    out = []
    checked = 0
    for h in hits:
        if checked >= 8:
            break
        isrc = str(h.get("isrc") or "").strip()
        checked += 1
        try:
            meta = http_json(
                f"https://lrc.red/s/{isrc}.json",
                headers={"User-Agent": LRC_RED_UA},
            )
        except Exception as e:  # noqa: BLE001
            log("lrc.red échec (métadonnées):", isrc, e)
            meta = {}
        finally:
            time.sleep(0.25)
        sync = str(meta.get("sync") or "").lower()
        if sync not in ("word", "line"):
            continue
        meta_title = meta.get("title") or h.get("title") or ""
        if not _lyrics_title_ok(meta_title, title):
            continue
        dur = meta.get("duration") or h.get("duration")
        if duration is not None:
            try:
                d = abs(float(dur) - float(duration))
            except (TypeError, ValueError):
                continue
            if d > LYRICS_MAX_MATCH:
                continue
            art_ok = _lyrics_artist_ok(str(meta.get("artist") or h.get("artist") or ""), artist)
            if not art_ok and d > 0.35:
                log(f"lrc.red ignoré (artiste différent, durée à {d:.2f}s) : {isrc} {meta_title} — {meta.get('artist') or h.get('artist')}")
                continue
        lyricsfile = None
        synced = None
        try:
            lyricsfile = http_text(
                f"https://lrc.red/s/{isrc}.lyricsfile.yaml",
                headers={"User-Agent": LRC_RED_UA, "Accept": "application/yaml, text/plain, */*"},
            )
        except Exception:  # noqa: BLE001
            lyricsfile = None
        finally:
            time.sleep(0.25)
        if not lyricsfile:
            try:
                synced = http_text(
                    f"https://lrc.red/s/{isrc}.lrc",
                    headers={"User-Agent": LRC_RED_UA, "Accept": "text/plain, */*"},
                )
            except Exception as e:  # noqa: BLE001
                log("lrc.red échec (paroles):", isrc, e)
                synced = None
            finally:
                time.sleep(0.25)
        if not lyricsfile and not synced:
            continue
        out.append({
            "provider": "lrc.red",
            "isrc": isrc,
            "id": isrc,
            "trackName": meta.get("title") or h.get("title"),
            "artistName": meta.get("artist") or h.get("artist"),
            "albumName": meta.get("album") or h.get("album"),
            "duration": dur,
            "hasWordSync": sync == "word",
            "lyricsfile": lyricsfile,
            "syncedLyrics": None if lyricsfile else synced,
            "plainLyrics": "",
        })
        if len(out) >= 3:
            break
    log(f"lrc.red : {len(hits)} résultat(s) proche(s), {len(out)} entrée(s) synchronisée(s) retenue(s)")
    return out


def fetch_lyricsovh(title: str, artist: str, duration: float | None = None):
    """Dernier recours gratuit (sans clé) : paroles en texte simple, non synchronisées.

    Utilisé uniquement quand aucun fournisseur n'a de paroles synchronisées (ligne ou mot).
    """
    if not title or not artist:
        return []
    try:
        data = http_json(
            "https://api.lyrics.ovh/v1/" + urllib.parse.quote(artist) + "/" + urllib.parse.quote(title),
            timeout=15,
            headers={"Accept": "application/json"},
        )
    except Exception as e:  # noqa: BLE001
        log("lyrics.ovh échec:", title, e)
        return []
    text = str(data.get("lyrics") or "").strip()
    if not text:
        return []
    log("lyrics.ovh : paroles texte trouvées pour", title)
    return [
        {
            "provider": "lyrics.ovh",
            "id": f"lyrics.ovh:{norm(artist)}:{norm(title)}",
            "trackName": title,
            "artistName": artist,
            "duration": duration,
            "hasWordSync": False,
            "lyricsfile": None,
            "syncedLyrics": None,
            "plainLyrics": text,
        }
    ]


def parse_lyricsfile(text: str):
    """Transforme le fichier YAML mot-à-mot de LRCLIB en lignes normalisées."""
    data = yaml.safe_load(text) or {}
    lines = []
    for ln in data.get("lines") or []:
        if not isinstance(ln, dict):
            continue
        text_ = str(ln.get("text") or "").strip()
        if not text_:
            continue
        start = float(ln.get("start_ms") or 0) / 1000.0
        end = float(ln.get("end_ms") or 0) / 1000.0
        words = None
        if ln.get("words"):
            # LRCLIB découpe parfois les mots en syllabes (« e », « cho », « ing »).
            # On regroupe les fragments jusqu'à l'espace pour retrouver des mots
            # entiers, avec le début du premier fragment comme horaire.
            words = []
            buf = ""
            buf_start = None
            buf_end = None
            for w in ln["words"]:
                wt = str(w.get("text") or "")
                if not wt:
                    continue
                ws = float(w.get("start_ms") or 0) / 1000.0
                we = float(w.get("end_ms") or 0) / 1000.0
                if buf_start is None:
                    buf_start = ws
                buf += wt
                if we > 0:
                    buf_end = we
                if wt[-1:].isspace():
                    clean_w = buf.strip()
                    if clean_w and buf_start is not None:
                        words.append({"text": clean_w, "start": round(buf_start, 3), "end": round(buf_end if buf_end is not None else ws, 3)})
                    buf = ""
                    buf_start = None
                    buf_end = None
            clean_w = buf.strip()
            if clean_w and buf_start is not None:
                words.append({"text": clean_w, "start": round(buf_start, 3), "end": round(buf_end if buf_end is not None else end, 3)})
            if not words:
                words = None
        lines.append({"text": text_, "start": start, "end": end, "words": words})
    return lines


def parse_lrc(text: str):
    """Parse un LRC classique en lignes (sans timing par mot)."""
    stamp = re.compile(r"\[(\d+):(\d+(?:[.:]\d+)?)\]")
    out = []
    for raw in (text or "").splitlines():
        times = [float(m.group(1)) * 60 + float(m.group(2).replace(":", ".")) for m in stamp.finditer(raw)]
        if not times:
            continue
        body = stamp.sub("", raw).strip()
        for t in times:
            out.append({"start": t, "text": body})
    out.sort(key=lambda x: x["start"])
    lines = []
    for i, item in enumerate(out):
        nxt = out[i + 1]["start"] if i + 1 < len(out) else item["start"] + 5.0
        end = max(nxt, item["start"] + 0.4)
        lines.append({"text": item["text"], "start": round(item["start"], 3), "end": round(end, 3), "words": None})
    return lines


def _line_timing_ok(lines, duration: float | None, word_sync: bool = False) -> bool:
    """Vérifie que des timings collent à la durée réelle de l'audio."""
    if not lines:
        return False
    starts = [l["start"] for l in lines]
    if starts != sorted(starts) or starts[0] < 0:
        return False
    if duration:
        if starts[0] > duration or starts[-1] >= duration:
            return False
        if lines[-1]["end"] > duration + 2.5:
            return False
        # Pour du ligne par ligne, une ligne ne doit pas couvrir une pause géante
        # (sinon l'estimation des mots étale le texte sur toute la pause).
        if not word_sync:
            for l in lines:
                span = l["end"] - l["start"]
                if span <= 0 or span > 30.0:
                    return False
    return True


def _clean_lines(lines):
    clean = []
    for ln in lines:
        if ln["end"] <= ln["start"]:
            ln["end"] = ln["start"] + 2.5
        words = ln.get("words")
        if words:
            words = [w for w in words if w["text"].strip()]
            for i, w in enumerate(words):
                w["end"] = words[i + 1]["start"] if i + 1 < len(words) else max(ln["end"], w["start"] + 0.25)
            ln["words"] = words or None
        clean.append(ln)
    return clean


def _parse_candidate(c, want_words: bool):
    """Extrait les lignes d'une entrée LRCLIB ou lrc.red (lyricsfile prioritaire, sinon LRC)."""
    lines = []
    word_sync = False
    if c.get("lyricsfile"):
        try:
            parsed = parse_lyricsfile(c["lyricsfile"])
        except Exception as e:  # noqa: BLE001
            log("lyricsfile illisible:", e)
            parsed = []
        has_words = any(l.get("words") for l in parsed or [])
        if parsed:
            # Un lyricsfile lrc.red « ligne par ligne » n'a pas de mots : on garde ses lignes
            # (word_sync=False), l'auto-alignement local pourra ajouter les mots ensuite.
            lines = parsed
            word_sync = bool(has_words and (want_words or c.get("hasWordSync")))
    if not lines and c.get("syncedLyrics") and not word_sync:
        lines = parse_lrc(c["syncedLyrics"])
    return _clean_lines(lines), word_sync


def has_word_match(cands, duration: float | None) -> bool:
    """Vrai si les candidats contiennent déjà un mot-à-mot qui colle à la durée de l'audio."""
    for c in cands or []:
        if not c.get("hasWordSync") or not (c.get("lyricsfile") or c.get("syncedLyrics")):
            continue
        d = c.get("duration")
        if duration is not None and d is not None:
            try:
                if abs(float(d) - float(duration)) > LYRICS_MAX_MATCH:
                    continue
            except (TypeError, ValueError):
                continue
        l, ws = _parse_candidate(c, want_words=True)
        if ws and _line_timing_ok(l, duration, word_sync=True):
            return True
    return False


def choose_lyrics(cands, duration: float | None):
    """Choisit les meilleures paroles avec un ordre de priorité clair.

    1. Mot-à-mot qui colle à la durée (±2,5 s) : lrc.red, puis LRCLIB, puis une autre source
       mot-à-mot (l'alignement local est appliqué après, s'il manque).
    2. Ligne par ligne qui colle à la durée (±2,5 s) (lrc.red d'abord, puis LRCLIB).
    3. Repli : mot-à-mot puis ligne par ligne avec une tolérance de durée plus large.
    4. Texte simple en dernier recours (lrc.red, LRCLIB, puis lyrics.ovh).
    À fournisseur égal, le score de qualité (lyrics_quality) départage les candidats.
    """
    def empty_result():
        q = evaluate_lyrics([], False, duration)
        return {"source": None, "hasLyrics": False, "hasWordSync": False, "lines": [], "plain": "", "quality": q}

    if not cands:
        return empty_result()

    def diff(c):
        d = c.get("duration")
        if d is None or duration is None:
            return 99.0
        try:
            return abs(float(d) - float(duration))
        except (TypeError, ValueError):
            return 99.0

    def provider(c):
        return c.get("provider") or "lrclib"

    PROVIDER_RANK = {"lrc.red": 0, "lrclib": 1, "auto-align": 2, "lyrics.ovh": 3}
    evaluated = []
    for c in cands:
        lines, ws = _parse_candidate(c, want_words=True)
        has_words = bool(ws and any(l.get("words") for l in lines or []))
        if not lines and not str(c.get("plainLyrics") or "").strip():
            continue
        q = evaluate_lyrics(lines, has_words, duration)
        evaluated.append(
            {
                "c": c,
                "lines": lines or [],
                "word": has_words,
                "q": q,
                "diff": diff(c),
                "prov": provider(c),
            }
        )
    if not evaluated:
        return empty_result()

    def pick(filt):
        pool = [e for e in evaluated if filt(e)]
        if not pool:
            return None
        return sorted(
            pool,
            key=lambda e: (PROVIDER_RANK.get(e["prov"], 9), -e["q"]["score"], e["diff"]),
        )[0]

    MAX_MATCH = LYRICS_MAX_MATCH  # écart de durée toléré (~2,5 s) pour une entrée qui colle à l'audio
    picked = None
    # 1) Mot-à-mot qui colle à la durée (lrc.red puis LRCLIB puis autre source mot-à-mot).
    picked = pick(
        lambda e: e["word"]
        and _line_timing_ok(e["lines"], duration, word_sync=True)
        and (duration is None or e["diff"] <= MAX_MATCH)
    )
    # 2) Ligne par ligne qui colle à la durée.
    if picked is None:
        picked = pick(
            lambda e: e["lines"]
            and not e["word"]
            and _line_timing_ok(e["lines"], duration)
            and (duration is None or e["diff"] <= MAX_MATCH)
        )
    # 3) Repli : mot-à-mot puis ligne par ligne, tolérance de durée plus large.
    if picked is None:
        picked = pick(lambda e: e["word"] and bool(e["lines"]) and e["diff"] <= 12.0)
    if picked is None:
        picked = pick(lambda e: bool(e["lines"]) and not e["word"] and (e["diff"] <= 15.0 or e["diff"] >= 99.0))
    # 4) Texte simple en dernier recours.
    if picked is None:
        plain_pool = [e for e in evaluated if str(e["c"].get("plainLyrics") or "").strip()]
        if plain_pool:
            picked = sorted(plain_pool, key=lambda e: (PROVIDER_RANK.get(e["prov"], 9), e["diff"]))[0]
    if picked is None:
        picked = evaluated[0]

    c = picked["c"]
    prov = picked["prov"]
    lines = picked["lines"] if picked["lines"] else []
    word_sync = bool(picked["word"] and lines)
    quality = picked["q"] if lines else evaluate_lyrics([], False, duration)
    prov_label = {"lrc.red": "lrc.red", "lyrics.ovh": "Lyrics.ovh"}.get(prov, "LRCLIB")
    log(
        "Paroles choisies : %s %s « %s » — %s (%ss, écart %.2fs, mot-à-mot=%s, %d lignes, score %s %s)"
        % (
            prov_label,
            c.get("isrc") if prov == "lrc.red" else c.get("id"),
            c.get("trackName"),
            c.get("artistName"),
            c.get("duration"),
            picked["diff"],
            word_sync,
            len(lines),
            quality.get("score"),
            quality.get("grade"),
        )
    )
    plain = c.get("plainLyrics") or ""
    result = {
        "source": prov,
        "matchedTrack": c.get("trackName"),
        "matchedArtist": c.get("artistName"),
        "hasLyrics": bool(lines),
        "hasWordSync": bool(word_sync and any(l.get("words") for l in lines)),
        "lines": lines,
        "plain": plain if not lines else "",
        "quality": quality,
    }
    if prov == "lrc.red":
        result["lrcredIsrc"] = c.get("isrc") or c.get("id")
    elif prov == "lyrics.ovh":
        result["lyricsOvhId"] = c.get("id")
    else:
        result["lrclibId"] = c.get("id")
    return result


# ----------------------------------------------------------------------------
# Choix de la version (YouTube Music / YouTube) et filtrage strict
# ----------------------------------------------------------------------------
# Mots qui trahissent une version non studio (remix, live, reprise, accéléré…).
BAD_WORDS = (
    "remix", "remixes", "remixed", "rmx", "mix", "mashup", "medley", "bootleg",
    "live", "concert", "en concert", "en direct", "festival", "bercy", "zenith",
    "olympia", "stade de france", "zénith", "acoustic", "acoustique", "unplugged",
    "cover", "reprise", "karaoke", "karaoké", "karaok", "instrumental", "instrumentale",
    "slowed", "sped up", "speed up", "spedup", "accéléré", "accelere", "nightcore",
    "reverb", "8d", "bass boosted", "bass boost", "extended", "edit", "piano",
    "tribute", "hommage", "parody", "parodie", "reaction", "react", "1 hour",
    "10 hours", "loop", "duo", "feat", "featuring", "uptempo", "club", "lullaby",
    "music box", "8 bit", "8bit", "meme", "ai cover", "chopped", "screwed",
    "jersey club", "tiktok", "reggae version", "country version", "metal version",
    "punk version", "orchestral", "classical version", "lofi", "lo fi",
    "archive", "ina", "victoires de la musique", "top of the pops", "topop", "taratata",
    "champs elysees", "vivement dimanche", "forest national", "traduction", "turce",
    "çeviri", "ceviri", "sub español", "subtitulado", "reaction video", "karaoke version",
    "film", "movie", "soundtrack", "bande originale", "original motion picture",
    "comédie musicale", "comedie musicale", "mamma mia", "cinema", "cinéma",
)
_BAD_RE = re.compile(r"(?<![a-z0-9])(" + "|".join(re.escape(w) for w in BAD_WORDS) + r")(?![a-z0-9])")
# Mots en plus, interdits uniquement pour SoundCloud (vidéos « paroles » tierces, DJ…).
SC_BAD_WORDS = ("lyrics", "lyric", "paroles", "parole", "dj", "remix", "version", "remaster", "hq", "hd")
_SC_BAD_RE = re.compile(r"(?<![a-z0-9])(" + "|".join(re.escape(w) for w in SC_BAD_WORDS) + r")(?![a-z0-9])")
DECOR_RE = re.compile(r"[\(\[\{][^\)\]\}]*[\)\]\}]")


def _has_bad(raw: str, requested: str, extra_re: re.Pattern | None = None) -> str | None:
    """Renvoie le mot interdit trouvé dans le titre, sauf s'il fait partie du titre demandé."""
    low = (raw or "").lower()
    req = norm(requested)
    for rx in [r for r in (_BAD_RE, extra_re) if r is not None]:
        for m in rx.finditer(low):
            w = m.group(1)
            if not re.search(r"(?<![a-z0-9])" + re.escape(w) + r"(?![a-z0-9])", req):
                return w
    return None


def clean_title(raw: str) -> str:
    """Retire les mentions entre parenthèses/crochets : (Official Video), [HD], (Clip officiel)…"""
    return norm(DECOR_RE.sub(" ", raw or ""))


def words_in(needle_norm: str, hay_norm: str) -> bool:
    words = [w for w in needle_norm.split() if len(w) > 1]
    return bool(words) and all(re.search(r"(?<![a-z0-9])" + re.escape(w), hay_norm) for w in words)


def _str_list(v) -> str:
    if isinstance(v, list):
        return " ".join(str(x) for x in v if x)
    return str(v or "")


# ----------------------------------------------------------------------------
# Métadonnées et identifiant déduits du lien (YouTube Music / YouTube)
# ----------------------------------------------------------------------------
REPO = os.environ.get("GITHUB_REPOSITORY") or "Fifoudu388/karaoke-maison"
_ARTIST_TOPIC_RE = re.compile(r"(?:\s*[-\u2013\u2014]\s*Topic)+\s*$", re.I)


def _strip_accents(s: str) -> str:
    return unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()


def slugify(s: str) -> str:
    """Slug minuscule, sans accent, mots séparés par des tirets."""
    s = _strip_accents(s or "").lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return re.sub(r"-{2,}", "-", s)


def _clean_artist_text(raw) -> str:
    """Nettoie un artiste (liste, chaîne « Artiste - Topic », espaces en trop)."""
    if isinstance(raw, (list, tuple)):
        parts: list[str] = []
        for x in raw:
            v = _clean_artist_text(x)
            if v and v.lower() not in [p.lower() for p in parts]:
                parts.append(v)
        return ", ".join(parts)
    s = re.sub(r"\s+", " ", str(raw or "")).strip()
    if not s:
        return ""
    s = _ARTIST_TOPIC_RE.sub("", s).strip(" -\u2013\u2014")
    return s


def _clean_title_text(raw: str) -> str:
    """Retire les mentions techniques : (Official Video), [Clip officiel], (HD)…

    Les mentions utiles comme « (feat. X) » sont conservées.
    """
    s = re.sub(r"\s+", " ", str(raw or "")).strip()
    if not s:
        return ""
    filler = re.compile(
        r"\b(official|officiel|officielle|video|vid\u00e9o|clip|audio|lyric|lyrics|paroles|parole|"
        r"visualizer|hd|hq|4k|remaster|remastered|remasterise|remasterisee|explicit|clean|single|album|"
        r"radio|edit|version|music)\b"
    )

    def drop_decor(m):
        inner = m.group(0)
        return " " if filler.search(norm(inner)) else inner

    s = re.sub(r"[\(\[\{][^\)\]\}]*[\)\]\}]", drop_decor, s)
    s = re.sub(r"\s+", " ", s).strip(" -\u2013\u2014|")
    s = re.sub(
        r"\s*[-\u2013\u2014|]\s*(?:official\s*(?:music\s*)?video|official\s*audio|clip\s*officiel|"
        r"lyric\s*video|paroles|audio(?:\s*only)?|hd|hq|4k)\s*$",
        "", s, flags=re.I,
    ).strip()
    return s


def metadata_from_video_info(info: dict, fallback_artist: str = "") -> tuple[str, str]:
    """Déduit (titre, artiste) lisibles des métadonnées yt-dlp d'une vidéo.

    Gère : titre « Artiste - Titre », artiste sous forme de liste, chaîne
    « Artiste - Topic », suffixes (Official Video), [Clip officiel], etc.
    """
    info = info or {}
    track_meta = _str_list(info.get("track") or "").strip()
    raw_title = track_meta or _str_list(info.get("title") or "").strip()
    artist_raw = info.get("artist") or info.get("artists") or info.get("creator") or info.get("album_artist") or ""
    artist = _clean_artist_text(artist_raw)
    channel = _clean_artist_text(info.get("channel") or info.get("uploader") or fallback_artist or "")
    title = _clean_title_text(raw_title)
    if title:
        parts = re.split(r"\s+[-\u2013\u2014]\s+", title, maxsplit=1)
        if len(parts) == 2 and parts[0].strip() and parts[1].strip():
            left = _clean_artist_text(parts[0])
            right = _clean_title_text(parts[1])
            nl, na, nch = norm(left), norm(artist), norm(channel)
            if right and (not artist or nl == na or nl == nch or (na and na in nl) or (na and nl in na)):
                title = right
                if not artist:
                    artist = left
    if not artist:
        artist = channel
    if not artist:
        artist = "Artiste inconnu"
    if not title:
        title = "Sans titre"
    return title, artist


def derive_song_id(artist: str, title: str, existing_ids=None) -> str:
    """Fabrique un identifiant unique de la forme artiste-titre (suffixe -2, -3…)."""
    existing = {str(x).strip() for x in (existing_ids or []) if str(x).strip()}
    base = slugify(f"{artist}-{title}") or slugify(title) or slugify(artist) or "chanson"
    base = base.strip("-") or "chanson"
    if len(base) > 58:
        base = base[:58].rstrip("-") or "chanson"
    if len(base) < 3:
        base = "chanson"
    candidate = base
    n = 2
    while candidate in existing:
        suffix = f"-{n}"
        stem = base[: 58 - len(suffix)].rstrip("-") or "chanson"
        candidate = f"{stem}{suffix}"
        n += 1
    return candidate


def existing_song_ids() -> set[str]:
    """Identifiants déjà pris dans library/index.json ou dans la release library."""
    ids: set[str] = set()
    try:
        idx = json.loads(Path("library/index.json").read_text(encoding="utf-8"))
        for song in idx.get("songs") or []:
            sid = str(song.get("id") or "").strip()
            if sid:
                ids.add(sid)
    except Exception:  # noqa: BLE001
        pass
    try:
        data = http_json(
            f"https://api.github.com/repos/{REPO}/releases/tags/library",
            timeout=10,
            headers={"Accept": "application/vnd.github+json"},
        )
        for asset in data.get("assets") or []:
            name = str(asset.get("name") or "")
            for suffix in (".vocals.mp3", ".mp3"):
                if name.endswith(suffix):
                    ids.add(name[: -len(suffix)])
                    break
    except Exception as e:  # noqa: BLE001
        log("Release library non lisible pour l'unicité (ignoré) :", str(e)[:120])
    return {x for x in ids if x}


# Écart maximal toléré entre la durée LRCLIB et la version studio officielle.
YOUTUBE_STUDIO_MAX_DIFF = 5.0
_CHANNEL_OFFICIAL_SUFFIXES = (
    "officiel", "officielle", "official", "topic", "musique", "music",
    "le groupe", "tv", "vevo", "chaine", "chain", "officiel tv", "officielle tv",
)
_TITLE_ALLOWED_WORDS = {
    "audio", "officiel", "officielle", "official", "video", "clip", "lyrics",
    "paroles", "parole", "remastered", "remaster", "remasterise", "remasterisee",
    "hd", "hq", "version", "single", "album", "original", "originale", "stereo", "mono",
}


def _channel_matches_artist(channel: str, artist: str, label: str = "") -> bool:
    """Vrai si la chaîne est la chaîne officielle de l'artiste, son label ou « Artiste - Topic ».

    Les suffixes de chaîne officielle sont retirés, puis le nom doit être exactement
    celui de l'artiste demandé (ou du label). Le nom d'artiste renvoyé par la vidéo
    candidate n'est jamais utilisé : « ABBA World Revival - Topic », « Abbamania - Topic »,
    « Groove Boys - Topic » ou « Meryl Streep - Topic » sont donc refusés pour ABBA,
    Partenaire Particulier, etc.
    """
    ch = norm(channel)
    if not ch:
        return False
    core = ch
    changed = True
    while changed:
        changed = False
        for suf in sorted(_CHANNEL_OFFICIAL_SUFFIXES, key=len, reverse=True):
            if core.endswith(" " + suf) and len(core) > len(suf) + 1:
                core = core[: -(len(suf) + 1)].strip()
                changed = True
                break
    targets = set()
    if norm(artist):
        targets.add(norm(artist))
    for part in re.split(r"[,;&/]", _str_list(label)):
        if norm(part):
            targets.add(norm(part))
    return core in targets


def _title_matches(raw: str, track_meta: str, artist: str, title: str) -> bool:
    """Titre strictement identique, en tolérant le préfixe artiste et les mentions officielles."""
    nt = norm(title)
    at = norm(artist)
    if not nt:
        return False
    for source in (track_meta, raw):
        cand = clean_title(source or "")
        if not cand:
            continue
        if cand == nt:
            return True
        s = cand
        if at and s.startswith(at + " "):
            s = s[len(at) + 1:].strip()
            if s == nt:
                return True
        toks = s.split()
        while toks and toks[0] in _TITLE_ALLOWED_WORDS:
            toks.pop(0)
        while toks and toks[-1] in _TITLE_ALLOWED_WORDS:
            toks.pop()
        if " ".join(toks) == nt:
            return True
    return False


def score_candidate(c: dict, title: str, artist: str, expected: float | None) -> float | None:
    """Note un candidat YouTube Music officiel. Renvoie None s'il ne convient pas."""
    raw = c.get("title") or ""
    requested = f"{artist} {title}"
    bad = _has_bad(raw, requested)
    if bad:
        log(f"  rejeté (mot interdit « {bad} ») : {raw[:80]}")
        return None
    if not c.get("from_music"):
        log(f"  rejeté (hors catalogue YouTube Music) : {raw[:80]}")
        return None

    channel = c.get("channel") or c.get("uploader") or ""
    artist_meta = _str_list(c.get("artist")) or _str_list(c.get("artists")) or _str_list(c.get("creator"))
    label_meta = _str_list(c.get("label") or c.get("record_label") or "")
    track_meta = _str_list(c.get("track") or "")
    album_meta = _str_list(c.get("album") or "")
    dur = c.get("duration")
    if dur is not None:
        try:
            dur = float(dur)
        except (TypeError, ValueError):
            dur = None

    nt = norm(title)
    at = norm(artist)
    hay_title = norm(f"{raw} {track_meta}")
    hay_artist = norm(f"{channel} {artist_meta}")

    # --- Chaîne officielle uniquement ---
    if not _channel_matches_artist(channel, artist, label_meta):
        log(f"  rejeté (chaîne non officielle « {channel[:45]} ») : {raw[:70]}")
        return None

    score = 0.0
    # --- Titre strict (refuse 2019, version longue, etc.) ---
    if not _title_matches(raw, track_meta, artist, title):
        log(f"  rejeté (titre différent) : {raw[:80]}")
        return None
    if track_meta and nt and norm(track_meta) == nt:
        score += 48
    elif clean_title(raw) == nt or (at and clean_title(raw) == f"{at} {nt}"):
        score += 42
    else:
        score += 34

    # --- Artiste ---
    artist_ok = False
    if at:
        if artist_meta and norm(artist_meta) == at:
            score += 32
            artist_ok = True
        elif at and re.search(r"(?<![a-z0-9])" + re.escape(at) + r"(?![a-z0-9])", hay_artist):
            score += 25
            artist_ok = True
        elif words_in(at, hay_artist):
            score += 20
            artist_ok = True
        elif artist_meta and (at in norm(artist_meta) or norm(artist_meta) in at):
            score += 15
            artist_ok = True
    if at and not artist_ok:
        log(f"  rejeté (artiste différent) : {raw[:80]} — {channel[:40]}")
        return None

    # --- Durée : la version doit coller à la version studio attendue ---
    ch_norm = norm(channel)
    if expected:
        if dur is None:
            log(f"  rejeté (durée inconnue) : {raw[:80]}")
            return None
        d = abs(dur - float(expected))
        if d > YOUTUBE_STUDIO_MAX_DIFF:
            log(f"  rejeté (durée {dur:.0f}s au lieu de {expected:.0f}s) : {raw[:80]}")
            return None
        score += 48 if d <= 2.5 else 38
    else:
        if dur is None:
            log(f"  rejeté (durée inconnue) : {raw[:80]}")
            return None
        if dur < 75 or dur > 480:
            log(f"  rejeté (durée {dur:.0f}s hors norme) : {raw[:80]}")
            return None
        score += 6

    # --- Indices de version officielle ---
    if ch_norm.endswith(" topic"):
        score += 38
    if "vevo" in ch_norm:
        score += 12
    if c.get("channel_is_verified"):
        score += 8
    if at and re.search(r"(?<![a-z0-9])" + re.escape(at) + r"(?![a-z0-9])", ch_norm):
        score += 14
    if c.get("from_music"):
        score += 32
    if album_meta:
        score += 8
    if track_meta and nt and norm(track_meta) == nt:
        score += 6
    low_raw = raw.lower()
    if "lyrics" in low_raw or "paroles" in low_raw or "parole" in low_raw:
        score -= 18
    views = c.get("view_count")
    if isinstance(views, (int, float)) and views > 0:
        score += min(10.0, math.log10(views) * 1.0)
    return score


def _yt_dlp_json(args: list[str], timeout: int = 120):
    """Lance yt-dlp en JSON sans polluer le journal avec le JSON brut."""
    global _LAST_YTDLP_ERROR
    try:
        p = subprocess.run(yt_dlp_cmd(*args), capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        _LAST_YTDLP_ERROR = "yt-dlp : délai dépassé"
        log("yt-dlp : délai dépassé")
        return None
    if p.returncode != 0 or not p.stdout.strip():
        _LAST_YTDLP_ERROR = (p.stderr or "").strip()[-2000:]
        if p.stderr.strip():
            log("yt-dlp info :", p.stderr.strip().splitlines()[-1][:200])
        return None
    try:
        return json.loads(p.stdout[p.stdout.index("{"):])
    except Exception:  # noqa: BLE001
        return None


def yt_flat_search(query: str, cookies: str | None) -> list[dict]:
    args = ["--flat-playlist", "-J", "--js-runtimes", "node"]
    if cookies:
        args += ["--cookies", cookies]
    args.append(query)
    data = _yt_dlp_json(args, timeout=90)
    return [e for e in ((data or {}).get("entries") or []) if e]


def yt_video_meta(video_id: str, cookies: str | None) -> dict | None:
    args = ["--no-playlist", "--skip-download", "-J", "--js-runtimes", "node"]
    if cookies:
        args += ["--cookies", cookies]
    args.append(f"https://music.youtube.com/watch?v={video_id}")
    data = _yt_dlp_json(args, timeout=90)
    if not data or data.get("_type") not in (None, "video"):
        return None
    return data


def cookies_for_metadata() -> str | None:
    cookies = os.environ.get("YT_COOKIES_PATH") or ("cookies.txt" if Path("cookies.txt").exists() else None)
    if cookies and Path(cookies).exists() and Path(cookies).stat().st_size > 50:
        return cookies
    return None


def fetch_url_metadata(url: str, cookies: str | None) -> dict:
    """Récupère les métadonnées complètes d'un lien YouTube Music / YouTube (sans télécharger)."""
    args = ["--no-playlist", "--skip-download", "-J", "--js-runtimes", "node"]
    if cookies:
        args += ["--cookies", cookies]
    args.append(url)
    data = _yt_dlp_json(args, timeout=90)
    if not data or data.get("_type") not in (None, "video"):
        log("Métadonnées du lien indisponibles :", classify_ytdlp_error(_LAST_YTDLP_ERROR)[:220])
        return {}
    return data


_SELECTION_REASON = "Version studio officielle introuvable dans le catalogue YouTube Music"


def select_youtube(title: str, artist: str, expected: float | None, cookies: str | None) -> dict | None:
    """Choisit la version studio officielle uniquement dans le catalogue YouTube Music.

    La chaîne doit être celle de l'artiste, son label ou « Artiste - Topic ».
    Les uploads de fans, compilations, reprises, remixes, lives, versions film
    et vidéos « paroles » tierces sont refusés. Sans version officielle qui
    colle à la durée studio, aucun repli n'est tenté (pas de YouTube classique,
    pas de SoundCloud).
    """
    global _SELECTION_REASON
    text = " ".join(x for x in (artist, title) if x).strip()
    if not text:
        _SELECTION_REASON = "Titre et artiste absents : impossible de chercher dans YouTube Music"
        return None
    queries = [text]
    alt = f"{title} {artist}".strip()
    if alt and alt != text:
        queries.append(alt)
    cands: list[tuple[float, dict]] = []
    seen_ids: set[str] = set()
    any_song = False
    meta_ok = 0
    meta_fail = 0

    for qi, q in enumerate(queries):
        if cands:
            break
        try:
            entries = yt_flat_search(f"https://music.youtube.com/search?q={urllib.parse.quote(q)}", cookies)
        except Exception as e:  # noqa: BLE001
            log("Recherche YouTube Music échouée:", str(e)[:120])
            entries = []
        songs = [e for e in entries if e.get("ie_key") == "Youtube" and e.get("id")]
        any_song = any_song or bool(songs)
        log(f"YouTube Music (essai {qi + 1}) : {len(songs)} chanson(s) pour « {q} »")
        fetched = 0
        for rank, e in enumerate(songs):
            vid = e["id"]
            if vid in seen_ids:
                continue
            if fetched >= 8:
                break
            seen_ids.add(vid)
            raw_title = e.get("title") or ""
            if _has_bad(raw_title, f"{artist} {title}"):
                log(f"  YouTube Music ignoré (mot interdit) : {raw_title[:80]}")
                continue
            meta = yt_video_meta(vid, cookies) if cookies else None
            fetched += 1
            cand = {
                "id": vid,
                "title": raw_title,
                "duration": None,
                "channel": "",
                "from_music": True,
                "url": f"https://www.youtube.com/watch?v={vid}",
                "rank": rank,
            }
            if meta:
                meta_ok += 1
                cand.update({
                    "title": meta.get("title") or raw_title,
                    "duration": meta.get("duration"),
                    "channel": meta.get("channel") or meta.get("uploader") or "",
                    "uploader": meta.get("uploader") or "",
                    "artist": meta.get("artist") or meta.get("artists") or meta.get("creator") or "",
                    "artists": meta.get("artists") or "",
                    "track": meta.get("track") or "",
                    "album": meta.get("album") or "",
                    "label": meta.get("label") or meta.get("record_label") or "",
                    "channel_is_verified": meta.get("channel_is_verified"),
                    "view_count": meta.get("view_count"),
                })
            else:
                meta_fail += 1
                log(f"  métadonnées indisponibles pour {vid} : {raw_title[:70]}")
            sc = score_candidate(cand, title, artist, expected)
            if sc is not None:
                sc += max(0.0, 12.0 - 2.0 * rank)
                cands.append((sc, cand))

    if not cands:
        if meta_fail > 0 and meta_ok == 0:
            raise RuntimeError(
                "Lecture des métadonnées YouTube Music impossible : "
                + classify_ytdlp_error(_LAST_YTDLP_ERROR)
            )
        if not any_song:
            _SELECTION_REASON = "Pas trouvé dans le catalogue YouTube Music"
        else:
            _SELECTION_REASON = (
                "Aucune version studio officielle dans YouTube Music "
                "(chaîne non officielle, titre différent ou durée introuvable)"
            )
        log(f"VERSION_OFFICIELLE_INTROUVABLE|{_SELECTION_REASON}")
        return None
    cands.sort(key=lambda x: -x[0])
    for sc, c in cands[:5]:
        log(f"  candidat YouTube Music officiel {sc:.0f} pts | {c.get('duration')}s | {c.get('channel')} | {c.get('title')[:70]} | {c['url']}")
    best = cands[0][1]
    if cands[0][0] < 55:
        _SELECTION_REASON = "Version officielle YouTube Music trop éloignée de la version studio"
        log(f"VERSION_OFFICIELLE_INTROUVABLE|{_SELECTION_REASON}")
        return None
    return best


# ----------------------------------------------------------------------------
# Téléchargement audio
# ----------------------------------------------------------------------------
def yt_dlp_cmd(*args):
    return [
        sys.executable, "-m", "yt_dlp",
        "--extractor-args", "youtubepot-bgutilhttp:base_url=http://127.0.0.1:4416",
        "--extractor-args", "youtube:player_client=web_music,mweb,web,tv;fetch_pot=always",
        *args,
    ]


def cleanup_source():
    for p in WORK.glob("source.*"):
        try:
            p.unlink()
        except OSError:
            pass


def try_yt_dlp(query: str, cookies: str | None, timeout=600) -> bool:
    global _LAST_YTDLP_ERROR
    cleanup_source()
    args = [
        "--no-playlist", "--js-runtimes", "node",
        "-f", "bestaudio/best", "-x", "--audio-format", "wav", "--audio-quality", "0",
        "--write-info-json", "-o", str(WORK / "source.%(ext)s"),
    ]
    if cookies:
        args += ["--cookies", cookies]
    args.append(query)
    try:
        p = run(yt_dlp_cmd(*args), timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        log("yt-dlp : délai dépassé")
        return False
    ok = p.returncode == 0 and (WORK / "source.wav").exists() and (WORK / "source.wav").stat().st_size > 100_000
    err_text = (p.stderr or "").strip()
    if ok:
        _LAST_YTDLP_ERROR = ""
    else:
        _LAST_YTDLP_ERROR = err_text[-2000:] or "yt-dlp n'a pas produit de fichier audio"
        if err_text:
            tail = "\n".join(err_text.splitlines()[-3:])
            log("yt-dlp échec:", tail[:500])
    return ok


def sc_clean(raw: str) -> str:
    """Titre SoundCloud nettoyé (retire le nom d'artiste en préfixe, les mentions entre parenthèses)."""
    s = clean_title(raw)
    return s


def try_soundcloud_strict(title: str, artist: str, expected: float | None, timeout=300) -> bool:
    """Repli SoundCloud très filtré : jamais de remix, live, reprise, ralenti ni durée douteuse."""
    text = f"{artist} {title}".strip()
    if not text or not title or not artist:
        return False
    try:
        entries = yt_flat_search(f"scsearch25:{text}", None)
    except Exception as e:  # noqa: BLE001
        log("SoundCloud recherche échouée:", str(e)[:150])
        return False
    nt, na = norm(title), norm(artist)
    scored = []
    for e in entries:
        raw = e.get("title") or ""
        uploader = e.get("uploader") or e.get("channel") or ""
        dur = e.get("duration")
        if not dur or dur < 60 or dur > 900:
            continue
        bad = _has_bad(raw, text, _SC_BAD_RE) or _has_bad(f"{raw} {uploader}", text, _SC_BAD_RE)
        if bad:
            log(f"  SoundCloud rejeté (mot interdit « {bad} ») : {raw[:70]}")
            continue
        ct = sc_clean(raw)
        hay = norm(f"{raw} {uploader}")
        title_ok = bool(nt) and (ct == nt or re.search(r"(?<![a-z0-9])" + re.escape(nt) + r"(?![a-z0-9])", ct) is not None or words_in(nt, ct))
        artist_ok = bool(na) and (re.search(r"(?<![a-z0-9])" + re.escape(na) + r"(?![a-z0-9])", hay) is not None or words_in(na, hay))
        if not (title_ok and artist_ok):
            log(f"  SoundCloud rejeté (titre/artiste) : {raw[:60]} — {uploader[:30]}")
            continue
        # Durée : obligatoire et stricte pour ne jamais publier une autre version.
        if expected:
            d = abs(float(dur) - float(expected))
            if d > 3.0:
                log(f"  SoundCloud rejeté (durée {dur:.0f}s au lieu de {expected:.0f}s) : {raw[:60]}")
                continue
            dur_score = 50 - d * 8
        else:
            if not (90 <= dur <= 420):
                continue
            dur_score = 15
        score = 30 + dur_score
        if re.search(r"(?<![a-z0-9])" + re.escape(na) + r"(?![a-z0-9])", norm(uploader)):
            score += 20
        if norm(uploader).endswith(" topic"):
            score += 25
        if dur < 100 and expected and expected > 150:
            continue
        scored.append((score, e))
    scored.sort(key=lambda x: -x[0])
    if not scored or scored[0][0] < 75:
        log("SoundCloud : aucun résultat ne correspond vraiment (titre, artiste, durée exacte).")
        return False
    for score, e in scored[:2]:
        url = e.get("url") or e.get("webpage_url")
        if not url:
            continue
        log(f"SoundCloud candidat (score {score:.0f}, {e.get('duration')}s) : {e.get('title')} — {url}")
        if try_yt_dlp(url, None, timeout=timeout):
            log("Audio récupéré via SoundCloud (repli strict) :", url)
            return True
    return False


def is_youtube_url(url: str) -> bool:
    return bool(re.search(r"(?:youtube\.com|youtu\.be)/", url or "", re.I))


def download_audio(title: str, artist: str, query: str, expected: float | None) -> str:
    """Télécharge l'audio et renvoie le libellé de la source utilisée."""
    WORK.mkdir(exist_ok=True)
    cookies = os.environ.get("YT_COOKIES_PATH") or ("cookies.txt" if Path("cookies.txt").exists() else None)
    cookies_ok = bool(cookies and Path(cookies).exists() and Path(cookies).stat().st_size > 50)
    if os.environ.get("YT_COOKIES_PATH") and not cookies_ok:
        raise RuntimeError(
            "Le secret YT_COOKIES est renseigné mais le fichier cookies.txt est vide ou introuvable. "
            "Remplace le secret YT_COOKIES par un cookies.txt exporté depuis ton navigateur."
        )
    source_mode = (os.environ.get("SOURCE_MODE") or "auto").strip().lower()
    is_url = query.startswith("http://") or query.startswith("https://")
    log(f"Source audio : cookies YouTube={'oui' if cookies_ok else 'non'}, mode={source_mode}, durée attendue={expected}")

    # 1) Lien fourni à la main : prioritaire, on reconstruit exactement cette vidéo.
    if is_url and is_youtube_url(query):
        label = "YouTube Music" if "music.youtube.com" in query.lower() else "YouTube"
        log(f"Lien fourni prioritaire ({label}), sans recherche automatique : {query}")
        if try_yt_dlp(query, cookies if cookies_ok else None):
            return label
        raise RuntimeError(
            "Téléchargement du lien YouTube fourni impossible : "
            + classify_ytdlp_error(_LAST_YTDLP_ERROR) + " — lien : " + query
        )
    if is_url:
        log(f"Lien fourni prioritaire : {query}")
        if try_yt_dlp(query, cookies if cookies_ok else None):
            return "URL fournie"
        raise RuntimeError(
            "L'URL fournie n'a pas pu être téléchargée (lien invalide, privé ou supprimé)."
        )

    # 2) Catalogue YouTube Music uniquement (version studio officielle).
    chosen = select_youtube(title, artist, expected, cookies if cookies_ok else None)
    if chosen:
        label = "YouTube Music" if chosen.get("from_music") else "YouTube"
        log(f"Téléchargement {label} : {chosen.get('title', '')[:80]} ({chosen.get('duration')}s) {chosen['url']}")
        if try_yt_dlp(chosen["url"], cookies if cookies_ok else None):
            return label
        raise RuntimeError(
            "Téléchargement de la version officielle YouTube Music impossible : "
            + classify_ytdlp_error(_LAST_YTDLP_ERROR) + " — " + str(chosen.get("url"))
        )

    # 3) Aucune version officielle : pas de repli sur un upload de fan ni SoundCloud.
    raise RuntimeError(f"VERSION_OFFICIELLE_INTROUVABLE|{_SELECTION_REASON}")


# ----------------------------------------------------------------------------
# Séparation + encodage
# ----------------------------------------------------------------------------
def _encode_mp3(src: Path, dst: Path, title: str, artist: str, bitrate: str, min_size: int, label: str) -> bool:
    run([
        "ffmpeg", "-y", "-loglevel", "error", "-i", str(src),
        "-codec:a", "libmp3lame", "-b:a", bitrate, "-ar", "44100", "-ac", "2",
        "-metadata", f"title={title}", "-metadata", f"artist={artist}", "-metadata", f"album={label}",
        "-id3v2_version", "3", str(dst),
    ], timeout=300)
    return dst.exists() and dst.stat().st_size >= min_size


def separate_and_encode(song_id: str, title: str, artist: str):
    """Sépare la voix (Demucs) et encode l'instrumental ET la piste voix guide.

    Renvoie (instrumental_mp3, voix_mp3 ou None). La piste voix a exactement la
    même durée que l'instrumental (même source, même début) : elle sert de voix
    guide réglable sur la TV, jouée en même temps que l'instrumental.
    """
    sep = WORK / "sep"
    run([sys.executable, "-m", "demucs", "-n", "htdemucs", "--two-stems", "vocals", "-o", str(sep), str(WORK / "source.wav")], timeout=2400)
    found = list(sep.glob("htdemucs/*/no_vocals.wav"))
    if not found:
        raise RuntimeError("Demucs n'a pas produit de fichier no_vocals.wav")
    instrumental = found[0]
    vocals = instrumental.parent / "vocals.wav"
    OUT.mkdir(parents=True, exist_ok=True)
    mp3 = OUT / f"{song_id}.mp3"
    if not _encode_mp3(instrumental, mp3, title, artist, "192k", 100_000, "Instrumental"):
        raise RuntimeError("Encodage MP3 échoué")
    vocals_mp3 = None
    if vocals.exists() and vocals.stat().st_size > 10_000:
        vmp3 = OUT / f"{song_id}.vocals.mp3"
        if _encode_mp3(vocals, vmp3, title, artist, "128k", 20_000, "Voix guide"):
            vocals_mp3 = vmp3
            log(f"Piste voix guide encodée : {vmp3.name} ({vmp3.stat().st_size} octets, durée {probe_duration(vmp3)}s)")
        else:
            log("Piste voix ignorée : encodage vide ou trop petit.")
            try:
                vmp3.unlink()
            except OSError:
                pass
    else:
        log("Piste voix absente de la séparation : la chanson n'aura pas de voix guide.")
    log(f"Instrumental encodé : {mp3.name} ({mp3.stat().st_size} octets, durée {probe_duration(mp3)}s)")
    return mp3, vocals_mp3


def probe_duration(path: Path) -> float:
    p = run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)], check=False)
    try:
        return round(float(p.stdout.strip()), 2)
    except Exception:  # noqa: BLE001
        return 0.0


def main():
    provided_id = os.environ.get("SONG_ID", "").strip()
    if provided_id and not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,60}", provided_id):
        raise SystemExit("SONG_ID invalide (a-z, 0-9, - et _ uniquement)")
    title = os.environ.get("TITLE", "").strip()
    artist = os.environ.get("ARTIST", "").strip()
    query = os.environ.get("QUERY", "").strip() or " ".join(x for x in (artist, title) if x)
    if not query:
        raise SystemExit("QUERY manquant : colle un lien YouTube Music ou YouTube.")

    # Lien fourni : on déduit tout de suite le titre et l'artiste (nettoyés).
    url_info: dict = {}
    if is_youtube_url(query):
        url_info = fetch_url_metadata(query, cookies_for_metadata())
        if url_info and (not title or not artist):
            meta_title, meta_artist = metadata_from_video_info(url_info)
            if not title and meta_title and meta_title != "Sans titre":
                title = meta_title
            if not artist and meta_artist and meta_artist != "Artiste inconnu":
                artist = meta_artist
            if title or artist:
                log(f"Métadonnées du lien : {artist or '?'} — {title or '?'}")

    # Identifiant : fourni à la main, sinon dérivé dès que le titre et l'artiste
    # sont connus (métadonnées du lien), avant même le téléchargement.
    song_id = provided_id
    if not song_id and title and artist and title != "Sans titre" and artist != "Artiste inconnu":
        song_id = derive_song_id(artist, title, existing_song_ids())
        log(f"Identifiant dérivé : {song_id} ({artist} — {title})")
        OUT.mkdir(parents=True, exist_ok=True)
        (OUT / "meta.json").write_text(
            json.dumps({"id": song_id, "title": title, "artist": artist, "status": "building"}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    LABEL = "\\\\\\\\"

    # Durée attendue d'après LRCLIB (pour choisir la bonne source)
    cands = []
    expected = None
    if title or artist:
        cands = fetch_lyrics_candidates(title, artist)
        durations = [float(c["duration"]) for c in cands if c.get("duration") and (c.get("syncedLyrics") or c.get("hasWordSync") or c.get("lyricsfile"))]
        if durations:
            durations.sort()
            expected = durations[len(durations) // 2]
        log(f"LRCLIB : {len(cands)} résultat(s), durée attendue {expected}")

    source_label = download_audio(title, artist, query, expected)
    info = {}
    info_file = WORK / "source.info.json"
    if info_file.exists():
        try:
            info = json.loads(info_file.read_text())
        except Exception:  # noqa: BLE001
            info = {}
    # Titre / artiste demandés conservés ; sinon repris des métadonnées de la vidéo.
    if info and (not title or not artist or title == "Sans titre" or artist == "Artiste inconnu"):
        meta_title, meta_artist = metadata_from_video_info(info)
        changed = False
        if (not title or title == "Sans titre") and meta_title and meta_title != "Sans titre":
            title = meta_title
            changed = True
        if (not artist or artist == "Artiste inconnu") and meta_artist and meta_artist != "Artiste inconnu":
            artist = meta_artist
            changed = True
        if changed:
            log(f"Métadonnées de la vidéo : {artist} — {title}")
    if not title:
        title = "Sans titre"
    if not artist:
        artist = "Artiste inconnu"

    # Identifiant : cas où le lien n'avait pas fourni le titre/l'artiste avant téléchargement.
    if not song_id:
        song_id = derive_song_id(artist, title, existing_song_ids())
        log(f"Identifiant dérivé : {song_id} ({artist} — {title})")
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,60}", song_id):
        raise SystemExit(f"Identifiant dérivé invalide : {song_id!r}")
    # Meta provisoire : permet à status.py --mode auto/error de retrouver l'id dérivé
    # même si la séparation échoue plus loin (le meta final remplace celui-ci).
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "meta.json").write_text(
        json.dumps({"id": song_id, "title": title, "artist": artist, "status": "building"}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    duration = probe_duration(WORK / "source.wav")
    # Chaîne réelle de l'audio (souvent « Artiste - Topic ») : utile pour retrouver
    # l'entrée mot-à-mot exacte d'un cover/tribute sur LRCLIB.
    extra_artists = []
    channel = _str_list(info.get("channel") or info.get("uploader") or "").strip()
    if channel:
        ch_clean = re.sub(r"\s+-\s+Topic\s*$", "", channel, flags=re.I).strip()
        if ch_clean and norm(ch_clean) != norm(artist):
            extra_artists.append(ch_clean)
    # Source par défaut : lrc.red (mot-à-mot prioritaire). Repli LRCLIB avec la durée réelle de
    # l'audio (albums proches, /api/get par durée et artiste réel) si lrc.red n'a pas de
    # mot-à-mot qui colle ; choisir_lyrics garde le mot-à-mot au-dessus du ligne par ligne.
    if title or artist:
        lrc_cands = []
        try:
            lrc_cands = fetch_lrcred_candidates(title, artist, duration)
        except Exception as e:  # noqa: BLE001
            log("lrc.red échec :", e)
        cands.extend(lrc_cands)
        if not has_word_match(lrc_cands, duration):
            more = fetch_lyrics_candidates(title, artist, duration, seed=cands, extra_artists=extra_artists)
            known = {(c.get("provider") or "lrclib", c.get("id")) for c in cands if c.get("id")}
            for c in more:
                key = (c.get("provider") or "lrclib", c.get("id"))
                if key not in known:
                    cands.append(c)
                    known.add(key)
        # Dernier recours : texte simple gratuit (Lyrics.ovh) si aucun candidat synchronisé.
        if not any((c.get("syncedLyrics") or c.get("lyricsfile")) for c in cands):
            cands.extend(fetch_lyricsovh(title, artist, duration))
    lyrics = choose_lyrics(cands, duration)
    log(f"Paroles : {len(lyrics['lines'])} lignes, mot-à-mot={lyrics['hasWordSync']}, qualité {lyrics['quality'].get('score')} ({lyrics['quality'].get('grade')})")

    mp3, vocals_mp3 = separate_and_encode(song_id, title, artist)

    # Auto-alignement local gratuit (faster-whisper) sur la voix isolée si les paroles sont
    # sans mot-à-mot ou de qualité moyenne (désactivable avec AUTO_ALIGN=0).
    if vocals_mp3 and os.environ.get("AUTO_ALIGN", "1") != "0" and is_weak(bool(lyrics.get("hasWordSync")), lyrics.get("quality")):
        try:
            src_lines = lyrics.get("lines") or auto_align.lines_from_plain(lyrics.get("plain") or "")
            aligned, astats, aerr = auto_align.align_file(src_lines, str(vocals_mp3))
            if aligned:
                lyrics["lines"] = aligned
                lyrics["plain"] = ""
                lyrics["hasLyrics"] = True
                lyrics["hasWordSync"] = True
                lyrics["alignedBy"] = "faster-whisper"
                lyrics["quality"] = evaluate_lyrics(aligned, True, duration)
                log(
                    "Auto-alignement mot-à-mot : %s/%s mots reconnus, score %s (%s)"
                    % (astats.get("matched"), astats.get("lyric_words"), lyrics["quality"].get("score"), lyrics["quality"].get("grade"))
                )
            elif aerr:
                log("Auto-alignement ignoré :", aerr)
        except Exception as e:  # noqa: BLE001
            log("Auto-alignement impossible :", e)

    (OUT / f"{song_id}.json").write_text(json.dumps(lyrics, ensure_ascii=False), encoding="utf-8")
    meta = {
        "id": song_id,
        "title": title,
        "artist": artist,
        "duration": duration,
        "audioFile": f"{song_id}.mp3",
        "lyricsFile": f"{song_id}.json",
        "hasVocals": bool(vocals_mp3),
        "hasLyrics": bool(lyrics["hasLyrics"]),
        "hasWordSync": bool(lyrics["hasWordSync"]),
        "lyricsSource": lyrics.get("source"),
        "lyricsQuality": (lyrics.get("quality") or {}).get("score"),
        "lyricsGrade": (lyrics.get("quality") or {}).get("grade"),
        "source": source_label,
        "sourceTitle": (info.get("title") or "").strip(),
        "sourceChannel": (info.get("channel") or info.get("uploader") or "").strip(),
        "sourceUrl": info.get("webpage_url") or query,
        "addedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sizeBytes": mp3.stat().st_size,
    }
    if lyrics.get("alignedBy"):
        meta["lyricsAlignedBy"] = lyrics.get("alignedBy")
    if vocals_mp3:
        meta["vocalsFile"] = f"{song_id}.vocals.mp3"
        meta["vocalsSizeBytes"] = vocals_mp3.stat().st_size
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    log("Terminé :", json.dumps(meta, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print("ERREUR:", exc, file=sys.stderr, flush=True)
        sys.exit(1)
