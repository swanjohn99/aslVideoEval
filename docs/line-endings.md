# Consistent Git checkouts

Git checks out ordinary text as LF, including source, tests, docs, vendor
JavaScript and the Windows launcher, even with core.autocrlf=true. No global
configuration change is needed. The launcher already uses LF on main. No
CRLF requirement was identified. For a verified exception, specify text
eol=crlf for the narrowest path and keep the index LF. Use -text for binary
assets. Git also detects binary content automatically.

## Existing Windows worktrees

1. Run `git status --short --branch`. Preserve your original folder, including
   untracked and ignored files. Back up local work separately before migrating.
   A clean status alone does not prove the bytes on disk are LF.
2. Once the policy lands, clone into a **new sibling directory** using
   `git clone <repository-url> ../aslVideoEval-lf`. Keep the old checkout.
   Bring over local commits on a development branch and review uncommitted
   edits individually. Save edited text as LF. Avoid copying stale checkout
   files over the fresh clone.
3. Run the checks below and compare your changes with the backup. Keep the
   original until all local work is accounted for. Never reset or clean a
   worktree to fix line endings.

## Verification

Run `git check-attr text eol -- package.json sample.mp4` and
`git ls-files --eol`. Expect text=auto and eol=lf for package.json,
and text unset for MP4. The inherited eol value has no effect on -text.
Use `git config --show-origin --get core.autocrlf` to inspect local settings.
Check .git/info/attributes for overrides if results differ.

Run `npm run check:eol` for tracked index and working files, then
`node --test tests/line-endings.test.js` against a committed candidate.
The test makes disposable local clones with both autocrlf settings, compares
raw media bytes to HEAD and previews `git add --renormalize .` only inside
those clones. It reports affected paths and expects an empty staged diff.
If any paths appear, stop and review the raw before/after bytes in a separate
clean clone. Require approval before any bulk normalization or protected edits.
Keep any approved mechanical conversions in a separate commit.

Full `npm run preflight` and main PR acceptance include the check through
`npm run test:quality`. Prototype opt-in and deployment are unchanged.
