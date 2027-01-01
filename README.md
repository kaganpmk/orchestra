# Orchestra

**A live parallel-agent pane for Hermes Desktop.** One box per chat session, and inside it only the
sub-agents that are running right now — role, task and elapsed time. Hover a box to expand it in
place and read every task in full; click it to jump to that chat.

![The Orchestra pane in the Hermes sidebar](docs/panel.png)

![Sub-agents running under a session](docs/agents.png)

---

## Install

```bash
hermes plugins install orchestra
```

Orchestra lives in the curated Hermes plugin catalog (`hermes plugins search orchestra`), so the
bare name is enough. The git URL `https://github.com/kaganpmk/orchestra` still works as a direct
source.

Then three short steps:

1. **Restart Hermes Desktop.** The desktop half of the plugin loads at startup.
2. **Capabilities → Plugins → Orchestra → enable.** New plugins arrive disabled; skip this and the
   pane never appears.
3. If the pane is still not on screen: **Layout editor → double-click** (resets the layout and
   places every registered pane).

The status bar also gets a compact `N·M` chip (active agents · sub-agents).

### Manual install

Copy this folder to `%LOCALAPPDATA%\hermes\plugins\orchestra\`
(`~/.local/share/hermes/plugins/` on Linux, `~/Library/Application Support/hermes/plugins/` on
macOS) and restart. Hermes copies the `desktop/` half into the app's `desktop-plugins/` folder on
its own.

## Requirements

- Hermes Agent **>= 0.23.0** (desktop app).
- The **kanban board** — the pane reads `kanban.db`. With no running cards it still lists your live
  sessions cleanly as compact cards.
- Card titles prefixed with the role, e.g. `arbiter: review the parser`. The prefix is what puts a
  card under the right role; without it the card falls back to its profile's first role.

## Configuration

Worker profiles are mapped to roles. Defaults:

```yaml
plugins:
  orchestra:
    profiles:
      researcher: [explorer, oracle, observer]
      writer: [fixer, designer]
      auditor: [proctor, arbiter, paladin, hunter]
      default: [orchestrator]
```

If your profiles are named differently, override the map in `config.yaml` — it is re-read every
30 seconds, no restart needed:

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

### Which session owns a card

`tasks.session_id` is empty in practice, so a card is matched to its session in this order:

1. a `<!-- session:<id> -->` marker in the card body (exact — write it when you open the card),
2. the card's **workspace**: the session whose recent messages mention that folder,
3. the session that was writing messages right before the card appeared,
4. otherwise the card gets its own `other session` box — never a guessed parent.

## Languages

The pane follows `display.language` from `config.yaml` and ships strings for every language Hermes
has a catalog for: `en tr de es fr it pt ru uk ar ja ko zh zh-hant hu af ga`.

## Performance

Measured on Windows 11, 16 GB, Hermes 0.23:

| | |
|---|---|
| `/status` latency | **0.27 ms** (200-call average; connections and topics cached) |
| Load | 15 calls/min → **4.1 ms/min** ≈ 0.007 % of one core |
| Poll interval | 4 s while agents run, 12 s when idle, **paused** while the window is in the background |
| Extra processes | **none** — the API runs inside the gateway |
| UI cost | one small React tree, re-rendered once a second for the clocks |
| Package size | ~32 KB of JS + ~30 KB of Python, no dependencies |

## Uninstall

```bash
hermes plugins remove orchestra
```

That deletes `plugins/orchestra/` and drops the entry from `plugins.enabled`. Two leftovers are
harmless but easy to clear:

- `desktop-plugins/orchestra/` — the app prunes it on the next start; delete the folder if it stays.
- the `plugins.orchestra` block in `config.yaml` (your profile map) — `hermes config unset plugins.orchestra`.

Restart Hermes Desktop afterwards: the pane and status bar chip are gone.

## License

MIT — see [LICENSE](LICENSE).

---

[Türkçe README](README.tr.md)
