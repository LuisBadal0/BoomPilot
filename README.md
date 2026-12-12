<div align="center">

# BoomPilot ![BoomPilot Icon](assets/icon.svg)
**Per-tab volume control for Firefox with live updates, quick presets, and a clean changed-tabs dashboard.**

</div>

BoomPilot is a Firefox extension built for people who want tighter control over audio on a tab-by-tab basis. It lets you mute, lower, normalize, or boost a tab instantly, while also keeping track of every tab you changed in one compact control panel.

## Preview

<p align="center">
  <img src="./assets/redesign-light.png" alt="BoomPilot popup in light mode" width="300" />
  <img src="./assets/redesign-dark.png" alt="BoomPilot popup in dark mode" width="300" />
</p>

<p align="center"><em>Design previews use sample tabs.</em></p>

## Why BoomPilot?

Firefox gives you basic tab mute controls, but sometimes that is not enough. BoomPilot adds a faster workflow for everyday audio control, especially when you are juggling YouTube, music tabs, streams, or background sites at the same time.

## Features

- **Live volume updates** while dragging the slider.
- **Per-tab control** from 0% to 500%.
- **Quick presets** for 0, 50, 100, 200, and 500.
- **Mute and unmute** that brings back the volume you had, and keeps Voice and Bass as they were.
- **Remember per site**: save a site's volume and effects so they apply whenever you open it again, in any tab.
- **Reset** to 100% with effects off.
- **Changed tabs list** with site favicon, volume badge, and one-click actions.
- **Toolbar badge** that shows changed volume and stays hidden at 100%.
- **Active tab sync** so popup controls reflect the current tab state.

## How it works

BoomPilot injects a content script into pages, including embedded frames such as video players on other sites, and adjusts their audio and video elements. Pages are left untouched until you change something.

- **Web Audio** is used when the page allows it. This gives boost up to 500%, the Voice and Bass effects, and a limiter that keeps boosted audio from clipping.
- **Direct volume control** is used for media loaded from another site without permission for audio processing, where Web Audio would play silence. Lowering and muting still work, but boost and effects can't go above 100%, and the popup shows **Limited**.

## Install

BoomPilot is distributed as a Mozilla-signed `.xpi` file for safer installation in Firefox.

1. Download the latest signed `.xpi` file from the releases page.
2. Open Firefox.
3. Open the downloaded `.xpi` file.
4. Firefox will display an installation prompt.
5. Click **Add** to install the extension.

## Usage

- Open the BoomPilot popup from the Firefox toolbar.
- Drag the slider for live adjustment.
- Use the preset buttons for fast jumps.
- Click the bookmark button to remember the current volume and effects for the site. While it is on, later changes on that site are saved too. Click it again to forget the site.
- Use the changed-tabs list to mute, reset, or jump to tabs you already modified.

## Notes

- Works best on sites using standard HTML5 audio or video.
- Boost and effects are unavailable on pages where the popup shows **Limited**.
- Some sites with DRM, heavily customized media pipelines, or other audio extensions may behave differently.
- Boosting very high values can introduce distortion depending on the source audio.

## Development

Check a change before committing:

```sh
npm ci           # once: installs web-ext, jsdom and the end-to-end runner
npm run lint     # web-ext lint of the extension package
npm test         # unit tests, a few seconds, no browser needed
npm run verify   # end to end in a real Firefox; add -- --headed to watch it
```

`npm test` runs `background.js`, `content.js` and `popup.js` unchanged against fakes of the `browser.*` APIs (`test/helpers/`), with jsdom for the pages and the popup and a fake Web Audio graph. It covers per-tab state, gain and effects, mute and unmute, the changed-tabs list, site memory, messages between the popup, background and pages, and tabs that reload or close.

`npm run verify` installs a temporary copy of the extension in headless Firefox, opens local test pages (same-origin, cross-origin, embedded iframe, late-added media), clicks the real popup and checks the pages' media volume, the badge and site memory. All three run on every pull request. It needs Firefox installed; set `FIREFOX_BIN` if it is somewhere unusual. It can't tell what you actually hear, so boost levels and the Voice and Bass effects still need a listen. See `.claude/skills/verify/SKILL.md` for what it covers.

See [CONTRIBUTING.md](CONTRIBUTING.md) to set up, test and release.
Report security problems privately as described in [SECURITY.md](SECURITY.md).

## Releasing

1. Bump `version` in `manifest.json` and merge the pull request.
2. Build the upload package with `npm run build` (it uses `web-ext-config.mjs` to leave out screenshots, scripts and dev files; the zip lands in `web-ext-artifacts/`) and upload it as a new version on addons.mozilla.org.
3. Once Mozilla approves it, the **Release from AMO** workflow (every two hours, or run it by hand from the Actions tab) creates the GitHub release with the signed `.xpi` attached.
