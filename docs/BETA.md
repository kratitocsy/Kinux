# Kinux MCP: private beta

Kinux checks electronics designs the way a compiler checks code. Your coding agent (Claude Code, or any
other MCP client) asks Kinux to run your design's checks; Kinux runs the real solvers, injects faults to
find what your checks miss, and gives you a local page with the results, the schematic, the 3D board and
the waveforms.

**What it does today:**
- **Design a part from a description** (`/kinux-make`): brackets, plates and mounts. The agent designs it,
  Kinux builds it with a real CAD kernel (build123d), checks mass, size, wall thickness and strength under
  your load case (CalculiX, validated against beam theory) against your requirements, and
  you watch each version in 3D. Out come STEP (for a CNC shop) and STL files.
- **Check circuits** in SPICE (`.cir`) or KiCad (`.kicad_sch`), simulated with ngspice; board heat with CalculiX.

**Not yet:** machinability checks for parts, fatigue and buckling, new circuit boards, robot arms. Those are next.

**What it is not:** a certification. It is a pre-check that tells you what your checks catch and what they
miss. A check it could not run is reported as NOT_CHECKED, never as a pass.

## What you need

- **Docker** (Docker Desktop on macOS and Windows, or Docker Engine on Linux).
- **Claude Code**, or another coding agent that supports MCP.

Everything else (ngspice, KiCad 10, CalculiX, Gmsh and Node) is inside the image. Nothing is uploaded:
the solvers run on your machine. (Your coding agent talks to its own model as usual.)

## 1. Get the image

You will receive the image from us. Load it once:

```bash
docker load -i kinux-mcp.tar
```

Or build it from the Kinux repository, if you have access:

```bash
docker build -t kinux-mcp .
```

Check it:

```bash
docker run --rm kinux-mcp --doctor
```

## 2. Install the Claude Code plugin

```bash
claude plugin marketplace add kratitocsy/kinux
```

```bash
claude plugin install kinux@kinux
```

On Linux, set the Docker user so the files Kinux writes belong to you: run
`claude plugin configure kinux@kinux` and enter the output of `echo $(id -u):$(id -g)`.

The plugin adds three MCP servers (builder, team and villain, with viewers on ports 7777, 7778 and 7779),
the specialist agents, and four commands: `/kinux-init`, `/kinux-check`, `/kinux-team` and `/kinux-villain`.
Each project needs a `kinux.json` naming its design and checks; `/kinux-init` writes it for you:

```json
{ "design": "phase-leg-support.cir", "checks": "checks-weak.md" }
```

After writing or changing `kinux.json`, reconnect the servers with `/mcp`.

The first time Kinux runs in a session, **its live viewer opens in your browser by itself**. It shows the
design Kinux is watching, follows each run as it happens, and switches to the next run on its own. To turn
that off, run `claude plugin configure kinux@kinux` and set `open_viewer` to false.

While the beta is private, `marketplace add` needs access to the Kinux repository on GitHub. Ask us for it.

If you would rather not use the plugin, add the server by hand as in the next two sections.

## Try the example by hand (5 minutes)

We send a small example with the image: three support networks around one switch of a 48 V motor
inverter, and two check suites, a weak one and a thorough one. In the folder that holds it:

```bash
claude mcp add kinux -- docker run -i --rm --user "$(id -u):$(id -g)" -v "$PWD":/work -p 127.0.0.1:7777:7777 kinux-mcp --design phase-leg-support.cir --checks checks-weak.md --runs-dir .kinux/runs
```

Start Claude Code in that folder and ask:

> Run Kinux on this design, tell me the score and which faults the checks missed, and give me the viewer link.

Then switch `checks-weak.md` to `checks-thorough.md` in the command above and ask again: the score goes
up, because the thorough suite catches faults the weak one misses.

## Use it on your own design by hand

```bash
claude mcp add kinux -- docker run -i --rm --user "$(id -u):$(id -g)" -v "$PWD":/work -p 127.0.0.1:7777:7777 kinux-mcp --design hardware/board.kicad_sch --checks checks.md --sidecar kinux.sidecar.json --model-dir models --runs-dir .kinux/runs
```

- Paths are relative to the folder you run the command in; it is mounted at `/work` inside the container,
  and Kinux can see nothing outside it.
- `--checks`: your checks, in Kinux's check language. Start from the example's `checks-thorough.md`.
- `--sidecar`: what KiCad does not export, such as sources and which SPICE model stands for which part.
  A part without a model is reported NOT_CHECKED, never passed.
- `--model-dir`: the folder with your SPICE model files.

The full list of options and roles is in [`mcp/README.md`](../mcp/README.md).

## More roles, by hand

Each role is its own server. Give each its own port, so two can run at once:

| Role | Add with | What it does |
|---|---|---|
| Builder | `--role builder` (the default) | Runs your checks against injected faults: the score and what was missed |
| Team | `--role team --regions 8 --suite-out team-suite.md` | A lead agent and specialists write stronger checks, region by region |
| Designer | `--role designer` (KiCad designs only) | Proposes value changes that fix failing checks, as a diff for you to review |
| Reviewer | `--role reviewer --doc docs/SPEC.md` | Reviews the design against your documents |

For a second server, change the port in both places, for example
`-p 127.0.0.1:7778:7778 -e KINUX_VIEWER_PORT=7778`.

## The viewer

Ask your agent for the viewer link. It opens on `127.0.0.1`, only on your machine, behind a random token
in the address. It shows the run log, the score, the schematic, the PCB, the 3D board with every part
coloured by what the run found, and the waveforms.

## Troubleshooting

| Problem | Fix |
|---|---|
| `port is already allocated` | Another Kinux server uses that port. Stop it, or give this one another port (both numbers). |
| Files in `.kinux/` owned by root | Add `--user "$(id -u):$(id -g)"` to the command. |
| `--design ... does not exist` | The path must be inside the folder you ran the command in. |
| A check says NOT_CHECKED | A part has no SPICE model. Add it to the sidecar and `--model-dir`. |

## Feedback

Tell us what broke, what was confusing, and what you wished it checked:
kiarase2288@gmail.com or uday.charanb5@gmail.com.
