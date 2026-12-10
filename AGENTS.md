# BoomPilot: notes for agents and contributors

BoomPilot is a Firefox extension (Manifest V2, Firefox 140+ desktop and 142+
Android) that controls audio per tab. These rules add to the global workflow
rules and win where they differ.

## Workflow

- Never commit to `main`. Branch from `main` as `feature/`, `fix/`, `chore/` or
  `docs/` plus a lowercase, hyphenated name. Keep one focused change per branch.
- Open a pull request using the template (Changes, Checks, Version). Merge only
  when the owner asks; merges are squash merges.
- Releases are batched and ship through addons.mozilla.org: see "Releases"
  below.
- Never commit secrets, account data or build output.

## Layout

- `manifest.json`: the extension manifest. **Its `version` is the only
  version in the repo.** `package.json` is private dev tooling with no version.
- `background.js`: per-tab audio state, the toolbar badge, and "remember per
  site" (stored in `storage.local` as `siteSettings`, keyed by hostname
  without `www.`).
- `content.js`: injected into every frame. It routes each media element
  through Web Audio (boost, Voice, Bass, limiter) or, for cross-origin media
  without CORS, through plain `media.volume` (shown as **Limited**).
- `popup.html`, `popup.css`, `popup.js`: the toolbar popup.
- `scripts/verify/`: the end-to-end run. `scripts/verify/ext/` holds
  test-only files that go only into a temporary copy, never into the package.
- `scripts/release-from-amo.sh`: used by the Release from AMO workflow.

## Set up, run, test, build

```sh
npm ci              # web-ext and selenium-webdriver, from the lockfile
npm run lint        # web-ext lint of the extension package
npm run verify      # end to end in headless Firefox (-- --headed to watch)
npm run build       # upload zip in web-ext-artifacts/
npx web-ext run     # try it in a fresh Firefox profile
```

- `npm run verify` needs Firefox installed (`FIREFOX_BIN` to point at it).
  In Claude Code, run it with the Bash sandbox disabled, or Firefox exits at
  start. The `verify` skill (`.claude/skills/verify/SKILL.md`) lists what it
  covers and what it can't, which is mainly what you actually hear.
- Both `lint` and `verify` run in CI (the Checks workflow) on every pull
  request and must pass before merging.
- Agent hooks run in Claude Code (`.claude/settings.json`) and Codex
  (`.codex/hooks.json`; Codex asks to trust them the first time, `/hooks`).
  `setup.sh` runs `npm ci` when a session starts without `node_modules`, and
  `run-checks.sh` runs `npm run lint` before the agent stops, sending it back
  if it fails. `npm run verify` is too slow for that hook; run it yourself as
  the rules below say. `bash .claude/hooks/test-hooks.sh` tests the hooks.
- Keep real secrets outside the project folder. The deny rules in
  `.claude/settings.json` stop Claude's file tools and simple shell reads
  (`cat`, `head`, `tail`) of secret files and force-pushes, but a script or a
  search can still open the files, and Codex has no such rules.

## Verification

- Before saying a change is done, use the `verify` skill
  (`.claude/skills/verify/SKILL.md`): run the fast checks, then run the
  extension and use the change as a user would. Report what you ran and what it
  showed in the PR's **Checks** section, including what was not verified.
- Never say a check passed without running it in this session and showing its
  output.
- For a bug, first reproduce it with a test that fails, then fix it and show the
  same test passing.
- Never skip a failing or flaky test, add sleeps, or retry until it passes. If
  you cannot find the cause, say so.
- A change never edits its own checks: do not change tests, CI, hooks or
  `REVIEW.md` to make it pass. Changes to them get their own PR.
- After three failed rounds of fixing the same problem, stop and ask the owner.

## Releases (different from the global rules)

- Releases are batched. A PR that changes what users get adds a bullet under
  **Unreleased** in `CHANGELOG.md`, written for people using the extension.
  The release PR bumps `manifest.json` and renames **Unreleased** to
  `[x.y.z] - YYYY-MM-DD`, with a new, empty **Unreleased** above it. CI fails
  when the manifest version has no dated section with at least one bullet.
- A version ships when its `manifest.json` bump is merged, the `npm run build`
  zip is uploaded to addons.mozilla.org by hand, and Mozilla approves it. The
  Release from AMO workflow then creates the GitHub release and tag with the
  signed `.xpi`, using the version's `CHANGELOG.md` section as its notes
  (`.github/scripts/release-notes.sh`). Tags are the bare version (`1.4.0`,
  no `v`).
- Bump the version only when asked, in its own release PR.

## Rules for this repo

- Run `npm run verify` before committing changes to `content.js`,
  `background.js`, `popup.*` or `manifest.json`, and report the counts in
  the PR. A fixed bug or new feature gets a scenario in
  `scripts/verify/run.mjs` that fails without the change.
- Pages stay untouched until the user changes something: no media
  element is rerouted at the default state (100%, effects off).
- Never route cross-origin media without CORS through Web Audio. It plays
  silence.
- `content.js` must stay safe to inject twice and cheap on busy pages: it
  re-scans only when media elements are added.
- Messages that act on "the current tab" come from the popup, which has no
  `sender.tab`. Content scripts are identified by `sender.tab`.
- New permissions need a reason in the PR. Mozilla reviews them, and users
  see them on update.
- New dev files must be added to `ignoreFiles` in `web-ext-config.mjs` so
  they stay out of the package. Check with `npm run build`.
- Built `.xpi` and `.zip` files are never committed.
- Reviews follow `REVIEW.md`.
