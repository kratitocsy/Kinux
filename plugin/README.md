# Kinux plugin for Claude Code

Kinux designs and checks hardware the way a compiler checks code. This plugin connects Claude Code to Kinux:
four MCP servers (part, builder, team, villain), the specialist agents, and commands to run them.

**Today:** design mechanical parts from a description (`/kinux-make`: brackets, plates, mounts, built with a real CAD
kernel, checked against your mass, size and wall-thickness requirements and for strength under your load
case with CalculiX, STEP and STL out), and check circuits as SPICE netlists
(`.cir`) or KiCad schematics (`.kicad_sch`) with ngspice.
**Next:** machinability checks for parts, new circuit boards from a description, robot arms.

## Install

1. Install Docker, and load the Kinux image you were sent: `docker load -i kinux-mcp.tar`.
2. In Claude Code:

   ```
   claude plugin marketplace add kratitocsy/kinux
   claude plugin install kinux@kinux
   ```

3. On Linux, set the Docker user so Kinux's files belong to you:
   `claude plugin configure kinux@kinux`, and set it to the output of `echo $(id -u):$(id -g)`.

## Use

In your project, run `/kinux-init` (it writes `kinux.json`), reconnect with `/mcp`, then:

| Command | What it does |
|---|---|
| `/kinux-make` | Describe a part; the agent designs it, Kinux builds and judges every version, and you watch it in 3D (no `kinux.json` needed) |
| `/kinux-check` | Runs your checks against injected faults: the score, what was missed, and the viewer link |
| `/kinux-team` | A lead agent splits the circuit into regions and specialists write stronger checks for each |
| `/kinux-villain` | Element-by-element attack on your checks, ranking the faults no check catches by harm |

**The live viewer opens by itself** the first time Kinux runs in a session: one page that shows the design you are
working on, follows each run as it happens (score, faults, waveforms, and for KiCad designs the schematic,
3D board and heat), and switches to the next run on its own. It is on `127.0.0.1` only (ports 7777, 7778 and
7779), behind a random token. Turn the automatic opening off with `claude plugin configure kinux@kinux`
(`open_viewer`). Nothing is uploaded: the solvers run in Docker on your machine.

## kinux.json

```json
{ "design": "hardware/board.kicad_sch", "checks": "checks.md", "sidecar": "kinux.sidecar.json", "model-dir": "models" }
```

Paths are relative to the project. A check Kinux could not run is NOT_CHECKED, never a pass. Kinux is a
pre-check that tells you what your checks catch and miss, not a certification.

## Licence

This plugin is Apache-2.0. The Kinux engine inside the Docker image is FSL-1.1-ALv2. See LICENSING.md in the
Kinux repository.
