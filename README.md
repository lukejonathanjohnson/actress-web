# actress-web

An interactive browser version of
[`actress`](https://github.com/lukejonathanjohnson/actress), the stellar
variability simulator described in Johnson et al. 2021
([MNRAS 504, 4751](https://doi.org/10.1093/mnras/stab1190)). Put spots and faculae on a star, turn it, and watch the
light curve. Intended home: `actress.lukejohnson.io`.

It is a static site. No Python runs anywhere: the physics is ported to
TypeScript and tested against the Python package.

## Commands

```bash
npm run dev          # dev server on http://localhost:4323
npm test             # kernel vs. the Python reference curves
npm run check        # types
npm run build        # static site in dist/
node scripts/shoot.mjs [name] [hash] [width] [height] [--full]   # screenshot the dev server
```

## Layout

- `src/kernel/` — the model. No DOM, no React; runs in Node for the tests.
  - `surface.ts` paints features onto a reduced lat-lon grid of the sphere.
  - `lightcurve.ts` sums the painted cells into rotation curves.
  - `transit.ts` ports `transitpos` and integrates the light under a planet.
  - `view.ts` holds the observer's frame and the inclination convention.
- `src/components/StarView.tsx` — the WebGL2 picture of the star.
- `src/components/LightCurve.tsx` — the SVG plot.
- `src/components/Instrument.tsx` — state, pointer handling, controls.
- `src/lib/spectra.ts` — turns a star, passband, facular field and spot
  temperature into limb-darkening coefficients, in the browser.
- `src/lib/` — also presets, URL-hash sharing, the "copy as Python" export.
- `data/` — builds `public/data/` from public spectral libraries.
- `reference/` — the Python side of the tests.

## How it differs from the Python

The Python paints features onto a HEALPix map, projects that onto an 800 px
disc for every phase, and averages the pixels. Here the surface is integrated
directly: a surface cell at viewing cosine mu contributes I(mu) mu dA. Only
painted cells are summed, so a light curve takes milliseconds.

Both are discretisations of the same integral. Across the reference cases
they agree to within 6e-5 of the stellar flux, on signals between 3e-4 and
1.5e-2.

## The reference curves

`reference/golden.json` is committed, so the tests need no Python. To
regenerate it you need the `actress` repo checked out beside this one:

```bash
python3 -m venv reference/.venv
reference/.venv/bin/pip install numpy scipy pandas astropy healpy photutils joblib matplotlib
npm run golden       # a few minutes
```

`reference/_shim.py` imports the package unmodified, patching the photutils
import path that has moved since 2020.

## Spectral data

`public/data/` is generated and committed (4.6 MB), so ordinary builds need
no Python: a manifest plus one binary per star, loaded on demand.

```bash
reference/.venv/bin/pip install h5py
npm run data         # downloads ~350 MB into data/cache/ on first run
```

- **Quiet photosphere and faculae:** Kostogryz et al. 2026,
  doi:10.17617/3.FBTIYY (CC0). I(wavelength, mu) from MURaM boxes, at hydro
  and 100/200/300 G. Seven stars are used, F3 to M4, all at solar
  metallicity; the library's two other G2 metallicities are left out. The site uses hydro as the
  photosphere.
- **Spots:** the MPS-ATLAS 1D grid, doi:10.17617/3.NJ56TR (CC0), as a ratio
  of a model at the spot temperature to one at the photosphere's, multiplied
  onto the 3D quiet-star intensity (Johnson et al. 2021, section 2.3). Only
  the ~110 models needed are fetched, by byte range, from a 9.5 GB zip.
- **Spots below 3500 K:** PHOENIX specific intensities (Husser et al. 2013),
  from `ftp.gwdg.de/pub/misc/phoenix/SpecIntFITS`, for the M0, M2 and M4
  stars. Fifteen 16 MB files, limb-rescaled and rebinned onto the site's
  wavelength grid. No licence is stated, only a request to cite; this is the
  one source here that is not CC0.
- **Passbands:** SVO Filter Profile Service, photon-weighted.

The browser integrates the chosen band at ten viewing angles and fits the
three-parameter law to them. Measured limits, all printed by `npm run data`
or asserted in `src/lib/spectra.test.ts`:

- The law fits the tabulated intensities to 0.2–0.5% in most cases and up to
  1.5% for 300 G faculae on the F3 star in blue bands.
- MPS-ATLAS stops at 3500 K. A cooler spot uses PHOENIX for both
  temperatures of its ratio. Where the family changes (a 207 K deficit on
  M0) the contrast steps by 0.004 in the Kepler band and at most 0.015
  (Johnson B).
- PHOENIX ends at 2.6 um. A sub-3500 K spot in a band beyond that (Spitzer,
  or a single wavelength past 2.6 um) falls back to the coolest MPS-ATLAS
  pair the same number of kelvin apart, and the page flags it as approximate.
- PHOENIX has no 3000 K model at log g 5.0; it is the mean of log g 4.5 and
  5.5.
- Default spot temperature deficits are a quadratic through the four stars
  of Johnson et al. 2021, Table 2. F3, M2 and M4 lie outside those stars and
  are extrapolated; M2 and M4 are floored at 30 K.

## Scope

Circular spots and faculae; no latitude strips, and "random star" does not
use the paper's size and latitude distributions. Not deployed.

## Licence

The code in this repository is MIT licensed; see `LICENSE`.

It is a port of the `actress` Python package, made by that package's author.
The upstream repository carries its own, older licence wording; this port is
published with the author's permission.

The files in `public/data/` are derived from third-party libraries and are
not covered by the MIT licence. The MURaM / MPS-ATLAS libraries (Kostogryz et
al. 2026; Kostogryz et al. 2022) are CC0. The PHOENIX library (Husser et al.
2013) states no licence and asks to be cited. If you use these data, cite the
papers listed in the Sources section of the site.
