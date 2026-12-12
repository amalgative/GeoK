"""
The surface oracle, one dimension up from `nurbs_oracle.py`.

`geomdl` is the independent implementation: a separate codebase, in a separate
language, following The NURBS Book's surface algorithms from the book rather
than from this repository.

⚠ **A test dependency that must never ship.** It lives in `tools/.venv`.

## The two transformations, and why there are two

`geomdl` normalises every knot vector onto [0, 1]. A surface has two of them,
and they are normalised INDEPENDENTLY — so there are two affine maps, with
different scales, and the second derivatives mix them:

    dS/du    = (dG/dt)     * a_u
    dS/dv    = (dG/ds)     * a_v
    d2S/du2  = (d2G/dt2)   * a_u^2
    d2S/dudv = (d2G/dtds)  * a_u * a_v
    d2S/dv2  = (d2G/ds2)   * a_v^2

⚠⚠ The mixed partial is the one that catches a harness which recovered ONE
factor and applied it to both directions — which is why `offset-domains-both`
uses domains of different widths. With `[0,1]` in both, `a_u == a_v` and a
harness that confused them would agree perfectly.

Recovered from what geomdl stored, never assumed, for the reason the curve
oracle states: a formula written twice from the same guess is not a check.
"""

import json
import sys

from geomdl import BSpline, NURBS


def affine(stated, normalised, name, which):
    """Recover t = a*u + b from any two knots with distinct stated values."""
    for i in range(len(stated)):
        for j in range(i + 1, len(stated)):
            if stated[j] != stated[i]:
                a = (normalised[j] - normalised[i]) / (stated[j] - stated[i])
                return a, normalised[i] - a * stated[i]
    raise ValueError(f"{name}: {which} knot vector is constant")


def build(case):
    weights = case.get("weights")
    nu = len(case["controls"])
    nv = len(case["controls"][0])

    # ⚠ geomdl wants a FLAT list with v varying fastest — the same order this
    # kernel stores as controls[i][j] with i indexing u. Getting this backwards
    # transposes the surface, which is exactly what `asymmetric-degrees` exists
    # to catch, so it would not pass quietly.
    flat = [list(case["controls"][i][j]) for i in range(nu) for j in range(nv)]

    if weights is None:
        surf = BSpline.Surface()
        surf.degree_u = case["degreeU"]
        surf.degree_v = case["degreeV"]
        surf.set_ctrlpts(flat, nu, nv)
    else:
        # ⚠ A rational surface takes WEIGHTED homogeneous points, not points and
        # then weights: geomdl's `weights` setter reads `ctrlpts`, which
        # `set_ctrlpts` has not populated for a NURBS surface at that moment.
        # Passing (x·w, y·w, z·w, w) is the form it stores anyway.
        surf = NURBS.Surface()
        surf.degree_u = case["degreeU"]
        surf.degree_v = case["degreeV"]
        weighted = []
        for i in range(nu):
            for j in range(nv):
                x, y, z = case["controls"][i][j]
                w = weights[i][j]
                weighted.append([x * w, y * w, z * w, w])
        surf.set_ctrlpts(weighted, nu, nv)

    surf.knotvector_u = list(case["knotsU"])
    surf.knotvector_v = list(case["knotsV"])

    au, bu = affine(case["knotsU"], list(surf.knotvector_u), case["name"], "u")
    av, bv = affine(case["knotsV"], list(surf.knotvector_v), case["name"], "v")
    return surf, au, bu, av, bv


def evaluate(case):
    surf, au, bu, av, bv = build(case)
    samples = []
    for u, v in case["params"]:
        t = min(max(au * u + bu, 0.0), 1.0)
        s = min(max(av * v + bv, 0.0), 1.0)
        d = surf.derivatives(t, s, order=2)
        samples.append(
            {
                "u": u,
                "v": v,
                "point": [float(x) for x in d[0][0]],
                "du": [float(x) * au for x in d[1][0]],
                "dv": [float(x) * av for x in d[0][1]],
                "duu": [float(x) * au * au for x in d[2][0]],
                "duv": [float(x) * au * av for x in d[1][1]],
                "dvv": [float(x) * av * av for x in d[0][2]],
            }
        )
    return {"name": case["name"], "samples": samples}


def main():
    with open(sys.argv[1]) as f:
        cases = json.load(f)["cases"]
    out = {"oracle": "geomdl", "cases": [evaluate(c) for c in cases]}
    with open(sys.argv[2], "w") as f:
        json.dump(out, f, indent=1, sort_keys=True)
        f.write("\n")


if __name__ == "__main__":
    main()
