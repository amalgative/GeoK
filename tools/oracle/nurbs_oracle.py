"""
The curve oracle.

**Every geometric claim must be checked against an independent implementation.**
Not against itself, not against a structural invariant, not against a
hand-computed expectation. Draft learned this on DXF and wrote it down: a
structural check passes over geometry that is simply wrong.

`geomdl` is that independent implementation for curve evaluation: a separate
codebase, in a separate language, following The NURBS Book's algorithms from
the book rather than from this repository. `scipy.integrate.quad` is the
independent implementation for arc length — adaptive QUADPACK against this
kernel's fixed-order Gauss-Legendre with panel doubling, which is the
comparison worth making because two implementations of the SAME quadrature
would agree about their shared blind spots.

⚠ **This is a test dependency and must never ship.** It lives in a
virtualenv under `tools/.venv`, which `.gitignore` excludes.

## The one transformation this script performs

`geomdl` normalises every knot vector it is given onto [0, 1] and refuses
parameters outside that range. Real files do not: a DXF SPLINE or a STEP
B_SPLINE_CURVE states its own knot domain, and this kernel evaluates in that
domain rather than in a rescaled one (see `nurbs/evaluate.ts`).

So the harness recovers the affine map geomdl applied — `t = a*u + b`, read
back off the normalised knot vector rather than assumed — and converts the
derivatives through it:

    dC/du   = (dG/dt)   * a
    d2C/du2 = (d2G/dt2) * a^2

Recovered rather than assumed, because a formula written twice from the same
guess about geomdl's internals is not a check on either.
"""

import json
import sys

from geomdl import BSpline, NURBS
from scipy.integrate import quad


def build(case):
    knots = case["knots"]
    weights = case.get("weights")
    if weights is None:
        curve = BSpline.Curve()
        curve.degree = case["degree"]
        curve.ctrlpts = [list(p) for p in case["controls"]]
    else:
        curve = NURBS.Curve()
        curve.degree = case["degree"]
        curve.ctrlpts = [list(p) for p in case["controls"]]
        curve.weights = list(weights)
    curve.knotvector = list(knots)

    # Recover geomdl's normalisation from what it stored, not from what we
    # believe it does. Any two knots with distinct input values pin the map.
    normalised = list(curve.knotvector)
    a = b = None
    for i in range(len(knots)):
        for j in range(i + 1, len(knots)):
            if knots[j] != knots[i]:
                a = (normalised[j] - normalised[i]) / (knots[j] - knots[i])
                b = normalised[i] - a * knots[i]
                break
        if a is not None:
            break
    if a is None:
        raise ValueError(f"{case['name']}: knot vector is constant")
    return curve, a, b


def evaluate(case):
    curve, a, b = build(case)
    degree = case["degree"]
    knots = case["knots"]
    lo, hi = knots[degree], knots[len(case["controls"])]

    samples = []
    for u in case["params"]:
        t = a * u + b
        # Clamp only the float dust an affine map leaves at a domain end; a
        # parameter genuinely outside the domain is a bug in the case list and
        # geomdl raising is the report we want.
        t = min(max(t, 0.0), 1.0)
        ders = curve.derivatives(t, order=2)
        samples.append(
            {
                "u": u,
                "point": [float(x) for x in ders[0]],
                "first": [float(x) * a for x in ders[1]],
                "second": [float(x) * a * a for x in ders[2]],
            }
        )

    # Arc length is geometric: integrating |dG/dt| over geomdl's own parameter
    # gives the same number as integrating |dC/du| over ours, so no scaling
    # appears here and its absence is the point.
    breaks = sorted({min(max(a * k + b, 0.0), 1.0) for k in knots if lo <= k <= hi})
    def speed(t):
        d = curve.derivatives(t, order=1)[1]
        return sum(x * x for x in d) ** 0.5

    interior = [t for t in breaks if 1e-12 < t < 1 - 1e-12]
    value, abserr = quad(
        speed, a * lo + b, a * hi + b, points=interior or None, limit=400
    )

    return {
        "name": case["name"],
        "samples": samples,
        "length": float(value),
        "lengthAbsErr": float(abserr),
    }


def main():
    with open(sys.argv[1]) as f:
        cases = json.load(f)["cases"]
    out = {"oracle": "geomdl+scipy", "cases": [evaluate(c) for c in cases]}
    with open(sys.argv[2], "w") as f:
        json.dump(out, f, indent=1, sort_keys=True)
        f.write("\n")


if __name__ == "__main__":
    main()
