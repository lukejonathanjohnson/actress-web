"""Import the upstream actress package unmodified.

Two things stand between a modern environment and the 2020 code: photutils
moved its aperture classes into a submodule, and matplotlib must not open a
window. Both are patched here rather than in the actress repo.
"""
import os, sys, warnings
warnings.filterwarnings("ignore")
os.environ.setdefault("MPLBACKEND", "Agg")
import photutils, photutils.aperture as _ap
for _n in ("CircularAperture", "aperture_photometry"):
    if not hasattr(photutils, _n):
        setattr(photutils, _n, getattr(_ap, _n))
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "actress")))
import actress as ac  # noqa: E402
