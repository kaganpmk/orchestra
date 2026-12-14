# Orchestra — live parallel-agent pane for Hermes

A right-sidebar pane for **Hermes Desktop** that shows what your parallel agents are doing *right now*.

One box per live chat session, titled with that session's real topic. Inside the box, only the
sub-agents that are currently running — role, task and elapsed time. Hover a box to expand it in
place and read every task in full; click it to jump to that chat.

```
┌ Orchestra ────────────────────── 3 agents ┐
│ ready 1   review 0   blocked 0   24h 12   │
│                                           │
│ ● orchestrator                     4m 12s │
│   kanka sa bizim paralel ajanlar…         │
│   │ ● explorer   pamuktech repo özeti 12s │
│   │ ● fixer      gcd betiği           9s  │
│   │ ● proctor    sır taraması         9s  │
└───────────────────────────────────────────┘
```

## Install

```bash
hermes plugins install https://github.com/kaganpmk/orchestra
```

Then **restart Hermes Desktop**. The pane registers itself in the right sidebar and the status bar
shows `⚙ N`. If the right sidebar is hidden, show it once (the sidebar toggle in the title bar) —
the pane lives there.

Manual install: copy this folder to `%LOCALAPPDATA%\hermes\plugins\orchestra\`
(`~/.local/share/hermes/plugins/` on Linux, `~/Library/Application Support/hermes/plugins/` on
macOS) and restart. Hermes copies the `desktop/` half into the app's `desktop-plugins/` folder on
its own.

## What it needs to show agents

- Hermes Agent **>= 0.23.0** (desktop app).
- The **kanban board** — the pane reads `kanban.db`. With no cards it still lists your live
  sessions, just with `no sub-agent running`.
- Card titles prefixed with the role, e.g. `arbiter: review the parser`. The prefix is what puts a
  card under the right role; without it the card falls back to its profile's first role.

## Configuration

Worker profiles are mapped to roles. The defaults are:

```yaml
plugins:
  orchestra:
    profiles:
      researcher: [explorer, oracle, observer]
      writer: [fixer, designer]
      auditor: [proctor, arbiter, paladin, hunter]
      default: [orchestrator]
```

If your profiles are named differently, override the map in `config.yaml` — the pane reads it at
runtime (re-read every 30 s, no restart needed):

```yaml
plugins:
  orchestra:
    profiles:
      arastirmaci: [explorer, oracle, observer]
      yazici: [fixer, designer]
      denetci: [proctor, arbiter, paladin, hunter]
```

## How it works

| Piece | Path | Runs in |
|---|---|---|
| UI | `desktop/plugin.js` | Desktop renderer, via `@hermes/plugin-sdk` |
| API | `dashboard/plugin_api.py` | Gateway process, mounted at `/api/plugins/orchestra/` |

The backend opens `kanban.db` and `state.db` **read-only** (`mode=ro`), so the dispatcher's write
transactions are never blocked. It returns:

- `sessions[]` — live chats with `topic` (the session's first user message) and `since_last`
- `agents[]` — running cards with `role` and the `session` that opened it
- `roster[]`, `counts`, `queue`, `lang`

### Session attribution

`tasks.session_id` is empty in practice, so a card is matched to its session through a marker in the
card body:

```html
<!-- session:local-0cfac32b… -->
```

Write it when you open the card (a one-line wrapper around `hermes kanban create` is enough). Cards
without a marker are shown under the first live session.

## Languages

The pane follows `display.language` from `config.yaml` and ships strings for every language Hermes
has a catalog for: `en tr de es fr it pt ru uk ar ja ko zh zh-hant hu af ga`.

## Performance

Measured on Windows 11, 16 GB, Hermes 0.23:

| | |
|---|---|
| `/status` latency | **~12 ms** warm (SQLite reads, connections and topics cached) |
| Poll interval | 4 s while agents run, 12 s when idle, **paused** while the window is in the background |
| Extra processes | **none** — the API runs inside the gateway |
| UI cost | one small React tree, re-rendered once a second for the clocks |
| Package size | ~20 KB of JS + ~14 KB of Python, no dependencies |

## License

MIT — see [LICENSE](LICENSE).
