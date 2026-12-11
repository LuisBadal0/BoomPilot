# Changelog

What changes for people using BoomPilot, newest first. Each release on GitHub
uses its section from this file as its release notes.

Add a bullet under **Unreleased** in every pull request that changes what users
get, under **Added**, **Changed**, **Fixed** or **Removed**. Releases are
batched: a release pull request bumps the version in `manifest.json`, renames
**Unreleased** to that version and date, and starts a new, empty **Unreleased**
section above it.

Versions before 1.1.4 are described on the
[GitHub releases page](https://github.com/LuisBadal0/BoomPilot/releases).

## [Unreleased]

## [1.5.0] - 2026-12-11

### Changed

- BoomPilot now uses Manifest V3, the newer format for Firefox extensions.
  Volume, effects, the badge and remembered sites work as before. Its
  background part now unloads when it is idle instead of staying in memory.

### Fixed

- Muting, unmuting or resetting the current tab from the changed-tabs list now
  shows **Muted**, **Normal** or the right level, instead of a leftover
  **Limited**.
- Clicking a tab in the changed-tabs list that is in another window now brings
  that window to the front, instead of only selecting the tab behind it.
- Clicking the remember button right as the popup opens on a remembered site
  now forgets the site, instead of remembering it again.

## [1.4.0] - 2026-11-08

### Added

- **Remember per site**: a bookmark button saves the volume and effects for the
  current site (with or without `www`). They apply whenever that site opens in
  any tab and survive a browser restart. Clicking it again forgets the site.
- Video and audio inside embedded frames, such as a YouTube player on a blog,
  now follow the tab's volume.

### Changed

- Mute is now a toggle: it keeps Voice and Bass, and **Unmute** brings back the
  previous volume, both in the popup and in the changed-tabs list.
- Boosting above 100% goes through a limiter, so high boost clips less.
- The reset button is labelled "Reset volume and effects", which is what it does.

### Fixed

- Media loaded from another site no longer goes silent when you change the
  volume. Lowering and muting work there, and the popup shows **Limited** when
  boost or effects can't apply.
- Media that gets its source after the page loads now picks up the tab's volume.
- A page that had just loaded could jump back to the old volume right after you
  changed it.

## [1.3.0] - 2026-10-28

### Changed

- Refreshed popup design: the current site above the volume readout, a slider
  that turns amber in the boost range, segmented controls for presets and
  effects, and compact changed-tab rows with a playing indicator.

### Fixed

- Releasing the volume slider no longer sends the same update twice.
- Disabled controls on unsupported pages no longer react to hover.

## [1.2.0] - 2026-09-26

### Changed

- The popup is redesigned as an audio console, with refined light and dark
  themes.

### Fixed

- Better Firefox for Android compatibility, and favicons stored as data URLs
  now show in the changed-tabs list.

## [1.1.4] - 2026-09-15

### Fixed

- Pages no longer lag in Firefox from the extension being injected repeatedly.
- Saved volume and effects now apply as soon as a page loads.
