import { refuse, type Result } from "../core/refusal";
import type { Tolerance } from "../core/tolerance";
import { filletSolid, type FilletedSolid } from "../fillet/fillet";
import {
  EDGELESS_SOLIDS,
  KNOWN_UNFILLETABLE,
  MESH_BODIES,
  type FilletSolid,
} from "../fillet/solid";

/**
 * The seam with Draft for T3 — *"every non-primitive input refuses with a
 * reason"*.
 *
 * ⚠⚠ **This function exists because the type system cannot do this job, and
 * relying on it to would be the mis-sale the fillet tier warns of.** `filletSolid` takes a
 * union of four kinds, so a `boolean` solid is a compile error there — which is
 * exactly the wrong outcome, because Draft holds eleven kinds in one array and
 * a drafter selecting a unioned body and pressing FILLET is not a type error.
 * They are asking a reasonable question and are owed an answer.
 *
 * So this takes the WHOLE of Draft's union, by its `kind` string, and turns the
 * ones this kernel cannot do into refusals that name what they are. The tier's
 * own warning:
 *
 * > *"This is the tier most likely to be mis-sold. It demos beautifully on a box
 * > and refuses on exactly the bodies people want to fillet. Ship it only if the
 * > refusal is honest and visible in the UI, and never describe it as 'fillet'
 * > without qualification."*
 *
 * The refusal being honest is this file's whole responsibility. The refusal
 * being VISIBLE is Draft's, and it is not something this package can check.
 */

/**
 * Anything Draft calls a solid — only `kind` is read before the split.
 *
 * ⚠ The index signature is deliberate. Draft's params carry their own fields
 * and this adapter must accept the whole object, not a stripped copy: a caller
 * forced to narrow before calling would be doing the dispatch this function
 * exists to do.
 */
export interface DraftSolidLike {
  readonly kind: string;
  readonly [field: string]: unknown;
}

/**
 * Fillet a solid that arrived from Draft, or say why not.
 *
 * ⚠ The unknown-kind branch is last and refuses rather than throwing. A solid
 * kind added to Draft after this was written is not a programming error here;
 * it is a body this kernel has never heard of, and *"unbuilt is not the same as
 * refused"* cuts both ways — the caller gets a named refusal rather than
 * an exception, and the name is the kind Draft used.
 */
export function filletDraftSolid(
  solid: DraftSolidLike,
  radius: number,
  tol: Tolerance,
): Result<FilletedSolid> {
  // ⚠ Checked BEFORE the switch and with its own key: a booleaned body is not
  // a kind this kernel has yet to get to, it is a body whose parameters no
  // longer exist. The fillet tier asks for that distinction by name.
  if ((MESH_BODIES as readonly string[]).includes(solid.kind)) {
    return refuse("geometry.refuse.filletSolidIsMesh", { kind: solid.kind });
  }

  // ⚠⚠ Before the "not a primitive" branch, because these two are not waiting on
  // anything — see `EDGELESS_SOLIDS`. A sphere reaching the message below would
  // promise a tier that is never coming.
  if ((EDGELESS_SOLIDS as readonly string[]).includes(solid.kind)) {
    return refuse("geometry.refuse.filletSolidHasNoEdge", { kind: solid.kind });
  }

  if ((KNOWN_UNFILLETABLE as readonly string[]).includes(solid.kind)) {
    return refuse("geometry.refuse.filletSolidNotPrimitive", { kind: solid.kind });
  }

  // ⚠⚠ **The cast below is only safe because of this check.** `DraftSolidLike`
  // promises a `kind` and nothing else, so a caller passing `{ kind: "revolution" }`
  // with no section would reach `section.length` and throw — an exception where
  // a keyed refusal is promised. The fields are named per kind rather than
  // spot-checked, so a solid arriving half-built is a refusal and not a crash.
  // ⚠⚠ Keyed by `FilletSolid["kind"]`, not by `string`. A `Record<string, …>`
  // accepts a union that has grown a member and says nothing, which is how a
  // new solid kind reaches the cast below with none of its fields checked.
  const NEEDS: Record<FilletSolid["kind"], readonly string[]> = {
    box: ["length", "width", "height"],
    // ⚠ A wedge takes exactly a box's three numbers — it IS half a box.
    wedge: ["length", "width", "height"],
    pyramid: ["sides", "radius", "topRadius", "height"],
    cylinder: ["radius", "height"],
    cone: ["radius", "topRadius", "height"],
    extrusion: ["loop", "height"],
    revolution: ["section"],
  };
  const required = (NEEDS as Record<string, readonly string[] | undefined>)[solid.kind];
  if (required !== undefined) {
    const missing = required.filter(
      (f) => (solid as unknown as Record<string, unknown>)[f] === undefined,
    );
    if (missing.length > 0) {
      return refuse("geometry.refuse.filletSolidDegenerate", {
        kind: solid.kind,
        missing: missing.join(", "),
      });
    }
  }

  switch (solid.kind) {
    case "box":
    case "wedge":
    case "pyramid":
    case "cylinder":
    case "cone":
    case "extrusion":
    case "revolution":
      return filletSolid(solid as unknown as FilletSolid, radius, tol);
    default:
      // ⚠⚠ **Not a queue — a drift.** Every kind Draft has is named above or
      // handled here, so reaching this line means Draft has grown one this
      // adapter has never seen. Answering it with the same "not a primitive"
      // a sphere gets would file a broken contract as a feature request.
      return refuse("geometry.refuse.filletSolidUnknownKind", { kind: solid.kind });
  }
}
