"""Dump reference light curves from the upstream Python `actress`.

    reference/.venv/bin/python reference/golden.py

Writes reference/golden.json, which the kernel tests compare against. Runs at
the package defaults (HEALPix resolution 10, an 800 px disc) so the numbers
are what a user of the Python would get. Takes a few minutes.
"""
import json, os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from _shim import ac

N_ROT = 90
N_TRANSIT = 101


def make(features):
    # Simulator's defaults are shared mutable lists, so every list is passed
    # fresh: otherwise each case inherits the features of the one before it.
    sim = ac.Simulator(faculae=[], spots=[], fac_strips=[], spot_strips=[])
    for f in features:
        sim.addfeature(f["r"], f["lon"], f["lat"], "spot" if f["type"] == "spot" else "fac")
    return sim


def rng_features(seed, n):
    rng = np.random.RandomState(seed)
    out = []
    for k in range(n):
        out.append({
            "type": "spot" if k % 3 == 0 else "fac",
            "r": round(float(rng.uniform(1.5, 7.0)), 3),
            "lon": round(float(rng.uniform(-180, 180)), 3),
            "lat": round(float(np.degrees(np.arcsin(rng.uniform(-0.8, 0.8)))), 3),
        })
    return out


SETS = {
    "one-spot": [{"type": "spot", "r": 10, "lon": 0, "lat": 0}],
    "one-facula": [{"type": "fac", "r": 15, "lon": 40, "lat": 20}],
    "mixed-overlap": [
        {"type": "fac", "r": 18, "lon": 10, "lat": 25},
        {"type": "spot", "r": 7, "lon": 14, "lat": 22},
        {"type": "spot", "r": 5, "lon": 150, "lat": -35},
        {"type": "fac", "r": 12, "lon": 160, "lat": -30},
        {"type": "fac", "r": 9, "lon": -90, "lat": 60},
        {"type": "spot", "r": 4, "lon": -100, "lat": -10},
    ],
    "scatter-30": rng_features(7, 30),
}

ROT_CASES = [
    ("one-spot", 90, ["both"]),
    ("one-spot", 45, ["both"]),
    ("one-facula", 90, ["both"]),
    ("one-facula", 60, ["both"]),
    ("mixed-overlap", 90, ["both", "spotonly", "faconly"]),
    ("mixed-overlap", 60, ["both", "spotonly", "faconly"]),
    ("mixed-overlap", 30, ["both"]),
    ("scatter-30", 70, ["both", "spotonly", "faconly"]),
]

# (set, radratio, b, angle, rot, inc)
TRANSIT_CASES = [
    (None, 0.1, 0.0, 0.0, 0, 90),
    (None, 0.15, 0.5, 0.0, 0, 90),
    ("one-spot", 0.1, 0.0, 0.0, 0, 90),
    ("mixed-overlap", 0.1, 0.3, 20.0, 15, 70),
    ("scatter-30", 0.05, -0.2, -35.0, 100, 80),
]

# A second coefficient set, as the site derives for an F3 star in Johnson B
# with 300 G faculae. Its faculae are slightly dark at disc centre and 30%
# bright at the limb, which the package defaults never exercise.
LD_CASES = {
    "F3-johnson-b-300G": {
        "phot": [886092946267139.5, 1.8539845622164777, -1.7330943452076946, 0.6650550578080711],
        "fac": [878040263579273.4, 3.4514235661599786, -4.906738968002918, 2.1945685347239356],
        "spot": [240839277352766.97, 1.0069432930030917, -0.23083211424357977, 0.051059359924136495],
    },
}
ROT_LD_CASES = [("F3-johnson-b-300G", "mixed-overlap", 60, ["both", "spotonly", "faconly"])]

path = os.path.join(os.path.dirname(__file__), "golden.json")
if "--ld-only" in sys.argv:
    # add the custom-coefficient cases to an existing file without redoing the rest
    out = json.load(open(path))
    out["rotation_ld"] = []
    for ldname, name, inc, modes in ROT_LD_CASES:
        ld = dict(LD_CASES[ldname], func=ac.nonlin3)
        quiet = make([]); quiet.setld(ld)
        q = float(quiet.rotate_lc(inc=90, N=1, njobs=1)[0])
        sim = make(SETS[name]); sim.setld(ld)
        for mode in modes:
            lc = sim.rotate_lc(inc=inc, N=N_ROT, mode=mode, njobs=1)
            out["rotation_ld"].append({
                "ld": LD_CASES[ldname], "ldname": ldname, "quiet": q, "set": name,
                "features": SETS[name], "inc": inc, "mode": mode, "n": N_ROT,
                "flux": [float(v) for v in lc],
            })
            print("rot-ld", ldname, name, inc, mode, float(lc.min() / q), float(lc.max() / q), flush=True)
    json.dump(out, open(path, "w"))
    print("wrote", path)
    sys.exit(0)

out = {"ld": None, "quiet": None, "rotation": [], "transit": []}

sim = make([])
ld = sim.getld()
out["ld"] = {k: list(map(float, ld[k])) for k in ("phot", "spot", "fac")}
out["quiet"] = float(sim.rotate_lc(inc=90, N=1, njobs=1)[0])
xs = sim.getxsize()
print("quiet", out["quiet"], flush=True)

for name, inc, modes in ROT_CASES:
    sim = make(SETS[name])
    for mode in modes:
        lc = sim.rotate_lc(inc=inc, N=N_ROT, mode=mode, njobs=1)
        out["rotation"].append({
            "set": name, "features": SETS[name], "inc": inc, "mode": mode,
            "n": N_ROT, "flux": [float(v) for v in lc],
        })
        print("rot", name, inc, mode, float(lc.min() / out["quiet"]), flush=True)

for name, rr, b, angle, rot, inc in TRANSIT_CASES:
    feats = SETS[name] if name else []
    sim = make(feats)
    pad = int(xs / 8)
    lc, P = sim.transit_lc(rr, N=N_TRANSIT, rot=rot, inc=inc, b=b, angle=angle,
                           retP=True, njobs=1)
    size = xs + 2 * pad
    out["transit"].append({
        "set": name, "features": feats, "radratio": rr, "b": b, "angle": angle,
        "rot": rot, "inc": inc, "n": N_TRANSIT, "pad": pad / (xs / 2),
        # planet centres in stellar radii, in the disc array's own axes
        "pos": [[float((x - size / 2) / (xs / 2)), float((y - size / 2) / (xs / 2))] for x, y in P],
        "flux": [float(v) for v in lc],
    })
    print("transit", name, rr, b, angle, float(lc.min()), flush=True)

# The custom-coefficient cases are added by a second run with --ld-only.
with open(path, "w") as fh:
    json.dump(out, fh)
print("wrote", path)
