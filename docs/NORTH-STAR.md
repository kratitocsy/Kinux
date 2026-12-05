# Kinux North Star: the whole machine, tested like software

Set by the founders on 2026-12-05. Every feature is judged by whether it moves Kinux toward this.

> **A whole machine is tested deterministically, the way software is: every part on its own, then every
> assembly as designed, using parts from libraries (open-source first) that carry their own verified
> data, until the complete machine is shown to meet its requirements, or shown exactly where it does not.**

"Deterministically" means: the same design, the same library versions and the same pinned tools give the
same verdicts, on any machine, with a receipt anyone can replay. It does not mean the model is reality. The
last rung of the ladder, measuring the real machine, is what keeps the models honest.

## The test ladder

Software has unit tests, integration tests and system tests. A machine has the same ladder. Each rung uses
only the verified results of the rung below, so nothing is re-derived and every result is cached by hash.

| Rung | Software analogy | What is tested | How (deterministic) | Status |
|---|---|---|---|---|
| **1. Part** | Unit test | Each part against its own requirements: mass, size, walls between cuts, strength under its load case, machinability | build123d/OCCT (serial), pinned Gmsh, CalculiX (SPOOLES, one CPU), design rules | **Built** (machinability in progress) |
| **2. Library component** | A dependency with its own tests | Off-the-shelf parts (motors, bearings, fasteners, chips) as versioned library entries: geometry, interfaces, ratings, each number with its source | Library entries checked once, hashed, reused | Next |
| **3. Interface** | Contract / API test | Parts meet where they should: bolt patterns line up, shafts fit bores to the stated fit, connectors match pin for pin, ratings are not exceeded | Exact geometry and type checks on the interfaces | Next |
| **4. Assembly** | Integration test | The assembly as designed: no parts colliding, clearances held, tolerance stack-up, mass and centre of gravity, joint ranges and reach, the load path through the parts | OCCT interference, worst-case and seeded statistical stack-ups, kinematics, assembly FEA with bonded or bolted joints | Next |
| **5. System** | System / end-to-end test | The whole machine against its requirements: payload, reach, speed, torque and power margins, heat, electrical budget, control stability | Rungs 1–4 plus motion (MuJoCo), circuits (ngspice), control (linear models) | Later |
| **6. Reality** | Production monitoring | The built machine, measured, compared with every prediction above | Inspection data (QIF) linked to the design; models recalibrated | Later (needs the first machined parts) |

Agents propose at every rung. Kinux decides at every rung. A rung that cannot decide says NOT_CHECKED, never
pass.

## Is it possible? From first principles

**Yes, for the verdicts that matter, with honest limits.** The reasoning:

1. **Everything below the solver is deterministic or can be made so.** Geometry kernels, meshers and
   linear solvers are programs. Pinned versions, one thread, fixed seeds and fixed algorithms give
   identical bytes on one machine (Kinux already shows this for Gmsh, CalculiX and build123d). Across
   different processors, last-digit differences remain; guard bands turn them into stable verdicts, or into
   NOT_CHECKED when a result sits on the line (docs/DETERMINISM-PLAN.md).
2. **Tests compose if every component carries a contract.** A part or library component that publishes its
   interfaces, its verified properties and the limits they hold within can be used by the rung above
   without re-testing it. This is how chips are built from verified cells, and software from tested
   packages. Results are cached by content hash, so a whole machine re-tests only what changed.
3. **Most of what fails real machines is checkable before building.** Collisions, misaligned holes, wrong
   fits, overloaded motors, weak sections, unmachinable features, tolerance stack-ups, power budgets: these
   are geometry, arithmetic and well-understood linear physics.

**What is not fully possible, and how Kinux stays honest about it:**

| Limit | Why | What Kinux does |
|---|---|---|
| A model is not reality | Materials vary, joints slip, friction is uncertain | Every number carries its source and assumptions; rung 6 compares predictions with measured parts |
| Nonlinear physics (contact, friction, plasticity, fatigue, buckling) | Solutions can depend on solver path; slow | Linear checks first; nonlinear only where declared, with convergence checks; otherwise NOT_CHECKED |
| Chaotic dynamics (some robot motions) | Tiny differences grow | Judge statistics over seeded runs, report spread (Tier C), never a single trajectory |
| Library data quality | Datasheets give typical values; some vendor models are under NDA | Provenance on every value, guard bands, and NOT_CHECKED for parts without a usable model |
| Cost of simulating a whole machine | Combinatorial | The ladder: verify parts once, cache by hash, test assemblies on verified parts |

## Libraries, open-source first

Kinux uses existing open libraries before writing its own, as long as their licences allow it. Each one is
checked before it is added (CONTRIBUTING: no new dependency without discussion):

| Domain | Open-source candidates |
|---|---|
| Fasteners, bearings, standard parts | bd_warehouse (build123d's parts library), FreeCAD Fasteners, BOLTS |
| Electronics symbols, footprints, 3D models | KiCad's official libraries |
| Circuit models | ngspice built-ins; vendor SPICE models where the licence permits |
| Robots and mechanisms | MuJoCo Menagerie, URDF descriptions from open robot projects |
| Physical systems | Modelica Standard Library |
| Materials | Open data sets; supplier certificates for real parts |

A library entry in Kinux is not just a 3D shape. It carries its interfaces (bolt pattern, shaft, connector),
its ratings (torque, load, current), the source of every number, and its own tests.

## The first whole machine

The two-link arm (docs/PHASE0-SPEC.md §9) is the first machine to climb the full ladder:
- **parts:** brackets and links designed by agents, checked at rung 1;
- **library components:** NEMA 17 motors, bearings, fasteners;
- **interfaces:** motor to bracket, shaft to link, bolts to holes;
- **assembly:** no collisions across the joint range, reach and payload, and the load path to the base;
- **reality:** one link machined (Antropi or another CNC shop), measured, and compared with the prediction.
