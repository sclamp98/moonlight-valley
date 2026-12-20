# Verifying "unchanged" claims against the original repository

**Baseline used:** `https://github.com/sclamp98/moonlight-valley`, branch `main`, commit **`94e85361edf65537db4dffd9f224f25b2de1985e`** ("Add files via upload", 2026-12-13 01:17 +05:00), a shallow clone taken at the start of this work. My working copy was not a git repository; "unchanged" was established by SHA-256 comparison against that clone, and the clone itself was confirmed clean (`git status`) with HEAD at that commit.

**What was verified:** all 414 binary files omitted from the ZIP (`docs/OMITTED-UNCHANGED-FILES.txt`) have the same git blob hash in the baseline commit **and** in my working copy (0 mismatches). Every other file is either in the ZIP or listed as changed.

**What I cannot know:** whether `main` has moved since 2026-12-13. If it has, compare against *your* copy, not mine.

**One disclosure:** the baseline clone briefly contained an untracked file `tools/fixtures/admin_lib_test.srt` written by a legacy test run (it is not in the commit; `git ls-files tools/fixtures` lists only `drive_test.webm` and `library_test.srt`). I deleted that stray copy from my baseline directory so the comparison tool would not report it. No tracked file was touched.

## Reproduce yourself (read-only; works in a scratch folder)
```
git clone https://github.com/sclamp98/moonlight-valley base
git -C base checkout 94e85361edf65537db4dffd9f224f25b2de1985e
cp -r base merged                                   # a second copy to overlay onto
unzip -q moonlight-arena-complete.zip -d overlay
cp -r overlay/moonlight-valley/. merged/            # omitted binaries stay as they are in the repo
cd merged
git status --short                                  # M = modified legacy files, ?? = new files
node tools/v1_check_scope.js ../base                # must end with "OK: only additive edits ..."
```
Expected: `git status` shows exactly 5 modified legacy files (`.env.example`, `SECURITY.md`, `cinema/admin_library.js`, `index.html`, `vercel.json`) and only new (`??`) files otherwise, listed in `CHANGED-FILES-REPORT.md`. If `main` has moved, check out the commit you actually use as the baseline instead.
