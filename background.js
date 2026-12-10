const DEFAULT_STATE = Object.freeze({ volume: 100, voiceBoost: 0, bassBoost: 0 });

// Firefox unloads this page when it has been idle for a while and loads it
// again for the next event, so the per-tab state below is kept in
// storage.session (cleared when the browser closes, like the tabs it
// describes). Every handler waits for `ready` before reading or changing it.
const tabState = new Map();
// Last site seen in each tab, so we only apply a remembered setting when
// the tab moves to a different site (not on every in-page navigation).
const tabHost = new Map();
// Tabs whose state currently comes from a remembered site.
const tabsFollowingSite = new Set();
// Remembered sites: hostname -> audio state, kept in storage.local.
let siteSettings = {};
let persistTimer = null;
let sessionTimer = null;

const ready = Promise.all([loadSiteSettings(), loadSession()]).then(forgetClosedTabs);

async function loadSiteSettings() {
  try {
    const stored = await browser.storage.local.get('siteSettings');
    const saved = stored && stored.siteSettings;
    if (saved && typeof saved === 'object') siteSettings = saved;
  } catch {}
}

async function loadSession() {
  try {
    const { tabs } = await browser.storage.session.get('tabs');
    if (!tabs || typeof tabs !== 'object') return;
    for (const [tabId, state] of tabs.state || []) tabState.set(tabId, state);
    for (const [tabId, host] of tabs.hosts || []) tabHost.set(tabId, host);
    for (const tabId of tabs.following || []) tabsFollowingSite.add(tabId);
  } catch {}
}

// Tabs closed while this page was unloaded.
async function forgetClosedTabs() {
  if (!tabState.size && !tabHost.size) return;
  let open;
  try {
    open = new Set((await browser.tabs.query({})).map((tab) => tab.id));
  } catch {
    return;
  }
  let changed = false;
  for (const tabId of new Set([...tabState.keys(), ...tabHost.keys()])) {
    if (!open.has(tabId)) {
      forgetTab(tabId);
      changed = true;
    }
  }
  if (changed) saveSession();
}

function forgetTab(tabId) {
  tabState.delete(tabId);
  tabHost.delete(tabId);
  tabsFollowingSite.delete(tabId);
}

function writeSession() {
  sessionTimer = null;
  browser.storage.session.set({
    tabs: { state: [...tabState], hosts: [...tabHost], following: [...tabsFollowingSite] }
  }).catch(() => {});
}

// Slider drags change the state often; batch them into one write.
function saveSession() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(writeSession, 100);
}

function writeSiteSettings() {
  persistTimer = null;
  browser.storage.local.set({ siteSettings }).catch(() => {});
}

function persistSiteSettings() {
  // Slider drags save often; batch them into one storage write.
  clearTimeout(persistTimer);
  persistTimer = setTimeout(writeSiteSettings, 400);
}

// Firefox is about to unload this page: write what is still waiting.
function flushWrites() {
  if (sessionTimer !== null) {
    clearTimeout(sessionTimer);
    writeSession();
  }
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    writeSiteSettings();
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeState(input = {}) {
  const state = {
    volume: clamp(Number.isFinite(input.volume) ? input.volume : DEFAULT_STATE.volume, 0, 500),
    voiceBoost: clamp(Number.isFinite(input.voiceBoost) ? input.voiceBoost : DEFAULT_STATE.voiceBoost, 0, 100),
    bassBoost: clamp(Number.isFinite(input.bassBoost) ? input.bassBoost : DEFAULT_STATE.bassBoost, 0, 100)
  };
  // The volume to go back to when unmuting; only meaningful while muted.
  if (state.volume === 0 && Number.isFinite(input.restoreVolume)) {
    state.restoreVolume = clamp(input.restoreVolume, 1, 500);
  }
  return state;
}

function isChanged(state) {
  return state.volume !== 100 || state.voiceBoost !== 0 || state.bassBoost !== 0;
}

function getMessageTabId(message, sender) {
  return typeof sender.tab?.id === 'number' ? sender.tab.id : message.tabId;
}

// The tab's state, or the default one. Tabs nobody changed get no entry.
function stateOf(tabId) {
  return tabState.get(tabId) || { ...DEFAULT_STATE };
}

function getBadgeTextForState(state) {
  if (!state || state.volume === 100) return '';
  return String(Math.round(state.volume));
}

function isInjectableUrl(url = '') {
  return /^https?:/i.test(url);
}

function hostOf(url = '') {
  if (!isInjectableUrl(url)) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

async function getTabHost(tabId) {
  try {
    const tab = await browser.tabs.get(tabId);
    return hostOf(tab.url);
  } catch {
    return null;
  }
}

// Called when a tab loads a page. Applies the remembered setting when the
// tab arrives on a remembered site, and drops it when the tab leaves.
function applySiteMemory(tabId, url) {
  const host = hostOf(url);
  if (tabHost.has(tabId) && tabHost.get(tabId) === host) return;
  tabHost.set(tabId, host);
  saveSession();

  const saved = host && siteSettings[host];
  if (saved) {
    tabState.set(tabId, normalizeState(saved));
    tabsFollowingSite.add(tabId);
  } else if (tabsFollowingSite.has(tabId)) {
    tabState.set(tabId, { ...DEFAULT_STATE });
    tabsFollowingSite.delete(tabId);
  } else {
    return;
  }
  updateBadge(tabId);
}

async function ensureContentScript(tabId) {
  // content.js guards against double-injection itself.
  try {
    await browser.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] });
  } catch {}
}

async function updateBadge(tabId) {
  if (typeof tabId !== 'number') {
    const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
    tabId = activeTab && activeTab.id;
  }
  if (typeof tabId !== 'number') return;

  const state = stateOf(tabId);
  try {
    await browser.action.setBadgeBackgroundColor({ tabId, color: '#d96a45' });
    if (browser.action.setBadgeTextColor) {
      await browser.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    }
    await browser.action.setBadgeText({ tabId, text: getBadgeTextForState(state) });
  } catch {
    // The tab closed in the meantime.
  }
}

async function saveTabState(tabId, input) {
  await ready;
  const previous = stateOf(tabId);
  const next = normalizeState(input);
  tabState.set(tabId, next);
  saveSession();
  if (next.volume !== previous.volume) updateBadge(tabId);

  const host = await getTabHost(tabId);
  if (host && siteSettings[host]) {
    siteSettings[host] = next;
    tabHost.set(tabId, host);
    tabsFollowingSite.add(tabId);
    saveSession();
    persistSiteSettings();
  }
  return { ok: true };
}

async function getSiteMemory(tabId) {
  await ready;
  const host = await getTabHost(tabId);
  return { host, remembered: Boolean(host && siteSettings[host]) };
}

async function setSiteMemory(tabId, enabled) {
  await ready;
  const host = await getTabHost(tabId);
  if (!host) return { host: null, remembered: false };

  if (enabled) {
    siteSettings[host] = normalizeState(stateOf(tabId));
    tabHost.set(tabId, host);
    tabsFollowingSite.add(tabId);
  } else {
    delete siteSettings[host];
    // Other tabs on this site keep their current volume for now.
    for (const [id, seenHost] of tabHost) {
      if (seenHost === host) tabsFollowingSite.delete(id);
    }
  }
  saveSession();
  persistSiteSettings();
  return { host, remembered: Boolean(enabled) };
}

browser.runtime.onMessage.addListener((message = {}, sender = {}) => {
  if (message.type === 'GET_TAB_AUDIO_STATE') {
    const tabId = getMessageTabId(message, sender);
    if (typeof tabId !== 'number') return Promise.resolve({ ...DEFAULT_STATE });
    return ready.then(() => {
      // A page asking for its state has just loaded: apply site memory now
      // in case it hasn't been applied yet (for example right after startup).
      if (sender.tab && sender.tab.url) applySiteMemory(tabId, sender.tab.url);
      return stateOf(tabId);
    });
  }

  if (message.type === 'SAVE_TAB_AUDIO_STATE') {
    const tabId = getMessageTabId(message, sender);
    if (typeof tabId !== 'number') return Promise.resolve({ ok: false });
    return saveTabState(tabId, message);
  }

  if (message.type === 'GET_SITE_MEMORY') {
    if (typeof message.tabId !== 'number') return Promise.resolve({ host: null, remembered: false });
    return getSiteMemory(message.tabId);
  }

  if (message.type === 'SET_SITE_MEMORY') {
    if (typeof message.tabId !== 'number') return Promise.resolve({ host: null, remembered: false });
    return setSiteMemory(message.tabId, message.enabled === true);
  }

  if (message.type === 'LIST_CHANGED_TABS') {
    return ready.then(() => browser.tabs.query({})).then((tabs) => ({
      items: tabs
        .map((tab) => ({
          tabId: tab.id,
          title: tab.title,
          url: tab.url,
          favIconUrl: tab.favIconUrl,
          audible: tab.audible,
          ...stateOf(tab.id)
        }))
        .filter(isChanged)
    }));
  }

  return undefined;
});

// Listeners are added at the top level so that their events wake this page.
browser.tabs.onActivated.addListener(({ tabId }) => ready.then(() => updateBadge(tabId)));

function onTabUpdated(tabId, changeInfo, tab) {
  if (changeInfo.url) ready.then(() => applySiteMemory(tabId, changeInfo.url));
  // Firefox clears a tab's badge when it loads a page; set it again.
  if (changeInfo.status === 'complete' && tab && isInjectableUrl(tab.url)) ready.then(() => updateBadge(tabId));
}
// Only page loads matter here, so title or sound changes don't wake this page.
try {
  browser.tabs.onUpdated.addListener(onTabUpdated, { properties: ['status', 'url'] });
} catch {
  browser.tabs.onUpdated.addListener(onTabUpdated);
}

browser.tabs.onRemoved.addListener((tabId) => ready.then(() => {
  forgetTab(tabId);
  saveSession();
  return updateBadge();
}));

browser.runtime.onInstalled.addListener(async () => {
  const tabs = await browser.tabs.query({});
  for (const tab of tabs) {
    if (tab.id && isInjectableUrl(tab.url)) ensureContentScript(tab.id);
  }
});

if (browser.runtime.onSuspend) browser.runtime.onSuspend.addListener(flushWrites);
