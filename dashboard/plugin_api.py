"""Orkestra — live parallel-agent status for the Hermes desktop sidebar.

Backend half. Mounted at ``/api/plugins/orkestra-durum/`` and served from inside
the gateway process, so a poll costs one SQLite read and no extra process.

Every read opens ``kanban.db`` and ``state.db`` in ``mode=ro``: the dispatcher's
write transactions are never blocked or joined.

What it returns
---------------
``session`` / ``sessions``
    Live chat sessions of the launch profile, newest activity first. ``topic`` is
    the session's first user message (what the conversation is actually about),
    ``since_last`` is the seconds since its last activity.
``agents``
    Running kanban cards, each with the role parsed from its title prefix
    (``arbiter: …``) and the session that opened it (``session``).
``roster``
    Every known sub-agent role with its state, so a client can draw the tree.
``counts`` / ``queue``
    Board counters and the next few cards waiting.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from typing import Any

from fastapi import APIRouter

router = APIRouter()

# profile -> roles it can play. Order is the display order inside the box.
ROLE_MAP = {
    "arastirmaci": ["explorer", "oracle", "observer"],
    "yazici": ["fixer", "designer"],
    "denetci": ["proctor", "arbiter", "paladin", "hunter"],
    "default": ["orchestrator"],
}

# Every role the panel knows about, in display order (orchestrator is the box header).
SUB_ROLES = [
    ("explorer", "arastirmaci"),
    ("oracle", "arastirmaci"),
    ("observer", "arastirmaci"),
    ("fixer", "yazici"),
    ("designer", "yazici"),
    ("proctor", "denetci"),
    ("arbiter", "denetci"),
    ("paladin", "denetci"),
    ("hunter", "denetci"),
]
ALL_ROLES = ["orchestrator"] + [r for r, _ in SUB_ROLES]

LIVE_STATUSES = ("running", "review", "ready", "todo", "blocked", "scheduled")
INTERNAL_SOURCES = {"cron", "oneshot", "kanban", "tool", "subagent", "internal"}

# Languages Hermes ships catalogs for (agent/i18n.py SUPPORTED_LANGUAGES).
SUPPORTED_LANGUAGES = (
    "en", "zh", "zh-hant", "ja", "de", "es", "fr", "tr", "uk",
    "af", "ko", "it", "ga", "pt", "ru", "hu", "ar",
)

_ROLE_RE = re.compile(r"^\s*\[?([a-z]{4,12})\]?\s*[:\-–—]\s*", re.I)
_SESSION_RE = re.compile(r"session:\s*([A-Za-z0-9_-]{6,})")


def _hermes_home() -> Path:
    env = os.environ.get("HERMES_HOME", "").strip()
    if env:
        return Path(env)
    return Path(os.environ.get("LOCALAPPDATA", "")) / "hermes"


def _board_path() -> Path:
    env = os.environ.get("HERMES_KANBAN_DB", "").strip()
    if env:
        return Path(env)
    return _hermes_home() / "kanban.db"


def _connect(path: Path) -> sqlite3.Connection:
    uri = f"file:{path.as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=3.0)
    conn.row_factory = sqlite3.Row
    return conn


def _language() -> str:
    """``display.language`` from config.yaml — the language the app is running in."""
    try:
        import yaml  # shipped with Hermes

        cfg = yaml.safe_load((_hermes_home() / "config.yaml").read_text(encoding="utf-8")) or {}
        lang = str(((cfg.get("display") or {}).get("language")) or "").strip().lower()
    except Exception:
        lang = ""
    if lang in SUPPORTED_LANGUAGES:
        return lang
    if lang.startswith("zh"):
        return "zh-hant" if any(t in lang for t in ("tw", "hk", "mo", "hant")) else "zh"
    return "en"


def _role_of(title: str, assignee: str) -> str:
    """Explicit ``role:`` prefix in the title wins; otherwise the profile's first role."""
    m = _ROLE_RE.match(title or "")
    if m:
        candidate = m.group(1).lower()
        if candidate in ALL_ROLES:
            return candidate
    roles = ROLE_MAP.get(assignee) or []
    return roles[0] if roles else (assignee or "?")


def _task_row(row: sqlite3.Row, now: float) -> dict[str, Any]:
    started = row["started_at"] or row["worker_started_at"] or 0
    heartbeat = row["last_heartbeat_at"] or 0
    title = row["title"] or ""
    assignee = row["assignee"] or "?"
    body = row["body"] or ""
    marker = _SESSION_RE.search(body)
    return {
        "id": row["id"],
        "title": title,
        "assignee": assignee,
        "role": _role_of(title, assignee),
        "session": (row["session_id"] or (marker.group(1) if marker else "")),
        "status": row["status"],
        "priority": row["priority"],
        "elapsed": int(now - started) if started else 0,
        "heartbeat_age": int(now - heartbeat) if heartbeat else None,
        "model": row["model_override"] or "",
        "provider": row["provider_override"] or "",
        "workspace": row["workspace_path"] or "",
        "failures": row["consecutive_failures"] or 0,
        "last_error": (row["last_failure_error"] or "")[:300],
        "is_goal": bool(row["goal_mode"]),
    }


# --------------------------------------------------------------------------- topic


def _clean(text: str, limit: int = 90) -> str:
    text = re.sub(r"```.*?```", " ", text or "", flags=re.S)
    text = re.sub(r"[#*_>`]+", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > limit:
        text = text[: limit - 1].rstrip() + "…"
    return text


def _message_text(raw: Any) -> str:
    if isinstance(raw, str):
        stripped = raw.strip()
        if stripped[:1] in "[{":
            try:
                return _message_text(json.loads(stripped))
            except (ValueError, TypeError):
                return stripped
        return stripped
    if isinstance(raw, list):
        parts = []
        for item in raw:
            if isinstance(item, dict):
                parts.append(str(item.get("text") or item.get("content") or ""))
            elif isinstance(item, str):
                parts.append(item)
        return " ".join(p for p in parts if p)
    if isinstance(raw, dict):
        return str(raw.get("text") or raw.get("content") or "")
    return ""


def _session_topic(db_path: Path, session_id: str) -> str:
    """First user message of the session — what the conversation is actually about."""
    if not db_path.is_file() or not session_id:
        return ""
    try:
        with closing(_connect(db_path)) as conn:
            row = conn.execute(
                "SELECT content FROM messages WHERE session_id=? AND role='user' "
                "ORDER BY timestamp ASC, rowid ASC LIMIT 1",
                (session_id,),
            ).fetchone()
    except (sqlite3.Error, OSError):
        return ""
    return _clean(_message_text(row["content"])) if row else ""


def _live_sessions(limit: int = 4) -> list[dict[str, Any]]:
    """Live chat sessions of the launch profile, newest activity first."""
    db_path = _hermes_home() / "state.db"
    if not db_path.is_file():
        return []
    now = time.time()
    try:
        with closing(_connect(db_path)) as conn:
            rows = conn.execute(
                """
                SELECT id, title, source, started_at, last_activity_at,
                       last_activity_description, message_count, model
                  FROM sessions
                 WHERE COALESCE(message_count, 0) > 0
                 ORDER BY COALESCE(last_activity_at, started_at) DESC
                 LIMIT 12
                """
            ).fetchall()
    except (sqlite3.Error, OSError):
        return []

    out: list[dict[str, Any]] = []
    for row in rows:
        source = (row["source"] or "").lower()
        if source in INTERNAL_SOURCES:
            continue
        last = row["last_activity_at"] or row["started_at"] or 0
        age = now - last
        if age > 600:  # 10 min: a long tool call must not drop the session
            continue
        topic = _clean(row["title"] or "") or _session_topic(db_path, row["id"])
        out.append(
            {
                "id": row["id"],
                "topic": topic or "",
                "source": source or "chat",
                "status": "working" if age < 150 else "idle",
                "elapsed": int(now - (row["started_at"] or last)),
                "since_last": int(age),
                "model": row["model"] or "",
                "messages": int(row["message_count"] or 0),
            }
        )
        if len(out) >= limit:
            break
    return out


# --------------------------------------------------------------------------- status


def _idle_roster() -> list[dict[str, Any]]:
    return [
        {"role": r, "profile": p, "state": "idle", "title": "", "elapsed": 0, "id": ""}
        for r, p in SUB_ROLES
    ]


@router.get("/status")
def status(limit: int = 40) -> dict[str, Any]:
    """Live board state: the orchestrator session, its sub-agents, then the queue."""
    path = _board_path()
    now = time.time()
    sessions = _live_sessions()
    lang = _language()
    if not path.is_file():
        return {
            "ok": False,
            "error": "kanban.db not found",
            "path": str(path),
            "lang": lang,
            "session": sessions[0] if sessions else None,
            "sessions": sessions,
            "agents": [],
            "roster": _idle_roster(),
            "counts": {},
            "ts": now,
        }

    try:
        with closing(_connect(path)) as conn:
            cur = conn.execute(
                """
                SELECT id, title, body, assignee, status, priority, started_at, worker_started_at,
                       last_heartbeat_at, model_override, provider_override, workspace_path,
                       consecutive_failures, last_failure_error, goal_mode, session_id
                  FROM tasks
                 WHERE status IN ('running','review','ready','todo','blocked','scheduled')
                 ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'review' THEN 1 WHEN 'blocked' THEN 2
                                      WHEN 'ready' THEN 3 WHEN 'todo' THEN 4 ELSE 5 END,
                          priority DESC, rowid DESC
                 LIMIT ?
                """,
                (max(1, min(int(limit), 200)),),
            )
            tasks = [_task_row(r, now) for r in cur.fetchall()]

            counts = {s: 0 for s in LIVE_STATUSES}
            for row in conn.execute("SELECT status, COUNT(*) AS n FROM tasks GROUP BY status"):
                counts[row["status"]] = row["n"]

            done_today = conn.execute(
                "SELECT COUNT(*) FROM tasks WHERE status='done' AND completed_at >= ?",
                (now - 86400,),
            ).fetchone()[0]
    except (sqlite3.Error, OSError) as exc:
        return {
            "ok": False,
            "error": f"{type(exc).__name__}: {exc}",
            "lang": lang,
            "session": sessions[0] if sessions else None,
            "sessions": sessions,
            "agents": [],
            "roster": _idle_roster(),
            "counts": {},
            "ts": now,
        }

    running = [t for t in tasks if t["status"] == "running"]
    by_role: dict[str, dict[str, Any]] = {}
    for task in running:
        by_role.setdefault(task["role"], task)

    roster = []
    for role, profile in SUB_ROLES:
        task = by_role.get(role)
        roster.append(
            {
                "role": role,
                "profile": profile,
                "state": "running" if task else "idle",
                "title": (task or {}).get("title", ""),
                "elapsed": (task or {}).get("elapsed", 0),
                "id": (task or {}).get("id", ""),
            }
        )

    return {
        "ok": True,
        "board": str(path),
        "ts": now,
        "lang": lang,
        "session": sessions[0] if sessions else None,
        "sessions": sessions,
        "agents": running,
        "running_count": len(running),
        "roster": roster,
        "queue": [t for t in tasks if t["status"] != "running"],
        "counts": {**counts, "done_24h": done_today},
        "profile_roles": ROLE_MAP,
    }


@router.get("/health")
def health() -> dict[str, Any]:
    path = _board_path()
    return {"ok": path.is_file(), "board": str(path), "hermes_home": str(_hermes_home())}
