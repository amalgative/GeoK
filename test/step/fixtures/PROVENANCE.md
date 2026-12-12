# Fixtures not written by the fixture generator

Most of `test/step/fixtures/` was written by one STEP exporter and is described
in `manifest.json`. The files below are not, and this is what makes them
traceable.

A fixture from a third party is worth more than another one from the same
writer, because a corpus from one producer is one producer's dialect — and a
fixture's origin has to be recorded or it is not a fixture, it is a file.

| file | origin |
|---|---|
| `nist-ftc-06-inch.stp` | NIST, `NIST-PMI-STEP-Files/AP203 geometry only/nist_ftc_06_asme1_rd.stp`. Archive <https://www.nist.gov/system/files/documents/noindex/2024/06/19/NIST-PMI-STEP-Files.zip>, 13,976,599 bytes, sha256 `8fa78429e6d8d9b0d7681d223b6aa9ec98c3772185c55b1a0e3679b21c181911`. Downloaded 2026-09-06. NIST's terms: the data "can be used without any restrictions". |
| `a-inch.step` | Written here 2026-09-06. `a.step` with its `LENGTH_UNIT` replaced by a `CONVERSION_BASED_UNIT` of 25.4 mm and **nothing else**. |
| `a-no-pcurve.step` | Written here 2026-09-06. `a.step` with its twelve `SURFACE_CURVE` wrappers removed and each `EDGE_CURVE` pointed straight at the 3D curve — the AP203 geometry-only shape. |
| `cracked-shell.step` | `a.step` with one face dropped from its `CLOSED_SHELL` list. |

The exporter's name has been blanked from the `HEADER` section of every
generated fixture (`FILE_DESCRIPTION` and `FILE_NAME`), and from the `DATA`
section's `PRODUCT` names, which held the exporter's default naming and now read
`part <n>`. Nothing reads a `PRODUCT` name; no geometry was changed.

## ⚠ Why the NIST file AND the synthetic inch twin, when one is "more real"

They test different things and neither substitutes for the other.

`a-inch.step` differs from `a.step` in **one entity**, so a difference between
them is attributable to the unit and to nothing else. It is the instrument.

⚠⚠ `nist-ftc-06-inch.stp` is the only file in this repository from an
independent producer, and **the only non-metric file that is not derived from a
metric one.** Every one of the original generated fixtures is millimetres —
which is precisely the population that could not see the unit-frame defect fixed
on 2026-09-06, where a caller's millimetre tolerance was compared against a
file's inch uncertainty as bare numbers.

⚠ **It confirmed that fix on data this repository did not author**:
`tolerance.modelling` and `statedUncertainty` both come back 2e-5 mm and agree.
The synthetic twin cannot do that, because it was written by someone who already
knew the answer.
