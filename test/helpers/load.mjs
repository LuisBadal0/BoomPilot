// Loads the extension's own scripts, unchanged, against a fake browser
// (fake-browser.mjs):
// - the background scripts run in a Node vm context;
// - content.js and popup.js run in jsdom windows.
// Top-level functions and variables of a script can be read with evaluate().
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import { EXTENSION_URL } from './fake-browser.mjs';
import { installFakeWebAudio } from './fake-web-audio.mjs';

const root = new URL('../../', import.meta.url);
const sources = new Map();

export function source(file) {
  if (!sources.has(file)) sources.set(file, fs.readFileSync(new URL(file, root), 'utf8'));
  return sources.get(file);
}

// Lets pending messages, storage calls and promise chains finish. Timers
// still need to run out (or be ticked with mock timers).
export async function settle(turns = 20) {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
}

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Timers are looked up when called, so node:test mock timers apply.
const timers = {
  setTimeout: (...args) => globalThis.setTimeout(...args),
  clearTimeout: (...args) => globalThis.clearTimeout(...args),
  setInterval: (...args) => globalThis.setInterval(...args),
  clearInterval: (...args) => globalThis.clearInterval(...args)
};

// Runs the manifest's background scripts in their own global scope. In
// Manifest V3 the page can be unloaded (world.suspendBackground()) and is
// loaded again, fresh, by the next event; its pending timers die with it.
export function loadBackground(world) {
  const pending = new Set();
  const context = world.connect({
    kind: 'background',
    onDisconnect: () => {
      for (const handle of pending) globalThis.clearTimeout(handle);
      pending.clear();
    }
  });
  const ownTimers = {
    ...timers,
    setTimeout: (callback, ...rest) => {
      const handle = globalThis.setTimeout((...args) => {
        pending.delete(handle);
        callback(...args);
      }, ...rest);
      pending.add(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      pending.delete(handle);
      globalThis.clearTimeout(handle);
    }
  };
  const sandbox = vm.createContext({ browser: context.browser, console, URL, structuredClone, ...ownTimers });
  for (const file of world.manifest.background.scripts) {
    vm.runInContext(source(file), sandbox, { filename: file });
  }
  if (world.manifestVersion >= 3) world.backgroundLoader = () => loadBackground(world);
  return {
    context,
    browser: context.browser,
    // Reads a top-level binding of the background script, as a structured
    // clone so it compares with deepStrictEqual.
    read: (expression) => structuredClone(vm.runInContext(expression, sandbox)),
    evaluate: (expression) => vm.runInContext(expression, sandbox)
  };
}

function createWindow(world, html, url, { pretendToBeVisual = false } = {}) {
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => world.errors.push(error));
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual, virtualConsole });
  return dom.window;
}

export function contentScriptFiles(world) {
  return world.manifest.content_scripts.flatMap((entry) => entry.js);
}

// Loads content.js into one frame of a tab. html is the page's body.
export function loadContentScript(world, tabId, { html = '', url, frameId = 0, webAudio = {} } = {}) {
  const tab = world.tabs.get(tabId);
  if (!tab) throw new Error(`No tab ${tabId}`);
  const frameUrl = url ?? tab.url;
  const window = createWindow(world, `<!doctype html><html><head></head><body>${html}</body></html>`, frameUrl);
  const audio = installFakeWebAudio(window, webAudio);
  const context = world.connect({ kind: 'content', tabId, frameId, url: frameUrl, onDisconnect: () => window.close() });
  window.browser = context.browser;
  const run = () => {
    for (const file of contentScriptFiles(world)) window.eval(source(file));
  };
  run();
  return {
    window,
    document: window.document,
    context,
    audio,
    // Runs the content scripts again in the same frame, like a second
    // executeScript does.
    injectAgain: run,
    media: (selector = 'audio, video') => window.document.querySelector(selector),
    // Sends a message to this frame as tabs.sendMessage would, and returns
    // what the frame answers (undefined when it stays silent).
    receive: async (message) => {
      const replies = context.onMessage.listeners
        .map((listener) => listener(structuredClone(message), { id: context.browser.runtime.id, url: `${EXTENSION_URL}/popup.html` }))
        .filter((result) => result && typeof result.then === 'function');
      // Replies are structured clones, as when they cross to the popup.
      return replies.length ? structuredClone(await Promise.race(replies)) : undefined;
    }
  };
}

// Loads content.js into every frame of a page whenever the tab loads one, and
// on every executeScript call. frames(tab) lists the frames:
// [{ html, url?, frameId? }]; by default one frame with an empty page.
export function autoLoadContentScripts(world, frames = () => [{ html: '' }]) {
  const pages = new Map();
  const load = (tab) => {
    const loaded = frames(tab).map((frame, index) => loadContentScript(world, tab.id, { frameId: index, ...frame }));
    pages.set(tab.id, loaded);
    return loaded;
  };
  world.onPageLoad = (tab) => {
    load(tab);
  };
  world.onInject = (tab) => {
    const frames = pages.get(tab.id);
    const alive = frames && frames.every((frame) => frame.context.connected);
    if (alive) {
      for (const frame of frames) frame.injectAgain();
    } else {
      load(tab);
    }
  };
  return {
    frames: (tabId) => pages.get(tabId) || [],
    top: (tabId) => (pages.get(tabId) || [])[0]
  };
}

// Opens the toolbar popup. Its scripts see `activeTab` as the active tab of
// the focused window, like in Firefox.
// prefersDark is the system colour scheme the popup sees.
export async function openPopup(world, { prefersDark = false } = {}) {
  const html = source('popup.html');
  const window = createWindow(world, html, `${EXTENSION_URL}/popup.html`, { pretendToBeVisual: true });
  const closeWindow = window.close.bind(window);
  const context = world.connect({ kind: 'popup', onDisconnect: closeWindow });
  const popup = {
    window,
    document: window.document,
    context,
    closed: false,
    $: (selector) => window.document.querySelector(selector),
    $$: (selector) => [...window.document.querySelectorAll(selector)],
    text: (selector) => window.document.querySelector(selector)?.textContent.trim(),
    click: async (selector) => {
      const node = window.document.querySelector(selector);
      if (!node) throw new Error(`No element for ${selector}`);
      node.click();
      await settle();
    },
    close: () => context.disconnect()
  };
  window.matchMedia = (query) => ({
    matches: query.includes('dark') ? prefersDark : false,
    media: query,
    addEventListener() {},
    removeEventListener() {}
  });
  window.close = () => {
    popup.closed = true;
    context.disconnect();
  };
  window.browser = context.browser;
  window.eval(source('popup.js'));
  await settle();
  return popup;
}
