# Orkestra — live parallel-agent pane for Hermes

A right-sidebar pane for **Hermes Desktop** that shows what your parallel agents are doing *right now*.

One box per live chat session, titled with that session's real topic. Inside the box, only the
sub-agents that are currently running — role, task and elapsed time. Hover a box to expand it in
place and read every task in full; click it to jump to that chat.

```
┌ Orkestra ─────────────────────── 3 agents ┐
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
hermes plugins install https://github.com/<you>/orkestra-durum
```

Then restart Hermes Desktop. The pane appears in the right sidebar; the status bar shows `⚙ N`.

Manual install (no CLI): copy this folder to `%LOCALAPPDATA%\hermes\plugins\orkestra-durum\`
(`~/.local/share/hermes/plugins/` on Linux, `~/Library/Application Support/hermes/plugins/` on
macOS) and restart. Hermes copies the `desktop/` half into the app's `desktop-plugins/` folder on
its own.

## Requirements

- Hermes Agent **>= 0.23.0** (desktop app).
- The **kanban board** — the pane reads `kanban.db`. Without cards it simply shows the sessions.
- Card titles prefixed with the role, e.g. `arbiter: review the parser`. The prefix is what puts a
  card under the right role; without it the card falls back to its profile's first role.

## How it works

| Piece | Path | Runs in |
|---|---|---|
| UI | `desktop/plugin.js` | Desktop renderer, via `@hermes/plugin-sdk` |
| API | `dashboard/plugin_api.py` | Gateway process, mounted at `/api/plugins/orkestra-durum/` |

The backend opens `kanban.db` and `state.db` **read-only** (`mode=ro`), so the dispatcher's write
transactions are never blocked. It returns:

- `sessions[]` — live chats with `topic` (the session's first user message) and `since_last`
- `agents[]` — running cards with `role` and the `session` that opened it
- `roster[]`, `counts`, `queue`

The UI polls `/status` every 4 s and ticks its clocks locally once a second — no CLI is spawned, no
process is started per poll.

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
| `/status` latency | **~12 ms** (3 runs: 11.7 / 12.2 / 12.3 ms) |
| Poll interval | 4 s → ~0.3 % of one core |
| Extra processes | **none** — the API runs inside the gateway |
| UI cost | one small React tree, re-rendered once a second for the clocks |
| Package size | ~21 KB of JS + ~12 KB of Python, no dependencies |

## License

MIT — see [LICENSE](LICENSE).
