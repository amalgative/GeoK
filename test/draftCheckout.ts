import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * WHICH Draft the cross-repository oracles read.
 *
 * ⚠ Set `DRAFT_ROOT` to a checkout of Amalgative Draft to run them. Without it
 * every test that reads Draft SKIPS, and this package stays testable alone.
 *
 * ⚠⚠⚠ **Extracted on 2026-09-10, because this suite reported a regression in
 * Draft that had not happened.**
 *
 * `test/adapters/contract.test.ts` went red with *"Draft accepts a NaN control
 * point again — the finiteness guard has regressed"*. Draft's checkout was on `spike/geok-nurbs`,
 * whose `bspline.ts` is 679 lines against `main`'s 1147 and predates the
 * finiteness guards. Re-running against `git archive main`: **8 passed**. So the
 * assertion was true about the bytes it read and false about Draft, and nothing
 * in the message could tell the two apart.
 *
 * ⚠ **Several test files resolve `DRAFT_ROOT` this way** — `adapters/contract`,
 * `adapters/engine.oracle`, `t2/invariance.oracle`, `t2/offset.oracle`,
 * `area/bulge.oracle` — plus `fillet/refusals`. Fixing the
 * one that happened to fail would have left the other six with the same blind
 * spot and no reason to look at them; the constant lived in seven places and
 * the ATTRIBUTION lived in none.
 *
 * ⚠⚠ The branch is deliberately **not** asserted. A peer working on a branch in
 * their own checkout must not be able to turn this suite red on purpose, and
 * pinning to `main` would give up the early warning these oracles exist for —
 * they are supposed to see a Draft change coming. What was missing was never a
 * guard. It was a SUBJECT on a finding that already named its object.
 */
export const DRAFT_ROOT = process.env.DRAFT_ROOT ?? "";

export const draftAvailable = existsSync(DRAFT_ROOT);

const git = (...args: string[]): string | null => {
  try {
    return execFileSync("git", ["-C", DRAFT_ROOT, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      // ⚠ This helper returns FILE CONTENT as well as shas now; Node's default
      // is 1 MB and a source file that outgrew it would throw and be caught as
      // "no such ref", which is a silent skip wearing a plausible reason.
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  } catch {
    // Not a repository, no git, an unborn HEAD. An unattributed message is
    // worse than a vague one, and neither is a reason to fail a geometry test.
    return null;
  }
};

interface Checkout {
  readonly text: string;
  /** ⚠ ANCESTRY, not equality: `main` moves, and a checkout a few commits
   * behind is still reading the contract that ships. `null` when git could not
   * answer — which is not the same as "no", and is not reported as one. */
  readonly onMainsLine: boolean | null;
}

function readCheckout(): Checkout {
  if (!draftAvailable) return { text: "Draft absent", onMainsLine: null };
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  const sha = git("rev-parse", "--short", "HEAD");
  if (branch === null || sha === null) {
    return { text: `${DRAFT_ROOT} (not a git checkout)`, onMainsLine: null };
  }
  /**
   * ⚠⚠⚠ **AGAINST `origin/main`, NOT `main` — and comparing against `main` was a
   * live defect in this file for a day.**
   *
   * It asked whether HEAD was an ancestor of the LOCAL `main`. When the checkout
   * is *on* `main` that is trivially true, so it reported **"on main's line" for
   * a working tree 51 commits behind and 1 ahead of what ships.** A guard giving
   * a false all-clear is worse than no guard: the branch-parking case it was
   * built for was caught, and the staler, likelier case sailed through.
   *
   * ⚠⚠ Measured 2026-09-10, and found because a Draft session warned the fleet
   * that the shared checkout was 51 commits stale — **not by anything here.**
   * `scaleAgreesWithDraft` had already been moved to read `origin/main` for
   * exactly this reason, and I did not carry the same correction back to the
   * attribution beside it. *A fix applied to one consumer of an idea is not
   * applied to the idea.*
   *
   * ⚠ Falls back to `main` when there is no remote-tracking ref — a bare clone
   * has none — and SAYS which it used, because "on main's line" means something
   * weaker there and a reader must be able to tell.
   */
  const ref = git("rev-parse", "--verify", "origin/main") === null ? "main" : "origin/main";
  let onMainsLine: boolean | null = null;
  try {
    execFileSync("git", ["-C", DRAFT_ROOT, "merge-base", "--is-ancestor", "HEAD", ref], {
      stdio: "ignore",
    });
    onMainsLine = true;
  } catch {
    // ⚠ `--is-ancestor` exits 1 for "no" and 128 for "there is no such ref".
    // Told apart, because the second is not evidence of a branch.
    onMainsLine = git("rev-parse", "--verify", ref) === null ? null : false;
  }
  /**
   * ⚠ HOW FAR behind, when it is behind. "Not an ancestor" covers a spike branch
   * and a checkout nobody has pulled in a week, and those want different
   * reactions — so the count is in the message rather than left to be asked for.
   */
  const behind = git("rev-list", "--count", `HEAD..${ref}`);
  const distance = behind === null || behind === "0" ? "" : `, ${behind} behind ${ref}`;
  const standing =
    onMainsLine === true
      ? `on ${ref}'s line${distance}`
      : onMainsLine === false
        ? `⚠ NOT an ancestor of ${ref}${distance} — a failure here may be the CHECKOUT, not a regression`
        : "ancestry unknown";
  return { text: `Draft at ${branch} @ ${sha}, ${standing}`, onMainsLine };
}

/**
 * ⚠ Taken ONCE, at module load, rather than per assertion. Two messages in one
 * run naming two different shas would describe a checkout that moved mid-suite,
 * and the reader would have no way to tell which failure came from which.
 */
const checkout = readCheckout();

/** The full attribution, for a message that names Draft explicitly. */
export const DRAFT_WHERE = checkout.text;

/**
 * A suffix for a `describe` title, and **empty when the checkout is on main's
 * line.**
 *
 * ⚠⚠ Vitest prints the describe title on every failure, so ONE of these
 * attributes every assertion in a file — which is what makes covering all seven
 * readers affordable. Empty on the normal path so a green run reads exactly as
 * it did before; a title that always carried a sha would be noise nobody reads
 * by the second week, which is the failure mode the `console.log` in this same
 * suite already demonstrated.
 */
export const draftSuffix = (): string =>
  checkout.onMainsLine === false ? `  ⚠ [${checkout.text}]` : "";


/**
 * ⚠⚠⚠ **The ref a cross-repo GATE reads, and it is `origin/main` rather than
 * `main` — because a local branch in a shared checkout is a working tree with
 * extra steps.**
 *
 * `test/step/scaleAgreesWithDraft.test.ts` read `main:` at first, which already
 * answered the morning's defect: a ref cannot be moved by whoever parks a spike
 * branch in the tree. Draft's PM pointed out that it does not go far enough.
 * Measured here on 2026-09-10, and their own summary understated it:
 *
 *     local main   6352ca22     2 BEHIND origin/main and 1 AHEAD
 *     origin/main  82beca30
 *
 * **That is a fork, not a lag** — local `main` carries a pre-rebase copy of work
 * that landed rebased upstream, so it is not even a fast-forward away. The
 * checkout's HEAD is sitting on it. `src/io/stepScale.ts` happens to be
 * byte-identical across the two, so nothing was wrong with what the gate read
 * today; the point is that nobody is updating the ref it read.
 *
 * `origin/main` is what Draft's PM actually pushes to, so it is the thing that
 * means "Draft's contract".
 *
 * ## ⚠⚠ IT READS THE LAST FETCH, AND SAYS SO
 *
 * **This does NOT run `git fetch`**, for two reasons. A test that reaches the
 * network is slow, fails offline and fails differently on a bad day; and a fetch
 * writes into a `.git` this session does not own. So `origin/main` is only as
 * fresh as somebody's last fetch — *a quieter version of the same problem*, in
 * the PM's words.
 *
 * ⚠ Answered the same way the branch problem was answered: by ATTRIBUTION
 * rather than by a guard. Every message carries the ref, its sha and **the date
 * that commit was made**, so "this gate is comparing against three weeks ago" is
 * readable at a glance instead of being a thing you have to think to ask. An
 * age THRESHOLD was considered and rejected — it would fail on a Monday for
 * being a Monday, and a gate that goes red for reasons unrelated to its subject
 * is one people learn to re-run.
 */
export interface DraftRef {
  /** `origin/main`, or `main` when there is no remote-tracking ref. */
  readonly ref: string | null;
  readonly text: string;
}

function readRef(): DraftRef {
  if (!draftAvailable) return { ref: null, text: "Draft absent" };
  // ⚠ Preference order, not a single answer: a bare clone with no remote still
  // has `main`, and refusing to run there would make this gate un-runnable by
  // anyone but this machine — the same rule the skip path serves.
  for (const ref of ["origin/main", "main"]) {
    const sha = git("rev-parse", "--short", ref);
    if (sha === null) continue;
    const when = git("log", "-1", "--format=%ad", "--date=short", ref);
    const note =
      ref === "origin/main"
        ? "last fetched state — this gate does not fetch"
        : "⚠ no origin/main in this checkout; a LOCAL branch, which anyone here can move";
    return { ref, text: `Draft ${ref} @ ${sha}, committed ${when ?? "?"} (${note})` };
  }
  return { ref: null, text: `${DRAFT_ROOT} has neither origin/main nor main` };
}

const ref = readRef();

/** The ref name a gate should read from, or `null` when there is none. */
export const DRAFT_MAIN_REF = ref.ref;

/** Ref, sha and the date it was committed — for a gate's failure message. */
export const DRAFT_MAIN_WHERE = ref.text;

/**
 * One file out of Draft's `origin/main`, or `null` when it cannot be read.
 *
 * ⚠ `null` is "could not read", not "empty" — a caller must SKIP on it rather
 * than compare against nothing. Two implementations agree perfectly about an
 * empty corpus.
 */
export function showFromDraftMain(path: string): string | null {
  if (ref.ref === null) return null;
  return git("show", `${ref.ref}:${path}`);
}
