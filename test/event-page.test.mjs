// Manifest V3: Firefox unloads the idle background page and loads it again
// for the next event. Per-tab state must come back from storage.session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from './helpers/fake-browser.mjs';
import { autoLoadContentScripts, loadBackground, openPopup, settle } from './helpers/load.mjs';

const DEFAULT = { volume: 100, voiceBoost: 0, bassBoost: 0 };

function setup(t, { siteSettings } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const world = createWorld();
  if (siteSettings) world.storage.local.seed({ siteSettings });
  loadBackground(world);
  const popup = world.connect({ kind: 'popup' });
  t.after(() => assert.deepEqual(world.errors, []));
  const send = (message) => popup.browser.runtime.sendMessage(message);
  return {
    world,
    send,
    get: (tabId) => send({ type: 'GET_TAB_AUDIO_STATE', tabId }),
    async save(tabId, state) {
      await send({ type: 'SAVE_TAB_AUDIO_STATE', tabId, ...state });
      await settle();
    },
    // Lets pending writes finish, as the 30 s before Firefox unloads an idle
    // page would, then unloads it.
    async idle() {
      t.mock.timers.tick(1000);
      await settle();
      world.suspendBackground();
      await settle();
    }
  };
}

test('the manifest declares an event page', () => {
  const world = createWorld();
  assert.equal(world.manifestVersion, 3);
  assert.equal(world.manifest.background.persistent, undefined);
  assert.deepEqual(world.manifest.background.scripts, ['background.js']);
});

test('per-tab state, mute and site following survive the page unloading', async (t) => {
  const { world, save, get, idle } = setup(t, { siteSettings: { 'site.example': { volume: 40, voiceBoost: 0, bassBoost: 0 } } });
  const a = await world.openTab('https://a.example/');
  const b = await world.openTab('https://b.example/');
  const site = await world.openTab('https://site.example/');
  await settle();
  await save(a.id, { volume: 250, voiceBoost: 35, bassBoost: 0 });
  await save(b.id, { volume: 0, voiceBoost: 0, bassBoost: 65, restoreVolume: 180 });

  await idle();
  assert.equal(world.background, null);

  assert.deepEqual(await get(a.id), { volume: 250, voiceBoost: 35, bassBoost: 0 });
  assert.equal(world.backgroundStarts, 1, 'the message woke it');
  assert.deepEqual(await get(b.id), { volume: 0, voiceBoost: 0, bassBoost: 65, restoreVolume: 180 });
  assert.deepEqual(await get(site.id), { volume: 40, voiceBoost: 0, bassBoost: 0 });

  // Still following its remembered site: leaving it goes back to 100%.
  await idle();
  await world.navigate(site.id, 'https://elsewhere.example/');
  await settle();
  assert.deepEqual(await get(site.id), DEFAULT);
  // And that is kept too.
  await idle();
  assert.deepEqual(await get(site.id), DEFAULT);
  assert.equal(world.badgeText(site.id), '');
});

test('a change right before the page unloads is written on suspend', async (t) => {
  const { world, save, get } = setup(t);
  const tab = await world.openTab('https://example.com/');
  await save(tab.id, { volume: 320 });
  world.suspendBackground();
  await settle();
  assert.deepEqual(await get(tab.id), { volume: 320, voiceBoost: 0, bassBoost: 0 });
});

test('slider drags are written to session storage in one batch', async (t) => {
  const { world, save } = setup(t);
  const tab = await world.openTab('https://example.com/');
  await settle();
  const before = world.storage.session.writes;
  for (const volume of [110, 130, 150, 170, 190]) await save(tab.id, { volume });
  t.mock.timers.tick(100);
  await settle();
  assert.equal(world.storage.session.writes - before, 1);
});

test('the badge comes back when a tab reloads while the page is unloaded', async (t) => {
  const { world, save, idle } = setup(t);
  const tab = await world.openTab('https://example.com/');
  await save(tab.id, { volume: 200 });
  await idle();

  await world.reload(tab.id);
  await settle();
  assert.equal(world.badgeText(tab.id), '200');
  assert.equal(world.backgroundStarts, 1);
});

test('a tab closed while the page is unloaded is forgotten', async (t) => {
  const { world, save, send, idle } = setup(t);
  const kept = await world.openTab('https://kept.example/');
  const closed = await world.openTab('https://closed.example/');
  await save(kept.id, { volume: 60 });
  await save(closed.id, { volume: 300 });
  await idle();

  await world.closeTab(closed.id);
  await settle();
  const { items } = await send({ type: 'LIST_CHANGED_TABS' });
  assert.deepEqual(items.map((item) => item.tabId), [kept.id]);
  t.mock.timers.tick(1000);
  await settle();
  assert.deepEqual(world.storage.session.peek('tabs').state.map(([id]) => id), [kept.id]);
});

test('state of tabs that closed without the page hearing about it is dropped when it wakes', async (t) => {
  const { world, save, send, idle } = setup(t);
  const kept = await world.openTab('https://kept.example/');
  const gone = await world.openTab('https://gone.example/');
  await save(kept.id, { volume: 60 });
  await save(gone.id, { volume: 300 });
  await idle();

  world.tabs.delete(gone.id);
  await send({ type: 'LIST_CHANGED_TABS' });
  t.mock.timers.tick(1000);
  await settle();
  assert.deepEqual(world.storage.session.peek('tabs').state.map(([id]) => id), [kept.id]);
});

test('tab updates wake the page only for page loads, not title or sound changes', (t) => {
  const world = createWorld();
  t.after(() => assert.deepEqual(world.errors, []));
  const background = loadBackground(world);
  const event = background.context.events['tabs.onUpdated'];
  const [listener] = event.listeners;
  assert.deepEqual(structuredClone(event.filterOf(listener)), { properties: ['status', 'url'] });
});

test('the popup and pages keep working across unloads', async (t) => {
  const { world, idle } = setup(t);
  const pages = autoLoadContentScripts(world, () => [{ html: '<audio id="media" src="/tone.wav"></audio>' }]);
  const tab = await world.openTab('https://example.com/');
  await settle();
  let popup = await openPopup(world);
  await popup.click('.preset[data-volume="200"]');
  popup.close();
  await idle();

  await world.reload(tab.id);
  await settle();
  const frame = pages.top(tab.id);
  assert.equal(frame.audio.graphFor(frame.media()).gain.gain.value, 2);

  await idle();
  popup = await openPopup(world);
  assert.equal(popup.text('#value'), '200');
  assert.equal(popup.text('#count'), '1');
  await popup.click('#mute');
  await idle();
  popup.close();
  popup = await openPopup(world);
  await popup.click('#mute');
  assert.equal(popup.text('#value'), '200', 'unmute still brings back 200% after an unload');
  popup.close();
});
