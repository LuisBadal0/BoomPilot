// content.js: how a page's media is routed and what volume and effects it
// gets. content.js runs unchanged in a jsdom page with a fake Web Audio API.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld } from './helpers/fake-browser.mjs';
import { loadContentScript, settle } from './helpers/load.mjs';

const DEFAULT = { volume: 100, voiceBoost: 0, bassBoost: 0 };
const PAGE = 'https://site.example/watch';
const SAME_ORIGIN = '<audio id="media" src="/tone.wav"></audio>';
const CROSS_ORIGIN = '<audio id="media" src="https://cdn.other.example/tone.wav"></audio>';

const near = (actual, expected) => Math.abs(actual - expected) < 1e-9;

// One tab with content.js loaded in its page. The background answers the
// page's startup request with `state`.
async function setup(t, { html = SAME_ORIGIN, state = DEFAULT, webAudio, beforeLoad } = {}) {
  const world = createWorld();
  const background = world.connect({ kind: 'background' });
  const requests = [];
  background.onMessage.addListener((message, sender) => {
    if (message.type !== 'GET_TAB_AUDIO_STATE') return undefined;
    requests.push(sender);
    return Promise.resolve(state);
  });
  const tab = await world.openTab(PAGE);
  if (beforeLoad) beforeLoad(world);
  const frame = loadContentScript(world, tab.id, { html, webAudio });
  await settle();
  const popup = world.connect({ kind: 'popup' });
  t.after(() => {
    frame.window.close();
    assert.deepEqual(world.errors, []);
  });
  return {
    world,
    tab,
    frame,
    requests,
    audio: frame.audio,
    document: frame.document,
    media: frame.media(),
    // Sends a state the way the popup does, to every frame of the tab.
    async set(state) {
      const reply = await popup.browser.tabs.sendMessage(tab.id, { type: 'SET_AUDIO_STATE', ...state });
      await settle();
      return reply;
    },
    send: (message) => popup.browser.tabs.sendMessage(tab.id, message)
  };
}

function setPlaying(media) {
  Object.defineProperty(media, 'paused', { value: false, configurable: true });
}

describe('pages left alone at the default state', () => {
  test('nothing is routed or changed when the page loads at 100% with effects off', async (t) => {
    const { audio, media, requests } = await setup(t);
    assert.equal(requests.length, 1, 'the page asks for its tab state once');
    assert.equal(audio.contexts.length, 0);
    assert.equal(media.volume, 1);
  });

  test('media events at the default state leave the media alone', async (t) => {
    const { audio, media, frame } = await setup(t);
    setPlaying(media);
    media.dispatchEvent(new frame.window.Event('loadstart'));
    media.dispatchEvent(new frame.window.Event('play'));
    await settle();
    assert.equal(audio.contexts.length, 0);
    assert.equal(media.volume, 1);
  });

  test('a default state from the popup changes nothing and gets no answer', async (t) => {
    const { audio, media, set } = await setup(t, { html: CROSS_ORIGIN });
    assert.equal(await set(DEFAULT), undefined);
    assert.equal(audio.contexts.length, 0);
    assert.equal(media.volume, 1);
  });
});

describe('Web Audio route', () => {
  test('boost goes through voice, bass, gain and the limiter, and leaves the media volume alone', async (t) => {
    const { audio, media, set } = await setup(t);
    assert.equal(await set({ volume: 200, voiceBoost: 0, bassBoost: 0 }), undefined, 'not limited, so no answer');

    const graph = audio.graphFor(media);
    assert.equal(graph.voice.type, 'peaking');
    assert.equal(graph.voice.frequency.value, 2500);
    assert.equal(graph.voice.Q.value, 1.2);
    assert.equal(graph.bass.type, 'lowshelf');
    assert.equal(graph.bass.frequency.value, 200);
    assert.equal(graph.gain.gain.value, 2);
    assert.equal(graph.output.kind, 'compressor');
    assert.equal(graph.output.next, graph.context.destination);
    assert.equal(graph.output.threshold.value, -1);
    assert.equal(graph.output.ratio.value, 20);
    assert.equal(media.volume, 1);
  });

  test('gain follows the volume from 0 to 500%, and the limiter is only used above 100%', async (t) => {
    const { audio, media, set } = await setup(t);
    for (const [volume, gain, output] of [[50, 0.5, 'destination'], [0, 0, 'destination'], [500, 5, 'compressor'], [101, 1.01, 'compressor'], [100, 1, 'destination']]) {
      await set({ volume, voiceBoost: 35, bassBoost: 0 });
      const graph = audio.graphFor(media);
      assert.ok(near(graph.gain.gain.value, gain), `${volume}% gives gain ${gain}, got ${graph.gain.gain.value}`);
      assert.equal(graph.output.kind, output, `${volume}% goes to the ${output}`);
    }
  });

  test('Voice adds up to 12 dB and Bass up to 15 dB', async (t) => {
    const { audio, media, set } = await setup(t);
    await set({ volume: 100, voiceBoost: 100, bassBoost: 100 });
    let graph = audio.graphFor(media);
    assert.equal(graph.voice.gain.value, 12);
    assert.equal(graph.bass.gain.value, 15);

    await set({ volume: 100, voiceBoost: 35, bassBoost: 65 });
    graph = audio.graphFor(media);
    assert.ok(near(graph.voice.gain.value, 4.2));
    assert.ok(near(graph.bass.gain.value, 9.75));
    assert.equal(graph.output.kind, 'destination');
  });

  test('reset brings the graph back to unity, with no effects and no limiter', async (t) => {
    const { audio, media, set } = await setup(t);
    await set({ volume: 400, voiceBoost: 100, bassBoost: 100 });
    await set(DEFAULT);
    const graph = audio.graphFor(media);
    assert.equal(graph.gain.gain.value, 1);
    assert.equal(graph.voice.gain.value, 0);
    assert.equal(graph.bass.gain.value, 0);
    assert.equal(graph.output, graph.context.destination);
  });

  test('values out of range are clamped, and missing ones keep the last state', async (t) => {
    const { audio, media, set } = await setup(t);
    await set({ volume: 9000, voiceBoost: -10, bassBoost: 500 });
    let graph = audio.graphFor(media);
    assert.equal(graph.gain.gain.value, 5);
    assert.equal(graph.voice.gain.value, 0);
    assert.equal(graph.bass.gain.value, 15);

    await set({ volume: 'loud', bassBoost: 0 });
    graph = audio.graphFor(media);
    assert.equal(graph.gain.gain.value, 5);
    assert.equal(graph.bass.gain.value, 0);
  });

  for (const [name, html, prepare] of [
    ['media from the page origin', SAME_ORIGIN],
    ['media from another origin with CORS', '<audio id="media" crossorigin="anonymous" src="https://cdn.other.example/tone.wav"></audio>'],
    ['blob: media', '<video id="media" src="blob:https://site.example/1234"></video>'],
    ['data: media', '<audio id="media" src="data:audio/wav;base64,UklGRg=="></audio>'],
    ['a media stream', '<video id="media"></video>', (media) => Object.defineProperty(media, 'srcObject', { value: {}, configurable: true })]
  ]) {
    test(`${name} is routed through Web Audio`, async (t) => {
      const { audio, document, set } = await setup(t, { html });
      const media = document.getElementById('media');
      if (prepare) prepare(media);
      await set({ volume: 300 });
      assert.ok(audio.isRouted(media));
      assert.equal(media.volume, 1);
    });
  }

  test('all media in the page share one AudioContext', async (t) => {
    const { audio, document, set } = await setup(t, { html: `${SAME_ORIGIN}<video src="/clip.webm"></video><audio src="/b.ogg"></audio>` });
    await set({ volume: 150 });
    assert.equal(audio.contexts.length, 1);
    for (const media of document.querySelectorAll('audio, video')) assert.ok(audio.isRouted(media));
  });

  test('a suspended AudioContext is resumed for media that is playing', async (t) => {
    const { audio, media, set, frame } = await setup(t, { webAudio: { initialState: 'suspended' } });
    await set({ volume: 200 });
    assert.equal(audio.contexts[0].resumeCalls, 0, 'not while paused');

    setPlaying(media);
    media.dispatchEvent(new frame.window.Event('play'));
    await settle();
    assert.equal(audio.contexts[0].resumeCalls, 1);
    assert.equal(audio.contexts[0].state, 'running');
  });

  test('media already playing resumes the context when it is first boosted', async (t) => {
    const { audio, media, set } = await setup(t, { webAudio: { initialState: 'suspended' } });
    setPlaying(media);
    await set({ volume: 200 });
    assert.equal(audio.contexts[0].resumeCalls, 1);
  });
});

describe('direct volume route (media from another origin without CORS)', () => {
  test('is never routed through Web Audio, which would play silence', async (t) => {
    const { audio, media, set } = await setup(t, { html: CROSS_ORIGIN });
    await set({ volume: 50 });
    assert.equal(audio.isRouted(media), false);
    assert.equal(audio.contexts.length, 0);
    assert.equal(media.volume, 0.5);
  });

  test('boost and effects answer Limited and keep the page volume', async (t) => {
    const { media, set } = await setup(t, { html: CROSS_ORIGIN });
    media.volume = 0.8;
    await settle();
    assert.deepEqual(await set({ volume: 200 }), { limited: true });
    assert.ok(near(media.volume, 0.8));
    assert.deepEqual(await set({ volume: 100, voiceBoost: 35 }), { limited: true });
    assert.deepEqual(await set({ volume: 50, voiceBoost: 0, bassBoost: 0 }), undefined, 'lowering works, so no answer');
  });

  test('a volume change by the page keeps the reduction on top', async (t) => {
    const { media, set } = await setup(t, { html: CROSS_ORIGIN });
    await set({ volume: 50 });
    media.volume = 0.8;
    await settle();
    assert.ok(near(media.volume, 0.4));
  });

  test('mute sets the volume to 0 and keeps it there', async (t) => {
    const { media, set } = await setup(t, { html: CROSS_ORIGIN });
    await set({ volume: 0, restoreVolume: 100 });
    assert.equal(media.volume, 0);
    media.volume = 0.6;
    await settle();
    assert.equal(media.volume, 0);
  });

  test('reset gives the page back its own volume, and stops following its changes', async (t) => {
    const { media, set } = await setup(t, { html: CROSS_ORIGIN });
    media.volume = 0.7;
    await settle();
    await set({ volume: 20 });
    assert.ok(near(media.volume, 0.14));
    await set(DEFAULT);
    assert.ok(near(media.volume, 0.7));

    media.volume = 0.9;
    await settle();
    assert.ok(near(media.volume, 0.9));
  });

  test('changing the volume again after a reset starts from the page volume', async (t) => {
    const { media, set } = await setup(t, { html: CROSS_ORIGIN });
    await set({ volume: 50 });
    await set(DEFAULT);
    media.volume = 0.6;
    await settle();
    await set({ volume: 50 });
    assert.ok(near(media.volume, 0.3));
  });

  test('a source URL that cannot be parsed is treated as another origin', async (t) => {
    const { audio, media, set } = await setup(t, { html: '<audio id="media" src="http://[broken"></audio>' });
    await set({ volume: 50 });
    assert.equal(audio.isRouted(media), false);
    assert.equal(media.volume, 0.5);
  });

  test('media the page already routes through its own Web Audio falls back to direct volume', async (t) => {
    const { audio, media, set, frame } = await setup(t);
    const pageContext = new frame.window.AudioContext();
    pageContext.createMediaElementSource(media);
    assert.deepEqual(await set({ volume: 50 }), undefined);
    assert.equal(media.volume, 0.5);
    assert.deepEqual(await set({ volume: 200 }), { limited: true });
    assert.equal(audio.contexts.length, 2, "the page's context and ours");
  });

  test('without Web Audio, same-origin media gets direct volume', async (t) => {
    const { media, set } = await setup(t, { webAudio: { blocked: true } });
    assert.deepEqual(await set({ volume: 300 }), { limited: true });
    assert.equal(media.volume, 1);
    await set({ volume: 25 });
    assert.equal(media.volume, 0.25);
  });
});

describe('media that appears or gets a source later', () => {
  test('media without a source is left alone until it gets one', async (t) => {
    const { audio, document, set, frame } = await setup(t, { html: '<video id="media"></video>' });
    const media = document.getElementById('media');
    await set({ volume: 50 });
    assert.equal(media.volume, 1);

    media.src = 'https://cdn.other.example/clip.mp4';
    media.dispatchEvent(new frame.window.Event('loadstart'));
    await settle();
    assert.equal(media.volume, 0.5);
    assert.equal(audio.isRouted(media), false);
  });

  test('media added to the page later gets the current state', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { document, set } = await setup(t, { html: '<div id="player"></div>' });
    await set({ volume: 30 });

    document.getElementById('player').innerHTML = '<div><audio src="https://cdn.other.example/late.mp3"></audio></div>';
    await settle();
    const media = document.querySelector('audio');
    assert.equal(media.volume, 1, 'applied once the page is idle, not on every mutation');
    t.mock.timers.tick(120);
    await settle();
    assert.equal(media.volume, 0.3);
  });

  test('page changes without media do not make it scan the page again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { document, set } = await setup(t, { html: '<p id="text">hello</p>' });
    await set({ volume: 30 });
    let scans = 0;
    const querySelectorAll = document.querySelectorAll.bind(document);
    document.querySelectorAll = (selector) => {
      scans++;
      return querySelectorAll(selector);
    };

    for (let i = 0; i < 20; i++) {
      document.getElementById('text').textContent = `tick ${i}`;
      document.body.appendChild(document.createElement('span'));
      document.body.setAttribute('data-progress', String(i));
    }
    await settle();
    t.mock.timers.tick(500);
    await settle();
    assert.equal(scans, 0);
  });

  test('a burst of added media is handled in one scan', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { document, set } = await setup(t, { html: '' });
    await set({ volume: 30 });
    let scans = 0;
    const querySelectorAll = document.querySelectorAll.bind(document);
    document.querySelectorAll = (selector) => {
      scans++;
      return querySelectorAll(selector);
    };

    for (let i = 0; i < 10; i++) {
      document.body.insertAdjacentHTML('beforeend', `<audio src="https://cdn.other.example/${i}.mp3"></audio>`);
      await settle(1);
    }
    t.mock.timers.tick(120);
    await settle();
    assert.equal(scans, 1);
    for (const media of document.querySelectorAll('audio')) assert.ok(near(media.volume, 0.3));
  });
});

describe('messages', () => {
  test('the page applies the tab state it gets when it loads', async (t) => {
    const { media, requests } = await setup(t, { html: CROSS_ORIGIN, state: { volume: 0, voiceBoost: 0, bassBoost: 0, restoreVolume: 80 } });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].tab.url, PAGE);
    assert.equal(media.volume, 0);
  });

  test('a state from the popup wins over an older startup answer that arrives later', async (t) => {
    let answer;
    const world = createWorld();
    const background = world.connect({ kind: 'background' });
    background.onMessage.addListener((message) => {
      if (message.type === 'GET_TAB_AUDIO_STATE') return new Promise((resolve) => { answer = resolve; });
      return undefined;
    });
    const tab = await world.openTab(PAGE);
    const frame = loadContentScript(world, tab.id, { html: CROSS_ORIGIN });
    t.after(() => frame.window.close());
    await settle();

    await frame.receive({ type: 'SET_AUDIO_STATE', volume: 40, voiceBoost: 0, bassBoost: 0 });
    answer({ volume: 100, voiceBoost: 0, bassBoost: 0 });
    await settle();
    assert.ok(near(frame.media().volume, 0.4));
    assert.deepEqual(world.errors, []);
  });

  test('a page whose background cannot be reached still loads', async (t) => {
    const world = createWorld();
    const tab = await world.openTab(PAGE);
    const frame = loadContentScript(world, tab.id, { html: CROSS_ORIGIN });
    t.after(() => frame.window.close());
    await settle();
    assert.equal(frame.media().volume, 1);
    assert.deepEqual(await frame.receive({ type: 'PING' }), { ok: true });
    assert.deepEqual(world.errors, []);
  });

  test('GET_LIMITED answers only when boost or effects cannot apply', async (t) => {
    const { set, send } = await setup(t, { html: CROSS_ORIGIN });
    assert.equal(await send({ type: 'GET_LIMITED' }), undefined);
    await set({ volume: 50 });
    assert.equal(await send({ type: 'GET_LIMITED' }), undefined);
    await set({ volume: 300 });
    assert.deepEqual(await send({ type: 'GET_LIMITED' }), { limited: true });
    await set(DEFAULT);
    assert.equal(await send({ type: 'GET_LIMITED' }), undefined);
  });

  test('PING answers, and unknown messages get no answer', async (t) => {
    const { send, frame } = await setup(t);
    assert.deepEqual(await send({ type: 'PING' }), { ok: true });
    assert.equal(await frame.receive({ type: 'LIST_CHANGED_TABS' }), undefined);
    assert.equal(await frame.receive({}), undefined);
  });

  test('only frames with limited media answer, so the popup hears about them', async (t) => {
    const world = createWorld();
    t.after(() => assert.deepEqual(world.errors, []));
    const tab = await world.openTab(PAGE);
    const top = loadContentScript(world, tab.id, { html: SAME_ORIGIN });
    const embed = loadContentScript(world, tab.id, { frameId: 1, url: 'https://player.other.example/embed', html: CROSS_ORIGIN });
    const empty = loadContentScript(world, tab.id, { frameId: 2, url: 'https://ads.other.example/', html: '' });
    t.after(() => [top, embed, empty].forEach((frame) => frame.window.close()));
    await settle();
    const popup = world.connect({ kind: 'popup' });
    const send = (message) => popup.browser.tabs.sendMessage(tab.id, message);

    assert.deepEqual(await send({ type: 'SET_AUDIO_STATE', volume: 200, voiceBoost: 0, bassBoost: 0 }), { limited: true });
    assert.equal(top.audio.graphFor(top.media()).gain.gain.value, 2);
    assert.equal(embed.media().volume, 1);
    assert.equal(await send({ type: 'SET_AUDIO_STATE', volume: 60, voiceBoost: 0, bassBoost: 0 }), undefined);
    assert.ok(near(embed.media().volume, 0.6));
    assert.equal(await send({ type: 'GET_LIMITED' }), undefined);
  });
});

describe('injection', () => {
  test('a second injection adds no listener, observer or AudioContext', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { frame, audio, media, set, requests } = await setup(t);
    frame.injectAgain();
    frame.injectAgain();
    await settle();
    assert.equal(frame.context.onMessage.listeners.length, 1);
    assert.equal(requests.length, 1);

    await set({ volume: 200 });
    assert.equal(audio.contexts.length, 1);
    assert.equal(audio.graphFor(media).gain.gain.value, 2);

    let scans = 0;
    const querySelectorAll = frame.document.querySelectorAll.bind(frame.document);
    frame.document.querySelectorAll = (selector) => {
      scans++;
      return querySelectorAll(selector);
    };
    frame.document.body.insertAdjacentHTML('beforeend', '<audio src="/late.ogg"></audio>');
    await settle();
    t.mock.timers.tick(120);
    await settle();
    assert.equal(scans, 1, 'one observer, one scan');
  });
});
