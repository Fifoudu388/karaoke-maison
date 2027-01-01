#!/usr/bin/env python3
"""Ajoute plusieurs chansons à la bibliothèque, l'une après l'autre, dans une file d'attente.

Le champ QUERY accepte un ou plusieurs liens YouTube Music / YouTube (un par ligne,
ou séparés par des espaces, des virgules ou des points-virgules). Chaque lien est
traité à son tour dans le même run GitHub Actions :

  1. mise en file (library/add-queue.json) avec l'état « waiting » ;
  2. métadonnées du lien, contrôle des doublons (dans le lot et dans la bibliothèque) ;
  3. préparation (scripts/build_song.py) puis publication (scripts/publish_song.py) ;
  4. état mis à jour dans la file : waiting, building, ready, error, already ou duplicate,
     et dans library/status/<id>.json (building, ready, error) pour l'application.

Un échec sur un lien n'arrête pas les suivants. Les liens déjà présents dans la
bibliothèque et les doublons du lot sont ignorés (sans retéléchargement).

Usage :
  python3 scripts/add_batch.py --enqueue   # met les liens en file (sans outils)
  python3 scripts/add_batch.py             # traite la file du run (enqueue si besoin)
"""
from __future__ import annotations

import argparse
import json
import os
import random
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

QUEUE_PATH = Path("library/add-queue.json")
STATUS_DIR = Path("library/status")
OUT = Path(os.environ.get("OUT_DIR", "out"))
REPO = os.environ.get("GITHUB_REPOSITORY", "Fifoudu388/karaoke-maison")
RUN_ID = (os.environ.get("GITHUB_RUN_ID") or "").strip()
BATCH_ID = RUN_ID or datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
RUN_URL = f"https://github.com/{REPO}/actions/runs/{RUN_ID}" if RUN_ID else ""
MAX_MINUTES = int(os.environ.get("ADD_BATCH_MAX_MINUTES", "320") or "320")


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def log(*a) -> None:
    print(*a, flush=True)


# ----------------------------------------------------------------------------
# Découpage des liens et clé anti-doublon
# ----------------------------------------------------------------------------
_URL_RE = re.compile(r"https?://[^\s,;]+", re.I)


def parse_queries(text: str) -> list[str]:
    """Découpe un texte libre en une liste de liens / requêtes, dans l'ordre.

    - Un lien par ligne, ou plusieurs liens sur la même ligne séparés par des espaces.
    - Les virgules et points-virgules séparent aussi les entrées.
    - Une ligne sans lien (ex. « Goldman Quand la musique est bonne ») reste une seule requête.
    """
    queries: list[str] = []
    for raw_line in re.split(r"[\r\n,;]+", text or ""):
        line = raw_line.strip()
        if not line:
            continue
        urls = _URL_RE.findall(line)
        if urls:
            for u in urls:
                u = u.strip().rstrip(").]}'\"")
                if u:
                    queries.append(u)
        else:
            queries.append(line)
    return queries


def video_key(query: str) -> str:
    """Clé stable d'un lien YouTube (identifiant de vidéo) ou du texte nettoyé."""
    q = (query or "").strip()
    m = re.search(r"(?:[?&]v=|youtu\.be/|/shorts/|/embed/|/live/)([A-Za-z0-9_-]{11})", q)
    if m:
        return "yt:" + m.group(1)
    return q.lower().rstrip("/")


# ----------------------------------------------------------------------------
# Git : commit + push avec réessais (dépôt mis à jour entre-temps par un autre job)
# ----------------------------------------------------------------------------
def _git(args: list[str], check: bool = True, capture: bool = True):
    return subprocess.run(["git", *args], text=True, capture_output=capture, check=check)


def commit_repo_change(write_fn, message: str) -> bool:
    """Synchronise main, écrit les fichiers via write_fn(), commit et pousse (avec réessais)."""
    for attempt in range(12):
        try:
            p = _git(["fetch", "origin", "main"], check=False)
            if p.returncode != 0:
                time.sleep(1 + random.random() * 2)
                continue
            _git(["reset", "--hard", "FETCH_HEAD"])
            paths = write_fn()
            if not paths:
                return True
            _git(["add", *paths])
            diff = _git(["diff", "--cached", "--quiet"], check=False)
            if diff.returncode != 0:
                _git(
                    [
                        "-c", "user.name=Bibliothèque karaoké",
                        "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
                        "commit", "-m", message,
                    ]
                )
            push = _git(["push", "origin", "HEAD:main"], check=False)
            if push.returncode == 0:
                return True
            log("Push refusé, nouvelle tentative :", (push.stderr or "").strip()[-200:])
        except Exception as e:  # noqa: BLE001
            log("Synchronisation git impossible (nouvelle tentative) :", str(e)[:200])
        time.sleep(1 + random.random() * 3)
    return False


# ----------------------------------------------------------------------------
# File d'ajouts (library/add-queue.json)
# ----------------------------------------------------------------------------
def read_queue() -> dict:
    try:
        data = json.loads(QUEUE_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("entries"), list):
            return data
    except Exception:  # noqa: BLE001
        pass
    return {"version": 1, "entries": []}


def prune_entries(entries: list[dict]) -> list[dict]:
    """Garde les entrées actives et les 40 dernières terminées (moins de 72 h)."""
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=72)).strftime("%Y-%m-%dT%H:%M:%SZ")
    active = [e for e in entries if e.get("status") in ("waiting", "building")]
    finished = [e for e in entries if e not in active]
    recent = [e for e in finished if (e.get("updatedAt") or "") >= cutoff]
    recent.sort(key=lambda e: e.get("updatedAt") or "", reverse=True)
    keep_finished = {e.get("key") for e in recent[:40]}
    keep = {e.get("key") for e in active} | keep_finished
    return [e for e in entries if e.get("key") in keep]


def apply_queue_entries(updates: list[dict]) -> bool:
    """Crée ou met à jour des entrées de la file (clé « key »), avec commit + push."""
    if not updates:
        return True

    def write():
        q = read_queue()
        entries = [e for e in (q.get("entries") or []) if isinstance(e, dict)]
        by_key = {e.get("key"): e for e in entries}
        for upd in updates:
            key = upd["key"]
            cur = by_key.get(key)
            if cur is None:
                cur = {"key": key, "createdAt": now(), "updatedAt": now()}
                entries.append(cur)
                by_key[key] = cur
            cur.update(upd)
            cur["updatedAt"] = now()
        q = {
            "version": 1,
            "updatedAt": now(),
            "entries": prune_entries(entries),
        }
        QUEUE_PATH.parent.mkdir(parents=True, exist_ok=True)
        QUEUE_PATH.write_text(json.dumps(q, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return [str(QUEUE_PATH)]

    st = updates[0].get("status") or "mise à jour"
    ok = commit_repo_change(write, f"File d'ajouts : {updates[0]['key']} — {st}")
    if not ok:
        log("AVERTISSEMENT : impossible de mettre à jour library/add-queue.json")
    return ok


def write_song_status(song_id: str, status: str, message: str = "") -> bool:
    """Écrit library/status/<id>.json (même format que scripts/status.py)."""
    sid = (song_id or "").strip()
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,60}", sid):
        return False
    payload: dict = {"id": sid, "updatedAt": now(), "status": status}
    if message:
        payload["message"] = message[:500]

    def write():
        STATUS_DIR.mkdir(parents=True, exist_ok=True)
        path = STATUS_DIR / f"{sid}.json"
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return [str(path)]

    ok = commit_repo_change(write, f"Statut : {sid} — {status}")
    if not ok:
        log("AVERTISSEMENT : impossible d'écrire le statut", sid)
    return ok


def enqueue(batch_id: str, text: str) -> list[dict]:
    """Met tous les liens du lot en file (« waiting »), doublons du lot marqués « duplicate »."""
    queries = parse_queries(text)
    if not queries:
        return []
    q = read_queue()
    existing = {e.get("key"): e for e in (q.get("entries") or []) if e.get("key")}
    records: list[dict] = []
    seen: dict[str, int] = {}
    for i, query in enumerate(queries, 1):
        key = f"{batch_id}-{i}"
        if key in existing:
            records.append(existing[key])
            continue
        vk = video_key(query)
        status = "waiting"
        message = ""
        if vk in seen:
            status = "duplicate"
            message = f"Doublon dans le lot (même lien que le n°{seen[vk]})."
        else:
            seen[vk] = i
        records.append(
            {
                "key": key,
                "batchId": batch_id,
                "index": i,
                "link": query,
                "status": status,
                "message": message,
                "title": "",
                "artist": "",
                "id": "",
                "runUrl": RUN_URL,
            }
        )
    new_entries = [r for r in records if r.get("key") not in existing]
    if new_entries:
        apply_queue_entries(new_entries)
    log(f"File d'ajouts : {len(records)} entrée(s) pour le run {batch_id}.")
    for r in records:
        log(f"  {r.get('index')}. [{r.get('status')}] {r.get('link')}")
    return records


# ----------------------------------------------------------------------------
# Lecture des erreurs et contrôle des doublons bibliothèque
# ----------------------------------------------------------------------------
def read_error_from(path: Path, fallback: str) -> str:
    msg = ""
    try:
        lines = [l.strip() for l in path.read_text(encoding="utf-8", errors="replace").splitlines() if l.strip()]
        for line in reversed(lines):
            low = line.lower()
            if "erreur" in low or "error" in low or "exception" in low:
                msg = line
                break
        if not msg and lines:
            msg = lines[-1]
    except Exception:  # noqa: BLE001
        pass
    msg = msg.replace("\x1b", "").replace("ERREUR:", "").strip()
    return (msg or fallback)[:400]


def find_existing(bs, query: str, title: str, artist: str) -> dict | None:
    """Chanson déjà dans library/index.json (même lien YouTube ou même titre + artiste)."""
    try:
        idx = json.loads(Path("library/index.json").read_text(encoding="utf-8"))
        songs = idx.get("songs") or []
    except Exception:  # noqa: BLE001
        songs = []
    qk = video_key(query) if re.match(r"https?://", query or "") else ""
    for s in songs:
        if not isinstance(s, dict):
            continue
        su = str(s.get("sourceUrl") or "")
        if qk and su and video_key(su) == qk:
            return s
        if title and artist:
            if bs.norm(str(s.get("title") or "")) == bs.norm(title) and bs.norm(str(s.get("artist") or "")) == bs.norm(artist):
                return s
    if title and artist:
        # Même identifiant de base (artiste-titre), même si le titre exact diffère un peu.
        try:
            base = bs.slugify(f"{artist}-{title}").strip("-")[:58]
            for s in songs:
                sid = str(s.get("id") or "")
                if base and (sid == base or re.fullmatch(re.escape(base) + r"-\d+", sid)):
                    return s
        except Exception:  # noqa: BLE001
            pass
    return None


# ----------------------------------------------------------------------------
# Traitement d'un lien
# ----------------------------------------------------------------------------
def tail_log(path: Path, lines: int = 40) -> None:
    try:
        content = path.read_text(encoding="utf-8", errors="replace").splitlines()
        for line in content[-lines:]:
            log("  " + line)
    except Exception:  # noqa: BLE001
        pass


def run_logged(cmd: list[str], env: dict, log_path: Path, timeout: int | None = None) -> int:
    with log_path.open("w", encoding="utf-8") as fh:
        p = subprocess.run(cmd, env=env, stdout=fh, stderr=subprocess.STDOUT, timeout=timeout)
    tail_log(log_path)
    return p.returncode


def process_entry(bs, entry: dict, single_inputs: dict | None, deadline: float) -> None:
    key = entry["key"]
    query = str(entry.get("link") or "").strip()
    is_url = bool(re.match(r"https?://", query, re.I))
    log("=" * 72)
    log(f"Ajout n°{entry.get('index')} : {query}")

    if time.time() > deadline:
        msg = "Non traitée : limite de temps du run atteinte. Relance ce lien dans un nouveau run."
        apply_queue_entries([{"key": key, "status": "error", "message": msg}])
        log(msg)
        return

    apply_queue_entries([{"key": key, "status": "building", "message": ""}])

    title = ""
    artist = ""
    provided_title = (single_inputs or {}).get("title", "").strip()
    provided_artist = (single_inputs or {}).get("artist", "").strip()
    provided_id = (single_inputs or {}).get("id", "").strip()

    # 1) Métadonnées du lien (titre, artiste, contrôle doublon) sans télécharger.
    if is_url:
        try:
            info = bs.fetch_url_metadata(query, bs.cookies_for_metadata())
        except Exception as e:  # noqa: BLE001
            info = {}
            log("Métadonnées indisponibles :", str(e)[:200])
        if not info:
            reason = ""
            try:
                reason = bs.classify_ytdlp_error(bs._LAST_YTDLP_ERROR)
            except Exception:  # noqa: BLE001
                reason = "Lien illisible, privé ou supprimé."
            msg = (reason or "Lien illisible, privé ou supprimé.")[:400]
            smsg = "Lien YouTube illisible, privé ou supprimé : " + msg
            apply_queue_entries([{"key": key, "status": "error", "message": smsg}])
            log("ÉCHEC :", smsg)
            return
        meta_title, meta_artist = bs.metadata_from_video_info(info)
        title = meta_title if meta_title and meta_title != "Sans titre" else ""
        artist = meta_artist if meta_artist and meta_artist != "Artiste inconnu" else ""
    if provided_title:
        title = provided_title
    if provided_artist:
        artist = provided_artist

    # 2) Déjà dans la bibliothèque ? On ne retélécharge pas.
    try:
        existing = find_existing(bs, query, title, artist)
    except Exception:  # noqa: BLE001
        existing = None
    if existing:
        ex_title = str(existing.get("title") or title)
        ex_artist = str(existing.get("artist") or artist)
        msg = f"Déjà dans la bibliothèque : « {ex_title} » — {ex_artist}"
        apply_queue_entries(
            [
                {
                    "key": key,
                    "status": "already",
                    "id": str(existing.get("id") or ""),
                    "title": ex_title,
                    "artist": ex_artist,
                    "message": msg,
                }
            ]
        )
        log("IGNORÉ :", msg)
        return

    # 3) Identifiant dérivé (identique à build_song.py) pour publier l'état tôt.
    song_id = ""
    try:
        if provided_id and re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,60}", provided_id):
            song_id = provided_id
        elif title and artist:
            song_id = bs.derive_song_id(artist, title, bs.existing_song_ids())
    except Exception as e:  # noqa: BLE001
        log("Identifiant non déduit avant téléchargement :", str(e)[:160])

    apply_queue_entries([{"key": key, "status": "building", "title": title, "artist": artist, "id": song_id, "message": ""}])
    if song_id:
        write_song_status(song_id, "building")

    # 4) Préparation de la chanson.
    shutil.rmtree(OUT, ignore_errors=True)
    for old in ("build.log", "publish.log"):
        try:
            Path(old).unlink()
        except OSError:
            pass
    env = dict(os.environ)
    env.update(
        {
            "QUERY": query,
            "OUT_DIR": str(OUT),
            "SONG_ID": song_id,
            "TITLE": title if is_url else provided_title,
            "ARTIST": artist if is_url else provided_artist,
        }
    )
    build_log = Path("build.log")
    try:
        code = run_logged([sys.executable, "scripts/build_song.py"], env, build_log)
    except Exception as e:  # noqa: BLE001
        code = 1
        build_log.write_text(f"ERREUR: {e}\n", encoding="utf-8")
    if code != 0:
        # L'identifiant dérivé est écrit dans out/meta.json dès que possible.
        sid = song_id
        try:
            meta = json.loads((OUT / "meta.json").read_text(encoding="utf-8"))
            sid = str(meta.get("id") or sid)
            title = str(meta.get("title") or title)
            artist = str(meta.get("artist") or artist)
        except Exception:  # noqa: BLE001
            pass
        msg = read_error_from(build_log, "La préparation a échoué (voir l'onglet Actions du dépôt).")
        if sid:
            write_song_status(sid, "error", msg)
        apply_queue_entries(
            [{"key": key, "status": "error", "id": sid, "title": title, "artist": artist, "message": msg}]
        )
        log(f"ÉCHEC de la préparation : {msg}")
        return

    # 5) Publication (release + branche audio + index + paroles).
    try:
        meta = json.loads((OUT / "meta.json").read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        meta = {}
    sid = str(meta.get("id") or song_id).strip()
    title = str(meta.get("title") or title)
    artist = str(meta.get("artist") or artist)
    if not sid:
        msg = "La préparation n'a pas produit d'identifiant de chanson."
        apply_queue_entries([{"key": key, "status": "error", "message": msg}])
        log("ÉCHEC :", msg)
        return
    if sid != song_id:
        apply_queue_entries([{"key": key, "id": sid, "title": title, "artist": artist}])
    env_pub = dict(os.environ)
    env_pub.update(
        {
            "SONG_ID": sid,
            "OUT_DIR": str(OUT),
            "GH_TOKEN": os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN") or "",
        }
    )
    publish_log = Path("publish.log")
    try:
        pcode = run_logged([sys.executable, "scripts/publish_song.py"], env_pub, publish_log)
    except Exception as e:  # noqa: BLE001
        pcode = 1
        publish_log.write_text(f"ERREUR: {e}\n", encoding="utf-8")
    if pcode != 0:
        msg = "La chanson est prête mais la publication dans la bibliothèque a échoué : " + read_error_from(
            publish_log, "voir l'onglet Actions du dépôt."
        )
        write_song_status(sid, "error", msg)
        apply_queue_entries(
            [{"key": key, "status": "error", "id": sid, "title": title, "artist": artist, "message": msg}]
        )
        log("ÉCHEC de la publication :", msg)
        return

    # 6) Prêt : statut pour l'application + entrée de file terminée.
    write_song_status(sid, "ready")
    apply_queue_entries(
        [
            {
                "key": key,
                "status": "ready",
                "id": sid,
                "title": title,
                "artist": artist,
                "duration": meta.get("duration"),
                "hasVocals": bool(meta.get("hasVocals")),
                "hasLyrics": bool(meta.get("hasLyrics")),
                "hasWordSync": bool(meta.get("hasWordSync")),
                "message": "",
            }
        ]
    )
    log(f"PRÊT : {title} — {artist} ({sid})")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--enqueue", action="store_true", help="Mettre les liens en file sans les traiter")
    args = ap.parse_args()

    text = os.environ.get("QUERY", "").strip()
    records = enqueue(BATCH_ID, text)
    if args.enqueue:
        if not records:
            raise SystemExit("QUERY manquant : colle au moins un lien YouTube Music ou YouTube.")
        return
    if not records:
        raise SystemExit("QUERY manquant : colle au moins un lien YouTube Music ou YouTube.")

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        import build_song as bs  # noqa: PLC0415
    except Exception as e:  # noqa: BLE001
        raise SystemExit(f"Outils Python manquants (PyYAML, ...) : {e}")

    # Les champs facultatifs id / title / artist ne s'appliquent qu'à une seule chanson.
    single_inputs: dict | None = None
    if len(records) == 1:
        single_inputs = {
            "id": os.environ.get("SONG_ID", "").strip(),
            "title": os.environ.get("TITLE", "").strip(),
            "artist": os.environ.get("ARTIST", "").strip(),
        }
    elif any(os.environ.get(k, "").strip() for k in ("SONG_ID", "TITLE", "ARTIST")):
        log("Champs id / title / artist ignorés : plusieurs liens dans ce run (ils sont déduits de chaque lien).")

    deadline = time.time() + MAX_MINUTES * 60
    todo = [r for r in records if r.get("status") == "waiting"]
    log(f"À traiter : {len(todo)} chanson(s), l'une après l'autre.")
    for entry in todo:
        try:
            process_entry(bs, entry, single_inputs, deadline)
        except Exception as e:  # noqa: BLE001
            # Un imprévu sur un lien ne doit jamais bloquer les suivants.
            msg = f"Erreur inattendue : {str(e)[:300]}"
            log(msg)
            try:
                apply_queue_entries([{"key": entry["key"], "status": "error", "message": msg}])
            except Exception:  # noqa: BLE001
                pass

    # Résumé final du lot.
    final = read_queue()
    mine = sorted(
        [e for e in (final.get("entries") or []) if e.get("batchId") == BATCH_ID],
        key=lambda e: int(e.get("index") or 0),
    )
    log("=" * 72)
    log("Résumé du lot :")
    for e in mine:
        label = e.get("title") or e.get("link")
        log(f"  {e.get('index')}. [{e.get('status')}] {label}" + (f" — {e.get('message')}" if e.get("message") else ""))


if __name__ == "__main__":
    main()
