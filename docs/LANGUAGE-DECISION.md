# Does Kinux need its own language?

Research synthesis, 2026-11-30. Five independent research tracks: historical precedent, existing
languages tested against Kinux's needs, AI/LLM evidence, engineer adoption and market, and a
skeptic red-team. Claims marked UNVERIFIED in the track reports are not relied on here. This
document refines `docs/PHASE0-SPEC.md` §4; it does not replace `docs/VISION.md` §2, which remains the
long-term aim.

## The answer in one paragraph

Kinux needs its own **language semantics**: a type system for physical quantities, tolerances,
distributions, provenance, requirements, model validity and typed ports. Nothing existing provides
these together. It does **not** need its own **text syntax yet**. Every advantage claimed for a new
language comes from the representation plus a validator, not from the grammar. A text syntax becomes
worth building once the representation is stable. It should be small, look familiar, and be designed
mainly for AI agents and readable diffs.

## What each track found

| Track | Finding | Verdict on a new syntax now |
|---|---|---|
| History | Engineering languages that lasted (SPICE, Verilog/VHDL, G-code, Modelica, HCL) were **declarative inputs to a solver**, backed by free code, a mandate or a standards body. Embedded libraries (Chisel, Amaranth, CDKTF, Pulumi) became **front-ends that generate the incumbent format**; they did not replace it. HashiCorp retired CDKTF on 2025-12-10. | No; a declarative format first, syntax possibly later |
| Existing languages | No candidate meets more than about 4 of 10 requirements. Even combined (SysML v2 + Modelica + build123d + Starlark), there is **no standard** for tolerance/distribution value types, propagated provenance, probabilistic requirements with pinned seeds, or model-validity envelopes. These gaps are in **semantics, not syntax**. | Own the type system; minimal syntax |
| AI evidence | Unfamiliar syntax is a severe handicap (EsoLang-Bench: 0–11% vs 100% Python). A **small, familiar-looking DSL** can match or beat Python (Anka; P3D-Bench: OpenSCAD validity 1.000 vs CadQuery 0.91–0.94). **Compiler feedback dominates**: Idris with GPT-5 went from 39% to 96% with error loops. Constrained decoding cuts syntax errors by about 96%. | Neutral to an advantage, *if* small, familiar and backed by good diagnostics |
| Market | Mechanical engineers write little code, and what they write is Python or MATLAB. Their top objection to code-CAD is that "CAD is visual". **JITX moved from its own language to Python** (4.0). The best-funded entrants (Flux, Quilter) expose no language. People come for **solvers and verification**, not syntax. Buyers pay for traceability and standards (ReqIF, SysML v2, DO-178C, ISO 26262), not for a language. | No syntax for humans; visual first; standards exports |
| Red-team | All 7 claimed advantages can be achieved without a new syntax at 80–100% of the benefit (table below). A language costs roughly 6–12 person-months before it is as good as JSON plus validator plus SDK (UNVERIFIED estimate). The biggest cost is AI unfamiliarity at the moment the product depends on AI. | Useful later, a mistake now |

## The seven claimed advantages, re-examined

| Claimed advantage | Where it really comes from | Benefit kept without a syntax |
|---|---|---|
| Errors before anything runs (units, missing joints) | A static validator over the canonical UMR | ~85% (errors on save, not while typing) |
| Files safe for factories to open | Factories receive **data only** (UMR + content-addressed payloads) | 100%. Inert data is safer than any language. |
| Guaranteed determinism | Hashing a canonical UMR; Starlark-style restricted evaluation if logic must be stored | ~95% |
| Visual, AI and typed edits write back to one source | The UMR graph is the source; every editor issues **typed patch operations** on stable IDs | ~90%. Round-tripping into hand-written text is harder, not easier. |
| Physical port types | `Port{domain, type, unit}` in the schema plus a connection check | ~90% |
| Manufacturability as compile errors | Factory capability profiles as versioned **data**, checked by the validator | ~100%. They change per factory and per month, so they don't belong in a grammar. |
| Tolerances, provenance, probabilistic requirements, validity | Schema types plus validator semantics | ~80%. `400 mm ± 0.05` is clumsy in JSON. **This is the strongest case for syntax later.** |

## Decision (proposed, for the owner to confirm)

1. **The Kinux language is its type system.** Define and version it now, as part of the UMR:
   `Quantity`, `Tolerance`, `Range`, `Distribution`, `Provenance`, `Assumption`, `Requirement`
   (worst-case or `p ≥` with seed), `ValidityEnvelope`, `Port`, `CapabilityProfile`.
2. **The canonical artifact is the declarative UMR** (JSON with a published schema). It is the only
   thing that is hashed, signed, verified, and sent to factories.
3. **One validator is the compiler.** It gives structured diagnostics with stable IDs, runs on save
   and inside the agent loop, and returns PASS / FAIL / NOT_CHECKED.
4. **Every edit is a typed patch operation** on semantic IDs, whether from the GUI, an agent or the SDK.
5. **Authoring now:**
   - the Python SDK as a **generator** of UMR, never the source of truth;
   - a Starlark-style restricted dialect if parametric logic must be stored.
6. **Interop:**
   - SysML v2 / ReqIF for requirements and structure;
   - FMI/Modelica for dynamics;
   - STEP AP242 + QIF for geometry, tolerances and measurement;
   - KiCad for electronics.
7. **Visual first for humans.** Studio and the CAD view are the primary surface for engineers.

## When to build a text syntax (gates)

Build the surface syntax only when all of these hold:
- the two-link arm has shipped end to end;
- the UMR schema has been stable for about 6 months;
- the experiment below shows the syntax helps.

**Experiment (cheap, decisive):** about 30 arm-design tasks (dimensioning, tolerances, requirements,
fixes from a failing verdict). Run each three ways with the same agent and the same compile-and-repair
loop:
1. Python SDK;
2. raw UMR patch operations;
3. a prototype syntax of at most about 150 grammar rules, with a reference of at most 300 lines in
   the prompt.

Measure:
- first-pass validity;
- validity after repair;
- requirement pass rate;
- number of turns;
- diff readability, judged by an engineer.

Build the syntax only if option 3 wins clearly.

**If built, its design rules come from the evidence:**
- familiar syntax (Python/OpenSCAD style), no novelty;
- declarative, with no I/O, no clock and guaranteed termination;
- it compiles to UMR;
- a published formal grammar, so constrained decoding is possible;
- diagnostics treated as a core feature;
- a compact reference written for LLMs;
- a synthetic-corpus pipeline for fine-tuning later.

## What would change this

- Agents perform clearly better on a small DSL than on SDK or patch operations (the experiment).
- Users keep asking for readable text diffs of whole machines.
- Pressure for logic in the data format becomes strong: the Helm-templating failure mode, where
  people bolt templates onto YAML once they need loops and parameters.
- Competitors standardise a format first: SysML v2 gains geometry and uncertainty, or KCL or ato
  gain wide adoption.

## Key sources (full lists in the track reports)

- **History:**
  - SPICE (ethw.org);
  - CDKTF retirement: github.com/hashicorp/terraform-cdk;
  - Pulumi running HCL (pulumi.com);
  - JITX 4.0 Python API (docs.jitx.com/en/4.0/release-notes.html).
- **Existing languages:**
  - Starlark spec (github.com/bazelbuild/starlark);
  - SysML v2 release (github.com/Systems-Modeling/SysML-v2-Release);
  - SysML v2 uncertainty research (arXiv 2602.21641);
  - Modelica unit expressions (specification.modelica.org).
- **AI:**
  - MultiPL-T (arXiv 2308.09895);
  - EsoLang-Bench (arXiv 2603.09678);
  - Anka (arXiv 2512.23214);
  - SPEAC (arXiv 2406.03636);
  - Idris + compiler feedback (arXiv 2602.11481);
  - SynCode (arXiv 2403.01632);
  - P3D-Bench (arXiv 2606.11152);
  - Text-to-CadQuery (arXiv 2505.06507).
- **Market:**
  - HN build123d thread (news.ycombinator.com/item?id=47567242);
  - atopile Show HN (item?id=39263854);
  - Flux raise (flux.ai blog);
  - Quilter Series B (businesswire);
  - DoD SysML v2 info sheet (cto.mil, Feb 2026).
