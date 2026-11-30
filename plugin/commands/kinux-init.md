---
description: Set up Kinux for this project by writing kinux.json, the file that tells Kinux which design and checks to use.
---
Help the person create `kinux.json` at the root of this project. Kinux's MCP servers read it when they start.

1. Look for the design: a KiCad schematic (`*.kicad_sch`) or a SPICE netlist (`*.cir`, `*.sp`). If there
   are several, ask which one.
2. Look for a check suite in Kinux's check language (a Markdown file with `## Simulation` blocks and
   `assert:` lines). If there is none, say so and offer to draft one from the design's purpose, using the
   format in the plugin README; the person reviews it before it is used.
3. A KiCad design also needs a sidecar JSON (sources, and which SPICE model stands for which part) and
   usually a folder of SPICE models. Look for them; if missing, explain what is needed. Never invent a
   model: a part without one is reported NOT_CHECKED, which is correct.
4. Write `kinux.json` with paths relative to the project root, for example:

   ```json
   { "design": "hardware/board.kicad_sch", "checks": "checks.md", "sidecar": "kinux.sidecar.json", "model-dir": "models" }
   ```

   Allowed keys: design, checks, sidecar, model-dir, thermal-model, intent, ngspice-compat, jobs, cache,
   doc, regions, budget, suite-out. Paths must be inside this project (it is the only folder the container
   can see).
5. Tell the person to reconnect the Kinux servers (`/mcp`, or restart Claude Code), then run /kinux-check.
