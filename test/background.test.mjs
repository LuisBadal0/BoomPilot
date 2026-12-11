// background.js: per-tab state, the toolbar badge, the changed-tabs list and
// "remember per site", driven through the messages and browser events the
// real extension gets.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from './helpers/fake-browser.mjs';
import { loadBackground, settle } from './helpers/load.mjs';

const DEFAULT = { volume: 100, voiceBoost: 0, bassBoost: 0 };

// A browser with the background page loaded, and a popup to send messages
// from (the popup has no sender.tab, so it names the tab in the message).
function setup(t, { siteSettings, storageFails = false } = {}) {
  const world = createWorld();
  if (siteSettings !== undefined) world.storage.local.seed({ siteSettings });
  if (storageFails) world.storage.local.get = async () => { throw new Error('storage unavailable'); };
  const background = loadBackground(world);
  const popup = world.connect({ kind: 'popup' });
  t.after(() => assert.deepEqual(world.errors, []));
  return {
    world,
    background,
    send: (message) => popup.browser.runtime.sendMessage(message),
    // A content script in the given frame of a tab; it is identified by
    // sender.tab, like in Firefox.
    content: (tabId, frameId = 0) => world.connect({ kind: 'content', tabId, frameId, url: world.tabs.get(tabId).url }),
    async save(tabId, state) {
      const reply = await popup.browser.runtime.sendMessage({ type: 'SAVE_TAB_AUDIO_STATE', tabId, ...state });
      await settle();
      return reply;
    },
    get: (tabId) => popup.browser.runtime.sendMessage({ type: 'GET_TAB_AUDIO_STATE', tabId })
  };
}

describe('per-tab state', () => {
  test('a tab starts at 100% with effects off', async (t) => {
    const { world, get } = setup(t);
    const tab = await world.openTab('https://example.com/');
    assert.deepEqual(await get(tab.id), DEFAULT);
  });

  test('each tab keeps its own volume and effects', async (t) => {
    const { world, save, get } = setup(t);
    const a = await world.openTab('https://a.example/');
    const b = await world.openTab('https://b.example/');
    const c = await world.openTab('https://c.example/');

    assert.deepEqual(await save(a.id, { volume: 250, voiceBoost: 35, bassBoost: 0 }), { ok: true });
    await save(b.id, { volume: 40, voiceBoost: 0, bassBoost: 100 });

    assert.deepEqual(await get(a.id), { volume: 250, voiceBoost: 35, bassBoost: 0 });
    assert.deepEqual(await get(b.id), { volume: 40, voiceBoost: 0, bassBoost: 100 });
    assert.deepEqual(await get(c.id), DEFAULT);
  });

  test('a content script gets the state of its own tab, whatever tab id it sends', async (t) => {
    const { world, save, content } = setup(t);
    const a = await world.openTab('https://a.example/');
    const b = await world.openTab('https://b.example/');
    await save(a.id, { volume: 300, voiceBoost: 0, bassBoost: 0 });

    const inB = content(b.id);
    assert.deepEqual(await inB.browser.runtime.sendMessage({ type: 'GET_TAB_AUDIO_STATE', tabId: a.id }), DEFAULT);
    const inA = content(a.id, 3);
    assert.deepEqual(await inA.browser.runtime.sendMessage({ type: 'GET_TAB_AUDIO_STATE' }), { volume: 300, voiceBoost: 0, bassBoost: 0 });
  });

  test('a content script can only change the state of its own tab', async (t) => {
    const { world, content, get } = setup(t);
    const a = await world.openTab('https://a.example/');
    const b = await world.openTab('https://b.example/');

    await content(b.id).browser.runtime.sendMessage({ type: 'SAVE_TAB_AUDIO_STATE', tabId: a.id, volume: 0, voiceBoost: 0, bassBoost: 0 });
    await settle();

    assert.deepEqual(await get(a.id), DEFAULT);
    assert.equal((await get(b.id)).volume, 0);
  });

  test('without a tab id, reads answer the default state and saves are refused', async (t) => {
    const { send, get } = setup(t);
    assert.deepEqual(await send({ type: 'GET_TAB_AUDIO_STATE' }), DEFAULT);
    assert.deepEqual(await send({ type: 'SAVE_TAB_AUDIO_STATE', volume: 200 }), { ok: false });
    assert.deepEqual(await send({ type: 'SAVE_TAB_AUDIO_STATE', tabId: '1', volume: 200 }), { ok: false });
    assert.deepEqual(await get(1), DEFAULT);
  });

  test('messages it does not handle get no answer from it', async (t) => {
    const { background } = setup(t);
    const [listener] = background.context.onMessage.listeners;
    assert.equal(listener({ type: 'PING' }, {}), undefined);
    assert.equal(listener({ type: 'SET_AUDIO_STATE', volume: 50 }, {}), undefined);
    assert.equal(listener(undefined, undefined), undefined);
  });
});

describe('limits', () => {
  test('volume stays between 0 and 500% and effects between 0 and 100', async (t) => {
    const { world, save, get } = setup(t);
    const tab = await world.openTab('https://example.com/');

    await save(tab.id, { volume: 900, voiceBoost: 250, bassBoost: -20 });
    assert.deepEqual(await get(tab.id), { volume: 500, voiceBoost: 100, bassBoost: 0 });

    await save(tab.id, { volume: -5, voiceBoost: 0, bassBoost: 0 });
    assert.equal((await get(tab.id)).volume, 0);
  });

  test('values that are not numbers fall back to the default', async (t) => {
    const { world, save, get } = setup(t);
    const tab = await world.openTab('https://example.com/');
    await save(tab.id, { volume: '300', voiceBoost: null, bassBoost: Number.NaN });
    assert.deepEqual(await get(tab.id), DEFAULT);
    await save(tab.id, { volume: Infinity });
    assert.deepEqual(await get(tab.id), DEFAULT);
  });

  test('the background keeps only the volume, effects and, while muted, the volume to restore', async (t) => {
    const { world, save, get } = setup(t);
    const tab = await world.openTab('https://example.com/');
    await save(tab.id, { volume: 120, voiceBoost: 0, bassBoost: 0, url: 'https://evil.example/', muted: true });
    assert.deepEqual(await get(tab.id), { volume: 120, voiceBoost: 0, bassBoost: 0 });
  });
});

describe('mute and unmute', () => {
  test('a muted tab remembers the volume to go back to', async (t) => {
    const { world, save, get } = setup(t);
    const tab = await world.openTab('https://example.com/');
    await save(tab.id, { volume: 0, voiceBoost: 65, bassBoost: 0, restoreVolume: 220 });
    assert.deepEqual(await get(tab.id), { volume: 0, voiceBoost: 65, bassBoost: 0, restoreVolume: 220 });
  });

  test('the volume to restore is dropped once the tab is unmuted', async (t) => {
    const { world, save, get } = setup(t);
    const tab = await world.openTab('https://example.com/');
    await save(tab.id, { volume: 0, voiceBoost: 0, bassBoost: 0, restoreVolume: 220 });
    await save(tab.id, { volume: 220, voiceBoost: 0, bassBoost: 0, restoreVolume: 220 });
    assert.deepEqual(await get(tab.id), { volume: 220, voiceBoost: 0, bassBoost: 0 });
  });

  test('the volume to restore stays between 1 and 500%', async (t) => {
    const { world, save, get } = setup(t);
    const tab = await world.openTab('https://example.com/');
    await save(tab.id, { volume: 0, restoreVolume: 0 });
    assert.equal((await get(tab.id)).restoreVolume, 1);
    await save(tab.id, { volume: 0, restoreVolume: 9000 });
    assert.equal((await get(tab.id)).restoreVolume, 500);
    await save(tab.id, { volume: 0, restoreVolume: 'loud' });
    assert.equal('restoreVolume' in (await get(tab.id)), false);
  });
});

describe('toolbar badge', () => {
  test('shows the volume when it is not 100%, in white on orange', async (t) => {
    const { world, save } = setup(t);
    const tab = await world.openTab('https://example.com/');

    await save(tab.id, { volume: 250 });
    assert.deepEqual(world.badge(tab.id), { text: '250', color: '#d96a45', textColor: '#ffffff' });

    await save(tab.id, { volume: 0 });
    assert.equal(world.badgeText(tab.id), '0');

    await save(tab.id, { volume: 100, voiceBoost: 100 });
    assert.equal(world.badgeText(tab.id), '');
  });

  test('is set per tab', async (t) => {
    const { world, save } = setup(t);
    const a = await world.openTab('https://a.example/');
    const b = await world.openTab('https://b.example/');
    await save(a.id, { volume: 50 });
    await save(b.id, { volume: 500 });
    assert.equal(world.badgeText(a.id), '50');
    assert.equal(world.badgeText(b.id), '500');
  });

  test('comes back after the tab reloads', async (t) => {
    const { world, save } = setup(t);
    const tab = await world.openTab('https://example.com/');
    await save(tab.id, { volume: 180 });
    await world.reload(tab.id);
    await settle();
    assert.equal(world.badgeText(tab.id), '180');
  });

  test('is refreshed when a tab is activated', async (t) => {
    const { world, save } = setup(t);
    const a = await world.openTab('https://a.example/');
    await world.openTab('https://b.example/');
    await save(a.id, { volume: 70 });
    world.badges.delete(a.id);
    await world.activate(a.id);
    await settle();
    assert.equal(world.badgeText(a.id), '70');
  });

  test('a tab that closes while its badge is being set causes no error', async (t) => {
    const { world, send } = setup(t);
    const tab = await world.openTab('https://example.com/');
    const saving = send({ type: 'SAVE_TAB_AUDIO_STATE', tabId: tab.id, volume: 300 });
    await world.closeTab(tab.id);
    assert.deepEqual(await saving, { ok: true });
    await settle();
  });
});

describe('changed tabs', () => {
  test('lists only tabs whose volume or effects changed, with what the popup shows', async (t) => {
    const { world, save, send } = setup(t);
    const loud = await world.openTab('https://loud.example/', { title: 'Loud', audible: true, favIconUrl: 'https://loud.example/icon.png' });
    await world.openTab('https://quiet.example/', { title: 'Untouched' });
    const voice = await world.openTab('https://voice.example/', { title: 'Voice' });
    const muted = await world.openTab('https://muted.example/', { title: 'Muted' });

    await save(loud.id, { volume: 300 });
    await save(voice.id, { volume: 100, voiceBoost: 65 });
    await save(muted.id, { volume: 0, restoreVolume: 80 });

    const { items } = await send({ type: 'LIST_CHANGED_TABS' });
    assert.deepEqual(items, [
      { tabId: loud.id, title: 'Loud', url: 'https://loud.example/', favIconUrl: 'https://loud.example/icon.png', audible: true, volume: 300, voiceBoost: 0, bassBoost: 0 },
      { tabId: voice.id, title: 'Voice', url: 'https://voice.example/', favIconUrl: undefined, audible: false, volume: 100, voiceBoost: 65, bassBoost: 0 },
      { tabId: muted.id, title: 'Muted', url: 'https://muted.example/', favIconUrl: undefined, audible: false, volume: 0, voiceBoost: 0, bassBoost: 0, restoreVolume: 80 }
    ]);
  });

  test('a tab reset to 100% with effects off leaves the list', async (t) => {
    const { world, save, send } = setup(t);
    const tab = await world.openTab('https://example.com/');
    await save(tab.id, { volume: 30 });
    await save(tab.id, { volume: 100, voiceBoost: 0, bassBoost: 0 });
    assert.deepEqual((await send({ type: 'LIST_CHANGED_TABS' })).items, []);
  });
});

describe('tab lifecycle', () => {
  test('closing a tab forgets its state', async (t) => {
    const { world, background, save, send } = setup(t);
    const tab = await world.openTab('https://example.com/');
    const other = await world.openTab('https://other.example/');
    await save(tab.id, { volume: 200 });
    await save(other.id, { volume: 60 });

    await world.closeTab(tab.id);
    await settle();

    assert.equal(background.evaluate(`tabState.has(${tab.id})`), false);
    assert.equal(background.evaluate(`tabHost.has(${tab.id})`), false);
    assert.deepEqual((await send({ type: 'LIST_CHANGED_TABS' })).items.map((item) => item.tabId), [other.id]);
  });

  test('a reloaded tab keeps its state, and its page gets it when it asks', async (t) => {
    const { world, save, content } = setup(t);
    const tab = await world.openTab('https://example.com/video');
    await save(tab.id, { volume: 0, voiceBoost: 35, bassBoost: 0, restoreVolume: 150 });

    await world.reload(tab.id);
    const page = content(tab.id);
    assert.deepEqual(await page.browser.runtime.sendMessage({ type: 'GET_TAB_AUDIO_STATE' }),
      { volume: 0, voiceBoost: 35, bassBoost: 0, restoreVolume: 150 });
  });

  test('a tab keeps its volume when it moves to another site that is not remembered', async (t) => {
    const { world, save, get } = setup(t);
    const tab = await world.openTab('https://a.example/');
    await save(tab.id, { volume: 40 });
    await world.navigate(tab.id, 'https://b.example/');
    await settle();
    assert.equal((await get(tab.id)).volume, 40);
    assert.equal(world.badgeText(tab.id), '40');
  });

  test('extension pages and other non-web pages are not injected on install', async (t) => {
    const { world } = setup(t);
    const web = await world.openTab('https://example.com/');
    const http = await world.openTab('http://plain.example/');
    await world.openTab('about:addons');
    await world.openTab('moz-extension://other/page.html');

    await world.emit('runtime.onInstalled', { reason: 'install' });
    await settle();

    assert.deepEqual(world.injections, [
      { tabId: web.id, files: ['content.js'], allFrames: true },
      { tabId: http.id, files: ['content.js'], allFrames: true }
    ]);
  });
});

describe('remember per site', () => {
  test('saves the current tab state for its site, without www', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { world, save, send } = setup(t);
    const tab = await world.openTab('https://www.example.com/watch?v=1');
    await save(tab.id, { volume: 50, voiceBoost: 0, bassBoost: 65 });

    assert.deepEqual(await send({ type: 'GET_SITE_MEMORY', tabId: tab.id }), { host: 'example.com', remembered: false });
    assert.deepEqual(await send({ type: 'SET_SITE_MEMORY', tabId: tab.id, enabled: true }), { host: 'example.com', remembered: true });
    assert.deepEqual(await send({ type: 'GET_SITE_MEMORY', tabId: tab.id }), { host: 'example.com', remembered: true });

    assert.equal(world.storage.local.peek('siteSettings'), undefined, 'written in a batch, not right away');
    t.mock.timers.tick(400);
    await settle();
    assert.deepEqual(world.storage.local.peek('siteSettings'), { 'example.com': { volume: 50, voiceBoost: 0, bassBoost: 65 } });
  });

  test('later changes on a remembered site are saved too, in one storage write', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { world, save, send } = setup(t);
    const tab = await world.openTab('https://example.com/');
    await send({ type: 'SET_SITE_MEMORY', tabId: tab.id, enabled: true });
    for (const volume of [110, 120, 130, 140]) await save(tab.id, { volume });

    t.mock.timers.tick(400);
    await settle();
    assert.equal(world.storage.local.writes, 1);
    assert.deepEqual(world.storage.local.peek('siteSettings'), { 'example.com': { volume: 140, voiceBoost: 0, bassBoost: 0 } });
  });

  test('a remembered site opens at its saved state in any tab, with or without www', async (t) => {
    const { world, get, content } = setup(t, { siteSettings: { 'example.com': { volume: 30, voiceBoost: 100, bassBoost: 0 } } });

    const tab = await world.openTab('https://www.example.com/a');
    await settle();
    assert.deepEqual(await get(tab.id), { volume: 30, voiceBoost: 100, bassBoost: 0 });
    assert.equal(world.badgeText(tab.id), '30');

    const other = await world.openTab('https://example.com/b');
    const page = content(other.id);
    assert.deepEqual(await page.browser.runtime.sendMessage({ type: 'GET_TAB_AUDIO_STATE' }), { volume: 30, voiceBoost: 100, bassBoost: 0 });
  });

  test('a page that loads before the saved sites are read still gets its site state', async (t) => {
    const world = createWorld();
    t.after(() => assert.deepEqual(world.errors, []));
    world.storage.local.seed({ siteSettings: { 'example.com': { volume: 250, voiceBoost: 0, bassBoost: 0 } } });
    // A browser restart: the tab is already there when the background starts.
    await world.openTab('https://example.com/');
    let release;
    const get = world.storage.local.get.bind(world.storage.local);
    world.storage.local.get = (keys) => new Promise((resolve) => { release = () => resolve(get(keys)); });
    loadBackground(world);

    const page = world.connect({ kind: 'content', tabId: 1, url: 'https://example.com/' });
    const asking = page.browser.runtime.sendMessage({ type: 'GET_TAB_AUDIO_STATE' });
    await settle();
    release();
    assert.deepEqual(await asking, { volume: 250, voiceBoost: 0, bassBoost: 0 });
  });

  test('moving within the same site keeps the changes made on it', async (t) => {
    const { world, save, get } = setup(t, { siteSettings: { 'example.com': { volume: 30, voiceBoost: 0, bassBoost: 0 } } });
    const tab = await world.openTab('https://example.com/a');
    await settle();
    await save(tab.id, { volume: 90 });
    await world.navigate(tab.id, 'https://example.com/b');
    await settle();
    assert.equal((await get(tab.id)).volume, 90);
  });

  test('leaving a remembered site goes back to 100%, and coming back applies it again', async (t) => {
    const { world, get } = setup(t, { siteSettings: { 'example.com': { volume: 30, voiceBoost: 0, bassBoost: 35 } } });
    const tab = await world.openTab('https://example.com/');
    await settle();

    await world.navigate(tab.id, 'https://elsewhere.example/');
    await settle();
    assert.deepEqual(await get(tab.id), DEFAULT);
    assert.equal(world.badgeText(tab.id), '');

    await world.navigate(tab.id, 'https://example.com/again');
    await settle();
    assert.deepEqual(await get(tab.id), { volume: 30, voiceBoost: 0, bassBoost: 35 });
  });

  test('forgetting a site removes it, and its open tabs keep their volume', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { world, send, get } = setup(t, { siteSettings: { 'example.com': { volume: 30, voiceBoost: 0, bassBoost: 0 }, 'keep.example': DEFAULT } });
    const a = await world.openTab('https://example.com/a');
    const b = await world.openTab('https://example.com/b');
    await settle();

    assert.deepEqual(await send({ type: 'SET_SITE_MEMORY', tabId: a.id, enabled: false }), { host: 'example.com', remembered: false });
    t.mock.timers.tick(400);
    await settle();

    assert.deepEqual(world.storage.local.peek('siteSettings'), { 'keep.example': DEFAULT });
    assert.equal((await get(a.id)).volume, 30);
    assert.equal((await get(b.id)).volume, 30);

    // No longer following the site: leaving it keeps the volume.
    await world.navigate(b.id, 'https://elsewhere.example/');
    await settle();
    assert.equal((await get(b.id)).volume, 30);
  });

  test('pages that are not websites cannot be remembered', async (t) => {
    const { world, send } = setup(t);
    const tab = await world.openTab('about:preferences');
    assert.deepEqual(await send({ type: 'GET_SITE_MEMORY', tabId: tab.id }), { host: null, remembered: false });
    assert.deepEqual(await send({ type: 'SET_SITE_MEMORY', tabId: tab.id, enabled: true }), { host: null, remembered: false });
    assert.deepEqual(await send({ type: 'SET_SITE_MEMORY', enabled: true }), { host: null, remembered: false });
    assert.deepEqual(await send({ type: 'GET_SITE_MEMORY', tabId: 999 }), { host: null, remembered: false });
  });

  test('unreadable saved sites are ignored', async (t) => {
    const { world, get } = setup(t, { siteSettings: 'not an object' });
    const tab = await world.openTab('https://example.com/');
    await settle();
    assert.deepEqual(await get(tab.id), DEFAULT);
  });

  test('per-tab volume still works when storage cannot be read', async (t) => {
    const { world, save, get } = setup(t, { storageFails: true });
    const tab = await world.openTab('https://example.com/');
    await save(tab.id, { volume: 75 });
    assert.equal((await get(tab.id)).volume, 75);
  });
});
