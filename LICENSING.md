# Licensing

Kinux is **open core**. What other tools and people build on is open source under Apache-2.0; the engine
that runs the checks is source-available under the Functional Source License, which becomes Apache-2.0
two years after each release.

| Part | Paths | Licence |
|---|---|---|
| **Machine model and data formats**: the schemas for runs, events, receipts and (when it lands) the UMR | `contracts/`, `umr/` | [Apache-2.0](licenses/Apache-2.0.txt) |
| **SDK** (when it lands) | `sdk/` | [Apache-2.0](licenses/Apache-2.0.txt) |
| **MCP plugin**: the agent and command files a coding agent loads, and (when it lands) the plugin package | `mcp/agents/`, `mcp/commands/`, `plugin/` | [Apache-2.0](licenses/Apache-2.0.txt) |
| **Examples and documentation** | `examples/`, `docs/`, `*.md` at the top level | [Apache-2.0](licenses/Apache-2.0.txt) |
| **Core engine**: everything else, including the engine, solver workers, MCP server, viewer, Studio, scripts, tests and Docker image | `engine/`, `workers/`, `mcp/*.mjs`, `viewer/`, `server/`, `relay/`, `extension/`, `scripts/`, `tests/`, `docker/`, `Dockerfile`, `spikes/` | [FSL-1.1-ALv2](LICENSE.md) |

A path not listed above is under FSL-1.1-ALv2.

## What FSL allows

You may use, copy, change and redistribute the engine for any purpose **except a Competing Use**: offering
it, or a substitute for it, as a commercial product or service that competes with Kinux. Internal use at a
company, research, teaching and building your own hardware with it are all permitted. Two years after we
release a version, that version is also available under Apache-2.0. The full terms are in
[LICENSE.md](LICENSE.md).

## Third-party code keeps its own licence

- Files derived from Copperhead stay under **Apache-2.0**, with their notices
  ([THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)).
- three.js in `viewer/vendor/three/` stays under **MIT**.
- Solvers called as separate programs (ngspice, CalculiX, Gmsh, KiCad) keep their own licences; Kinux runs
  them, it does not include their code. The Docker image ships them unmodified as Ubuntu and KiCad packages.

## Contributions

Contributions are accepted under the licence of the path they change (inbound = outbound). A contributor
agreement will be added before outside contributions to the FSL parts are accepted.

## Licensor

Copyright 2026 Aryan Singh Sengar and Uday Charan Bollineni. When the company is incorporated, the
licensor becomes the company.
