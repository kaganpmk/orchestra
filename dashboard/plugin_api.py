"""Orchestra — live parallel-agent status for the Hermes desktop sidebar.

Backend half. Mounted at ``/api/plugins/orchestra/`` and served from inside the
gateway process, so a poll costs one SQLite read and no extra process.

Every read opens ``kanban.db`` and ``state.db`` in ``mode=ro``: the dispatcher's
write transactions are never blocked or joined. From ``state.db`` it reads the
``sessions`` table (topic, activity, model) and the ``messages`` table — the
session's first user message, the last message (to tell a running turn from a
finished one), and the recent messages used to attribute a card to the chat that
opened it. ``config.yaml`` is read for the display language and the profile→role
map. Nothing is written anywhere.

Paths come from ``get_hermes_home()``, so the pane follows the *active* profile
(context override → ``HERMES_HOME`` → platform default) instead of the launch
environment. Connections and session topics are cached per profile, because a
session's first user message never changes.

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
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter

router = APIRouter()

# Default profile -> roles map. Override with ``plugins.orchestra.profiles`` in
# config.yaml when your worker profiles are named differently.
DEFAULT_PROFILES: dict[str, list[str]] = {
    "researcher": ["explorer", "oracle", "observer"],
    "writer": ["fixer", "designer"],
    "auditor": ["proctor", "arbiter", "paladin", "hunter"],
    "default": ["orchestrator"],
}

# Every role the panel knows about, in display order (orchestrator is the box header).
SUB_ROLES = [
    ("explorer", "researcher"),
    ("oracle", "researcher"),
    ("observer", "researcher"),
    ("fixer", "writer"),
    ("designer", "writer"),
    ("proctor", "auditor"),
    ("arbiter", "auditor"),
    ("paladin", "auditor"),
    ("hunter", "auditor"),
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

# --------------------------------------------------------------------------- paths


try:  # public Hermes API — resolves the *active* profile, not the launch env
    from hermes_constants import get_hermes_home as _hermes_home_api
except Exception:  # pragma: no cover - older Hermes without the helper
    _hermes_home_api = None

try:  # the board is shared by every profile, so its path comes from Hermes
    from hermes_cli.kanban_db import kanban_db_path as _kanban_db_path
except Exception:  # pragma: no cover - older Hermes without the helper
    _kanban_db_path = None

try:  # Hermes ships its own YAML reader; PyYAML is not a dependency
    from hermes_yaml import safe_load as _yaml_safe_load
except Exception:  # pragma: no cover - older Hermes without the helper
    _yaml_safe_load = None


def _hermes_home() -> Path:
    """Home of the active profile: context override → ``HERMES_HOME`` → platform default.

    ``get_hermes_home()`` is what the gateway itself uses, so a session running
    under a non-default profile reads that profile's ``kanban.db``/``state.db``
    instead of the default one. The env-var fallback only covers builds that do
    not expose the helper.
    """
    if _hermes_home_api is not None:
        try:
            return Path(_hermes_home_api())
        except Exception:
            pass
    env = os.environ.get("HERMES_HOME", "").strip()
    if env:
        return Path(env)
    return Path(os.environ.get("LOCALAPPDATA", "")) / "hermes"


def _profile_identity() -> tuple[str, Path]:
    """``(profile_id, root_home)`` for the active profile.

    ``get_hermes_home()`` returns the *profile* directory (``…/hermes/profiles/x``)
    when a non-default profile is active, and the root home otherwise. The root is
    what holds ``profiles/``, so it is derived from the parent name instead of
    being guessed.
    """
    home = _hermes_home()
    if home.parent.name == "profiles":
        return home.name, home.parent.parent
    return "default", home


def _dig(data: Any, *keys: str) -> Any:
    """Walk nested dicts without raising on a non-dict in the middle."""
    cur = data
    for key in keys:
        if not isinstance(cur, dict):
            return None
        cur = cur.get(key)
    return cur


def _profile_title(profile_dir: Path, profile_id: str) -> str:
    """Display name of a profile: ``ui_meta.hermes-bots.title`` → ``title`` → ``name``.

    ``profile.yaml`` is what the desktop app writes when a bot is renamed, so its
    ``ui_meta`` title is the name the user actually sees. A profile without any
    title falls back to ``orchestrator`` for the default profile and to its own id
    otherwise, which keeps the panel readable instead of blank.
    """
    data: Any = {}
    try:
        path = Path(profile_dir) / "profile.yaml"
        if _yaml_safe_load is not None and path.is_file():
            loaded = _yaml_safe_load(path.read_text(encoding="utf-8")) or {}
            if isinstance(loaded, dict):
                data = loaded
    except Exception:
        data = {}
    for candidate in (
        _dig(data, "ui_meta", "hermes-bots", "title"),
        _dig(data, "title"),
        _dig(data, "name"),
    ):
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return "orchestrator" if profile_id == "default" else profile_id


def _board_path() -> Path:
    """``kanban.db`` — one board shared by every profile, so Hermes resolves it.

    ``kanban_db_path()`` honours ``HERMES_KANBAN_DB`` and the board directory;
    the profile home is deliberately *not* used here, because a per-profile
    board path points at a file that does not exist.
    """
    if _kanban_db_path is not None:
        try:
            return Path(_kanban_db_path())
        except Exception:
            pass
    env = os.environ.get("HERMES_KANBAN_DB", "").strip()
    if env:
        return Path(env)
    return _hermes_home() / "kanban.db"


# --------------------------------------------------------------------------- cache

_CONN_LOCK = threading.Lock()
_CONNS: dict[str, sqlite3.Connection] = {}
_TOPICS: dict[tuple[str, str], str] = {}
_CONFIG: dict[str, Any] = {
    "at": 0.0,
    "home": "",
    "profiles": DEFAULT_PROFILES,
    "lang": "en",
    "profile": "default",
    "agent_name": "orchestrator",
    "profile_titles": {"default": "orchestrator"},
}


def _connect(path: Path) -> sqlite3.Connection:
    """One read-only connection per database file, reused across polls."""
    key = str(path)
    with _CONN_LOCK:
        conn = _CONNS.get(key)
        if conn is not None:
            return conn
        uri = f"file:{path.as_posix()}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=3.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        _CONNS[key] = conn
        return conn


def _reset_connections() -> None:
    with _CONN_LOCK:
        for conn in _CONNS.values():
            try:
                conn.close()
            except sqlite3.Error:
                pass
        _CONNS.clear()


def _config() -> dict[str, Any]:
    """``display.language``, the profile map and the profile display names.

    Re-read at most every 30 s per profile. The title map is built here because it
    is a handful of small YAML reads and every poll needs it: the panel labels the
    active agent and each worker profile with the name the user gave it.
    """
    now = time.time()
    home = str(_hermes_home())
    if now - _CONFIG["at"] < 30 and _CONFIG.get("home") == home:
        return _CONFIG
    profiles = DEFAULT_PROFILES
    lang = "en"
    agent_override = ""
    profile_id, root_home = _profile_identity()
    titles: dict[str, str] = {"default": _profile_title(root_home, "default")}
    try:
        profiles_dir = root_home / "profiles"
        if profiles_dir.is_dir():
            for entry in sorted(profiles_dir.iterdir()):
                if entry.is_dir() and not entry.name.startswith("."):
                    titles[entry.name] = _profile_title(entry, entry.name)
    except OSError:
        pass
    agent_name = titles.get(profile_id) or _profile_title(_hermes_home(), profile_id)
    try:
        if _yaml_safe_load is None:
            raise RuntimeError("hermes_yaml unavailable")
        cfg = _yaml_safe_load((Path(home) / "config.yaml").read_text(encoding="utf-8")) or {}
        raw_lang = str(((cfg.get("display") or {}).get("language")) or "").strip().lower()
        if raw_lang in SUPPORTED_LANGUAGES:
            lang = raw_lang
        elif raw_lang.startswith("zh"):
            lang = "zh-hant" if any(t in raw_lang for t in ("tw", "hk", "mo", "hant")) else "zh"
        orchestra_cfg = (cfg.get("plugins") or {}).get("orchestra") or {}
        override = orchestra_cfg.get("profiles")
        if isinstance(override, dict) and override:
            merged = {k: [str(r) for r in v] for k, v in override.items() if isinstance(v, list) and v}
            if merged:
                profiles = merged
        # An explicit name in config.yaml outranks profile.yaml: it is the operator
        # saying "call this agent X" for this profile.
        agent_override = str(orchestra_cfg.get("agent_name") or "").strip()
    except Exception:
        pass
    if agent_override:
        agent_name = agent_override
    _CONFIG.update(
        {
            "at": now,
            "home": home,
            "profiles": profiles,
            "lang": lang,
            "profile": profile_id,
            "agent_name": agent_name,
            "profile_titles": titles,
        }
    )
    return _CONFIG


def _profiles() -> dict[str, list[str]]:
    return _config()["profiles"]


def _role_of(title: str, assignee: str) -> str:
    """Explicit ``role:`` prefix in the title wins; otherwise the profile's first role."""
    m = _ROLE_RE.match(title or "")
    if m:
        candidate = m.group(1).lower()
        if candidate in ALL_ROLES:
            return candidate
    roles = _profiles().get(assignee) or []
    return roles[0] if roles else (assignee or "?")


# --------------------------------------------------------------------------- rows


def _task_row(row: sqlite3.Row, now: float, profile_titles: dict[str, str] | None = None) -> dict[str, Any]:
    started = row["started_at"] or row["worker_started_at"] or 0
    heartbeat = row["last_heartbeat_at"] or 0
    title = row["title"] or ""
    assignee = row["assignee"] or "?"
    body = row["body"] or ""
    marker = _SESSION_RE.search(body)
    titles = profile_titles if profile_titles is not None else _config()["profile_titles"]
    # An unassigned card has no profile to name; keep the two fields empty rather
    # than echoing the "?" placeholder into the UI.
    known = assignee not in ("", "?")
    return {
        "id": row["id"],
        "title": title,
        "assignee": assignee,
        "profile": assignee if known else "",
        "profile_name": (titles.get(assignee, assignee) if known else ""),
        "role": _role_of(title, assignee),
        "session": (row["session_id"] or (marker.group(1) if marker else "")),
        "status": row["status"],
        "priority": row["priority"],
        "created_at": row["created_at"] or 0,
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
    """First user message of the session — cached per profile, it never changes."""
    key = (str(db_path), session_id)
    cached = _TOPICS.get(key)
    if cached is not None:
        return cached
    if not db_path.is_file() or not session_id:
        return ""
    try:
        conn = _connect(db_path)
        row = conn.execute(
            "SELECT content FROM messages WHERE session_id=? AND role='user' "
            "ORDER BY timestamp ASC, rowid ASC LIMIT 1",
            (session_id,),
        ).fetchone()
    except (sqlite3.Error, OSError):
        _reset_connections()
        return ""
    topic = _clean(_message_text(row["content"])) if row else ""
    if topic:
        _TOPICS[key] = topic
    return topic


def _session_for_workspace(db_path: Path, workspace: str, ts: float) -> str:
    """The session whose recent messages mention the card's workspace folder."""
    if not db_path.is_file() or not workspace or not ts:
        return ""
    name = workspace.replace("\\", "/").rstrip("/").split("/")[-1]
    if len(name) < 3:
        return ""
    try:
        conn = _connect(db_path)
        row = conn.execute(
            "SELECT session_id FROM messages WHERE timestamp BETWEEN ? AND ? AND content LIKE ? "
            "ORDER BY timestamp DESC LIMIT 1",
            (ts - 900, ts, f"%{name}%"),
        ).fetchone()
    except (sqlite3.Error, OSError):
        _reset_connections()
        return ""
    return str(row["session_id"]) if row else ""


def _session_at(db_path: Path, ts: float) -> str:
    """The session that was writing messages right before *ts* — the card's author."""
    if not db_path.is_file() or not ts:
        return ""
    try:
        conn = _connect(db_path)
        row = conn.execute(
            "SELECT session_id FROM messages WHERE timestamp <= ? ORDER BY timestamp DESC LIMIT 1",
            (ts,),
        ).fetchone()
    except (sqlite3.Error, OSError):
        _reset_connections()
        return ""
    return str(row["session_id"]) if row else ""


def _turn_state(db_path: Path, session_id: str) -> tuple[float, bool]:
    """(seconds since the last user message, is the turn still running).

    ``last_activity_at`` moves on every message, so it can neither anchor a clock
    nor tell a finished turn from a running one. The last message can: a tool
    result, an assistant message that still carries tool calls, or a user message
    all mean the agent is mid-turn; an assistant message without tool calls is
    the final answer.
    """
    if not db_path.is_file() or not session_id:
        return 0.0, False
    try:
        conn = _connect(db_path)
        last = conn.execute(
            "SELECT role, tool_calls, timestamp FROM messages WHERE session_id=? "
            "ORDER BY timestamp DESC, rowid DESC LIMIT 1",
            (session_id,),
        ).fetchone()
        user = conn.execute(
            "SELECT MAX(timestamp) FROM messages WHERE session_id=? AND role='user'",
            (session_id,),
        ).fetchone()
    except (sqlite3.Error, OSError):
        _reset_connections()
        return 0.0, False
    now = time.time()
    since_user = now - float(user[0]) if user and user[0] else 0.0
    if not last:
        return since_user, False
    role = (last["role"] or "").lower()
    active = role in ("user", "tool") or (role == "assistant" and bool(last["tool_calls"]))
    # A turn abandoned mid-flight (crash, interrupt) leaves a tool result as the
    # last message forever; without a cap it would read as "working" for days.
    if active and now - float(last["timestamp"] or 0) > 900:
        active = False
    return since_user, active


def _subagent_task(db_path: Path, session_id: str) -> str:
    """The delegated goal: the text after the last ``TASK:`` marker."""
    if not db_path.is_file() or not session_id:
        return ""
    try:
        conn = _connect(db_path)
        row = conn.execute(
            "SELECT content FROM messages WHERE session_id=? AND role='user' "
            "ORDER BY timestamp ASC, rowid ASC LIMIT 1",
            (session_id,),
        ).fetchone()
    except (sqlite3.Error, OSError):
        _reset_connections()
        return ""
    text = _message_text(row["content"]) if row else ""
    if not text:
        return ""
    idx = text.rfind("TASK:")
    if idx >= 0:
        text = text[idx + 5:]
    return _clean(text)[:160]


def _delegate_children(db_path: Path, parents: set[str]) -> list[dict[str, Any]]:
    """Sub-agent sessions (``delegate_task``) still running under one of *parents*.

    ``delegate_task`` never writes a kanban card, so these children are invisible
    on the board. They do exist in ``state.db`` with ``source='subagent'`` and a
    ``parent_session_id``, which is enough to draw them under their chat.
    """
    if not db_path.is_file() or not parents:
        return []
    marks = ",".join("?" * len(parents))
    try:
        conn = _connect(db_path)
        rows = conn.execute(
            f"SELECT id, parent_session_id, started_at, title FROM sessions "
            f"WHERE source='subagent' AND parent_session_id IN ({marks}) "
            f"ORDER BY started_at DESC LIMIT 20",
            tuple(parents),
        ).fetchall()
    except (sqlite3.Error, OSError):
        _reset_connections()
        return []
    now = time.time()
    cfg = _config()
    active_profile = cfg["profile"]
    active_name = cfg["agent_name"]
    out: list[dict[str, Any]] = []
    for row in rows:
        sid = str(row["id"])
        _, active = _turn_state(db_path, sid)
        if not active:
            continue
        out.append(
            {
                "id": sid,
                "title": _subagent_task(db_path, sid) or (row["title"] or "subagent"),
                "role": "subagent",
                # A delegate_task child runs inside the active profile, so it is
                # labelled with that profile instead of an empty assignee.
                "assignee": active_profile,
                "profile": active_profile,
                "profile_name": active_name,
                "session": str(row["parent_session_id"]),
                "elapsed": int(now - (row["started_at"] or now)),
                "status": "running",
            }
        )
    return out


def _live_sessions(limit: int = 4, extra_ids: set[str] | None = None) -> list[dict[str, Any]]:
    """Live chat sessions of the launch profile, newest activity first.

    ``extra_ids`` are sessions that stay listed even when their last message is
    older than the activity window. A chat whose main agent is idle but whose
    sub-agent still runs writes no messages, so the age filter used to drop it
    and its card fell to whichever chat happened to be active.
    """
    db_path = _hermes_home() / "state.db"
    if not db_path.is_file():
        return []
    extra = {str(i) for i in (extra_ids or ()) if i}
    now = time.time()
    cols = (
        "id, title, source, started_at, last_activity_at, "
        "last_activity_description, message_count, model"
    )
    try:
        conn = _connect(db_path)
        rows = list(
            conn.execute(
                f"""
                SELECT {cols}
                  FROM sessions
                 WHERE COALESCE(message_count, 0) > 0
                 ORDER BY COALESCE(last_activity_at, started_at) DESC
                 LIMIT 12
                """
            ).fetchall()
        )
        if extra:
            marks = ",".join("?" * len(extra))
            rows += conn.execute(
                f"SELECT {cols} FROM sessions WHERE id IN ({marks})", tuple(extra)
            ).fetchall()
    except (sqlite3.Error, OSError):
        _reset_connections()
        return []

    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in sorted(
        rows, key=lambda r: (r["last_activity_at"] or r["started_at"] or 0), reverse=True
    ):
        sid = str(row["id"])
        if sid in seen:
            continue
        seen.add(sid)
        source = (row["source"] or "").lower()
        if source in INTERNAL_SOURCES:
            continue
        last = row["last_activity_at"] or row["started_at"] or 0
        age = now - last
        pinned = sid in extra
        since_user, turn_active = _turn_state(db_path, sid)
        if age > 180 and not pinned and not turn_active:
            continue  # 3 min: an idle chat is not an active session
        topic = _clean(row["title"] or "") or _session_topic(db_path, row["id"])
        out.append(
            {
                "id": row["id"],
                "topic": topic or "",
                "source": source or "chat",
                "status": "waiting" if pinned and not turn_active else ("working" if turn_active else "idle"),
                "waiting": bool(pinned and not turn_active),
                "turn_active": turn_active,
                "elapsed": int(now - (row["started_at"] or last)),
                "since_last": int(age),
                "since_user": int(since_user),
                "started_at": float(row["started_at"] or last),
                "last_activity_at": float(last),
                "model": row["model"] or "",
                "messages": int(row["message_count"] or 0),
            }
        )
        if len(out) >= limit and not pinned:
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
    cfg = _config()
    lang = cfg["lang"]
    identity = {
        "profile": cfg["profile"],
        "agent_name": cfg["agent_name"],
        "profile_titles": cfg["profile_titles"],
    }
    if not path.is_file():
        sessions = _live_sessions()
        return {
            "ok": False,
            "error": "kanban.db not found",
            "path": str(path),
            "lang": lang,
            **identity,
            "session": sessions[0] if sessions else None,
            "sessions": sessions,
            "agents": [],
            "roster": _idle_roster(),
            "counts": {},
            "ts": now,
        }

    try:
        conn = _connect(path)
        cur = conn.execute(
            """
            SELECT id, title, body, assignee, status, priority, created_at, started_at, worker_started_at,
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
        tasks = [_task_row(r, now, cfg["profile_titles"]) for r in cur.fetchall()]

        counts = {s: 0 for s in LIVE_STATUSES}
        for row in conn.execute("SELECT status, COUNT(*) AS n FROM tasks GROUP BY status"):
            counts[row["status"]] = row["n"]

        done_today = conn.execute(
            "SELECT COUNT(*) FROM tasks WHERE status='done' AND completed_at >= ?",
            (now - 86400,),
        ).fetchone()[0]
    except (sqlite3.Error, OSError) as exc:
        _reset_connections()
        sessions = _live_sessions()
        return {
            "ok": False,
            "error": f"{type(exc).__name__}: {exc}",
            "lang": lang,
            **identity,
            "session": sessions[0] if sessions else None,
            "sessions": sessions,
            "agents": [],
            "roster": _idle_roster(),
            "counts": {},
            "ts": now,
        }

    running = [t for t in tasks if t["status"] == "running"]

    # A card with no `session:` marker still has a creation time: give it to the
    # session that was running and still alive at that moment (the newest such
    # session wins). Without this a Rust card showed up under an unrelated chat.
    #
    # Owners are resolved *before* the session list is built: a chat that is only
    # waiting on its sub-agent writes no messages, so the age filter dropped it
    # and its card landed on whatever chat happened to be active.
    state_db = _hermes_home() / "state.db"
    for task in running:
        if task.get("session"):
            continue
        created = float(task.get("created_at") or 0)
        if not created:
            continue
        # 1) the session whose recent messages mention the card's workspace
        owner = _session_for_workspace(state_db, str(task.get("workspace") or ""), created)
        # 2) the session that was writing messages right before the card appeared
        if not owner:
            owner = _session_at(state_db, created)
        if owner:
            task["session"] = owner

    sessions = _live_sessions(extra_ids={t["session"] for t in running if t.get("session")})

    # delegate_task children never reach the board; read them from state.db so a
    # chat that spawns sub-agents shows them even without a kanban card.
    running += _delegate_children(state_db, {s["id"] for s in sessions})

    # 3) a card whose owner is not a real session falls back to the newest
    #    session that was alive when it was created
    for task in running:
        if task.get("session") and any(sess["id"] == task["session"] for sess in sessions):
            continue
        created = float(task.get("created_at") or 0)
        best = None
        for sess in sessions:
            start = float(sess.get("started_at") or 0)
            end = float(sess.get("last_activity_at") or start)
            if created and start <= created <= end and (best is None or start > float(best.get("started_at") or 0)):
                best = sess
        task["session"] = best["id"] if best else ""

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
        **identity,
        "session": sessions[0] if sessions else None,
        "sessions": sessions,
        "agents": running,
        "running_count": len(running),
        "roster": roster,
        "queue": [t for t in tasks if t["status"] != "running"],
        "counts": {**counts, "done_24h": done_today},
        "profiles": _profiles(),
    }


@router.get("/health")
def health() -> dict[str, Any]:
    path = _board_path()
    return {"ok": path.is_file(), "board": str(path), "hermes_home": str(_hermes_home())}
