#!/usr/bin/env python3
"""Construit l'instrumental et les paroles d'une chanson pour la bibliothèque karaoké.

Étapes :
  1. Cherche les paroles synchronisées sur LRCLIB (et la durée attendue).
  2. Télécharge l'audio : YouTube (yt-dlp, avec cookies si fournis), puis
     instances Invidious/Piped, puis SoundCloud, puis URL directe.
  3. Sépare la voix avec Demucs (htdemucs) et garde l'instrumental en MP3.
  4. Écrit out/<id>.mp3, out/<id>.json (paroles) et out/meta.json.

Variables d'environnement : SONG_ID, TITLE, ARTIST, QUERY, OUT_DIR (défaut « out »).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import yaml

UA = "KaraokeMaison/1.0 (https://github.com/Fifoudu388/karaoke-maison)"
WORK = Path("work")
OUT = Path(os.environ.get("OUT_DIR", "out"))

INVIDIOUS_INSTANCES = [
    "https://invidious.nerdvpn.de",
    "https://invidious.tiekoetter.com",
    "https://inv.nadeko.net",
    "https://yewtu.be",
    "https://invidious.privacyredirect.com",
    "https://iv.melmac.space",
    "https://invidious.f5.si",
]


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


# ----------------------------------------------------------------------------
# Paroles (LRCLIB)
# ----------------------------------------------------------------------------
def fetch_lyrics_candidates(title: str, artist: str):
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

    q = urllib.parse.urlencode({"track_name": title, "artist_name": artist})
    for url in (
        f"https://lrclib.net/api/search?{q}",
        "https://lrclib.net/api/search?" + urllib.parse.urlencode({"q": f"{artist} {title}"}),
    ):
        try:
            add_all(http_json(url))
        except Exception as e:  # noqa: BLE001
            log("LRCLIB échec:", url, e)
    # On ne garde que les résultats qui contiennent au moins des paroles
    return [c for c in cands if c.get("syncedLyrics") or c.get("plainLyrics") or c.get("lyricsfile")]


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
            words = []
            for w in ln["words"]:
                wt = str(w.get("text") or "")
                if not wt.strip():
                    continue
                words.append({"text": wt, "start": float(w.get("start_ms") or 0) / 1000.0})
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


def choose_lyrics(cands, duration: float | None):
    if not cands:
        return {"source": None, "hasLyrics": False, "hasWordSync": False, "lines": [], "plain": ""}

    def diff(c):
        d = c.get("duration")
        if d is None or duration is None:
            return 99.0
        return abs(float(d) - float(duration))

    word_cands = [c for c in cands if c.get("hasWordSync") and c.get("lyricsfile")]
    word_cands.sort(key=diff)
    picked = None
    word_sync = False
    if word_cands and diff(word_cands[0]) <= 12.0:
        picked = word_cands[0]
        word_sync = True
    if picked is None:
        synced = [c for c in cands if c.get("syncedLyrics") or c.get("lyricsfile")]
        synced.sort(key=diff)
        if synced and (diff(synced[0]) <= 15.0 or diff(synced[0]) == 99.0):
            picked = synced[0]
    if picked is None:
        plain_cands = [c for c in cands if c.get("plainLyrics")]
        plain_cands.sort(key=diff)
        picked = plain_cands[0] if plain_cands else cands[0]

    lines = []
    plain = picked.get("plainLyrics") or ""
    if picked.get("lyricsfile"):
        try:
            parsed = parse_lyricsfile(picked["lyricsfile"])
            has_words = any(l.get("words") for l in parsed)
            if parsed and (has_words or word_sync or picked.get("syncedLyrics") or lines == []):
                lines = parsed
                word_sync = has_words
        except Exception as e:  # noqa: BLE001
            log("lyricsfile illisible:", e)
    if not lines and picked.get("syncedLyrics"):
        lines = parse_lrc(picked["syncedLyrics"])
        word_sync = False
    # Nettoyage : lignes sans texte (interludes) -> on garde le timing, texte « … »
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
    return {
        "source": "lrclib",
        "lrclibId": picked.get("id"),
        "matchedTrack": picked.get("trackName"),
        "matchedArtist": picked.get("artistName"),
        "hasLyrics": bool(clean),
        "hasWordSync": bool(word_sync and any(l.get("words") for l in clean)),
        "lines": clean,
        "plain": plain if not clean else "",
    }


# ----------------------------------------------------------------------------
# Téléchargement audio
# ----------------------------------------------------------------------------
def yt_dlp_cmd(*args):
    return [sys.executable, "-m", "yt_dlp", *args]


def cleanup_source():
    for p in WORK.glob("source.*"):
        try:
            p.unlink()
        except OSError:
            pass


def try_yt_dlp(query: str, extra_args, cookies: str | None, timeout=300) -> bool:
    cleanup_source()
    args = [
        "--no-playlist", "--no-warnings", "--js-runtimes", "node",
        "-f", "bestaudio/best", "-x", "--audio-format", "wav", "--audio-quality", "0",
        "--write-info-json", "-o", str(WORK / "source.%(ext)s"),
        *extra_args,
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
    if not ok and p.stderr:
        tail = "\n".join(p.stderr.strip().splitlines()[-2:])
        log("yt-dlp échec:", tail[:300])
    return ok


def try_invidious(query: str, is_url: bool, timeout=25) -> bool:
    """Télécharge l'audio (m4a itag 140) via une instance Invidious publique."""
    video_id = None
    m = re.search(r"(?:v=|youtu\.be/|/shorts/|/embed/)([A-Za-z0-9_-]{11})", query)
    if m:
        video_id = m.group(1)
    for inst in INVIDIOUS_INSTANCES:
        try:
            if not video_id:
                data = http_json(f"{inst}/api/v1/search?q={urllib.parse.quote(query)}&type=video", timeout=12)
                for v in data or []:
                    vid = v.get("videoId")
                    ln = int(v.get("lengthSeconds") or 0)
                    if vid and 45 <= ln <= 720:
                        video_id = vid
                        break
                if not video_id:
                    continue
            url = f"{inst}/latest_version?id={video_id}&itag=140"
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            cleanup_source()
            with urllib.request.urlopen(req, timeout=timeout) as r, open(WORK / "source.m4a", "wb") as f:
                ctype = r.headers.get("Content-Type", "")
                shutil.copyfileobj(r, f)
            size = (WORK / "source.m4a").stat().st_size
            if size < 300_000 or "text" in ctype or "json" in ctype:
                log("Invidious : réponse invalide", inst, ctype, size)
                continue
            run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(WORK / "source.m4a"), str(WORK / "source.wav")], timeout=180)
            if (WORK / "source.wav").exists():
                log("Audio récupéré via Invidious :", inst)
                return True
        except Exception as e:  # noqa: BLE001
            log("Invidious échec:", inst, str(e)[:120])
    return False


BAD_WORDS = ("remix", "live", "cover", "karaoke", "karaok", "instrumental", "slowed", "sped", "nightcore", "reverb", "bootleg", "mashup", "extended", "mix ")


def try_soundcloud(title: str, artist: str, expected: float | None, timeout=240) -> bool:
    text = f"{artist} {title}".strip()
    if not text:
        return False
    try:
        p = run(yt_dlp_cmd("--flat-playlist", "-J", f"scsearch20:{text}"), timeout=90, check=False)
        if p.returncode != 0:
            return False
        data = json.loads(p.stdout)
    except Exception as e:  # noqa: BLE001
        log("SoundCloud recherche échec:", str(e)[:150])
        return False
    entries = [e for e in (data.get("entries") or []) if e]
    nt, na, nfull = norm(title), norm(artist), norm(text)
    scored = []
    for e in entries:
        dur = e.get("duration") or 0
        if dur < 70 or dur > 900:
            continue  # aperçus de 30 s et mixes interminables
        et = norm(e.get("title") or "")
        score = 0.0
        if nt and nt in et:
            score += 40
        elif nt and all(w in et for w in nt.split() if len(w) > 2):
            score += 25
        if na and na in et:
            score += 25
        if nfull and all(w in et for w in nfull.split() if len(w) > 3):
            score += 10
        if expected:
            d = abs(float(dur) - float(expected))
            if d <= 4:
                score += 40
            elif d <= 12:
                score += 20
            score -= min(d, 60) * 0.8
        else:
            if 120 <= dur <= 360:
                score += 5
        raw_title = (e.get("title") or "").lower()
        if any(b in raw_title for b in BAD_WORDS) and not any(b in text.lower() for b in BAD_WORDS):
            score -= 35
        if (e.get("uploader") or "").lower().endswith(" - topic"):
            score += 8
        scored.append((score, e))
    scored.sort(key=lambda x: -x[0])
    for score, e in scored[:3]:
        url = e.get("url") or e.get("webpage_url")
        if not url:
            continue
        log(f"SoundCloud candidat (score {score:.0f}, {e.get('duration')}s) : {e.get('title')} — {url}")
        if try_yt_dlp(url, [], None, timeout=timeout):
            log("Audio récupéré via SoundCloud :", url)
            return True
    return False


def download_audio(title: str, artist: str, query: str, expected: float | None) -> None:
    WORK.mkdir(exist_ok=True)
    cookies = os.environ.get("YT_COOKIES_PATH") or ("cookies.txt" if Path("cookies.txt").exists() else None)
    is_url = query.startswith("http://") or query.startswith("https://")
    search_text = " ".join(x for x in (artist, title) if x).strip() or query
    yt_query = query if is_url else f"ytsearch1:{search_text}"
    log(f"Recherche audio : {yt_query} (durée attendue : {expected})")

    # 1. YouTube avec cookies (si le secret YT_COOKIES est configuré)
    if cookies:
        if try_yt_dlp(yt_query, [], cookies):
            return
    # 2. YouTube direct (plusieurs stratégies de client)
    yt_attempts = [[]]
    if not is_url:
        for client in ("web_safari", "tv", "android_vr", "ios", "mweb"):
            yt_attempts.append(["--extractor-args", f"youtube:player_client={client}"])
    for extra in yt_attempts:
        if try_yt_dlp(yt_query, extra, None):
            return
    # 3. URL directe non-YouTube (SoundCloud, Bandcamp, Dailymotion, fichier…)
    if is_url:
        if try_yt_dlp(query, [], None):
            return
    # 4. Instances Invidious
    if try_invidious(query if is_url else search_text, is_url):
        return
    # 5. SoundCloud
    if try_soundcloud(title, artist, expected):
        return
    raise RuntimeError(
        "Aucune source audio n'a fonctionné. YouTube demande une connexion (cookies) depuis les serveurs GitHub. "
        "Ajoutez le secret YT_COOKIES ou réessayez plus tard."
    )


# ----------------------------------------------------------------------------
# Séparation + encodage
# ----------------------------------------------------------------------------
def separate_and_encode(song_id: str, title: str, artist: str):
    sep = WORK / "sep"
    run([sys.executable, "-m", "demucs", "-n", "htdemucs", "--two-stems", "vocals", "-o", str(sep), str(WORK / "source.wav")], timeout=2400)
    found = list(sep.glob("htdemucs/*/no_vocals.wav"))
    if not found:
        raise RuntimeError("Demucs n'a pas produit de fichier no_vocals.wav")
    instrumental = found[0]
    OUT.mkdir(parents=True, exist_ok=True)
    mp3 = OUT / f"{song_id}.mp3"
    run([
        "ffmpeg", "-y", "-loglevel", "error", "-i", str(instrumental),
        "-codec:a", "libmp3lame", "-b:a", "192k", "-ar", "44100", "-ac", "2",
        "-metadata", f"title={title}", "-metadata", f"artist={artist}",
        "-id3v2_version", "3", str(mp3),
    ], timeout=300)
    if not mp3.exists() or mp3.stat().st_size < 100_000:
        raise RuntimeError("Encodage MP3 échoué")
    return mp3


def probe_duration(path: Path) -> float:
    p = run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)], check=False)
    try:
        return round(float(p.stdout.strip()), 2)
    except Exception:  # noqa: BLE001
        return 0.0


def main():
    song_id = os.environ["SONG_ID"].strip()
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,60}", song_id):
        raise SystemExit("SONG_ID invalide (a-z, 0-9, - et _ uniquement)")
    title = os.environ.get("TITLE", "").strip()
    artist = os.environ.get("ARTIST", "").strip()
    query = os.environ.get("QUERY", "").strip() or " ".join(x for x in (artist, title) if x)

    LABEL = "\\\\"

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
    elif query.startswith("http"):
        # URL fournie sans titre : on récupère les métadonnées via yt-dlp, puis LRCLIB
        try:
            p = run(yt_dlp_cmd("--no-playlist", "--skip-download", "--print", "%(title)s" + LABEL + "%(uploader)s", query), timeout=90, check=False)
            parts = p.stdout.strip().splitlines()[-1].split("\\\\") if p.stdout.strip() else []
            if len(parts) == 2 and p.returncode == 0:
                raw_title, uploader = parts
                if " - " in raw_title:
                    artist, title = [x.strip() for x in raw_title.split(" - ", 1)]
                else:
                    title, artist = raw_title.strip(), uploader.strip()
                cands = fetch_lyrics_candidates(title, artist)
        except Exception as e:  # noqa: BLE001
            log("Métadonnées indisponibles:", e)

    download_audio(title, artist, query, expected)
    info = {}
    info_file = WORK / "source.info.json"
    if info_file.exists():
        try:
            info = json.loads(info_file.read_text())
        except Exception:  # noqa: BLE001
            info = {}
    if not title:
        title = (info.get("title") or "Sans titre").strip()
    if not artist:
        artist = (info.get("artist") or info.get("uploader") or info.get("channel") or "Artiste inconnu").strip()

    duration = probe_duration(WORK / "source.wav")
    lyrics = choose_lyrics(cands, duration)
    log(f"Paroles : {len(lyrics['lines'])} lignes, mot-à-mot={lyrics['hasWordSync']}")

    mp3 = separate_and_encode(song_id, title, artist)

    (OUT / f"{song_id}.json").write_text(json.dumps(lyrics, ensure_ascii=False), encoding="utf-8")
    meta = {
        "id": song_id,
        "title": title,
        "artist": artist,
        "duration": duration,
        "audioFile": f"{song_id}.mp3",
        "lyricsFile": f"{song_id}.json",
        "hasLyrics": bool(lyrics["hasLyrics"]),
        "hasWordSync": bool(lyrics["hasWordSync"]),
        "source": info.get("extractor_key") or info.get("extractor") or "auto",
        "sourceUrl": info.get("webpage_url") or query,
        "addedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sizeBytes": mp3.stat().st_size,
    }
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    log("Terminé :", json.dumps(meta, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print("ERREUR:", exc, file=sys.stderr, flush=True)
        sys.exit(1)
