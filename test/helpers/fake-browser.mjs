// Fakes for the browser.* APIs that BoomPilot uses.
//
// A World is one browser: its windows, tabs, storage and toolbar badges. Each
// script under test (the background page, the popup, a content script in one
// frame) connects to it and gets its own `browser` object, and messages travel
// between them the way Firefox delivers them:
//
// - runtime.sendMessage reaches every other extension page (background,
//   popup), never content scripts, and never the sender itself.
// - tabs.sendMessage reaches the content scripts in every frame of the tab.
// - The reply is the first promise a listener returns; listeners that return
//   nothing don't answer. With no listener at all, the send rejects.
// - Messages and replies are structured clones, as in Firefox.
//
// Which APIs exist follows manifest.json: browserAction or action,
// tabs.executeScript (Manifest V2 only) and scripting (with its permission).
//
// A Manifest V3 background page is an event page: world.suspendBackground()
// unloads it (after runtime.onSuspend), and the next message or browser
// event loads it again, as Firefox does.
import fs from 'node:fs';

export const EXTENSION_ID = 'boompilot@luisbadalo.dev';
export const EXTENSION_URL = 'moz-extension://boompilot-test';
export const NO_RECEIVER = 'Could not establish connection. Receiving end does not exist.';

const manifestUrl = new URL('../../manifest.json', import.meta.url);

const clone = (value) => (value === undefined ? undefined : structuredClone(value));
// Extension APIs answer asynchronously.
const later = () => Promise.resolve();

export class FakeEvent {
  #listeners = [];
  #filters = new Map();

  addListener(listener, filter) {
    if (!this.#listeners.includes(listener)) this.#listeners.push(listener);
    if (filter !== undefined) this.#filters.set(listener, filter);
  }

  removeListener(listener) {
    this.#listeners = this.#listeners.filter((l) => l !== listener);
    this.#filters.delete(listener);
  }

  // The extra filter a listener was added with, such as tabs.onUpdated's
  // { properties }.
  filterOf(listener) {
    return this.#filters.get(listener);
  }

  hasListener(listener) {
    return this.#listeners.includes(listener);
  }

  hasListeners() {
    return this.#listeners.length > 0;
  }

  get listeners() {
    return [...this.#listeners];
  }
}

export class FakeStorageArea {
  #data = {};
  // Number of set() calls, to check that writes are batched.
  writes = 0;

  async get(keys) {
    await later();
    if (keys === null || keys === undefined) return clone(this.#data);
    const result = {};
    if (typeof keys === 'string' || Array.isArray(keys)) {
      for (const key of [].concat(keys)) {
        if (Object.hasOwn(this.#data, key)) result[key] = clone(this.#data[key]);
      }
      return result;
    }
    for (const [key, fallback] of Object.entries(keys)) {
      result[key] = Object.hasOwn(this.#data, key) ? clone(this.#data[key]) : clone(fallback);
    }
    return result;
  }

  async set(items) {
    await later();
    this.writes++;
    for (const [key, value] of Object.entries(items)) this.#data[key] = clone(value);
  }

  async remove(keys) {
    await later();
    for (const key of [].concat(keys)) delete this.#data[key];
  }

  async clear() {
    await later();
    this.#data = {};
  }

  // For tests: read or seed values without going through the async API.
  peek(key) {
    return clone(this.#data[key]);
  }

  seed(items) {
    for (const [key, value] of Object.entries(items)) this.#data[key] = clone(value);
  }
}

const TAB_EVENTS = ['tabs.onActivated', 'tabs.onUpdated', 'tabs.onRemoved', 'tabs.onCreated'];
const RUNTIME_EVENTS = ['runtime.onInstalled', 'runtime.onStartup', 'runtime.onSuspend'];

export class World {
  constructor({ manifest } = {}) {
    this.manifest = manifest ?? JSON.parse(fs.readFileSync(manifestUrl, 'utf8'));
    this.tabs = new Map();
    this.windows = new Map();
    this.focusedWindowId = null;
    this.storage = { local: new FakeStorageArea(), session: new FakeStorageArea() };
    // Tab-specific badge values; Firefox drops them when the tab navigates.
    this.badges = new Map();
    this.globalBadge = { text: '' };
    this.contexts = new Set();
    // Every message sent, in order: { via, from, to, message }.
    this.messages = [];
    // Every executeScript call: { tabId, files, allFrames }.
    this.injections = [];
    // Exceptions thrown by listeners. Tests check that it stays empty.
    this.errors = [];
    // Set by tests to load content scripts when a page loads or a script is
    // injected: (tab, { files, allFrames }) => void.
    this.onPageLoad = null;
    this.onInject = null;
    // Set by loadBackground() for an event page: loads it again on demand.
    this.backgroundLoader = null;
    this.backgroundStarts = 0;
    this.nextTabId = 1;
    this.nextWindowId = 1;
    this.openWindow();
  }

  get manifestVersion() {
    return this.manifest.manifest_version;
  }

  // ------------------------------------------------------------ contexts

  // Connects a script to the browser. kind is 'background', 'popup' or
  // 'content' (with tabId, frameId and url).
  connect({ kind, tabId, frameId = 0, url, onDisconnect } = {}) {
    const context = {
      kind,
      tabId,
      frameId,
      url: url ?? (kind === 'popup' ? `${EXTENSION_URL}/popup.html` : `${EXTENSION_URL}/_generated_background_page.html`),
      onMessage: new FakeEvent(),
      events: Object.fromEntries([...TAB_EVENTS, ...RUNTIME_EVENTS].map((name) => [name, new FakeEvent()])),
      connected: true,
      disconnect: () => {
        if (!context.connected) return;
        context.connected = false;
        this.contexts.delete(context);
        if (onDisconnect) onDisconnect();
      }
    };
    context.browser = kind === 'content' ? this.#contentBrowser(context) : this.#extensionBrowser(context);
    this.contexts.add(context);
    return context;
  }

  #contentBrowser(context) {
    // Content scripts only get a few APIs; tabs, badges and scripting are
    // for extension pages.
    return {
      runtime: {
        id: EXTENSION_ID,
        onMessage: context.onMessage,
        sendMessage: (message) => this.#sendRuntimeMessage(context, message),
        getURL: (path) => `${EXTENSION_URL}/${String(path).replace(/^\//, '')}`
      },
      storage: { local: this.storage.local }
    };
  }

  #extensionBrowser(context) {
    const { manifest } = this;
    const permissions = manifest.permissions || [];
    const event = (name) => context.events[name];

    const browser = {
      runtime: {
        id: EXTENSION_ID,
        onMessage: context.onMessage,
        onInstalled: event('runtime.onInstalled'),
        onStartup: event('runtime.onStartup'),
        onSuspend: event('runtime.onSuspend'),
        sendMessage: (message) => this.#sendRuntimeMessage(context, message),
        getURL: (path) => `${EXTENSION_URL}/${String(path).replace(/^\//, '')}`
      },
      tabs: {
        query: async (query = {}) => {
          await later();
          return [...this.tabs.values()].filter((tab) => this.#matches(tab, query)).map(clone);
        },
        get: async (tabId) => {
          await later();
          return clone(this.#tab(tabId));
        },
        update: async (tabId, props = {}) => {
          await later();
          const tab = this.#tab(tabId);
          if (props.active) await this.activate(tabId);
          return clone(tab);
        },
        sendMessage: (tabId, message, options = {}) => this.#sendTabMessage(context, tabId, message, options),
        onActivated: event('tabs.onActivated'),
        onUpdated: event('tabs.onUpdated'),
        onRemoved: event('tabs.onRemoved'),
        onCreated: event('tabs.onCreated')
      },
      windows: {
        get: async (windowId) => {
          await later();
          return clone(this.#window(windowId));
        },
        update: async (windowId, props = {}) => {
          await later();
          const win = this.#window(windowId);
          if (props.focused) this.focusWindow(windowId);
          return clone(win);
        }
      },
      storage: { local: this.storage.local, session: this.storage.session }
    };

    if (manifest.manifest_version === 2) {
      browser.tabs.executeScript = async (tabId, details = {}) => this.#executeScript(tabId, {
        files: [details.file],
        allFrames: Boolean(details.allFrames)
      });
    }
    if (permissions.includes('scripting')) {
      browser.scripting = {
        executeScript: async ({ target = {}, files = [] } = {}) => this.#executeScript(target.tabId, {
          files,
          allFrames: Boolean(target.allFrames)
        })
      };
    }

    const badge = {
      setBadgeText: async ({ tabId, text } = {}) => this.#setBadge(tabId, { text: text ?? '' }),
      getBadgeText: async ({ tabId } = {}) => {
        await later();
        return this.badgeText(tabId);
      },
      setBadgeBackgroundColor: async ({ tabId, color } = {}) => this.#setBadge(tabId, { color }),
      setBadgeTextColor: async ({ tabId, color } = {}) => this.#setBadge(tabId, { textColor: color })
    };
    if (manifest.browser_action) browser.browserAction = badge;
    if (manifest.action) browser.action = badge;

    return browser;
  }

  // ------------------------------------------------------------ messaging

  #sender(context) {
    if (context.kind !== 'content') return { id: EXTENSION_ID, url: context.url };
    const tab = this.tabs.get(context.tabId);
    return { id: EXTENSION_ID, url: context.url, frameId: context.frameId, tab: clone(tab) };
  }

  #sendRuntimeMessage(from, message) {
    this.#wakeBackground();
    const receivers = [...this.contexts].filter((c) => c !== from && c.kind !== 'content');
    this.messages.push({ via: 'runtime', from: from.kind, fromTabId: from.tabId, message: clone(message) });
    return this.#deliver(from, receivers, message);
  }

  #sendTabMessage(from, tabId, message, { frameId } = {}) {
    const receivers = [...this.contexts].filter((c) => c.kind === 'content' && c.tabId === tabId &&
      (frameId === undefined || c.frameId === frameId));
    this.messages.push({ via: 'tabs', from: from.kind, toTabId: tabId, message: clone(message) });
    return this.#deliver(from, receivers, message);
  }

  async #deliver(from, receivers, message) {
    const payload = clone(message);
    await later();
    const listening = receivers.filter((c) => c.connected && c.onMessage.hasListeners());
    if (!listening.length) throw new Error(NO_RECEIVER);
    const replies = [];
    for (const receiver of listening) {
      for (const listener of receiver.onMessage.listeners) {
        let result;
        try {
          result = listener(clone(payload), this.#sender(from));
        } catch (error) {
          this.errors.push(error);
          continue;
        }
        if (result && typeof result.then === 'function') replies.push(result);
      }
    }
    if (!replies.length) return undefined;
    return clone(await Promise.race(replies));
  }

  // Calls a browser event's listeners in every extension page and waits for
  // what they return.
  async emit(name, ...args) {
    if (name !== 'runtime.onSuspend') this.#wakeBackground();
    const results = [];
    for (const context of [...this.contexts]) {
      if (context.kind === 'content') continue;
      const event = context.events[name];
      for (const listener of event.listeners) {
        if (name === 'tabs.onUpdated' && !matchesUpdateFilter(event.filterOf(listener), args[1])) continue;
        try {
          results.push(listener(...args.map(clone)));
        } catch (error) {
          this.errors.push(error);
        }
      }
    }
    for (const result of await Promise.allSettled(results)) {
      if (result.status === 'rejected') this.errors.push(result.reason);
    }
  }

  // ------------------------------------------------------------ event page

  get background() {
    return [...this.contexts].find((c) => c.kind === 'background' && c.connected) || null;
  }

  #wakeBackground() {
    if (this.backgroundLoader && !this.background) {
      this.backgroundStarts++;
      this.backgroundLoader();
    }
  }

  // Firefox unloads an idle event page: runtime.onSuspend, then its
  // listeners and timers are gone until the next event loads it again.
  suspendBackground() {
    const context = this.background;
    if (!context) return;
    for (const listener of context.events['runtime.onSuspend'].listeners) {
      try {
        listener();
      } catch (error) {
        this.errors.push(error);
      }
    }
    context.disconnect();
  }

  // ------------------------------------------------------------ windows and tabs

  openWindow({ focused = true } = {}) {
    const win = { id: this.nextWindowId++, focused: false };
    this.windows.set(win.id, win);
    if (focused || this.focusedWindowId === null) this.focusWindow(win.id);
    return win;
  }

  focusWindow(windowId) {
    for (const win of this.windows.values()) win.focused = win.id === windowId;
    this.focusedWindowId = windowId;
  }

  #window(windowId) {
    const win = this.windows.get(windowId);
    if (!win) throw new Error(`Invalid window ID: ${windowId}`);
    return win;
  }

  #tab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error(`Invalid tab ID: ${tabId}`);
    return tab;
  }

  #matches(tab, query) {
    if (query.active !== undefined && tab.active !== query.active) return false;
    if (query.audible !== undefined && tab.audible !== query.audible) return false;
    if (query.windowId !== undefined && tab.windowId !== query.windowId) return false;
    if (query.currentWindow !== undefined && (tab.windowId === this.focusedWindowId) !== query.currentWindow) return false;
    return true;
  }

  activeTab(windowId = this.focusedWindowId) {
    return [...this.tabs.values()].find((tab) => tab.windowId === windowId && tab.active);
  }

  // Opens a tab, makes it active unless active is false, and loads url in it.
  async openTab(url, { active = true, windowId = this.focusedWindowId, title, audible = false, favIconUrl } = {}) {
    const tab = {
      id: this.nextTabId++,
      windowId,
      url: 'about:blank',
      title: title ?? url,
      active: false,
      status: 'complete',
      audible,
      favIconUrl,
      incognito: false,
      discarded: false
    };
    this.tabs.set(tab.id, tab);
    await this.emit('tabs.onCreated', tab);
    if (active) await this.activate(tab.id);
    if (url && url !== 'about:blank') await this.navigate(tab.id, url, { title });
    return tab;
  }

  async activate(tabId) {
    const tab = this.#tab(tabId);
    const previous = this.activeTab(tab.windowId);
    if (previous === tab) return;
    for (const other of this.tabs.values()) {
      if (other.windowId === tab.windowId) other.active = other === tab;
    }
    await this.emit('tabs.onActivated', { tabId, previousTabId: previous?.id, windowId: tab.windowId });
  }

  // Loads url in the tab: the old page and its content scripts go away, the
  // tab-specific badge is reset, and onUpdated reports the load.
  async navigate(tabId, url, { title } = {}) {
    const tab = this.#tab(tabId);
    this.#unloadPage(tabId);
    const changed = tab.url !== url;
    tab.url = url;
    tab.title = title ?? url;
    tab.status = 'loading';
    await this.emit('tabs.onUpdated', tabId, changed ? { status: 'loading', url } : { status: 'loading' }, tab);
    tab.status = 'complete';
    await this.emit('tabs.onUpdated', tabId, { status: 'complete' }, tab);
    if (this.onPageLoad && /^https?:/i.test(url)) await this.onPageLoad(tab);
  }

  reload(tabId) {
    return this.navigate(tabId, this.#tab(tabId).url, { title: this.#tab(tabId).title });
  }

  async closeTab(tabId) {
    const tab = this.#tab(tabId);
    this.#unloadPage(tabId);
    this.tabs.delete(tabId);
    this.badges.delete(tabId);
    let next = null;
    if (tab.active) {
      next = [...this.tabs.values()].filter((t) => t.windowId === tab.windowId).pop() || null;
      if (next) next.active = true;
    }
    await this.emit('tabs.onRemoved', tabId, { windowId: tab.windowId, isWindowClosing: false });
    if (next) await this.emit('tabs.onActivated', { tabId: next.id, previousTabId: tabId, windowId: tab.windowId });
  }

  #unloadPage(tabId) {
    for (const context of [...this.contexts]) {
      if (context.kind === 'content' && context.tabId === tabId) context.disconnect();
    }
    this.badges.delete(tabId);
  }

  async #executeScript(tabId, { files, allFrames }) {
    await later();
    const tab = this.#tab(tabId);
    if (!/^https?:/i.test(tab.url)) throw new Error('Missing host permission for the tab');
    // Arguments cross into the browser as copies.
    const injection = { tabId, files: clone(files), allFrames };
    this.injections.push(injection);
    if (this.onInject) await this.onInject(tab, injection);
    return [];
  }

  // ------------------------------------------------------------ badges

  async #setBadge(tabId, values) {
    await later();
    if (tabId === undefined) {
      this.globalBadge = { ...this.globalBadge, ...values };
      return;
    }
    this.#tab(tabId);
    this.badges.set(tabId, { ...this.badges.get(tabId), ...values });
  }

  // The badge text the toolbar shows for a tab.
  badgeText(tabId) {
    const own = tabId === undefined ? undefined : this.badges.get(tabId)?.text;
    return own ?? this.globalBadge.text;
  }

  badge(tabId) {
    return { ...this.globalBadge, ...this.badges.get(tabId) };
  }
}

// tabs.onUpdated only calls a listener added with { properties } when one of
// those properties changed.
function matchesUpdateFilter(filter, changeInfo = {}) {
  if (!filter || !filter.properties) return true;
  return filter.properties.some((property) => property in changeInfo);
}

export function createWorld(options) {
  return new World(options);
}
