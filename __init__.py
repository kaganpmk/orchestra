"""Orkestra status plugin (backend half).

The desktop sidebar pane reaches this plugin's routes under
``/api/plugins/orkestra-durum/`` (see ``dashboard/plugin_api.py``). The agent
half intentionally registers no hooks or tools: this plugin only reads state.
"""

from __future__ import annotations

PLUGIN_NAME = "orkestra-durum"


def register(ctx) -> None:
    """No agent-side registrations.

    This plugin only serves the dashboard API in ``dashboard/plugin_api.py``; it
    registers no tools, hooks or middleware, so the agent half stays inert.
    """
    return None
