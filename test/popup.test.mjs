// Unit tests for popup.js, run against the real background.js and content.js
// through the fakes in test/helpers/.
import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from './helpers/fake-browser.mjs';
import { loadBackground, autoLoadContentScripts, openPopup, settle } from './helpers/load.mjs';

const AUDIO_PAGE = '<audio id="media" src="/tone.wav"></audio>';
const CROSS_ORIGIN_PAGE = '<audio id="media" src="https://cdn.other.test/a.mp3"></audio>';

let world = null;
const openPopups = [];

afterEach(() => {
  for (const popup of openPopups.splice(0)) popup.close();
  if (world) assert.deepEqual(world.errors, []);
});

// A world with the real background and content scripts auto-loaded on every
// page. With autoLoad: false no content script is ever registered, like a
// tab where injection is impossible.
function setup({ pages = () => [{ html: AUDIO_PAGE }], autoLoad = true } = {}) {
  world = createWorld();
  loadBackground(world);
  const scripts = autoLoad ? autoLoadContentScripts(world, pages) : null;
  return { world, scripts };
}

async function openTrackedPopup(options) {
  const popup = await openPopup(world, options);
  openPopups.push(popup);
  return popup;
}

// SET_AUDIO_STATE messages the popup sent to a tab.
function setAudioMessages(tabId) {
  return world.messages.filter((m) => m.via === 'tabs' && m.from === 'popup' &&
    m.toTabId === tabId && m.message.type === 'SET_AUDIO_STATE');
}

function saveStateMessages() {
  return world.messages.filter((m) => m.via === 'runtime' && m.from === 'popup' &&
    m.message.type === 'SAVE_TAB_AUDIO_STATE');
}

async function openExampleTab(options = {}) {
  const tab = await world.openTab('https://www.example.com/watch', { title: 'Example', ...options });
  await settle();
  return tab;
}

describe('opening the popup', () => {
  test('shows the site without www, the default state, and asks the background for the tab state', async () => {
    setup();
    const tab = await openExampleTab();
    const popup = await openTrackedPopup();

    assert.equal(popup.text('#siteName'), 'example.com');
    assert.equal(popup.text('#value'), '100');
    assert.equal(popup.text('#status'), 'Normal');
    assert.equal(popup.$('#now').dataset.level, 'normal');
    assert.equal(popup.$('#volume').value, '100');
    assert.equal(popup.$('.preset[data-volume="100"]').getAttribute('aria-pressed'), 'true');
    assert.equal(popup.$('.preset[data-volume="200"]').getAttribute('aria-pressed'), 'false');
    assert.equal(popup.$('#mute').getAttribute('aria-label'), 'Mute current tab');
    assert.ok(world.messages.some((m) => m.via === 'runtime' && m.from === 'popup' &&
      m.message.type === 'GET_TAB_AUDIO_STATE' && m.message.tabId === tab.id));
  });

  test('shows an existing tab state with the matching presets pressed', async () => {
    setup();
    await openExampleTab();
    let popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    await popup.click('.effect-preset[data-effect="voice"][data-value="65"]');
    await popup.click('.effect-preset[data-effect="bass"][data-value="35"]');
    popup.close();

    popup = await openTrackedPopup();
    assert.equal(popup.text('#value'), '200');
    assert.equal(popup.text('#status'), 'Boosted');
    assert.equal(popup.$('#volume').value, '200');
    assert.equal(popup.$('.preset[data-volume="200"]').getAttribute('aria-pressed'), 'true');
    assert.equal(popup.$('.preset[data-volume="100"]').getAttribute('aria-pressed'), 'false');
    assert.equal(popup.$('.effect-preset[data-effect="voice"][data-value="65"]').getAttribute('aria-pressed'), 'true');
    assert.equal(popup.$('.effect-preset[data-effect="voice"][data-value="0"]').getAttribute('aria-pressed'), 'false');
    assert.equal(popup.$('.effect-preset[data-effect="bass"][data-value="35"]').getAttribute('aria-pressed'), 'true');
    assert.equal(popup.$('.effect-preset[data-effect="bass"][data-value="0"]').getAttribute('aria-pressed'), 'false');
  });

  test('disables every control on unsupported pages and sends no tab messages', async () => {
    setup();
    await world.openTab('about:addons', { title: 'Add-ons' });
    await settle();
    let popup = await openTrackedPopup();

    assert.equal(popup.text('#value'), 'Unavailable');
    assert.ok(popup.$('#value').classList.contains('is-message'));
    assert.equal(popup.$('#unit').hidden, true);
    assert.equal(popup.text('#status'), 'Unsupported');
    assert.equal(popup.$('#now').dataset.level, 'unavailable');
    assert.equal(popup.$('#volume').disabled, true);
    assert.ok(popup.$$('button').length > 0);
    assert.ok(popup.$$('button').every((button) => button.disabled));
    assert.deepEqual(world.messages.filter((m) => m.via === 'tabs'), []);
    popup.close();

    await world.openTab('moz-extension://boompilot-test/page.html', { title: 'Extension page' });
    await settle();
    popup = await openTrackedPopup();
    assert.equal(popup.text('#value'), 'Unavailable');
    assert.equal(popup.text('#status'), 'Unsupported');
    assert.equal(popup.$('#volume').disabled, true);
    assert.ok(popup.$$('button').every((button) => button.disabled));
    assert.deepEqual(world.messages.filter((m) => m.via === 'tabs'), []);
  });
});

describe('volume presets', () => {
  test('apply end to end: tab message, saved state, badge, gain, changed count and status', async () => {
    const { world, scripts } = setup();
    const tab = await openExampleTab();
    const popup = await openTrackedPopup();
    const frame = scripts.top(tab.id);
    const gain = () => frame.audio.graphFor(frame.media()).gain.gain.value;

    await popup.click('.preset[data-volume="200"]');
    assert.equal(setAudioMessages(tab.id).length, 1);
    assert.equal(setAudioMessages(tab.id)[0].message.volume, 200);
    assert.equal(setAudioMessages(tab.id)[0].message.voiceBoost, 0);
    assert.ok(saveStateMessages().some((m) => m.message.tabId === tab.id && m.message.volume === 200));
    assert.equal(popup.text('#value'), '200');
    assert.equal(popup.text('#status'), 'Boosted');
    assert.equal(popup.$('#now').dataset.level, 'boosted');
    assert.equal(world.badgeText(tab.id), '200');
    assert.equal(gain(), 2);
    assert.equal(popup.text('#count'), '1');

    await popup.click('.preset[data-volume="50"]');
    assert.equal(popup.text('#value'), '50');
    assert.equal(popup.text('#status'), 'Lowered');
    assert.equal(world.badgeText(tab.id), '50');
    assert.equal(gain(), 0.5);

    await popup.click('.preset[data-volume="0"]');
    assert.equal(popup.text('#value'), '0');
    assert.equal(popup.text('#status'), 'Muted');
    assert.equal(popup.$('#mute').getAttribute('aria-label'), 'Unmute current tab');
    assert.equal(world.badgeText(tab.id), '0');
    assert.equal(gain(), 0);

    await popup.click('.preset[data-volume="100"]');
    assert.equal(popup.text('#value'), '100');
    assert.equal(popup.text('#status'), 'Normal');
    assert.equal(world.badgeText(tab.id), '');
    assert.equal(gain(), 1);
    assert.equal(popup.text('#count'), '0');
    assert.equal(setAudioMessages(tab.id).length, 4);
  });
});

describe('mute and unmute', () => {
  test('mute stores the volume and keeps effects, unmute restores both', async () => {
    setup();
    const tab = await openExampleTab();
    const popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    await popup.click('.effect-preset[data-effect="voice"][data-value="65"]');
    await popup.click('.effect-preset[data-effect="bass"][data-value="35"]');

    await popup.click('#mute');
    assert.equal(popup.text('#value'), '0');
    assert.equal(popup.text('#status'), 'Muted');
    assert.equal(popup.$('#mute').getAttribute('aria-label'), 'Unmute current tab');
    let last = setAudioMessages(tab.id).at(-1).message;
    assert.equal(last.volume, 0);
    assert.equal(last.restoreVolume, 200);
    assert.equal(last.voiceBoost, 65);
    assert.equal(last.bassBoost, 35);
    assert.equal(popup.$('.effect-preset[data-effect="voice"][data-value="65"]').getAttribute('aria-pressed'), 'true');
    assert.equal(popup.$('.effect-preset[data-effect="bass"][data-value="35"]').getAttribute('aria-pressed'), 'true');

    await popup.click('#mute');
    assert.equal(popup.text('#value'), '200');
    assert.equal(popup.text('#status'), 'Boosted');
    assert.equal(popup.$('#mute').getAttribute('aria-label'), 'Mute current tab');
    last = setAudioMessages(tab.id).at(-1).message;
    assert.equal(last.volume, 200);
    assert.equal(last.voiceBoost, 65);
    assert.equal(last.bassBoost, 35);
    assert.equal(last.restoreVolume, undefined);
    assert.equal(popup.$('.effect-preset[data-effect="voice"][data-value="65"]').getAttribute('aria-pressed'), 'true');
    assert.equal(popup.$('.effect-preset[data-effect="bass"][data-value="35"]').getAttribute('aria-pressed'), 'true');
  });

  test('muting after dragging the slider to 0 (no previous volume) unmutes to 100', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    setup();
    const tab = await openExampleTab();
    const popup = await openTrackedPopup();
    const slider = popup.$('#volume');

    slider.value = '0';
    slider.dispatchEvent(new popup.window.Event('input'));
    t.mock.timers.tick(80);
    await settle();
    assert.equal(popup.text('#value'), '0');
    assert.equal(popup.text('#status'), 'Muted');
    assert.equal(setAudioMessages(tab.id).at(-1).message.volume, 0);
    assert.equal(setAudioMessages(tab.id).at(-1).message.restoreVolume, undefined);

    await popup.click('#mute');
    assert.equal(popup.text('#value'), '100');
    assert.equal(popup.text('#status'), 'Normal');
    assert.equal(setAudioMessages(tab.id).at(-1).message.volume, 100);
  });

  test('unmute still works after closing and reopening the popup', async () => {
    setup();
    const tab = await openExampleTab();
    let popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    await popup.click('#mute');
    assert.equal(popup.text('#status'), 'Muted');
    popup.close();

    popup = await openTrackedPopup();
    assert.equal(popup.text('#value'), '0');
    assert.equal(popup.text('#status'), 'Muted');
    assert.equal(popup.$('#mute').getAttribute('aria-label'), 'Unmute current tab');

    await popup.click('#mute');
    assert.equal(popup.text('#value'), '200');
    assert.equal(popup.text('#status'), 'Boosted');
    assert.equal(setAudioMessages(tab.id).at(-1).message.volume, 200);
  });
});

describe('effects and reset', () => {
  test('voice and bass buttons send their value and press only the clicked button', async () => {
    const { scripts } = setup();
    const tab = await openExampleTab();
    const popup = await openTrackedPopup();
    const frame = scripts.top(tab.id);

    for (const value of [35, 65, 100, 0]) {
      await popup.click(`.effect-preset[data-effect="voice"][data-value="${value}"]`);
      assert.equal(setAudioMessages(tab.id).at(-1).message.voiceBoost, value);
      for (const button of popup.$$('.effect-preset[data-effect="voice"]')) {
        assert.equal(button.getAttribute('aria-pressed'), String(Number(button.dataset.value) === value),
          `voice ${button.dataset.value} after setting ${value}`);
      }
    }
    assert.equal(frame.audio.graphFor(frame.media()).voice.gain.value, 0);

    await popup.click('.effect-preset[data-effect="voice"][data-value="100"]');
    assert.equal(frame.audio.graphFor(frame.media()).voice.gain.value, 12);

    for (const value of [35, 100, 0]) {
      await popup.click(`.effect-preset[data-effect="bass"][data-value="${value}"]`);
      const last = setAudioMessages(tab.id).at(-1).message;
      assert.equal(last.bassBoost, value);
      assert.equal(last.voiceBoost, 100);
      for (const button of popup.$$('.effect-preset[data-effect="bass"]')) {
        assert.equal(button.getAttribute('aria-pressed'), String(Number(button.dataset.value) === value),
          `bass ${button.dataset.value} after setting ${value}`);
      }
    }
    // The voice button stays pressed while bass changes.
    assert.equal(popup.$('.effect-preset[data-effect="voice"][data-value="100"]').getAttribute('aria-pressed'), 'true');
  });

  test('reset sends 100 with both effects off and shows Normal', async () => {
    setup();
    const tab = await openExampleTab();
    const popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    await popup.click('.effect-preset[data-effect="voice"][data-value="65"]');
    await popup.click('.effect-preset[data-effect="bass"][data-value="35"]');

    await popup.click('#reset');
    const last = setAudioMessages(tab.id).at(-1).message;
    assert.deepEqual(
      { volume: last.volume, voiceBoost: last.voiceBoost, bassBoost: last.bassBoost },
      { volume: 100, voiceBoost: 0, bassBoost: 0 }
    );
    assert.equal(popup.text('#value'), '100');
    assert.equal(popup.text('#status'), 'Normal');
    assert.equal(popup.$('.preset[data-volume="100"]').getAttribute('aria-pressed'), 'true');
    assert.equal(popup.$('.effect-preset[data-effect="voice"][data-value="0"]').getAttribute('aria-pressed'), 'true');
    assert.equal(popup.$('.effect-preset[data-effect="bass"][data-value="0"]').getAttribute('aria-pressed'), 'true');
    assert.equal(popup.text('#count'), '0');
    assert.equal(world.badgeText(tab.id), '');
  });
});

describe('slider', () => {
  test('debounces input events to one update with the last value, and change sends it once', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    setup();
    const tab = await openExampleTab();
    const popup = await openTrackedPopup();
    const slider = popup.$('#volume');
    const input = () => slider.dispatchEvent(new popup.window.Event('input'));

    slider.value = '150';
    input();
    slider.value = '170';
    input();
    assert.equal(popup.text('#value'), '170');
    slider.value = '250';
    input();
    assert.equal(setAudioMessages(tab.id).length, 0);

    t.mock.timers.tick(80);
    await settle();
    assert.equal(setAudioMessages(tab.id).length, 1);
    assert.equal(setAudioMessages(tab.id)[0].message.volume, 250);
    assert.equal(popup.text('#value'), '250');

    // A change right after input sends the final value immediately and the
    // pending live tick must not send it again.
    slider.value = '300';
    input();
    slider.dispatchEvent(new popup.window.Event('change'));
    await settle();
    assert.equal(setAudioMessages(tab.id).length, 2);
    assert.equal(setAudioMessages(tab.id)[1].message.volume, 300);

    t.mock.timers.tick(500);
    await settle();
    assert.equal(setAudioMessages(tab.id).length, 2);
    assert.equal(popup.text('#value'), '300');
  });
});

describe('limited pages', () => {
  test('cross-origin media without CORS shows Limited and stays Limited on reopen', async () => {
    const { world, scripts } = setup({ pages: () => [{ html: CROSS_ORIGIN_PAGE }] });
    const tab = await openExampleTab();
    let popup = await openTrackedPopup();

    await popup.click('.preset[data-volume="200"]');
    assert.equal(popup.text('#value'), '200');
    assert.equal(popup.text('#status'), 'Limited');
    assert.ok(popup.$('#status').title.length > 0);
    assert.ok(popup.$('#status').classList.contains('is-limited'));
    const frame = scripts.top(tab.id);
    const media = frame.media();
    // The boost could not be applied: plain volume stays at 1 and Web Audio
    // is not used for this element.
    assert.equal(media.volume, 1);
    assert.equal(frame.audio.graphFor(media), null);
    popup.close();

    popup = await openTrackedPopup();
    assert.equal(popup.text('#status'), 'Limited');
    assert.ok(world.messages.some((m) => m.via === 'tabs' && m.from === 'popup' &&
      m.toTabId === tab.id && m.message.type === 'GET_LIMITED'));
  });
});

describe('missing content script', () => {
  test('a preset shows "Reload tab" when the tab has no content script', async () => {
    setup({ autoLoad: false });
    await openExampleTab();
    const popup = await openTrackedPopup();
    assert.equal(popup.text('#status'), 'Normal');

    await popup.click('.preset[data-volume="200"]');
    assert.equal(popup.text('#value'), 'Reload tab');
    assert.ok(popup.$('#value').classList.contains('is-message'));
    assert.equal(popup.$('#unit').hidden, true);
    // The state was attempted but never saved: the background has nothing.
    assert.deepEqual(saveStateMessages(), []);
  });

  test('injects the content script once when it can, and applies the change', async () => {
    const { world } = setup({ autoLoad: false });
    const tab = await openExampleTab();
    // From now on injection works, but this tab loaded without a script.
    const scripts = autoLoadContentScripts(world, () => [{ html: AUDIO_PAGE }]);
    const popup = await openTrackedPopup();

    await popup.click('.preset[data-volume="200"]');
    assert.equal(popup.text('#value'), '200');
    assert.equal(popup.text('#status'), 'Boosted');
    const injections = world.injections.filter((i) => i.tabId === tab.id);
    assert.equal(injections.length, 1);
    assert.deepEqual(injections[0].files, ['content.js']);
    assert.equal(injections[0].allFrames, true);
    const frame = scripts.top(tab.id);
    assert.equal(frame.audio.graphFor(frame.media()).gain.gain.value, 2);

    // The script answers PING now, so a second change does not inject again.
    await popup.click('.preset[data-volume="50"]');
    assert.equal(world.injections.filter((i) => i.tabId === tab.id).length, 1);
    assert.equal(popup.text('#status'), 'Lowered');
    assert.equal(frame.audio.graphFor(frame.media()).gain.gain.value, 0.5);
  });
});

describe('changed tabs list', () => {
  test('lists only changed tabs with host, volume, effect labels and playing indicator', async () => {
    const { world } = setup();
    const tabA = await openExampleTab();
    const tabB = await world.openTab('https://news.other.org/article', { title: 'News', audible: true });
    const tabC = await world.openTab('https://shop.third.net/cart', { title: 'Cart' });
    await settle();

    await world.activate(tabA.id);
    let popup = await openTrackedPopup();
    assert.equal(popup.text('#count'), '0');
    assert.equal(popup.$('#changedTabs .empty-title').textContent, 'No tabs changed yet');
    popup.close();

    await world.activate(tabB.id);
    popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    popup.close();

    await world.activate(tabC.id);
    popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="50"]');
    await popup.click('.effect-preset[data-effect="voice"][data-value="35"]');
    await popup.click('.effect-preset[data-effect="bass"][data-value="65"]');
    popup.close();

    await world.activate(tabA.id);
    popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    await popup.click('.effect-preset[data-effect="voice"][data-value="100"]');

    assert.equal(popup.text('#count'), '3');
    const rows = popup.$$('#changedTabs .tab-item');
    assert.equal(rows.length, 3);
    const rowFor = (tabId) => rows.find((row) => row.querySelector('[data-open-tab]').dataset.openTab === String(tabId));
    const meta = (row) => [...row.querySelectorAll('.meta-item:not(.eq)')].map((node) => node.textContent);

    const rowA = rowFor(tabA.id);
    assert.ok(rowA.classList.contains('is-current'));
    assert.deepEqual(meta(rowA), ['example.com', '200%', 'Voice High']);
    assert.equal(rowA.querySelector('.meta-item.eq'), null);

    const rowB = rowFor(tabB.id);
    assert.ok(!rowB.classList.contains('is-current'));
    assert.deepEqual(meta(rowB), ['news.other.org', '200%']);
    const playing = rowB.querySelector('.meta-item.eq');
    assert.ok(playing);
    assert.equal(playing.getAttribute('aria-label'), 'Playing');

    const rowC = rowFor(tabC.id);
    assert.deepEqual(meta(rowC), ['shop.third.net', '50%', 'Voice Low', 'Bass Medium']);
    assert.equal(rowC.querySelector('.meta-item.eq'), null);
  });

  test('row actions mute/unmute/reset other tabs, update the current tab, and open a row', async () => {
    const { world, scripts } = setup();
    const tabA = await openExampleTab();
    const tabB = await world.openTab('https://news.other.org/article', { title: 'News' });
    const tabC = await world.openTab('https://shop.third.net/cart', { title: 'Cart' });
    await settle();

    await world.activate(tabB.id);
    let popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    popup.close();

    await world.activate(tabC.id);
    popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="50"]');
    popup.close();

    await world.activate(tabA.id);
    popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    assert.equal(popup.text('#count'), '3');

    const listItems = async () =>
      (await popup.context.browser.runtime.sendMessage({ type: 'LIST_CHANGED_TABS' })).items;
    const itemFor = async (tabId) => (await listItems()).find((item) => item.tabId === tabId);
    const frameB = scripts.top(tabB.id);
    const gainB = () => frameB.audio.graphFor(frameB.media()).gain.gain.value;

    // Mute another tab from its row.
    await popup.click(`[data-mute-tab="${tabB.id}"]`);
    let item = await itemFor(tabB.id);
    assert.equal(item.volume, 0);
    assert.equal(item.restoreVolume, 200);
    assert.equal(gainB(), 0);
    assert.equal(popup.text('#count'), '3');

    // A second click on the refreshed row unmutes to the previous volume.
    await popup.click(`[data-mute-tab="${tabB.id}"]`);
    item = await itemFor(tabB.id);
    assert.equal(item.volume, 200);
    assert.equal(gainB(), 2);

    // Reset removes the tab from the list.
    await popup.click(`[data-reset-tab="${tabC.id}"]`);
    assert.equal(await itemFor(tabC.id), undefined);
    assert.equal(popup.text('#count'), '2');
    const frameC = scripts.top(tabC.id);
    assert.equal(frameC.audio.graphFor(frameC.media()).gain.gain.value, 1);

    // The active tab's own row updates the main controls.
    await popup.click(`[data-mute-tab="${tabA.id}"]`);
    assert.equal(popup.text('#value'), '0');
    assert.equal(popup.text('#status'), 'Muted');
    assert.equal(popup.$('#mute').getAttribute('aria-label'), 'Unmute current tab');

    // Clicking a row activates that tab and closes the popup.
    await popup.click(`[data-open-tab="${tabB.id}"]`);
    assert.equal(world.activeTab().id, tabB.id);
    assert.equal(popup.closed, true);
  });

  test('row actions on a Limited current tab update its status', async () => {
    setup({ pages: () => [{ html: CROSS_ORIGIN_PAGE }] });
    const tab = await openExampleTab();
    const popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    assert.equal(popup.text('#status'), 'Limited');

    await popup.click(`[data-mute-tab="${tab.id}"]`);
    assert.equal(popup.text('#value'), '0');
    assert.equal(popup.text('#status'), 'Muted');

    await popup.click(`[data-mute-tab="${tab.id}"]`);
    assert.equal(popup.text('#value'), '200');
    assert.equal(popup.text('#status'), 'Limited');

    await popup.click(`[data-reset-tab="${tab.id}"]`);
    assert.equal(popup.text('#value'), '100');
    assert.equal(popup.text('#status'), 'Normal');
    assert.equal(popup.$('#status').title, '');
  });

  test('switching to a tab in another window brings that window forward', async () => {
    setup();
    const here = await openExampleTab();
    const other = world.openWindow();
    const there = await world.openTab('https://news.other.org/article', { title: 'News', windowId: other.id });
    await settle();
    let popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    popup.close();

    world.focusWindow(here.windowId);
    popup = await openTrackedPopup();
    await popup.click(`[data-open-tab="${there.id}"]`);
    assert.equal(world.activeTab(other.id).id, there.id);
    assert.equal(world.focusedWindowId, other.id);
    assert.equal(popup.closed, true);
  });

  test('a closed tab disappears from the list on the next refresh', async () => {
    const { world } = setup();
    const tabA = await openExampleTab();
    const tabB = await world.openTab('https://news.other.org/article', { title: 'News' });
    await settle();

    await world.activate(tabB.id);
    let popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    popup.close();

    await world.activate(tabA.id);
    popup = await openTrackedPopup();
    assert.equal(popup.text('#count'), '1');
    assert.ok(popup.$(`[data-open-tab="${tabB.id}"]`));

    await world.closeTab(tabB.id);
    await popup.click('.preset[data-volume="200"]');
    const rows = popup.$$('#changedTabs .tab-item');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].querySelector('[data-open-tab]').dataset.openTab, String(tabA.id));
    assert.equal(popup.text('#count'), '1');
  });
});

describe('remember per site', () => {
  test('reflects the site memory, stores the site after 400 ms, and forgets on second click', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { world } = setup();
    await openExampleTab();
    const popup = await openTrackedPopup();
    const remember = popup.$('#remember');

    assert.equal(remember.getAttribute('aria-pressed'), 'false');
    assert.equal(remember.title, 'Remember for example.com');

    await popup.click('#remember');
    assert.equal(remember.getAttribute('aria-pressed'), 'true');
    assert.equal(remember.title, 'Remembered for example.com. Click to forget.');
    t.mock.timers.tick(400);
    await settle();
    assert.deepEqual(world.storage.local.peek('siteSettings'), {
      'example.com': { volume: 100, voiceBoost: 0, bassBoost: 0 }
    });

    await popup.click('#remember');
    assert.equal(remember.getAttribute('aria-pressed'), 'false');
    assert.equal(remember.title, 'Remember for example.com');
    t.mock.timers.tick(400);
    await settle();
    assert.deepEqual(world.storage.local.peek('siteSettings'), {});
  });
});

describe('remember per site while the popup loads', () => {
  test('a click before the site state arrives toggles from the real state', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    world = createWorld();
    world.storage.local.seed({ siteSettings: { 'example.com': { volume: 50, voiceBoost: 0, bassBoost: 0 } } });
    const background = loadBackground(world);
    autoLoadContentScripts(world, () => [{ html: AUDIO_PAGE }]);
    await openExampleTab();

    // Hold the background's first tab lookup, which answers GET_SITE_MEMORY.
    let release;
    const getTab = background.browser.tabs.get;
    background.browser.tabs.get = (tabId) => {
      background.browser.tabs.get = getTab;
      return new Promise((resolve) => { release = () => resolve(getTab(tabId)); });
    };
    const popup = await openTrackedPopup();
    assert.equal(popup.$('#remember').getAttribute('aria-pressed'), 'false', 'state not known yet');

    popup.$('#remember').click();
    await settle();
    release();
    await settle();

    const sets = world.messages.filter((m) => m.message.type === 'SET_SITE_MEMORY');
    assert.deepEqual(sets.map((m) => m.message.enabled), [false], 'the remembered site is forgotten');
    assert.equal(popup.$('#remember').getAttribute('aria-pressed'), 'false');
    t.mock.timers.tick(400);
    await settle();
    assert.deepEqual(world.storage.local.peek('siteSettings'), {});
  });
});

describe('theme', () => {
  test('a stored theme wins over the system preference', async () => {
    const { world } = setup();
    world.storage.local.seed({ theme: 'dark' });
    await openExampleTab();
    const popup = await openTrackedPopup({ prefersDark: false });
    assert.equal(popup.document.documentElement.getAttribute('data-theme'), 'dark');
    assert.equal(popup.$('#themeToggle').checked, true);
  });

  test('the system preference decides when no theme is stored', async () => {
    setup();
    await openExampleTab();
    let popup = await openTrackedPopup({ prefersDark: true });
    assert.equal(popup.document.documentElement.getAttribute('data-theme'), 'dark');
    assert.equal(popup.$('#themeToggle').checked, true);
    popup.close();

    popup = await openTrackedPopup({ prefersDark: false });
    assert.equal(popup.document.documentElement.getAttribute('data-theme'), 'light');
    assert.equal(popup.$('#themeToggle').checked, false);
  });

  test('toggling the switch applies and stores the new theme', async () => {
    const { world } = setup();
    await openExampleTab();
    const popup = await openTrackedPopup({ prefersDark: false });
    assert.equal(popup.document.documentElement.getAttribute('data-theme'), 'light');

    const toggle = popup.$('#themeToggle');
    toggle.checked = true;
    toggle.dispatchEvent(new popup.window.Event('change'));
    await settle();
    assert.equal(popup.document.documentElement.getAttribute('data-theme'), 'dark');
    assert.equal(toggle.getAttribute('aria-label'), 'Switch to light mode');
    assert.equal(world.storage.local.peek('theme'), 'dark');
  });
});

describe('favicons', () => {
  test('javascript: and file: favicons fall back to the data: SVG, http(s) and data:image are used', async () => {
    const { world } = setup();
    const base = await openExampleTab();
    const cases = [
      ['javascript:alert(1)', false],
      ['file:///C:/Windows/secret.ico', false],
      ['https://example.com/favicon.ico', true],
      ['data:image/png;base64,AAAA', true]
    ];
    for (const [favIconUrl, used] of cases) {
      await world.openTab('https://www.example.com/watch', { title: 'Example', favIconUrl });
      await settle();
      const popup = await openTrackedPopup();
      const src = popup.$('#siteIcon').src;
      if (used) assert.equal(src, favIconUrl);
      else assert.ok(src.startsWith('data:image/svg+xml'), `expected fallback for ${favIconUrl}, got ${src}`);
      popup.close();
    }

    // Rows in the changed-tabs list use the same guard.
    const badTab = await world.openTab('https://evil.example.net/', { title: 'Evil', favIconUrl: 'javascript:alert(1)' });
    await settle();
    let popup = await openTrackedPopup();
    await popup.click('.preset[data-volume="200"]');
    popup.close();

    await world.activate(base.id);
    popup = await openTrackedPopup();
    const rowFavicon = popup.$(`[data-open-tab="${badTab.id}"]`).closest('.tab-item').querySelector('.tab-favicon');
    assert.ok(rowFavicon.src.startsWith('data:image/svg+xml'), `expected fallback in row, got ${rowFavicon.src}`);
  });
});
