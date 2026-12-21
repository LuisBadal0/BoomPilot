# Contributing

## Set up

- Firefox 140+ on desktop, or Firefox for Android 142+.
- Node.js 24 (the version CI uses) and npm.
- `npm ci` installs the dev tooling (web-ext, jsdom and selenium-webdriver)
  from the lockfile.

## Run

`npx web-ext run` loads the extension in a fresh Firefox profile.

## Test

`npm run lint` lints the extension package, `npm test` runs the unit tests, and
`npm run verify` runs the end-to-end suite in headless Firefox (`-- --headed`
to watch it). It needs Firefox installed; set `FIREFOX_BIN` if it is somewhere
unusual. All three run in CI on every pull request and must pass before
merging. Run them before opening a pull request.

## Verify

Before opening a pull request, run the change as a user would and write what
you ran and saw in **Checks**. For agents this is the `verify` skill in
`.claude/skills/verify/`. The scripts in `.claude/hooks/` install dependencies
when an agent session starts (`setup.sh` runs `npm ci` when there is no
`node_modules`) and run the fast checks when the agent finishes with
uncommitted changes or commits it hasn't pushed (`run-checks.sh` runs
`npm run lint` and `npm test`), sending it back to fix failures. CI checks what
is pushed, once it has a pull request. Claude Code runs the hooks from
`.claude/settings.json` and Codex from `.codex/hooks.json`. Codex asks you to
trust the project's hooks the first time, and again after they change
(`/hooks`). On Windows both run the scripts with Git Bash, which must be
installed. `bash .claude/hooks/test-hooks.sh` tests the scripts. Reviews follow
[REVIEW.md](REVIEW.md); change it, CI or hooks in their own pull request. Tests
for a change go in the same pull request as the change.

## Branches and pull requests

- Branch from `main`: `feature/<name>`, `fix/<name>`, `chore/<name>` or
  `docs/<name>`, lowercase and hyphenated. One focused change per branch.
- Open a pull request and fill in the template: **Changes**, **Checks** and
  **Version**. CI must pass. Pull requests are squash-merged and the branch is
  deleted.
- If users will notice the change, add a bullet under **Unreleased** in
  `CHANGELOG.md`, written for them, under **Added**, **Changed**, **Fixed** or
  **Removed**. Leave the version alone.

## Versions and releases

The version lives only in `manifest.json`. Releases are batched: when the
owner decides to release, a separate pull request on `chore/release-x.y.z`,
titled `Release x.y.z (vx.y.z)`, bumps the version in `manifest.json` and
renames **Unreleased** to `[x.y.z] - YYYY-MM-DD`, with a new, empty
**Unreleased** above it. CI fails when the manifest version has no dated
section with at least one bullet.

A version ships when its bump is merged, the `npm run build` zip is uploaded to
addons.mozilla.org by hand, and Mozilla approves it. The Release from AMO
workflow then creates the GitHub release and tag with the signed `.xpi`, using
the version's `CHANGELOG.md` section as its notes. Tags are the bare version
(`1.4.0`, no `v`). Bump the version only when asked, in its own release PR.

## What not to commit

Credentials, tokens, keys, `.env` files, account or device data, personal
screenshots, logs with personal data, and build output such as the built `.xpi`
and `.zip` files in `web-ext-artifacts/`. Release files belong on GitHub
Releases.

Keep real credentials outside the project folder. `.claude/settings.json`
denies Claude Code the obvious ways of reading secret files (its file tools
and commands like `cat`), but a script or a search can still open them, and
Codex has no such rules. On macOS, Linux and WSL2, Claude Code's sandbox can
enforce this for every command (`sandbox.filesystem.denyRead`); on native
Windows it doesn't run.
