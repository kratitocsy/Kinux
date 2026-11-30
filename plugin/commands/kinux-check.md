---
description: Run Kinux on this project's design and checks, and report the score, the faults the checks missed, and the viewer link.
---
Run Kinux's builder on this project through the plugin's MCP server "builder". Kinux decides every result;
you report it, you never compute or guess one.

1. Call mcp__plugin_kinux_builder__kinux_start_run (no arguments).
2. Call mcp__plugin_kinux_builder__kinux_wait_for_run with that run id until its state is not "running".
   If it failed, report the reason as Kinux gave it and stop.
3. Call mcp__plugin_kinux_builder__kinux_get_findings and mcp__plugin_kinux_builder__kinux_open_viewer.
   The session viewer usually opens in the person's browser by itself when the run starts; give its link
   (session_viewer_url) anyway, once: it follows every run of this session live.
4. Tell the person, briefly:
   - the score as Kinux reported it, with its interval and checkable fraction (never the score alone);
   - how many faults survived, and the few most important ones in plain words (which part, what fault);
   - anything NOT_CHECKED or ERROR, and why: these are never a pass;
   - the live viewer link (session_viewer_url).
5. Offer next steps: /kinux-team to strengthen the checks, /kinux-villain to attack them element by element.

A FAIL is information to report, not an obstacle to route around. Do not edit the design or the checks here.
