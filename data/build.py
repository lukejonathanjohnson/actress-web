"""Build the spectral data the site ships, from public sources only.

    reference/.venv/bin/python data/build.py

Downloads into data/cache/ (gitignored) on first run and writes
public/data/manifest.json plus one binary per star. Everything here is CC0
or openly served; nothing proprietary is read. Sources:

  Quiet photosphere and faculae
    Kostogryz et al. 2026, "Magnetic Limb-Darkening Spectral Library for
    Main-Sequence Stars", doi:10.17617/3.FBTIYY (CC0). MURaM boxes
    synthesised with MPS-ATLAS: I(wavelength, mu) for nine stars (seven
    used here, all at solar metallicity), each as
    hydro, small-scale dynamo, and 100/200/300 G.

  Spots
    MPS-ATLAS 1D grid, Kostogryz et al. 2022/2023, doi:10.17617/3.NJ56TR
    (CC0), set1. Used only as a RATIO of a cooler atmosphere to one at the
    photospheric temperature, multiplied onto the 3D quiet-star intensity,
    as in section 2.3 of Johnson et al. 2021.

  Spots cooler than 3500 K
    PHOENIX specific intensities, Husser et al. 2013, A&A 553, A6, served at
    ftp.gwdg.de/pub/misc/phoenix/SpecIntFITS. The MPS-ATLAS grid stops at
    3500 K; PHOENIX goes to 2300 K. Used the same way, as a ratio, and for
    BOTH temperatures of the ratio whenever the spot is below 3500 K. No
    licence is stated, only a request to cite the paper. Covers 0.05-2.6 um.

  Passbands
    SVO Filter Profile Service, svo2.cab.inta-csic.es/theory/fps.
"""
import json
import os
import sys
import urllib.request

import h5py
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import remotezip as rz  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "cache")
OUT = os.path.join(HERE, "..", "public", "data")

EDMOND = "https://edmond.mpg.de/api/access/datafile/"
MPS_ZIP = (EDMOND + "199597", 9503312271)  # set1.zip
MPS_FLOOR = 3500  # coolest model in the 1D grid, K
PHOENIX = ("https://ftp.gwdg.de/pub/misc/phoenix/SpecIntFITS/PHOENIX-ACES-AGSS-COND-SPECINT-2011/Z-0.0/"
           "lte{teff:05d}-{logg}-0.0.PHOENIX-ACES-AGSS-COND-SPECINT-2011.fits")
PHOENIX_MAX_NM = 2599.9  # the files end at 25999 A
# Stars whose spots can fall below the MPS-ATLAS floor -> nearest PHOENIX logg.
PHOENIX_LOGG = {"M0": "5.00", "M2": "5.00", "M4": "5.00"}
# The library has no 3000 K model at log g 5.0 (every other temperature from
# 2300 K is there). It is filled with the mean of ln I at log g 4.5 and 5.5.
PHOENIX_MISSING = {(3000, "5.00"): ("4.50", "5.50")}
WL_MIN = 300.0  # nm; the library is LTE and unreliable in the UV below this

# The library also has G2 at [M/H] = -1.0 and +0.5 (Edmond files 344885 and
# 344882). They are left out: three G2 entries in the menu read as a mistake,
# and metallicity is not something the page otherwise exposes.
# id -> (Edmond file id, label, nearest logg in the 1D grid, [M/H] directory,
#        largest spot temperature deficit offered, K)
STARS = {
    "F3": (344884, "F3V", "4.0", "0.0", 2000),
    "G2": (344883, "G2V", "4.4", "0.0", 1700),
    "K0": (344889, "K0V", "4.6", "0.0", 1500),
    "K4": (344881, "K4V", "4.6", "0.0", 1000),
    "M0": (344891, "M0V", "4.7", "0.0", 600),
    "M2": (344886, "M2V", "5.0", "0.0", 500),
    "M4": (344890, "M4V", "5.0", "0.0", 500),
}
FILES = {"F3": "F3_MH_00", "G2": "G2_MH_00",
         "K0": "K0_MH_00", "K4": "K4_MH_00", "M0": "M0_MH_00", "M2": "M2_MH_00", "M4": "M4_MH_00"}
MAGS = ["hydro", "B100G", "B200G", "B300G"]

# SVO id -> label. Order is the order in the menu.
BANDS = {
    "Kepler/Kepler.K": "Kepler",
    "TESS/TESS.Red": "TESS",
    "CHEOPS/CHEOPS.band": "CHEOPS",
    "GAIA/GAIA3.G": "Gaia G",
    "GAIA/GAIA3.Gbp": "Gaia BP",
    "GAIA/GAIA3.Grp": "Gaia RP",
    "Generic/Johnson.B": "Johnson B",
    "Generic/Johnson.V": "Johnson V",
    "Generic/Cousins.R": "Cousins R",
    "Generic/Cousins.I": "Cousins I",
    "2MASS/2MASS.J": "2MASS J",
    "2MASS/2MASS.H": "2MASS H",
    "2MASS/2MASS.Ks": "2MASS Ks",
    "Spitzer/IRAC.I1": "Spitzer 3.6 µm",
    "Spitzer/IRAC.I2": "Spitzer 4.5 µm",
}

# Mean spot temperature deficits of Johnson et al. 2021, Table 2 (after Panja
# et al. 2020, 4:1 penumbra to umbra), against that paper's photospheric
# temperatures. A quadratic through them gives a default for any star here.
PAPER_TPHOT = np.array([5825.0, 4904.0, 3906.0, 3675.0])
PAPER_DTSPOT = np.array([950.0, 561.0, 190.0, 80.0])


def fetch(url, path):
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        req = urllib.request.Request(url, headers={"User-Agent": "python-urllib"})
        data = urllib.request.urlopen(req, timeout=120).read()
        with open(path, "wb") as fh:
            fh.write(data)
    return path


def load_star(sid):
    path = fetch(EDMOND + str(STARS[sid][0]), os.path.join(CACHE, "kostogryz", FILES[sid] + ".h5"))
    with h5py.File(path, "r") as f:
        g = f[list(f.keys())[0]]
        names = [m.decode() if isinstance(m, bytes) else str(m) for m in g["magnetizations"][:]]
        mu = g["mu"][:]
        assert np.all(np.diff(mu) > 0), "mu is expected in ascending order"
        return {
            "wl": g["wavelengths"][:],
            "mu": mu,
            "spectra": np.stack([g["spectra"][names.index(m)] for m in MAGS]),
            "teff": [float(g["teff"][names.index(m)]) for m in MAGS],
            "logg": float(g.attrs["logg"]),
            "mh": float(g.attrs["MH"]),
        }


_remote = None
_index = None


def load_1d(mh, teff, logg):
    """I(wavelength, mu) of one 1D model, fetched by byte range and cached."""
    global _remote, _index
    name = f"set1/MH{mh}/teff{teff}/logg{logg}/mpsa_intensity_spectra.dat"
    path = os.path.join(CACHE, "mps", name.replace("/", "_"))
    if not os.path.exists(path):
        if _remote is None:
            _remote = rz.Remote(MPS_ZIP[0])
            _index = rz.index(_remote, MPS_ZIP[1], os.path.join(CACHE, "mps_set1_index.json"),
                              lambda n: n.endswith("mpsa_intensity_spectra.dat"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as fh:
            fh.write(rz.member(_remote, _index[name]))
        print("  fetched", name, flush=True)
    with open(path) as fh:
        fh.readline()
        mu = np.array(fh.readline().split()[2:], float)
    d = np.loadtxt(path, skiprows=2)
    return d[:, 0], mu, d[:, 1:]


_phx = {}


def load_phoenix(teff, logg, wl, mu):
    """PHOENIX ln I on the site's wavelength bins and viewing angles.

    PHOENIX atmospheres are spherical, so mu = 0 is beyond the star's edge
    and the intensity collapses a little inside it. The usual correction is
    applied: the limb is put where the intensity falls most steeply with
    radius, and mu is redefined relative to that radius.
    """
    key = (teff, logg)
    if key in _phx:
        return _phx[key]
    if key in PHOENIX_MISSING:
        lo, hi = (load_phoenix(teff, g, wl, mu) for g in PHOENIX_MISSING[key])
        _phx[key] = (0.5 * (lo[0] + hi[0]), 0.5 * (lo[1] + hi[1]))
        return _phx[key]
    from astropy.io import fits
    path = fetch(PHOENIX.format(teff=teff, logg=logg), os.path.join(CACHE, "phoenix", f"lte{teff:05d}-{logg}-0.0.fits"))
    with fits.open(path) as h:
        hd = h[0].header
        cube = h[0].data  # [mu, wavelength]
        pmu = h[1].data.astype(float)
        pwl = (hd["CRVAL1"] + hd["CDELT1"] * np.arange(hd["NAXIS1"])) / 10.0  # nm, vacuum
        # average over each of the site's wavelength bins
        edges = np.concatenate([[wl[0] - (wl[1] - wl[0]) / 2], (wl[1:] + wl[:-1]) / 2, [wl[-1] + (wl[-1] - wl[-2]) / 2]])
        idx = np.searchsorted(pwl, edges)
        csum = np.concatenate([np.zeros((len(pmu), 1)), np.cumsum(cube, axis=1, dtype=float)], axis=1)
        binned = (csum[:, idx[1:]] - csum[:, idx[:-1]]) / np.maximum(idx[1:] - idx[:-1], 1)
    r = np.sqrt(1 - pmu ** 2)
    white = binned.sum(1)
    order = np.argsort(r)
    grad = np.gradient(white[order], r[order])
    r_limb = r[order][np.argmin(grad)]
    inside = r < r_limb
    mu_new = np.sqrt(1 - (r[inside] / r_limb) ** 2)
    o = np.argsort(mu_new)
    out = np.empty((len(wl), len(mu)))
    for j in range(len(wl)):
        out[j] = np.interp(mu, mu_new[o], binned[inside][o, j])
    _phx[key] = (np.log(out), float(np.sqrt(1 - r_limb ** 2)))
    return _phx[key]


def phoenix_nodes(tphot, dtmax):
    """Both temperatures of every sub-floor ratio, with a model to spare at
    each end for the cubic interpolation."""
    lo = int(np.floor((tphot - dtmax) / 100.0)) * 100 - 100
    hi = int(np.ceil(tphot / 100.0)) * 100 + 100
    return list(range(lo, hi + 100, 100))


def spot_nodes(tphot, dtmax):
    """Model temperatures needed to form every spot ratio the page can ask for."""
    lo = max(MPS_FLOOR, int(np.floor((tphot - dtmax) / 100.0)) * 100)
    # When the spot would fall below the grid, the page slides the pair up to
    # (floor + dT, floor); see spotRatio in src/lib/spectra.ts.
    hi = max(int(np.ceil(tphot / 100.0)) * 100, MPS_FLOOR + dtmax)
    return list(range(lo, hi + 100, 100))


def band_weights(svo_id, wl):
    path = fetch("https://svo2.cab.inta-csic.es/theory/fps/getdata.php?format=ascii&id=" + svo_id,
                 os.path.join(CACHE, "filters", svo_id.replace("/", "_") + ".dat"))
    d = np.loadtxt(path)
    t = np.interp(wl, d[:, 0] / 10.0, d[:, 1], left=0.0, right=0.0)
    # Photon-counting detectors: weight the energy intensity by wavelength.
    w = t * wl * np.gradient(wl)
    return w / w.sum()


def nonlin3_fit(mu, inten):
    basis = np.stack([np.ones_like(mu), mu, mu ** 1.5, mu ** 2], axis=1)
    k = np.linalg.lstsq(basis, inten, rcond=None)[0]
    i0 = k.sum()
    return i0, k[1] / i0, k[2] / i0, k[3] / i0, np.max(np.abs(basis @ k / inten - 1))


def main():
    os.makedirs(OUT, exist_ok=True)
    quad = np.polyfit(PAPER_TPHOT, PAPER_DTSPOT, 2)

    ref = load_star("G2")
    keep = ref["wl"] >= WL_MIN
    wl = ref["wl"][keep]
    mu = ref["mu"]
    manifest = {
        "wavelengths": [round(float(w), 2) for w in wl],
        "mu": [round(float(m), 3) for m in mu],
        "fields": [100, 200, 300],
        "spotFloor": MPS_FLOOR,
        # wavelengths [0, phoenixWl) are covered by PHOENIX
        "phoenixWl": int(np.searchsorted(wl, PHOENIX_MAX_NM)),
        "bands": [],
        "stars": [],
    }
    weights = {}
    for svo_id, label in BANDS.items():
        w = band_weights(svo_id, wl)
        nz = np.nonzero(w > 1e-7)[0]
        weights[label] = w
        manifest["bands"].append({
            "id": svo_id.split("/")[1].replace(".", "-").lower(),
            "label": label,
            "start": int(nz[0]),
            "weights": [float(f"{v:.6g}") for v in w[nz[0]:nz[-1] + 1]],
            "mean": round(float((w * wl).sum()), 1),
        })

    for sid, (_, label, logg, mh, dtmax) in STARS.items():
        s = load_star(sid)
        assert np.allclose(s["wl"], ref["wl"]) and np.allclose(s["mu"], mu)
        tphot = s["teff"][0]
        nodes = spot_nodes(tphot, dtmax)
        print(f"{sid}: Tphot {tphot:.0f} K, 1D nodes {nodes[0]}-{nodes[-1]} K at logg {logg}, [M/H] {mh}", flush=True)
        grid = []
        for t in nodes:
            wl1, mu1, i1 = load_1d(mh, t, logg)
            # Same opacity-distribution bins as the 3D library, which is a
            # contiguous slice of this grid; the two label a bin slightly
            # differently, so match by position and check they stay close.
            j0 = int(np.argmin(np.abs(wl1 - ref["wl"][0])))
            sl = slice(j0, j0 + len(ref["wl"]))
            assert np.max(np.abs(wl1[sl] - ref["wl"]) / ref["wl"]) < 3e-3
            cols = [int(np.argmin(np.abs(mu1 - m))) for m in mu]
            assert np.allclose(mu1[cols], mu)
            grid.append(np.log(i1[sl][keep][:, cols]))
        grid = np.stack(grid)

        # Every 100 K model is shipped. Thinning to 200 K was tried and is too
        # lossy for cool stars, where molecular bands change quickly with
        # temperature. As a check on the interpolation the page does between
        # models, predict each odd node from the even ones (twice the real
        # spacing, so an upper bound) two ways and report the worst band error.
        worst = {"linear": 0.0, "cubic": 0.0}
        ev = grid[::2]
        for k in range(1, len(ev) - 2):
            truth = grid[2 * k + 1]
            guess = {
                "linear": 0.5 * (ev[k] + ev[k + 1]),
                "cubic": (-ev[k - 1] + 9 * ev[k] + 9 * ev[k + 1] - ev[k + 2]) / 16,
            }
            for w in weights.values():
                t = (w[:, None] * np.exp(truth)).sum(0)
                for name, g in guess.items():
                    worst[name] = max(worst[name], float(np.max(np.abs((w[:, None] * np.exp(g)).sum(0) / t - 1))))
        print(f"   interpolation at 200 K spacing: linear {worst['linear']:.1e}, cubic {worst['cubic']:.1e}")
        nodes_out = nodes
        grid_out = grid

        default = float(np.polyval(quad, tphot))
        in_range = PAPER_TPHOT.min() <= tphot <= PAPER_TPHOT.max()
        default = int(round(max(default, 30.0) / 10.0) * 10)

        pnodes, pgrid = [], np.zeros(0)
        if sid in PHOENIX_LOGG:
            n_p = manifest["phoenixWl"]
            pnodes = phoenix_nodes(tphot, dtmax)
            planes = []
            for t in pnodes:
                ln_i, mu_limb = load_phoenix(t, PHOENIX_LOGG[sid], wl[:n_p], mu)
                planes.append(ln_i)
            pgrid = np.stack(planes)
            print(f"   PHOENIX nodes {pnodes[0]}-{pnodes[-1]} K at logg {PHOENIX_LOGG[sid]}; limb at mu = {mu_limb:.3f}")
            # How well do the two model families agree where both exist?
            # Compare a 200 K ratio just above the floor, band by band.
            both = [t for t in pnodes if t in nodes and t + 200 in pnodes and t + 200 in nodes]
            if both:
                t = both[0]
                a = grid[nodes.index(t)][:n_p] - grid[nodes.index(t + 200)][:n_p]
                b = pgrid[pnodes.index(t)] - pgrid[pnodes.index(t + 200)]
                h = s["spectra"][0][keep][:n_p]
                rows = []
                for name, w in weights.items():
                    if w[n_p:].sum() > 1e-6:
                        continue
                    wq = w[:n_p, None] * h
                    ra = (wq * np.exp(a)).sum(0) / wq.sum(0)
                    rb = (wq * np.exp(b)).sum(0) / wq.sum(0)
                    rows.append(f"{name} {ra[-1] - 1:+.3f}/{rb[-1] - 1:+.3f}")
                print(f"   contrast of I({t})/I({t + 200}) at disc centre, MPS-ATLAS/PHOENIX: " + "; ".join(rows))

        blob = np.concatenate([s["spectra"][:, keep, :].ravel(), grid_out.ravel(), pgrid.ravel()]).astype("<f4")
        fname = f"{sid}.bin"
        with open(os.path.join(OUT, fname), "wb") as fh:
            fh.write(blob.tobytes())
        manifest["stars"].append({
            "id": sid,
            "label": label,
            "file": fname,
            "teff": [round(t) for t in s["teff"]],
            "logg": s["logg"],
            "mh": s["mh"],
            "spotNodes": nodes_out,
            # PHOENIX models, for spots below spotFloor; empty where none can be
            "phoenixNodes": pnodes,
            "spotDtMax": dtmax,
            "spotDtDefault": default,
            # false where the default is extrapolated beyond the paper's stars
            "spotDtCalibrated": bool(in_range),
        })

        # Report: fitted Kepler-band coefficients, for comparison with Table 1
        # of Johnson et al. 2021 (photons / m^2 / s / sr).
        kep = np.loadtxt(os.path.join(CACHE, "filters", "Kepler_Kepler.K.dat"))
        resp = np.interp(wl, kep[:, 0] / 10.0, kep[:, 1], left=0, right=0)
        hc = 6.62607015e-27 * 2.99792458e10  # erg cm
        # The library's README gives erg/s/cm2/sr/A, but the values are those
        # of intensity per cm of wavelength (the G2 disc centre at 500 nm is
        # 3.6e14, the solar value per cm). Integrating over wavelength in cm
        # then gives photons/s/cm2/sr, which is also the scale of Table 1.
        # Only this printout depends on it; the site uses ratios.
        photons = resp * (wl * 1e-7) / hc * np.gradient(wl) * 1e-7
        for m, name in enumerate(MAGS):
            band = (photons[:, None] * s["spectra"][m][keep]).sum(0)
            i0, a, b, c, res = nonlin3_fit(mu, band)
            print(f"   Kepler {name:6s} I(1) {i0:.3e}  a {a:6.2f}  b {b:6.2f}  c {c:6.2f}   fit residual {res:.1e}")
        print(f"   default spot dT {default} K{'' if in_range else '  (extrapolated)'}; {os.path.getsize(os.path.join(OUT, fname)) / 1024:.0f} KB")

    with open(os.path.join(OUT, "manifest.json"), "w") as fh:
        json.dump(manifest, fh, separators=(",", ":"))
    print("wrote", len(manifest["stars"]), "stars,", len(manifest["bands"]), "bands,", len(wl), "wavelengths")


if __name__ == "__main__":
    main()
