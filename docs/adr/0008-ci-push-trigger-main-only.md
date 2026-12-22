# 8. Run CI on push only for main

## Status

Accepted. Supersedes the "push to any branch" trigger in `docs/BUILD_BRIEF.md` §7 and §8 for `ci.yml`.

## Context

`ci.yml` ran on `push` to every branch and on `pull_request`. A branch with an open pull request
therefore ran the whole workflow twice for every commit, once per event, on the same SHA. Both
runs report checks with the same names, so the required `swift` and `conformance` checks were
blocked whenever either copy failed.

The duplication doubles demand for `macos-26` runners. On 2026-12-21, hosted macOS capacity was
short. macOS jobs repeatedly waited for a runner, were cancelled without running a step, and
blocked otherwise-green PRs and the `main` deploy until they were re-run by hand.

## Decision

`ci.yml` runs on `push` only for `main`, on every `pull_request`, and on `workflow_dispatch`.

## Consequences

- Each PR commit runs CI once, which halves macOS runner use and removes the duplicate check
  contexts.
- A branch pushed without a pull request gets no CI. Every commit is still linted and tested
  locally by lefthook (`pre-commit`, `commit-msg`, and the full `scripts/verify.sh` on
  `pre-push`), and `workflow_dispatch` can run CI on any branch on demand.
- `main` still runs CI on every push, so `Deploy` (triggered by a successful CI run on `main`) is
  unaffected.
- The `push` branch of the commitlint step now only ever sees `main`; its fallback for a new branch
  or a manual run stays in place for `workflow_dispatch`.
