"""Kinux part worker: a part spec in Kinux's closed part grammar -> a solid built with build123d.

    python -I build_part.py <spec.json> <out_dir>

Writes into out_dir:
  part.step   STEP AP214 as written by OCCT (its header carries a timestamp; see step_sha256_normalized)
  part.glb    binary glTF for the viewer
  part.stl    mesh
  props.json  what the geometry kernel measured: volume, area, bounding box, centre of volume, topology
              counts, file hashes, and the tool versions. Mass is NOT computed here: engine/part.mjs
              multiplies volume by the material density it owns, so the density and its source sit in
              one place.

The spec is data, never code: nothing in it is evaluated. engine/part.mjs validates it before this runs;
this script checks again (design files are hostile) and refuses anything outside the grammar. Every
failure exits non-zero with one line on stderr, `KINUX_PART_ERROR <code>: <message>`, which the engine turns
into an ERROR verdict: never a pass.

Determinism: run in a fresh process (one part per process), booleans serial (OCCT's default; set
explicitly below), mesh tolerances fixed. part.glb and part.stl are byte-identical across runs on one
machine; part.step differs only in its FILE_NAME timestamp line, which the normalised hash removes.
"""

import hashlib
import json
import math
import re
import sys

GRAMMAR_VERSION = 1
MAX_FEATURES = 64
MAX_HOLES = 400
LIMIT_MM = 2000.0  # nothing in the grammar may be larger than 2 m
MIN_MM = 0.05


class SpecError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def fail(code, message):
    sys.stderr.write(f"KINUX_PART_ERROR {code}: {message}\n")
    sys.exit(2)


def num(v, name, lo=MIN_MM, hi=LIMIT_MM):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise SpecError("bad_number", f"{name} must be a number")
    if v < lo or v > hi:
        raise SpecError("out_of_range", f"{name} = {v} is outside {lo}..{hi}")
    return float(v)


def xy(v, name):
    if not isinstance(v, list) or len(v) != 2:
        raise SpecError("bad_point", f"{name} must be [x, y]")
    return (num(v[0], f"{name}[0]", -LIMIT_MM, LIMIT_MM), num(v[1], f"{name}[1]", -LIMIT_MM, LIMIT_MM))


def main():
    if len(sys.argv) != 3:
        fail("usage", "build_part.py <spec.json> <out_dir>")
    spec_path, out = sys.argv[1], sys.argv[2]
    try:
        with open(spec_path, "r", encoding="utf-8") as f:
            spec = json.load(f)
    except Exception as e:  # noqa: BLE001 - any read/parse failure is a refusal
        fail("bad_json", str(e))

    try:
        import build123d as bd
        from OCP.BOPAlgo import BOPAlgo_Options
    except Exception as e:  # noqa: BLE001
        fail("no_kernel", f"build123d is not installed: {e}")
    try:
        BOPAlgo_Options.SetParallelMode_s(False)  # serial booleans: determinism plan W3
    except Exception:  # noqa: BLE001 - older OCP: serial is already the default
        pass

    try:
        part, planes, web = build(bd, spec)
    except SpecError as e:
        fail(e.code, str(e))
    except Exception as e:  # noqa: BLE001 - the kernel refused the geometry (e.g. a fillet too large)
        fail("kernel_refused", f"{type(e).__name__}: {e}")

    if part is None or not part.is_valid:
        fail("invalid_solid", "the geometry kernel did not produce a valid solid")
    solids = part.solids()
    if len(solids) != 1:
        fail("not_one_solid", f"the part is {len(solids)} separate solids; a part must be one piece")

    bb = part.bounding_box()
    com = part.center(bd.CenterOf.MASS)
    bd.export_step(part, f"{out}/part.step")
    bd.export_gltf(part, f"{out}/part.glb", binary=True, linear_deflection=0.05, angular_deflection=0.2)
    bd.export_stl(part, f"{out}/part.stl", tolerance=0.05, angular_tolerance=0.2)

    def sha(path, normalise=False):
        with open(path, "rb") as f:
            data = f.read()
        if normalise:
            data = re.sub(rb"FILE_NAME\([^;]*\);", b"FILE_NAME();", data)
        return hashlib.sha256(data).hexdigest()

    import build123d
    import OCP
    props = {
        "grammar_version": GRAMMAR_VERSION,
        "units": "mm",
        "volume_mm3": part.volume,
        "area_mm2": part.area,
        "bbox_mm": {"min": [bb.min.X, bb.min.Y, bb.min.Z], "max": [bb.max.X, bb.max.Y, bb.max.Z], "size": [bb.size.X, bb.size.Y, bb.size.Z]},
        "centre_of_volume_mm": [com.X, com.Y, com.Z],
        "topology": {"solids": len(solids), "faces": len(part.faces()), "edges": len(part.edges())},
        "faces_available": sorted(planes.keys()),
        "planes": {k: {"origin": [o.X, o.Y, o.Z], "normal": [n.X, n.Y, n.Z]} for k, (o, n, _x) in planes.items()},
        "webs": web,
        "files": {"step": "part.step", "glb": "part.glb", "stl": "part.stl"},
        "sha256": {"step_normalized": sha(f"{out}/part.step", True), "glb": sha(f"{out}/part.glb"), "stl": sha(f"{out}/part.stl")},
        "tool_versions": {"build123d": getattr(build123d, "__version__", "?"), "ocp": getattr(OCP, "__version__", "?"),
                          "python": sys.version.split()[0]},
    }
    with open(f"{out}/props.json", "w", encoding="utf-8") as f:
        json.dump(props, f, indent=2, sort_keys=True)


def base_shape(bd, base):
    """The base solid, and the named planes features may be placed on (origin, normal, x direction)."""
    if not isinstance(base, dict):
        raise SpecError("bad_base", "base must be an object")
    kind = base.get("type")
    V = bd.Vector
    if kind in ("plate", "block"):
        s = base.get("size")
        if not isinstance(s, list) or len(s) != 3:
            raise SpecError("bad_base", "plate/block size must be [x, y, z]")
        x, y, z = (num(s[i], f"base.size[{i}]") for i in range(3))
        solid = bd.Box(x, y, z, align=(bd.Align.CENTER, bd.Align.CENTER, bd.Align.MIN))
        planes = {
            "top": (V(0, 0, z), V(0, 0, 1), V(1, 0, 0)), "bottom": (V(0, 0, 0), V(0, 0, -1), V(1, 0, 0)),
            "front": (V(0, -y / 2, z / 2), V(0, -1, 0), V(1, 0, 0)), "back": (V(0, y / 2, z / 2), V(0, 1, 0), V(-1, 0, 0)),
            "left": (V(-x / 2, 0, z / 2), V(-1, 0, 0), V(0, -1, 0)), "right": (V(x / 2, 0, z / 2), V(1, 0, 0), V(0, 1, 0)),
        }
        return solid, planes
    if kind == "cylinder":
        r = num(base.get("radius"), "base.radius")
        h = num(base.get("height"), "base.height")
        solid = bd.Cylinder(r, h, align=(bd.Align.CENTER, bd.Align.CENTER, bd.Align.MIN))
        return solid, {"top": (V(0, 0, h), V(0, 0, 1), V(1, 0, 0)), "bottom": (V(0, 0, 0), V(0, 0, -1), V(1, 0, 0))}
    if kind == "l_bracket":
        w = num(base.get("width"), "base.width")
        a = num(base.get("base_depth"), "base.base_depth")
        b = num(base.get("wall_height"), "base.wall_height")
        t = num(base.get("thickness"), "base.thickness")
        if t >= a or t >= b:
            raise SpecError("bad_base", "thickness must be smaller than base_depth and wall_height")
        floor = bd.Box(w, a, t, align=(bd.Align.CENTER, bd.Align.MIN, bd.Align.MIN))
        wall = bd.Pos(0, a - t, 0) * bd.Box(w, t, b, align=(bd.Align.CENTER, bd.Align.MIN, bd.Align.MIN))
        solid = floor + wall
        ir = base.get("inner_radius")
        if ir is not None:
            # The inside corner where floor meets wall. A sharp one concentrates stress without limit (and cracks);
            # machined and bent brackets have a radius here.
            ir = num(ir, "base.inner_radius", MIN_MM, min(a - t, b - t))
            inner = [e for e in solid.edges() if e.geom_type == bd.GeomType.LINE and abs(e.center().Y - (a - t)) < 1e-6 and abs(e.center().Z - t) < 1e-6]
            if len(inner) != 1:
                raise SpecError("bad_base", "could not find the bracket's inside corner")
            try:
                solid = solid.fillet(ir, inner)
            except Exception as e:  # noqa: BLE001
                raise SpecError("fillet_too_large", f"base.inner_radius {ir:g} mm does not fit") from e
        planes = {
            "base": (V(0, (a - t) / 2, t), V(0, 0, 1), V(1, 0, 0)),
            "bottom": (V(0, a / 2, 0), V(0, 0, -1), V(1, 0, 0)),
            "wall": (V(0, a - t, t + (b - t) / 2), V(0, -1, 0), V(1, 0, 0)),
            "wall_back": (V(0, a, b / 2), V(0, 1, 0), V(-1, 0, 0)),
        }
        return solid, planes
    raise SpecError("bad_base", f'base.type must be plate, block, cylinder or l_bracket, not "{kind}"')


def webs(bd, base, tools):
    """The material left between cuts, measured by the kernel (BRepExtrema through build123d distance_to).

    Each cut is intersected with the base solid first, so only the material it really removes counts (a
    through-hole's tool runs 2 m past the part; outside the part it touches nothing). Measured:
      - between every two cuts (0 = they overlap, e.g. a pocket clipping a screw hole);
      - between a cut and the base's outside faces, except the faces the cut runs along (the face it is on,
        and for a through-cut the opposite face too);
      - for a blind cut, the floor left under it (to the opposite face).
    A cut that removes no material is refused: it lies outside the part. Webs are measured before fillets
    and chamfers, which only round outside edges.
    """
    removed = []
    for label, tool, normal, through in tools:
        inside = tool & base
        vol = inside.volume if inside is not None else 0.0
        if vol < 1e-6:
            raise SpecError("feature_outside_part", f"{label} removes no material: it lies outside the part")
        removed.append((label, inside, normal, through))
    faces = []
    for f in base.faces():
        try:
            n = f.normal_at(f.center())
        except Exception:  # noqa: BLE001 - a face without a usable normal: treat it as a side face
            n = None
        faces.append((f, n))
    found = []
    for label, inside, normal, through in removed:
        for f, n in faces:
            dot = None if n is None or f.geom_type != bd.GeomType.PLANE else n.dot(normal)
            if dot is not None and dot > 0.99:
                continue  # the face the cut enters from
            if dot is not None and dot < -0.99 and through:
                continue  # the face a through-cut leaves by
            kind = "floor" if dot is not None and dot < -0.99 else "edge"
            found.append({"between": [label, kind], "web_mm": inside.distance_to(f)})
    edge_min = min((x["web_mm"] for x in found), default=float("inf"))
    for a in range(len(removed)):
        for b in range(a + 1, len(removed)):
            la, sa = removed[a][0], removed[a][1]
            lb, sb = removed[b][0], removed[b][1]
            ba, bb = sa.bounding_box(), sb.bounding_box()
            gap = max(ba.min.X - bb.max.X, bb.min.X - ba.max.X, ba.min.Y - bb.max.Y, bb.min.Y - ba.max.Y,
                      ba.min.Z - bb.max.Z, bb.min.Z - ba.max.Z, 0.0)
            if gap > edge_min and gap > 10.0:
                continue  # their boxes are further apart than the thinnest web already found
            found.append({"between": [la, lb], "web_mm": sa.distance_to(sb)})
    found.sort(key=lambda x: x["web_mm"])
    return {"cuts": len(removed), "min_mm": found[0]["web_mm"] if found else None, "thinnest": found[:6]}


def build(bd, spec):
    if not isinstance(spec, dict):
        raise SpecError("bad_spec", "the spec must be a JSON object")
    if spec.get("units", "mm") != "mm":
        raise SpecError("bad_units", "units must be mm")
    part, planes = base_shape(bd, spec.get("base"))
    features = spec.get("features", [])
    if not isinstance(features, list) or len(features) > MAX_FEATURES:
        raise SpecError("bad_features", f"features must be a list of at most {MAX_FEATURES}")

    def plane_of(feat, i):
        name = feat.get("face", "top")
        if name not in planes:
            raise SpecError("bad_face", f'features[{i}].face "{name}" is not one of {sorted(planes)}')
        o, n, xd = planes[name]
        return bd.Plane(origin=o, x_dir=xd, z_dir=n)

    def points(feat, i):
        kind = feat["type"]
        if kind == "hole":
            at = feat.get("at", [[0, 0]])
            if not isinstance(at, list) or not at:
                raise SpecError("bad_point", f"features[{i}].at must be a list of [x, y]")
            return [xy(p, f"features[{i}].at[{j}]") for j, p in enumerate(at)]
        if kind == "hole_grid":
            nx, ny = feat.get("count", [0, 0])
            px, py = feat.get("pitch", [0, 0])
            cx, cy = xy(feat.get("center", [0, 0]), f"features[{i}].center")
            if not all(isinstance(n, int) and 1 <= n <= 50 for n in (nx, ny)):
                raise SpecError("bad_count", f"features[{i}].count must be two whole numbers from 1 to 50")
            px = num(px, f"features[{i}].pitch[0]", 0, LIMIT_MM)
            py = num(py, f"features[{i}].pitch[1]", 0, LIMIT_MM)
            return [(cx + (ix - (nx - 1) / 2) * px, cy + (iy - (ny - 1) / 2) * py) for iy in range(ny) for ix in range(nx)]
        if kind == "hole_circle":
            n = feat.get("count")
            if not isinstance(n, int) or not 1 <= n <= 72:
                raise SpecError("bad_count", f"features[{i}].count must be a whole number from 1 to 72")
            r = num(feat.get("radius"), f"features[{i}].radius")
            cx, cy = xy(feat.get("center", [0, 0]), f"features[{i}].center")
            a0 = math.radians(num(feat.get("start_angle", 0), f"features[{i}].start_angle", -360, 360))
            return [(cx + r * math.cos(a0 + 2 * math.pi * k / n), cy + r * math.sin(a0 + 2 * math.pi * k / n)) for k in range(n)]
        raise AssertionError(kind)

    holes = 0
    tools = []  # (label, cutting solid, feature normal, through?) for the web check (webs())
    with bd.BuildPart() as bp:
        bd.add(part) if not hasattr(bd, 'insert') else bd.insert(part)
        for i, feat in enumerate(features):
            if not isinstance(feat, dict):
                raise SpecError("bad_feature", f"features[{i}] must be an object")
            kind = feat.get("type")
            if kind in ("hole", "hole_grid", "hole_circle"):
                d = num(feat.get("diameter"), f"features[{i}].diameter")
                depth = feat.get("depth")
                depth = None if depth in (None, "through") else num(depth, f"features[{i}].depth")
                pts = points(feat, i)
                holes += len(pts)
                if holes > MAX_HOLES:
                    raise SpecError("too_many_holes", f"more than {MAX_HOLES} holes")
                pl = plane_of(feat, i)
                cb = feat.get("counterbore")
                for k, (x, y) in enumerate(pts):
                    loc = pl * bd.Location((x, y, 0))
                    length = LIMIT_MM if depth is None else depth
                    # Mode.PRIVATE: inside a builder, a bare Cylinder would be ADDED to the part.
                    tool = loc * bd.Cylinder(d / 2, length, align=(bd.Align.CENTER, bd.Align.CENTER, bd.Align.MAX), mode=bd.Mode.PRIVATE)
                    if isinstance(cb, dict) and isinstance(cb.get("diameter"), (int, float)) and isinstance(cb.get("depth"), (int, float)):
                        tool = tool + loc * bd.Cylinder(cb["diameter"] / 2, cb["depth"], align=(bd.Align.CENTER, bd.Align.CENTER, bd.Align.MAX), mode=bd.Mode.PRIVATE)
                    tools.append((f"features[{i}] {kind}" + (f" #{k + 1}" if len(pts) > 1 else ""), tool, pl.z_dir, depth is None))
                with bd.Locations(*[pl * bd.Location((x, y, 0)) for x, y in pts]):
                    if cb is not None:
                        if not isinstance(cb, dict):
                            raise SpecError("bad_feature", f"features[{i}].counterbore must be an object")
                        cbd = num(cb.get("diameter"), f"features[{i}].counterbore.diameter")
                        if cbd <= d:
                            raise SpecError("bad_feature", f"features[{i}].counterbore.diameter must exceed the hole diameter")
                        bd.CounterBoreHole(radius=d / 2, counter_bore_radius=cbd / 2,
                                           counter_bore_depth=num(cb.get("depth"), f"features[{i}].counterbore.depth"), depth=depth)
                    else:
                        bd.Hole(radius=d / 2, depth=depth)
            elif kind in ("pocket", "slot", "boss"):
                pl = plane_of(feat, i)
                cx, cy = xy(feat.get("at", [0, 0]), f"features[{i}].at")
                ang = num(feat.get("angle", 0), f"features[{i}].angle", -360, 360)
                with bd.BuildSketch(pl * bd.Location((cx, cy, 0))):
                    if kind == "pocket":
                        s = feat.get("size")
                        if not isinstance(s, list) or len(s) != 2:
                            raise SpecError("bad_feature", f"features[{i}].size must be [x, y]")
                        bd.Rectangle(num(s[0], f"features[{i}].size[0]"), num(s[1], f"features[{i}].size[1]"), rotation=ang)
                    elif kind == "slot":
                        bd.SlotCenterToCenter(num(feat.get("length"), f"features[{i}].length"),
                                              num(feat.get("width"), f"features[{i}].width"), rotation=ang)
                    else:
                        bd.Circle(num(feat.get("radius"), f"features[{i}].radius"))
                if kind == "boss":
                    bd.extrude(amount=num(feat.get("height"), f"features[{i}].height"))
                else:
                    depth = feat.get("depth")
                    through = depth in (None, "through")
                    amount = LIMIT_MM if through else num(depth, f"features[{i}].depth")
                    sketch = bp.pending_faces[-1] if bp.pending_faces else None
                    if sketch is not None:
                        tools.append((f"features[{i}] {kind}", bd.extrude(sketch, amount=amount, dir=-pl.z_dir, mode=bd.Mode.PRIVATE), pl.z_dir, through))
                    bd.extrude(amount=amount, dir=-pl.z_dir, mode=bd.Mode.SUBTRACT)
            elif kind in ("fillet", "chamfer"):
                which = feat.get("edges", "vertical")
                edges = bp.edges()
                if which == "vertical":
                    edges = edges.filter_by(bd.Axis.Z)
                elif which == "top":
                    edges = edges.group_by(bd.Axis.Z)[-1]
                elif which == "outer_vertical":
                    # The part's outside corners: straight Z edges lying on the bounding box in both X and Y.
                    box = bp.part.bounding_box()
                    on = lambda v, lo, hi: abs(v - lo) < 1e-6 or abs(v - hi) < 1e-6
                    edges = edges.filter_by(bd.Axis.Z).filter_by(
                        lambda e: on(e.center().X, box.min.X, box.max.X) and on(e.center().Y, box.min.Y, box.max.Y))
                elif which != "all":
                    raise SpecError("bad_feature", f'features[{i}].edges must be vertical, top, outer_vertical or all')
                if kind == "fillet":
                    radius = num(feat.get("radius"), f"features[{i}].radius")
                    try:
                        bd.fillet(edges, radius=radius)
                    except Exception as e:  # noqa: BLE001 - tell the agent what would fit, measured by the kernel
                        try:
                            biggest = bp.part.max_fillet(edges, tolerance=0.05, max_iterations=40)
                            hint = f"; the largest fillet the kernel can make on these edges is about {biggest:.2f} mm"
                        except Exception:  # noqa: BLE001
                            hint = "; the kernel could not make any fillet on these edges"
                        raise SpecError("fillet_too_large", f"features[{i}]: a {radius:g} mm fillet does not fit{hint}") from e
                else:
                    bd.chamfer(edges, length=num(feat.get("length"), f"features[{i}].length"))
            else:
                raise SpecError("bad_feature", f'features[{i}].type "{kind}" is not in the grammar')
    return bp.part, planes, webs(bd, part, tools)


if __name__ == "__main__":
    main()
