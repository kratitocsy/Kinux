---
description: Design a mechanical part from a description. You ask for the specs, design it in Kinux's part grammar, and Kinux builds, measures and judges every version while the person watches it in 3D.
argument-hint: What the part is for, e.g. "a bracket to hold a NEMA 17 motor on a 20 mm aluminium extrusion"
---
Design a part with the person through the plugin's MCP server "part". Kinux builds every version with a
real CAD kernel and decides every verdict; you propose geometry, you never state a measurement.

The person asked for: $ARGUMENTS

1. Call mcp__plugin_kinux_part__kinux_part_brief and read the grammar, faces, materials and the example.
2. If anything needed is missing, ask briefly: purpose, size limits, mass limit, material, how it will be made
   (CNC or 3D print), and how it is mounted and loaded: which face is bolted down, and what force acts on which
   face (1 kg is 9.81 N; include belt pull or a person leaning on it if that is real). The load case becomes
   load_case and lets you require safety_factor (yield / peak stress, ask what margin they need: 2 to 3 is
   common), max_stress_mpa or max_deflection_mm. Turn the answers into requirements the grammar can check (mass_kg,
   size_x_mm / size_y_mm / size_z_mm, volume_mm3). Kinux adds min_web to every part: cuts may not overlap or
   leave a wall thinner than 1.5 mm in metal, 2 mm in PLA (pass min_web_mm if the person wants another value).
   Say plainly what is not checked: machinability, fits and tolerances, fatigue, buckling and contact.
3. Call mcp__plugin_kinux_part__kinux_start_part once with the name, purpose, material, requirements and
   load_case.
   Then call mcp__plugin_kinux_part__kinux_open_viewer and give the person the link: they watch each version
   appear in 3D there.
4. Propose a first version with mcp__plugin_kinux_part__kinux_propose_part (geometry = { base, features },
   and a note). Use standard dimensions where they exist (motor bolt patterns, screw clearance holes).
5. If any requirement is FAIL, ERROR or NOT_CHECKED, read Kinux's reason (a strength result that is not
   converged usually means a sharp inside corner: add inner_radius or a fillet), change the geometry, and propose again with a
   note saying what changed and why. Never ask to loosen a requirement to make a version pass; if the
   person wants different requirements, start a new part. Stop when every requirement is PASS, or after 8
   versions.
6. Report: the final version's verdicts as Kinux gave them, its mass and size, the material and its source,
   what is still not checked, and where the STEP file is (ready for a CNC shop such as Antropi), with the
   viewer link.
