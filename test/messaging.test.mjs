// The popup, the background page and content scripts together: what reaches
// a page's media when tabs reload, several tabs are open, or a site is
// remembered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from './helpers/fake-browser.mjs';
import { autoLoadContentScripts, loadBackground, openPopup, settle } from './helpers/load.mjs';

const SAME_ORIGIN = '<audio id="media" src="/tone.wav"></audio>';
const CROSS_ORIGIN = '<audio id="media" src="https://cdn.other.example/tone.wav"></audio>';

function setup(t, html = SAME_ORIGIN) {
  const world = createWorld();
  loadBackground(world);
  const pages = autoLoadContentScripts(world, () => [{ html }]);
  t.after(() => assert.deepEqual(world.errors, []));
  return { world, pages };
}

async function choose(world, volume) {
  const popup = await openPopup(world);
  await popup.click(`.preset[data-volume="${volume}"]`);
  popup.close();
}

const gain = (frame) => frame.audio.graphFor(frame.media())?.gain.gain.value;

test('a reloaded tab plays at its volume again, with its badge', async (t) => {
  const { world, pages } = setup(t);
  const tab = await world.openTab('https://example.com/');
  await settle();
  await choose(world, 200);
  const before = pages.top(tab.id);

  await world.reload(tab.id);
  await settle();
  const after = pages.top(tab.id);
  assert.notEqual(after, before, 'a new page with a new content script');
  assert.equal(before.context.connected, false);
  assert.equal(gain(after), 2);
  assert.equal(world.badgeText(tab.id), '200');
});

test('changing one tab leaves the media of the other tabs alone', async (t) => {
  const { world, pages } = setup(t);
  const a = await world.openTab('https://a.example/');
  const b = await world.openTab('https://b.example/');
  const c = await world.openTab('https://c.example/');
  await settle();

  await world.activate(b.id);
  await choose(world, 500);
  await world.activate(c.id);
  await choose(world, 50);

  assert.equal(gain(pages.top(a.id)), undefined, 'tab a is never routed');
  assert.equal(pages.top(a.id).audio.contexts.length, 0);
  assert.equal(gain(pages.top(b.id)), 5);
  assert.equal(gain(pages.top(c.id)), 0.5);
  assert.deepEqual([a, b, c].map((tab) => world.badgeText(tab.id)), ['', '500', '50']);
});

test('a remembered site opens at its volume in a new tab', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { world, pages } = setup(t, CROSS_ORIGIN);
  await world.openTab('https://www.example.com/one');
  await settle();
  const popup = await openPopup(world);
  await popup.click('.preset[data-volume="50"]');
  await popup.click('#remember');
  popup.close();
  t.mock.timers.tick(400);
  await settle();

  const second = await world.openTab('https://example.com/two');
  await settle();
  assert.equal(pages.top(second.id).media().volume, 0.5);
  assert.equal(world.badgeText(second.id), '50');
});

test('an embedded player in another frame follows the tab volume', async (t) => {
  const world = createWorld();
  loadBackground(world);
  const pages = autoLoadContentScripts(world, () => [
    { html: '<iframe src="https://player.other.example/embed"></iframe>' },
    { url: 'https://player.other.example/embed', html: '<video id="media" src="https://media.cdn.example/clip.mp4"></video>' }
  ]);
  t.after(() => assert.deepEqual(world.errors, []));
  const tab = await world.openTab('https://blog.example/post');
  await settle();
  await choose(world, 50);
  assert.equal(pages.frames(tab.id)[1].media().volume, 0.5);
});
