async function getActiveTab() {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

function shortUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url || '';
  }
}

let liveUpdateTimer = null;
let refreshTimer = null;
let currentActiveTabId = null;
let currentState = null;
let canControlActiveTab = true;
// True when the page only allows plain volume control (media from another
// origin), so boost above 100% and effects can't be applied.
let activeTabLimited = false;

function scheduleLiveUpdate(callback) {
  clearTimeout(liveUpdateTimer);
  // 16ms re-injected content.js + queried all tabs on every tick during
  // a slider drag. 80ms is still fluid but ~5x less IPC.
  liveUpdateTimer = setTimeout(callback, 80);
}

function scheduleChangedTabsRefresh(activeTabId, delay = 600) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refreshChangedTabs(activeTabId).catch(() => {}), delay);
}

// Inject at most once: ping first, only executeScript if no listener yet.
// The old code called executeScript on EVERY slider tick, stacking a new
// MutationObserver + message listener + AudioContext per tick.
async function ensureContentScript(tabId) {
  try {
    await browser.tabs.sendMessage(tabId, { type: 'PING' });
    return;
  } catch {}
  try {
    await browser.tabs.executeScript(tabId, { file: 'content.js', allFrames: true, runAt: 'document_idle' });
  } catch {}
}

function isInjectableUrl(url = '') {
  return /^https?:/i.test(url);
}

async function sendAudioState(tabId, state) {
  if (!canControlActiveTab) throw new Error('Unsupported tab');
  await ensureContentScript(tabId);
  const result = await browser.tabs.sendMessage(tabId, { type: 'SET_AUDIO_STATE', ...state });
  await browser.runtime.sendMessage({ type: 'SAVE_TAB_AUDIO_STATE', tabId, ...state });
  return { limited: Boolean(result && result.limited) };
}

const LEVEL_LABELS = { muted: 'Muted', lowered: 'Lowered', normal: 'Normal', boosted: 'Boosted' };

function volumeLevel(volume) {
  if (volume === 0) return 'muted';
  if (volume < 100) return 'lowered';
  if (volume === 100) return 'normal';
  return 'boosted';
}

const LIMITED_HINT = 'This page only allows volume up to 100%, so boost and effects have no effect here.';

function updateStatus(volume) {
  const level = volumeLevel(volume);
  document.getElementById('now').dataset.level = level;
  const status = document.getElementById('status');
  status.textContent = activeTabLimited ? 'Limited' : LEVEL_LABELS[level];
  status.title = activeTabLimited ? LIMITED_HINT : '';
  status.classList.toggle('is-limited', activeTabLimited);
}

function showVolumeValue(volume) {
  const value = document.getElementById('value');
  value.textContent = String(volume);
  value.classList.remove('is-message');
  document.getElementById('unit').hidden = false;
}

function showValueMessage(message) {
  const value = document.getElementById('value');
  value.textContent = message;
  value.classList.add('is-message');
  document.getElementById('unit').hidden = true;
}

function showActiveSite(tab) {
  const icon = document.getElementById('siteIcon');
  const name = document.getElementById('siteName');
  icon.addEventListener('error', () => { icon.src = FALLBACK_FAVICON; }, { once: true });
  icon.src = safeFaviconSrc(tab.favIconUrl);
  name.textContent = isInjectableUrl(tab.url) ? shortUrl(tab.url) : (tab.title || 'This page');
  name.title = tab.title || '';
}

function setUnsupportedState(url) {
  canControlActiveTab = false;
  showValueMessage('Unavailable');
  document.getElementById('now').dataset.level = 'unavailable';
  document.getElementById('status').textContent = isInjectableUrl(url) ? 'Inactive' : 'Unsupported';
  document.getElementById('volume').disabled = true;
  for (const node of document.querySelectorAll('button')) node.disabled = true;
}

function createIconBase() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function createResetIcon() {
  const svg = createIconBase();
  const path1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path1.setAttribute('d', 'M3 12a9 9 0 1 0 3-6.7');
  const path2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path2.setAttribute('d', 'M3 3v6h6');
  svg.appendChild(path1);
  svg.appendChild(path2);
  return svg;
}

function createMuteIcon() {
  const svg = createIconBase();
  const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  polygon.setAttribute('points', '11 5 6 9 2 9 2 15 6 15 11 19 11 5');
  const line1 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line1.setAttribute('x1', '23');
  line1.setAttribute('y1', '9');
  line1.setAttribute('x2', '17');
  line1.setAttribute('y2', '15');
  const line2 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line2.setAttribute('x1', '17');
  line2.setAttribute('y1', '9');
  line2.setAttribute('x2', '23');
  line2.setAttribute('y2', '15');
  svg.appendChild(polygon);
  svg.appendChild(line1);
  svg.appendChild(line2);
  return svg;
}

function createUnmuteIcon() {
  const svg = createIconBase();
  const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  polygon.setAttribute('points', '11 5 6 9 2 9 2 15 6 15 11 19 11 5');
  const wave1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  wave1.setAttribute('d', 'M15.5 8.5a5 5 0 0 1 0 7');
  const wave2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  wave2.setAttribute('d', 'M19 5a10 10 0 0 1 0 14');
  svg.appendChild(polygon);
  svg.appendChild(wave1);
  svg.appendChild(wave2);
  return svg;
}

// Mute keeps the effects and remembers the volume; unmute brings it back.
function toggledMute(state) {
  if (state.volume > 0) return { ...state, volume: 0, restoreVolume: state.volume };
  const { restoreVolume, ...rest } = state;
  return { ...rest, volume: restoreVolume || 100 };
}

function setMuteButton(button, muted, { mini = false } = {}) {
  button.replaceChildren(muted ? createUnmuteIcon() : createMuteIcon());
  button.classList.toggle('is-muted', muted);
  button.title = muted ? 'Unmute' : 'Mute';
  if (mini) button.setAttribute('aria-label', muted ? 'Unmute this tab' : 'Mute this tab');
  else button.setAttribute('aria-label', muted ? 'Unmute current tab' : 'Mute current tab');
}

function setRememberButton({ host, remembered }) {
  const button = document.getElementById('remember');
  const site = host || 'this site';
  button.setAttribute('aria-pressed', String(remembered));
  button.title = remembered ? `Remembered for ${site}. Click to forget.` : `Remember for ${site}`;
  button.setAttribute('aria-label', remembered ? `Forget volume for ${site}` : `Remember volume for ${site}`);
}

function getCurrentTheme() {
  const explicit = document.documentElement.getAttribute('data-theme');
  if (explicit === 'dark' || explicit === 'light') return explicit;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const toggle = document.getElementById('themeToggle');
  if (toggle) {
    toggle.checked = theme === 'dark';
    toggle.setAttribute('aria-label', theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
  }
}

function enableThemeAnimation() {
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add('theme-animate')));
}

async function initTheme() {
  let theme = getCurrentTheme();
  try {
    const stored = await browser.storage.local.get('theme');
    if (stored.theme === 'dark' || stored.theme === 'light') theme = stored.theme;
  } catch {}
  applyTheme(theme);
}

function effectLabel(value) {
  if (value >= 100) return 'High';
  if (value >= 65) return 'Medium';
  if (value >= 35) return 'Low';
  return 'Off';
}

function updateEffectButtons(state) {
  for (const button of document.querySelectorAll('.effect-preset')) {
    const effect = button.dataset.effect;
    const value = Number(button.dataset.value);
    const current = effect === 'voice' ? state.voiceBoost : state.bassBoost;
    button.classList.toggle('is-active', value === current);
    button.setAttribute('aria-pressed', String(value === current));
  }
}

function updateVolumeControls(volume) {
  const slider = document.getElementById('volume');
  slider.value = String(volume);
  slider.style.setProperty('--volume-progress', `${volume / 5}%`);
  for (const button of document.querySelectorAll('.preset')) {
    const active = Number(button.dataset.volume) === volume;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function updateEffectsView(state) {
  setMuteButton(document.getElementById('mute'), state.volume === 0);
  showVolumeValue(state.volume);
  updateVolumeControls(state.volume);
  updateEffectButtons(state);
  updateStatus(state.volume);
}

const FALLBACK_FAVICON = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 18 18%22%3E%3Crect width=%2218%22 height=%2218%22 rx=%224%22 fill=%22%23d9d5ce%22/%3E%3Cpath d=%22M5 9h8M9 5v8%22 stroke=%22%23706c63%22 stroke-width=%221.5%22 stroke-linecap=%22round%22/%3E%3C/svg%3E';

function safeFaviconSrc(url) {
  return typeof url === 'string' && /^(?:https?:|data:image\/)/i.test(url) ? url : FALLBACK_FAVICON;
}

function createMetaItem(text, className) {
  const item = document.createElement('span');
  item.className = className ? `meta-item ${className}` : 'meta-item';
  item.textContent = text;
  return item;
}

function createPlayingIndicator() {
  const indicator = document.createElement('span');
  indicator.className = 'meta-item eq';
  indicator.title = 'Playing';
  indicator.setAttribute('role', 'img');
  indicator.setAttribute('aria-label', 'Playing');
  for (let i = 0; i < 3; i++) indicator.appendChild(document.createElement('i'));
  return indicator;
}

async function setChangedTabState(tabId, state, activeTabId) {
  await browser.runtime.sendMessage({ type: 'SAVE_TAB_AUDIO_STATE', tabId, ...state });
  await ensureContentScript(tabId);
  let result;
  try {
    result = await browser.tabs.sendMessage(tabId, { type: 'SET_AUDIO_STATE', ...state });
  } catch {}
  if (tabId === currentActiveTabId) {
    currentState = state;
    // The page says whether the new state is limited, as for the main controls.
    activeTabLimited = Boolean(result && result.limited);
    updateEffectsView(state);
  }
  await refreshChangedTabs(activeTabId);
}

async function refreshChangedTabs(activeTabId) {
  const list = document.getElementById('changedTabs');
  const count = document.getElementById('count');
  const { items = [] } = await browser.runtime.sendMessage({ type: 'LIST_CHANGED_TABS' });
  count.textContent = String(items.length);
  list.replaceChildren();

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    const emptyTitle = document.createElement('div');
    emptyTitle.className = 'empty-title';
    emptyTitle.textContent = 'No tabs changed yet';
    const emptyHint = document.createElement('div');
    emptyHint.className = 'empty-hint';
    emptyHint.textContent = 'Tabs you adjust will show up here.';
    empty.appendChild(emptyTitle);
    empty.appendChild(emptyHint);
    list.appendChild(empty);
    return;
  }

  const itemStates = new Map();
  for (const item of items) {
    itemStates.set(item.tabId, {
      volume: item.volume,
      voiceBoost: item.voiceBoost,
      bassBoost: item.bassBoost,
      restoreVolume: item.restoreVolume
    });
    const isCurrent = item.tabId === activeTabId;
    const row = document.createElement('div');
    row.className = isCurrent ? 'tab-item is-current' : 'tab-item';

    const open = document.createElement('button');
    open.className = 'tab-open';
    open.type = 'button';
    open.dataset.openTab = String(item.tabId);
    open.title = item.title || 'Untitled tab';
    open.setAttribute('aria-label', `Switch to ${item.title || 'Untitled tab'}${isCurrent ? ' (current tab)' : ''}`);

    const favicon = document.createElement('img');
    favicon.className = 'tab-favicon';
    favicon.alt = '';
    favicon.referrerPolicy = 'no-referrer';
    favicon.addEventListener('error', () => { favicon.src = FALLBACK_FAVICON; }, { once: true });
    favicon.src = safeFaviconSrc(item.favIconUrl);

    const text = document.createElement('span');
    text.className = 'tab-text';

    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = item.title || 'Untitled tab';

    const meta = document.createElement('span');
    meta.className = 'tab-meta';
    meta.appendChild(createMetaItem(shortUrl(item.url), 'meta-host'));
    const volume = createMetaItem(`${item.volume}%`, 'meta-volume');
    volume.dataset.level = volumeLevel(item.volume);
    meta.appendChild(volume);
    if (item.voiceBoost) meta.appendChild(createMetaItem(`Voice ${effectLabel(item.voiceBoost)}`));
    if (item.bassBoost) meta.appendChild(createMetaItem(`Bass ${effectLabel(item.bassBoost)}`));
    if (item.audible) meta.appendChild(createPlayingIndicator());

    text.appendChild(title);
    text.appendChild(meta);
    open.appendChild(favicon);
    open.appendChild(text);

    const actions = document.createElement('div');
    actions.className = 'mini-actions';

    const muteButton = document.createElement('button');
    muteButton.className = 'mini-btn mini-danger';
    muteButton.type = 'button';
    muteButton.dataset.muteTab = String(item.tabId);
    setMuteButton(muteButton, item.volume === 0, { mini: true });

    const resetButton = document.createElement('button');
    resetButton.className = 'mini-btn';
    resetButton.type = 'button';
    resetButton.dataset.resetTab = String(item.tabId);
    resetButton.setAttribute('aria-label', 'Reset volume and effects for this tab');
    resetButton.title = 'Reset volume and effects';
    resetButton.appendChild(createResetIcon());

    actions.appendChild(muteButton);
    actions.appendChild(resetButton);
    row.appendChild(open);
    row.appendChild(actions);
    list.appendChild(row);
  }

  for (const node of list.querySelectorAll('[data-open-tab]')) {
    node.addEventListener('click', async () => {
      const tab = await browser.tabs.update(Number(node.dataset.openTab), { active: true });
      // Activating a tab doesn't focus its window, so bring the window
      // forward too. Firefox for Android has no windows API.
      if (tab && browser.windows) {
        try {
          await browser.windows.update(tab.windowId, { focused: true });
        } catch {}
      }
      window.close();
    });
  }

  for (const node of list.querySelectorAll('[data-mute-tab]')) {
    node.addEventListener('click', async (event) => {
      event.stopPropagation();
      const tabId = Number(node.dataset.muteTab);
      await setChangedTabState(tabId, toggledMute(itemStates.get(tabId)), activeTabId);
    });
  }

  for (const node of list.querySelectorAll('[data-reset-tab]')) {
    node.addEventListener('click', async (event) => {
      event.stopPropagation();
      const tabId = Number(node.dataset.resetTab);
      const next = { volume: 100, voiceBoost: 0, bassBoost: 0 };
      await setChangedTabState(tabId, next, activeTabId);
    });
  }
}

(async function init() {
  await initTheme();
  enableThemeAnimation();

  const slider = document.getElementById('volume');
  const effectButtons = [...document.querySelectorAll('.effect-preset')];
  const reset = document.getElementById('reset');
  const mute = document.getElementById('mute');
  const remember = document.getElementById('remember');
  const presets = [...document.querySelectorAll('.preset')];
  const themeToggle = document.getElementById('themeToggle');

  if (themeToggle) {
    themeToggle.addEventListener('change', async () => {
      const nextTheme = themeToggle.checked ? 'dark' : 'light';
      applyTheme(nextTheme);
      try { await browser.storage.local.set({ theme: nextTheme }); } catch {}
    });
  }

  const tab = await getActiveTab();
  if (!tab || !tab.id) return;
  currentActiveTabId = tab.id;
  showActiveSite(tab);

  if (!isInjectableUrl(tab.url)) {
    setUnsupportedState(tab.url);
    await refreshChangedTabs(tab.id);
    return;
  }

  currentState = await browser.runtime.sendMessage({ type: 'GET_TAB_AUDIO_STATE', tabId: tab.id });
  updateEffectsView(currentState);
  await refreshChangedTabs(tab.id);

  // Ask the page (any frame) whether boost and effects are limited there.
  browser.tabs.sendMessage(tab.id, { type: 'GET_LIMITED' }).then((result) => {
    activeTabLimited = Boolean(result && result.limited);
    updateStatus(currentState.volume);
  }).catch(() => {});

  const siteMemoryShown = browser.runtime.sendMessage({ type: 'GET_SITE_MEMORY', tabId: tab.id })
    .then(setRememberButton)
    .catch(() => {});

  async function updateState(patch, { refresh = true } = {}) {
    const next = {
      volume: Number(slider.value),
      voiceBoost: currentState.voiceBoost,
      bassBoost: currentState.bassBoost,
      restoreVolume: currentState.restoreVolume,
      ...patch
    };
    if (next.volume !== 0 || !Number.isFinite(next.restoreVolume)) delete next.restoreVolume;
    currentState = next;
    updateEffectsView(next);
    try {
      const { limited } = await sendAudioState(tab.id, next);
      activeTabLimited = limited;
      updateStatus(currentState.volume);
      // tabs.query + full list rebuild on every 16ms tick was a major
      // source of popup jank. Refresh immediately only for discrete
      // actions; live slider drags use a debounced refresh instead.
      if (refresh) await refreshChangedTabs(tab.id);
      else scheduleChangedTabsRefresh(tab.id);
    } catch {
      showValueMessage('Reload tab');
    }
  }

  slider.addEventListener('input', () => {
    const volume = Number(slider.value);
    showVolumeValue(volume);
    updateVolumeControls(volume);
    updateStatus(volume);
    scheduleLiveUpdate(() => updateState({ volume }, { refresh: false }));
  });

  slider.addEventListener('change', () => {
    // The final value is sent right away, so drop the pending live tick
    // and debounced refresh instead of sending the same state twice.
    clearTimeout(liveUpdateTimer);
    clearTimeout(refreshTimer);
    updateState({ volume: Number(slider.value) }, { refresh: true });
  });

  for (const button of effectButtons) {
    button.addEventListener('click', () => {
      const value = Number(button.dataset.value);
      if (button.dataset.effect === 'voice') updateState({ voiceBoost: value });
      else updateState({ bassBoost: value });
    });
  }

  reset.addEventListener('click', () => updateState({ volume: 100, voiceBoost: 0, bassBoost: 0 }));
  mute.addEventListener('click', () => updateState(toggledMute(currentState)));

  remember.addEventListener('click', async () => {
    // A click right after the popup opens must toggle from the site's real
    // state, not from the button's default.
    await siteMemoryShown;
    const enabled = remember.getAttribute('aria-pressed') !== 'true';
    try {
      setRememberButton(await browser.runtime.sendMessage({ type: 'SET_SITE_MEMORY', tabId: tab.id, enabled }));
    } catch {}
  });

  for (const button of presets) {
    button.addEventListener('click', () => updateState({ volume: Number(button.dataset.volume) }));
  }
})();
