/*
 * FoxMCP Firefox Extension - Background Script
 * Copyright (c) 2024 FoxMCP Project
 * Licensed under the MIT License - see LICENSE file for details
 */

// SINGLE CONNECTION CONSTRAINT: Only one WebSocket connection to MCP server allowed
let websocket = null;
let isConnected = false;
const EXTENSION_VERSION = browser.runtime.getManifest().version;
let serverVersion = null;
// Supported and enforced contract; pairing tests keep it aligned with the server.
const PROTOCOL_VERSION = 3;
let connectionError = null;
const requestSockets = new Map();


// Debug logging configuration - set to true to send extension logs to server
const ENABLE_DEBUG_LOGGING_TO_SERVER = false;

// Enhanced console logging that sends to server when available
if (ENABLE_DEBUG_LOGGING_TO_SERVER) {
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;

  // Buffer to store logs before WebSocket connection is established
  let logBuffer = [];

  function createLogMessage(level, args) {
    return {
      id: `debug_${Date.now()}`,
      type: "debug_log",
      action: "extension.debug",
      data: {
        level: level,
        message: args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : String(arg)).join(' '),
        timestamp: new Date().toISOString()
      }
    };
  }

  function sendLogMessage(logMessage) {
    if (websocket && websocket.readyState === WebSocket.OPEN) {
      try {
        websocket.send(JSON.stringify(logMessage));
        return true;
      } catch (e) {
        // Ignore errors sending debug logs
      }
    }
    return false;
  }

  function flushLogBuffer() {
    if (logBuffer.length > 0 && websocket && websocket.readyState === WebSocket.OPEN) {
      const bufferedLogs = [...logBuffer];
      logBuffer = [];
      bufferedLogs.forEach(logMessage => {
        sendLogMessage(logMessage);
      });
    }
  }

  function enhancedLog(...args) {
    // Always log to console
    originalConsoleLog(...args);

    const logMessage = createLogMessage("log", args);

    // Try to send immediately, otherwise buffer it
    if (!sendLogMessage(logMessage)) {
      logBuffer.push(logMessage);
      // Keep buffer size reasonable
      if (logBuffer.length > 100) {
        logBuffer = logBuffer.slice(-50);
      }
    }
  }

  function enhancedError(...args) {
    // Always log to console
    originalConsoleError(...args);

    const logMessage = createLogMessage("error", args);

    // Try to send immediately, otherwise buffer it
    if (!sendLogMessage(logMessage)) {
      logBuffer.push(logMessage);
      // Keep buffer size reasonable
      if (logBuffer.length > 100) {
        logBuffer = logBuffer.slice(-50);
      }
    }
  }

  // Replace console methods with enhanced versions
  console.log = enhancedLog;
  console.error = enhancedError;

  // Export flush function to be called when WebSocket connects
  window.flushDebugLogBuffer = flushLogBuffer;
}

let CONFIG = {...FoxMCPConfig.defaults};
let configuredConfig = {...FoxMCPConfig.defaults};
let hasTestOverrides = false;
let initialized = false;
let configError = null;
let connectionState = 'initializing';
let retryAttempts = 0;
let reconnectTimer = null;
let reconnectEpoch = 0;
let nextRetryAt = null;

// All storage reads/writes and initialization share this queue. In particular,
// our own storage.onChanged event cannot apply a stale configuration later.
let configurationQueue = Promise.resolve();
function serializeConfiguration(task) {
  const result = configurationQueue.then(task);
  configurationQueue = result.catch(error => console.error('Configuration operation failed:', error));
  return result;
}

function cancelReconnect() {
  if (reconnectTimer !== null) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  nextRetryAt = null;
  reconnectEpoch++;
}

function connectToMCPServer() {
  if (!initialized || configError) return;
  cancelReconnect();
  try {
    // IMPORTANT: Only one WebSocket connection is allowed at a time
    // Disconnect any existing connection first to prevent multiple connections
    if (websocket && websocket.readyState !== WebSocket.CLOSED) {
      console.log('🔌 Disconnecting existing connection before creating new one');
      disconnect();
    }

    // Compute WebSocket URL dynamically using current config
    const WS_URL = FoxMCPConfig.socketUrl(CONFIG);
    console.log(`🔗 Connecting to ${WS_URL} (attempt ${retryAttempts + 1})`);

    connectionState = 'connecting';
    const socket = new WebSocket(WS_URL);
    websocket = socket;
    serverVersion = null;

    socket.onopen = () => {
      if (websocket !== socket) return;
      socket.send(JSON.stringify({ type: 'hello', data: { version: EXTENSION_VERSION, protocol_version: PROTOCOL_VERSION } }));
      isConnected = false; // Wait for the server to register this profile.
      connectionError = null;

      // Flush any buffered debug logs
      if (typeof window.flushDebugLogBuffer === 'function') {
        window.flushDebugLogBuffer();
      }
    };

    socket.onmessage = async (event) => {
      if (websocket !== socket) return;
      // Test debug message right when we receive a message
      console.log('📨 Extension received message from server');
      try {
        await handleMessage(JSON.parse(event.data), socket);
      } catch (error) {
        console.error('Error handling server message:', error);
      }
    };

    socket.onclose = (event) => {
      // Deliberate disconnects invalidate the socket first. Late close events
      // must not schedule another retry or clear the next socket's monitors.
      if (websocket !== socket) {
        return;
      }

      console.log('Disconnected from MCP server');
      websocket = null;
      isConnected = false;
      serverVersion = null;
      connectionState = 'disconnected';
      clearAllMonitors('the connection to the server dropped');
      scriptConsent.disconnected();
      requestSockets.clear();
      if (event.code === 1008) {
        connectionError = event.reason || 'Incompatible FoxMCP connection; update extension and server.';
        connectionState = 'protocol_error';
        console.error(connectionError);
        return;
      }
      scheduleReconnect();
    };

    socket.onerror = (error) => {
      if (websocket === socket) console.error('WebSocket error:', error);
    };
  } catch (error) {
    console.error('Failed to connect to MCP server:', error);
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  cancelReconnect();
  if (!initialized || configError || websocket || isConnected) return;
  const epoch = reconnectEpoch;
  connectionState = 'waiting_retry';
  nextRetryAt = Date.now() + CONFIG.retryInterval;
  reconnectTimer = setTimeout(() => {
    if (epoch !== reconnectEpoch) return;
    reconnectTimer = null;
    nextRetryAt = null;
    retryAttempts++;
    connectToMCPServer();
  }, CONFIG.retryInterval);
}

// Consent belongs to this extension instance, never to the page or MCP client.
class ScriptConsentGate {
  constructor() {
    this.enabled = false;
    this.requested = false;
    this.transition = null;
    this.decisions = new Map();
    this.jobs = new Map();
    this.current = null;
    this.pumping = false;
    this.sequence = 0;
    browser.tabs?.onRemoved?.addListener(tabId => this.invalidate(tabId));
    browser.tabs?.onUpdated?.addListener((tabId, change, tab) => {
      if (change.url) {
        const origin = this.origin(change.url);
        const decision = this.decisions.get(tabId);
        if (decision && decision.origin !== origin) this.decisions.delete(tabId);
        for (const job of [...this.jobs.values()]) {
          // Deferred/preparing jobs still retain their original target. Only
          // jobs admitted with consent disabled bypass origin enforcement.
          if (job.gated !== false && job.tabId === tabId &&
              job.origin !== undefined && job.origin !== origin) {
            this.cancel(job.id, 'Target origin changed', 'SCRIPT_TARGET_CHANGED');
          }
        }
      }
      const item = this.current;
      if (item?.tabId === tabId && (change.status === 'complete' ||
          (change.url && tab?.status === 'complete'))) {
        this.present(item);
      }
    });
    browser.windows?.onFocusChanged?.addListener(() => {
      if (this.current?.waitingForVisibility) this.present(this.current);
    });
    browser.tabs?.onActivated?.addListener(({tabId}) => {
      if (this.current?.tabId === tabId && this.current.waitingForVisibility) this.present(this.current);
    });
  }

  origin(url) {
    try {
      const value = new URL(url).origin;
      return value === 'null' ? null : value;
    } catch (_) { return null; }
  }

  error(message, code = 'SCRIPT_CONSENT_CANCELLED') {
    return Object.assign(new Error(message), {code});
  }

  configure(enabled) {
    this.requested = enabled;
    if (enabled === this.enabled) {
      this.transition = null;
      for (const job of this.jobs.values()) job.deferred = false;
    } else if ([...this.jobs.values()].some(job => !job.deferred)) {
      this.transition = enabled;
    } else {
      this.apply(enabled);
    }
    this.pump();
  }

  apply(enabled) {
    this.enabled = enabled;
    this.transition = null;
    this.decisions.clear();
    for (const job of this.jobs.values()) job.deferred = false;
  }

  advance() {
    if (this.transition !== null && ![...this.jobs.values()].some(job => !job.deferred)) {
      this.apply(this.transition);
    }
    this.pump();
  }

  hasStrictDirective(script) {
    const trivia = /^(?:\s+|\/\/[^\r\n]*(?:[\r\n]|$)|\/\*[\s\S]*?\*\/)*/;
    let rest = script;
    while (true) {
      rest = rest.slice(rest.match(trivia)[0].length);
      const literal = rest.match(/^(?:"(?:[^"\\\r\n]|\\[\s\S])*"|'(?:[^'\\\r\n]|\\[\s\S])*')/);
      if (!literal) return false;
      const tail = rest.slice(literal[0].length);
      const space = tail.match(trivia)[0];
      const next = tail.slice(space.length);
      const terminated = !next || next[0] === ';' ||
        (/[\r\n]/.test(space) && !/^(?:[\[.(+`\-/*%<>=&|?:,]|in\b|instanceof\b)/.test(next));
      if (!terminated) return false;
      if (literal[0] === '"use strict"' || literal[0] === "'use strict'") return true;
      rest = next[0] === ';' ? next.slice(1) : next;
    }
  }

  async run(id, tabId, script, {deadline = null} = {}) {
    if (deadline !== null && !Number.isFinite(deadline)) {
      throw this.error('Script deadline must be finite', 'INVALID_PARAMETER');
    }
    const job = {id, tabId, state: 'preparing', deferred: this.transition !== null};
    this.jobs.set(id, job);
    try {
      if (deadline !== null) {
        if (deadline <= Date.now()) throw this.error('Script execution timed out', 'WAIT_TIMEOUT');
        // Cancel queued approval/preparation at the same deadline as execution.
        job.executionTimer = setTimeout(() => this.cancel(id,
          'Script execution timed out', 'WAIT_TIMEOUT'), deadline - Date.now());
      }
      const tab = await browser.tabs.get(tabId);
      if (job.cancelled) throw job.cancelled;
      job.origin = this.origin(tab.url);
      job.title = tab.title || tab.url || `Tab ${tabId}`;
      await new Promise((resolve, reject) => {
        job.resolve = resolve;
        job.reject = reject;
        job.state = 'waiting';
        this.pump();
      });
      if (job.cancelled || !requestSockets.has(id)) throw job.cancelled || this.error('Request cancelled');
      job.state = 'executing';
      const live = await browser.tabs.get(tabId);
      if (job.gated && (this.origin(live.url) !== job.origin || job.cancelled)) {
        throw this.error('Target origin changed', 'SCRIPT_TARGET_CHANGED');
      }
      if (job.cancelled || !requestSockets.has(id)) throw job.cancelled || this.error('Request cancelled');
      // Check inside the actual destination document too, closing the navigation
      // race between tabs.get and executeScript. Preserve the script's last value.
      let code = job.gated
        ? `${this.hasStrictDirective(script) ? '"use strict";\n' : ''}if (this.location.origin !== ${JSON.stringify(job.origin)}) { throw new Error('FoxMCP target origin changed'); }\n${script}`
        : script;
      if (deadline !== null) {
        if (deadline <= Date.now()) throw this.error('Script execution timed out', 'WAIT_TIMEOUT');
        // Bound the promise inside the injected operation too. A background-only
        // race would leave executeScript pending and block later consent changes.
        // Indirect eval preserves the caller's global scope and last script value.
        code = '(async () => { let timer; try { return await Promise.race([' +
          'Promise.resolve().then(() => (0, eval)(' + JSON.stringify(code) + '))' +
          '.then(value => ({value})), new Promise(resolve => {' +
          'timer = setTimeout(() => resolve({timedOut:true}), Math.max(0,' +
          deadline + ' - Date.now())); })]); } finally { clearTimeout(timer); } })()';
      }
      const results = await browser.tabs.executeScript(tabId, {code});
      if (deadline === null) return results;
      if (job.cancelled) throw job.cancelled;
      if (results.some(result => result?.timedOut)) {
        throw this.error('Script execution timed out', 'WAIT_TIMEOUT');
      }
      return results.map(result => result?.value);
    } finally {
      clearTimeout(job.executionTimer);
      this.jobs.delete(id);
      this.advance();
    }
  }

  release(job, allowed) {
    job.state = 'executing';
    if (allowed) job.resolve();
    else job.reject(this.error('Script injection denied for this tab and origin', 'SCRIPT_DENIED'));
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (const job of this.jobs.values()) {
        if (job.state !== 'waiting' || job.deferred) continue;
        job.gated = this.enabled;
        if (!this.enabled) { this.release(job, true); continue; }
        if (!job.origin) {
          job.state = 'rejected';
          job.reject(this.error('Script consent requires a non-opaque origin', 'SCRIPT_TARGET_CHANGED'));
          continue;
        }
        const decision = this.decisions.get(job.tabId);
        if (decision?.origin === job.origin) { this.release(job, decision.allowed); continue; }
        if (this.current) {
          if (this.current.tabId === job.tabId && this.current.origin === job.origin) {
            job.state = 'approval';
            this.current.jobs.add(job);
          }
          continue;
        }
        const item = {token: String(++this.sequence), tabId: job.tabId, origin: job.origin,
          title: job.title, jobs: new Set([job]), deadline: null};
        this.current = item;
        job.state = 'approval';
        try {
          const tab = await browser.tabs.get(item.tabId);
          if (this.current !== item) continue;
          if (this.origin(tab.url) !== item.origin) throw this.error('Target origin changed', 'SCRIPT_TARGET_CHANGED');
          await browser.tabs.update(item.tabId, {active: true});
          if (this.current !== item) continue;
          await browser.windows.update(tab.windowId, {focused: true});
          if (this.current !== item) continue;
          item.deadline = Date.now() + 60000;
          item.timer = setTimeout(() => this.settle(item, this.error(
            'Script approval timed out after 60 seconds', 'SCRIPT_CONSENT_TIMEOUT')), 60000);
          this.badge('!');
          await this.present(item);
        } catch (error) { this.settle(item, error); }
      }
    } finally {
      this.pumping = false;
      // A cancellation may finish the current item during an awaited browser API.
      if (!this.current && [...this.jobs.values()].some(job => job.state === 'waiting' && !job.deferred)) {
        this.pump();
      }
    }
  }

  async present(item, retries = 5) {
    if (this.current !== item || !item.deadline || item.deciding || Date.now() >= item.deadline) return;
    if (item.opening) { item.openAgain = true; return; }
    clearTimeout(item.popupTimer);
    item.opening = true;
    let retry = false, restricted = false;
    try {
      const view = await this.view();
      if (!view || this.current !== item || item.deciding) return;
      if (!view.visible) {
        item.waitingForVisibility = true;
        item.lastPopupError = 'Target tab or window is not yet active';
        retry = true;
        return;
      }
      const tab = await browser.tabs.get(item.tabId);
      if (this.current !== item || item.deciding) return;
      item.title = tab.title || tab.url || item.title;
      await browser.browserAction.openPopup({windowId: tab.windowId});
      item.waitingForVisibility = false;
      item.lastPopupError = null;
    } catch (error) {
      item.lastPopupError = error.message || String(error);
      console.warn('FoxMCP could not open script approval popup; click the ! badge:', error);
      restricted = /user (?:gesture|input)|userinput/i.test(error.message || String(error));
      retry = !restricted;
      item.waitingForVisibility = !restricted;
    } finally {
      item.opening = false;
      retry = !restricted && (retry || item.openAgain);
      item.openAgain = false;
      if (retry && retries > 0 && this.current === item && !item.deciding && Date.now() < item.deadline) {
        item.popupTimer = setTimeout(() => this.present(item, retries - 1), 200);
      }
    }
  }

  badge(text) {
    const result = browser.browserAction?.setBadgeText({text});
    result?.catch(() => {});
  }

  settle(item, error, allowed) {
    if (this.current !== item) return;
    clearTimeout(item.timer);
    clearTimeout(item.popupTimer);
    this.current = null;
    this.badge('');
    if (!error) this.decisions.set(item.tabId, {origin: item.origin, allowed});
    for (const job of item.jobs) {
      if (!this.jobs.has(job.id) || job.cancelled) continue;
      if (error) { job.state = 'rejected'; job.reject(error); }
      else this.release(job, allowed);
    }
    this.pump();
  }

  async view() {
    const item = this.current;
    if (!item || !item.deadline) return null;
    try {
      const tab = await browser.tabs.get(item.tabId);
      const window = await browser.windows.get(tab.windowId);
      if (this.current !== item) return null;
      return {token: item.token, tabId: item.tabId, origin: item.origin, title: item.title,
        deadline: item.deadline, visible: tab.active && window.focused && this.origin(tab.url) === item.origin};
    } catch (_) { return null; }
  }

  async diagnostics() {
    const item = this.current;
    const view = await this.view();
    return {
      implementation: 'visibility-recovery-2026-10-31', enabled: this.enabled,
      pending: !!item, tabId: item?.tabId ?? null,
      remainingMs: item?.deadline ? Math.max(0, item.deadline - Date.now()) : null,
      visible: !!view?.visible, waitingForVisibility: !!item?.waitingForVisibility,
      opening: !!item?.opening, deciding: !!item?.deciding,
      lastPopupError: item?.lastPopupError ?? null,
      popupViews: browser.extension?.getViews?.({type: 'popup'}).length ?? null
    };
  }

  waitForPopupClose() {
    return Promise.all(browser.extension.getViews({type: 'popup'}).map(view => {
      if (view.closed) return;
      return new Promise(resolve => view.addEventListener('unload', resolve, {once: true}));
    }));
  }

  async decide(token, allowed) {
    if (typeof allowed !== 'boolean') throw this.error('Invalid consent decision');
    const validate = async () => {
      const view = await this.view();
      if (!view || view.token !== token || !view.visible || Date.now() >= view.deadline) {
        throw this.error('Approval expired or the target tab is not visible');
      }
      return this.current;
    };
    const item = await validate();
    item.deciding = true;
    clearTimeout(item.popupTimer);
    // Acknowledge first so the popup can close without an unanswered runtime
    // message. Keep the item pending until its document actually unloads.
    this.waitForPopupClose().then(async () => {
      if (await validate() !== item) throw this.error('Approval changed while closing the popup');
      this.settle(item, null, allowed);
    }).catch(error => {
      if (this.current === item) this.settle(item, error);
    });
    return true;
  }

  cancel(id, message = 'Request cancelled', code) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.cancelled = this.error(message, code);
    if (job.reject) job.reject(job.cancelled);
    const item = this.current;
    if (item?.jobs.delete(job) && !item.jobs.size) {
      clearTimeout(item.timer);
      clearTimeout(item.popupTimer);
      this.current = null;
      this.badge('');
    }
    // Cancellation cannot stop JavaScript already dispatched to Firefox. Keep
    // counting it until executeScript settles, so a toggle cannot overtake it.
    if (job.state !== 'executing') this.jobs.delete(id);
    this.advance();
  }

  invalidate(tabId) {
    this.decisions.delete(tabId);
    for (const job of [...this.jobs.values()]) {
      if (job.tabId === tabId) this.cancel(job.id, 'Target tab closed', 'SCRIPT_TARGET_CHANGED');
    }
  }

  disconnected() {
    for (const id of [...this.jobs.keys()]) this.cancel(id, 'Browser connection closed');
  }
}
const scriptConsent = new ScriptConsentGate();

async function loadConfig() {
  const stored = await browser.storage.sync.get(FoxMCPConfig.storageDefaults);
  // Content scripts can access storage.sync. Keep user consent policy in the
  // extension page's own origin storage, which injected page scripts cannot edit.
  stored.scriptConsent = window.localStorage?.getItem('foxmcp.scriptConsent') === 'true';
  // Upgrade previously valid intervals when the supported maximum is reduced.
  if (Number.isInteger(stored.retryInterval) && stored.retryInterval > 30000 && stored.retryInterval <= 60000) {
    await browser.storage.sync.set({retryInterval: 30000});
    stored.retryInterval = 30000;
  }
  configuredConfig = FoxMCPConfig.configured(stored);
  hasTestOverrides = stored.testHostname != null || stored.testPort != null;
  let next;
  try {
    next = FoxMCPConfig.effective(stored);
  } catch (error) {
    configError = error.message;
    initialized = true;
    disconnect();
    connectionState = 'configuration_error';
    return;
  }
  const restart = !initialized || configError || next.hostname !== CONFIG.hostname || next.port !== CONFIG.port;
  const intervalChanged = next.retryInterval !== CONFIG.retryInterval;
  CONFIG = next;
  scriptConsent.configure(next.scriptConsent);
  initialized = true;
  configError = null;
  if (restart) {
    disconnect();
    retryAttempts = 0;
    connectToMCPServer();
  } else if (intervalChanged && reconnectTimer !== null) {
    scheduleReconnect();
  }
}

// Disconnect function
function disconnect() {
  cancelReconnect();
  const oldSocket = websocket;
  websocket = null; // Invalidate callbacks before close(), including synchronous test sockets.
  isConnected = false;
  serverVersion = null;
  connectionState = 'disconnected';
  connectionError = null;
  scriptConsent.disconnected();
  requestSockets.clear();
  if (oldSocket) {
    oldSocket.close();
    clearAllMonitors('the connection to the server was closed');
  }
}

const pendingSettings = new Map();
let settingsTimer = null;
let settingsRevision = 0;
let settingsEpoch = 0;
let settingsTimerRevision = 0;
const settingsGroups = {
  endpoint: {revision: 0, state: 'saved'},
  retryInterval: {revision: 0, state: 'saved'},
  scriptConsent: {revision: 0, state: 'saved'}
};

function getConnectionStatus() {
  return {
    connected: isConnected, state: connectionState, configError,
    extensionVersion: EXTENSION_VERSION, protocolVersion: PROTOCOL_VERSION, serverVersion, retryAttempts,
    connectionError,
    scriptConsent: {enabled: scriptConsent.enabled, requested: scriptConsent.requested,
      pending: scriptConsent.transition !== null},
    config: {...CONFIG}, configuredConfig: {...configuredConfig}, hasTestOverrides,
    activeUrl: websocket ? websocket.url : null,
    retryDelayMs: reconnectTimer === null ? null : CONFIG.retryInterval, nextRetryAt,
    settings: {groups: structuredClone(settingsGroups)}
  };
}

function queueConfigUpdate(group, values) {
  if (!Object.hasOwn(settingsGroups, group)) throw new Error('Unknown settings group');
  const revision = ++settingsRevision;
  pendingSettings.delete(group);
  try {
    const patch = FoxMCPConfig.group(group, values);
    pendingSettings.set(group, {patch, revision});
    settingsGroups[group] = {revision, state: 'pending'};
  } catch (error) {
    settingsGroups[group] = {revision, state: 'error', error: error.message};
  }
  if (settingsTimer !== null) clearTimeout(settingsTimer);
  settingsTimer = null;
  const timerRevision = ++settingsTimerRevision;
  if (pendingSettings.size) {
    const epoch = settingsEpoch;
    settingsTimer = setTimeout(() => {
      if (epoch !== settingsEpoch || timerRevision !== settingsTimerRevision) return;
      settingsTimer = null;
      const updates = new Map(pendingSettings);
      pendingSettings.clear();
      serializeConfiguration(() => saveSettingsUpdates(updates, epoch));
    }, 500);
  }
  return getConnectionStatus();
}

async function saveSettingsUpdates(updates, epoch) {
  const current = [...updates].filter(([group, entry]) =>
    epoch === settingsEpoch && settingsGroups[group].revision === entry.revision);
  if (!current.length) return;
  try {
    const syncPatch = Object.assign({}, ...current.filter(([group]) => group !== 'scriptConsent').map(([, entry]) => entry.patch));
    if (Object.keys(syncPatch).length) await browser.storage.sync.set(syncPatch);
    const consentPatch = current.find(([group]) => group === 'scriptConsent');
    if (consentPatch) window.localStorage.setItem('foxmcp.scriptConsent', String(consentPatch[1].patch.scriptConsent));
    if (epoch !== settingsEpoch) return; // A queued reset supersedes this in-flight write.
    await loadConfig();
    for (const [group, entry] of current) {
      if (settingsGroups[group].revision === entry.revision) settingsGroups[group] = {revision: entry.revision, state: 'saved'};
    }
  } catch (error) {
    for (const [group, entry] of current) {
      if (settingsGroups[group].revision === entry.revision) {
        settingsGroups[group] = {revision: entry.revision, state: 'error', error: `Could not save settings: ${error.message}`};
      }
    }
  }
}

function resetConfig() {
  settingsEpoch++;
  settingsTimerRevision++;
  pendingSettings.clear();
  if (settingsTimer !== null) clearTimeout(settingsTimer);
  settingsTimer = null;
  const revision = ++settingsRevision;
  for (const group of Object.keys(settingsGroups)) settingsGroups[group] = {revision, state: 'pending'};
  const updates = new Map([
    ['endpoint', {revision, patch: FoxMCPConfig.group('endpoint', FoxMCPConfig.defaults)}],
    ['retryInterval', {revision, patch: FoxMCPConfig.group('retryInterval', FoxMCPConfig.defaults)}],
    ['scriptConsent', {revision, patch: FoxMCPConfig.group('scriptConsent', FoxMCPConfig.defaults)}]
  ]);
  const epoch = settingsEpoch;
  return serializeConfiguration(async () => {
    await saveSettingsUpdates(updates, epoch);
    return getConnectionStatus();
  });
}

async function handleMessage(message, socket = websocket) {
  const { id, type, action, data } = message;

  if (type === 'hello') {
    if (!data || data.protocol_version !== PROTOCOL_VERSION) {
      connectionError = 'Incompatible FoxMCP protocol; update the server and extension together.';
      socket.close(1008, connectionError);
      return;
    }
    const version = data && data.version;
    if (typeof version === 'string' && version.length <= 64 && version.trim() === version && /^[0-9]+(?:\.[0-9]+){0,3}$/.test(version)) {
      serverVersion = version;
      if (serverVersion !== EXTENSION_VERSION) {
        console.warn(`FoxMCP version mismatch: extension ${EXTENSION_VERSION}, server ${serverVersion}. Update both together.`);
      }
    }
    return;
  }

  if (type === 'ready') {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    isConnected = true;
    connectionError = null;
    retryAttempts = 0;
    connectionState = 'connected';
    cancelReconnect();
    console.log('Connected to MCP server');
    return;
  }
  if (type !== 'request' || !isConnected) return;
  requestSockets.set(id, socket);

  // Handle ping-pong for connection testing
  if (action === 'ping') {
    sendResponse(id, 'ping', { message: 'pong', timestamp: new Date().toISOString() });
    return;
  }

  // Route actions to appropriate handlers (all are now async)
  switch (action.split('.')[0]) {
    case 'history':
      await handleHistoryAction(id, action, data);
      break;
    case 'containers':
      await handleContainersAction(id, action, data);
      break;
    case 'tabs':
      await handleTabsAction(id, action, data);
      break;
    case 'tabGroups':
      await handleTabGroupsAction(id, action, data);
      break;
    case 'content':
      await handleContentAction(id, action, data);
      break;
    case 'navigation':
      await handleNavigationAction(id, action, data);
      break;
    case 'windows':
      await handleWindowsAction(id, action, data);
      break;
    case 'bookmarks':
      await handleBookmarksAction(id, action, data);
      break;
    case 'requests':
      await handleRequestsAction(id, action, data);
      break;
    case 'test':
      await handleTestAction(id, action, data);
      break;
    default:
      sendError(id, 'UNKNOWN_ACTION', `Unknown action: ${action}`);
  }
}

function sendResponse(id, action, data) {
  const socket = requestSockets.get(id);
  requestSockets.delete(id);
  if (!isConnected || socket !== websocket || socket.readyState !== WebSocket.OPEN) return;

  const message = {
    id,
    type: 'response',
    action,
    data,
    timestamp: new Date().toISOString()
  };

  socket.send(JSON.stringify(message));
}

function sendError(id, code, message, details = {}) {
  const socket = requestSockets.get(id);
  requestSockets.delete(id);
  if (!isConnected || socket !== websocket || socket.readyState !== WebSocket.OPEN) return;

  const errorMessage = {
    id,
    type: 'error',
    action: '',
    data: {
      code,
      message,
      details
    },
    timestamp: new Date().toISOString()
  };

  socket.send(JSON.stringify(errorMessage));
}

function sendDebugLog(message, level = 'log') {
  // Check WebSocket state directly instead of relying on isConnected flag
  if (!websocket || websocket.readyState !== WebSocket.OPEN) return;

  const debugMessage = {
    id: `debug_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
    type: 'debug_log',
    action: 'debug',
    data: {
      level: level,
      message: message,
      timestamp: new Date().toISOString()
    }
  };

  websocket.send(JSON.stringify(debugMessage));
}

// Display and copy the ID of the right-clicked tab, including background tabs.
const TAB_ID_MENU_ID = 'foxmcp-copy-tab-id';

// Firefox does not persist menus for persistent background pages.
browser.menus.create({
  id: TAB_ID_MENU_ID,
  title: 'Tab ID (click to copy)',
  contexts: ['tab'],
  enabled: false
}, () => {
  if (browser.runtime.lastError) {
    console.error('Failed to create tab ID menu:', browser.runtime.lastError.message);
  }
});

browser.menus.onShown.addListener((info, tab) => {
  if (!info.menuIds.includes(TAB_ID_MENU_ID)) return;

  const hasTabId = Number.isInteger(tab?.id) && tab.id >= 0;
  // Dispatch both calls without awaiting, so no menu-instance state is needed.
  browser.menus.update(TAB_ID_MENU_ID, {
    title: hasTabId ? `Tab ID = ${tab.id} (click to copy)` : 'Tab ID unavailable',
    enabled: hasTabId
  }).catch(error => {
    console.error('Failed to update tab ID menu:', error);
  });
  browser.menus.refresh().catch(error => {
    console.error('Failed to refresh tab ID menu:', error);
  });
});

browser.menus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== TAB_ID_MENU_ID || !Number.isInteger(tab?.id) || tab.id < 0) return;

  try {
    await navigator.clipboard.writeText(`tab_id = ${tab.id}`);
  } catch (error) {
    console.error('Failed to copy tab ID:', error);
  }
});

// UI messages use one contract for both pages. Only settings writes are async.
browser.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'getConnectionStatus' || request.type === 'getConnectionStatus') {
    sendResponse(getConnectionStatus());
    return false;
  }
  const uiPage = typeof sender.url === 'string' && ['popup/popup.html', 'options.html'].some(
    path => sender.url === browser.runtime.getURL(path));
  if (['queueConfigUpdate', 'resetConfig', 'getScriptConsent', 'decideScriptConsent'].includes(request.action) && !uiPage) {
    return Promise.reject(new Error('This operation is only available in the FoxMCP extension UI'));
  }
  if (request.action === 'getScriptConsent') return scriptConsent.view();
  if (request.action === 'decideScriptConsent') return scriptConsent.decide(request.token, request.allowed);
  if (request.action === 'queueConfigUpdate') {
    try {
      return Promise.resolve(queueConfigUpdate(request.group, request.config));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  if (request.action === 'resetConfig') return resetConfig();
  return false;
});

// History handlers
async function handleHistoryAction(id, action, data) {
  try {
    switch (action) {
      case 'history.query':
        const historyItems = await browser.history.search({
          text: data.query || '',
          startTime: data.startTime || 0,
          endTime: data.endTime || Date.now(),
          maxResults: data.maxResults || 100
        });
        sendResponse(id, action, { items: historyItems });
        break;

      case 'history.recent':
        const recentItems = await browser.history.search({
          text: '',
          maxResults: data.count || 10
        });
        sendResponse(id, action, { items: recentItems });
        break;

      case 'history.delete_item':
        if (!data.url) {
          sendError(id, 'INVALID_PARAMETER', 'URL is required for history.delete_item');
          return;
        }
        await browser.history.deleteUrl({ url: data.url });
        sendResponse(id, action, { success: true, deletedUrl: data.url });
        break;

      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown history action: ${action}`);
    }
  } catch (error) {
    sendError(id, 'API_ERROR', `History API error: ${error.message}`);
  }
}

// Colours Firefox accepts for a tab group.
const TAB_GROUP_COLORS = ['blue', 'cyan', 'grey', 'green', 'orange', 'pink', 'purple', 'red', 'yellow'];

function isBrowserId(value) {
  return Number.isInteger(value) && value >= 0;
}

// Screen recordings in progress, by recording ID. A recording sends small JPEG captures of one
// tab to a receiver on this machine as it goes and keeps no frames, so nothing grows with its length.
const recordings = new Map();
const pendingRecordingSockets = new Set();
const RECORDING_SEND_TIMEOUT_MS = 10000;

function stopRecordingTimer(recording) {
  if (recording && recording.timer) {
    clearInterval(recording.timer);
    recording.timer = null;
  }
}

function closeRecording(recording) {
  if (!recording) return;
  // Capture the end time once, including when the client has not requested the summary yet.
  recording.ended ??= performance.now();
  recording.closed = true;
  stopRecordingTimer(recording);
  if (recording.socket) {
    try {
      recording.socket.close();
    } catch (error) {
      // Already closed.
    }
    recording.socket = null;
  }
}

// Where frames may be sent: a web server or a websocket on this machine. The extension can
// reach any site, so it does not send the captures of a tab anywhere else.
function recordingTarget(value) {
  let url;
  try {
    url = new URL(value);
  } catch (error) {
    throw new Error('url must be a valid URL');
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
    throw new Error('url must start with http://, https://, ws:// or wss://');
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('url must point to this machine: 127.0.0.1, localhost or [::1]');
  }
  if (url.username || url.password) {
    throw new Error('url must not carry credentials');
  }
  return url;
}

// Optional crop (rect) and scale for a screenshot, so a request can ask for a small part of the
// page instead of all of it. The rect is in CSS pixels from the top-left of the document, not of
// the visible area, so the scroll position does not change what it selects.
//
// The output is the region in CSS pixels times the scale, whatever the display: Firefox's own
// default scale is the device pixel ratio, so a cropped request that gives no scale gets 1. A
// request with neither a rect nor a scale is left to Firefox, as before.
//
// A malformed rect or scale is an error, not a full-size screenshot: the caller
// asked for something smaller and would otherwise not notice it did not get it.
function captureRegionOptions(data) {
  const result = {};
  if (data.rect !== undefined && data.rect !== null) {
    const rect = data.rect;
    if (typeof rect !== 'object' ||
        ![rect.x, rect.y, rect.width, rect.height].every(Number.isInteger)) {
      throw new Error('rect needs integer x, y, width and height');
    }
    if (rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0) {
      throw new Error('rect needs x and y of 0 or more, and width and height above 0');
    }
    result.rect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }
  if (data.scale !== undefined && data.scale !== null) {
    if (!Number.isFinite(data.scale) || data.scale <= 0 || data.scale > 4) {
      throw new Error('scale needs a finite number above 0 and at most 4');
    }
    result.scale = data.scale;
  } else if (result.rect) {
    result.scale = 1;
  }
  return result;
}

// Screenshot control requests always carry a frontend-owned upload grant.
function screenshotUploadUrl(upload) {
  if (!upload || typeof upload.url !== 'string'
      || typeof upload.requestId !== 'string' || !upload.requestId) {
    throw new Error('A screenshot upload grant with url and requestId is required');
  }
  const url = new URL(upload.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port
      || url.username || url.password || url.search || url.hash
      || !/^\/uploads\/[A-Za-z0-9_-]{43}$/.test(url.pathname)) {
    throw new Error('Invalid screenshot upload grant');
  }
  return url;
}

async function openRecordingSocket(recording) {
  if (recording.url.href === websocket?.url) {
    throw new Error('the recording receiver must be separate from the FoxMCP server socket');
  }
  const socket = new WebSocket(recording.url.href);
  recording.socket = socket;
  pendingRecordingSockets.add(socket);
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('the receiver did not accept the connection in time'));
      }, 5000);
      const fail = () => reject(new Error('the receiver did not accept the connection'));
      socket.onopen = resolve;
      socket.onerror = fail;
      socket.onclose = fail;
    });
  } finally {
    clearTimeout(timer);
    pendingRecordingSockets.delete(socket);
    socket.onopen = socket.onerror = socket.onclose = null;
  }
}

function dataUrlToBytes(dataUrl) {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// One frame to the receiver. Over HTTP, a POST of the JPEG with the recording, the frame number
// (from 0) and the time in headers. Over a websocket, a text message holding the same three
// fields as JSON, then a binary message holding the JPEG.
async function sendRecordingFrame(recording, bytes, frame, time) {
  if (recording.socket) {
    if (recording.socket.readyState !== WebSocket.OPEN) {
      throw new Error('the receiver closed the connection');
    }
    recording.socket.send(JSON.stringify({ recording: recording.id, frame, time }));
    recording.socket.send(bytes);
    recording.lastSend = performance.now();
    return;
  }
  // No redirects (a receiver on this machine must not pass the frames on to another host),
  // no cookies, and a time limit, so a receiver that never answers cannot hang a recording.
  const response = await fetch(recording.url.href, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(RECORDING_SEND_TIMEOUT_MS),
    headers: {
      'Content-Type': 'image/jpeg',
      'X-FoxMCP-Recording': recording.id,
      'X-FoxMCP-Frame': String(frame),
      'X-FoxMCP-Time': time
    },
    body: bytes
  });
  if (!response.ok) {
    throw new Error(`the receiver answered HTTP ${response.status}`);
  }
}

async function captureRecordingFrame(recording) {
  const dataUrl = await browser.tabs.captureTab(recording.tabId, recording.options);
  // The recording may have ended while Firefox was capturing the frame.
  if (recording.closed) return;
  await sendRecordingFrame(
    recording, dataUrlToBytes(dataUrl), recording.sent, new Date().toISOString());
  if (!recording.closed) recording.sent++;
}

// One tick of the timer. A tick that finds the previous frame still on its way is skipped, so a
// slow receiver costs frames, not memory.
async function tickRecording(recording) {
  if (recording.closed) return;
  if (recording.busy) {
    recording.skipped++;
    return;
  }
  recording.busy = true;
  try {
    const socket = recording.socket;
    if (socket && socket.readyState !== WebSocket.OPEN) {
      throw new Error('the receiver closed the connection');
    }
    if (socket?.bufferedAmount > 0) {
      if (performance.now() - recording.lastSend >= RECORDING_SEND_TIMEOUT_MS) {
        throw new Error('the receiver did not drain the WebSocket send buffer in time');
      }
      recording.skipped++;
      return;
    }
    await captureRecordingFrame(recording);
  } catch (error) {
    if (recording.closed) return;
    recording.error = error.message;
    // The recording is over: free its socket now, not when someone calls stop.
    closeRecording(recording);
  } finally {
    recording.busy = false;
  }
  if (recording.sent >= recording.maxFrames) {
    closeRecording(recording);
  }
}

// A recording is dropped when its tab closes and when the connection to the server ends
// (see clearAllMonitors).
function clearAllRecordings() {
  for (const recording of recordings.values()) {
    closeRecording(recording);
  }
  recordings.clear();
}

// The two listeners a recording needs are added by the first recording, not when this script
// loads: nothing listens until someone records, and a script that is loaded where these APIs
// are missing (a test with a minimal browser object) still loads.
let recordingListenersAdded = false;

function addRecordingListeners() {
  if (recordingListenersAdded) return;
  recordingListenersAdded = true;
  browser.tabs.onRemoved.addListener(tabId => {
    for (const [recordingId, recording] of recordings) {
      if (recording.tabId !== tabId) continue;
      closeRecording(recording);
      recordings.delete(recordingId);
    }
  });

  // Only strip cookies for the destination of a recording handshake in progress.
  // The tab filter excludes page sockets; the control socket is handled separately.
  browser.webRequest.onBeforeSendHeaders.addListener(
    details => {
      if (details.url === websocket?.url ||
          !Array.from(pendingRecordingSockets).some(socket => socket.url === details.url)) return;
      return {
        requestHeaders: details.requestHeaders.filter(header => header.name.toLowerCase() !== 'cookie')
      };
    },
    { urls: ['ws://*/*', 'wss://*/*'], types: ['websocket'], tabId: -1 },
    ['blocking', 'requestHeaders']
  );
}

async function transferScreenshot(dataUrl, upload, format) {
  const url = screenshotUploadUrl(upload);
  // Firefox's capture API already allocates a data URL. Decode bounded chunks
  // into a Blob so the WebSocket never carries the image or a large byte array.
  const prefix = `data:image/${format};base64,`;
  if (!dataUrl.startsWith(prefix)) throw new Error('Unexpected screenshot format');
  const parts = [];
  const encoded = dataUrl.slice(prefix.length);
  for (let offset = 0; offset < encoded.length; offset += 65536) {
    const decoded = atob(encoded.slice(offset, offset + 65536));
    parts.push(Uint8Array.from(decoded, character => character.charCodeAt(0)));
  }
  const blob = new Blob(parts, {type: `image/${format}`});
  const response = await fetch(url.href, {
    method: 'PUT', body: blob, credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: {'X-FoxMCP-Request-Id': upload.requestId},
    signal: AbortSignal.timeout(110000)
  });
  // The receiver sends 204 only after receiving every byte and closing its
  // staging file. Await this acknowledgement before returning control metadata.
  if (response.status !== 204) throw new Error(`Screenshot upload returned HTTP ${response.status}`);
  return {upload: {requestId: upload.requestId, size: blob.size, type: blob.type}};
}

// The tab group properties a request sets, out of title, color and collapsed
//
// Fields the request leaves out are left out here too, so Firefox keeps the
// group's current value for them. Returns null when a field has the wrong type or
// names a colour Firefox does not offer.
function readGroupProperties(data) {
  const properties = {};
  if (data.title !== undefined) {
    if (typeof data.title !== 'string') return null;
    properties.title = data.title;
  }
  if (data.color !== undefined) {
    if (!TAB_GROUP_COLORS.includes(data.color)) return null;
    properties.color = data.color;
  }
  if (data.collapsed !== undefined) {
    if (typeof data.collapsed !== 'boolean') return null;
    properties.collapsed = data.collapsed;
  }
  return properties;
}

// Cookie-store IDs are opaque identifiers issued by this Firefox profile.
function containerError(code, message, details = {}) {
  return Object.assign(new Error(message), {containerCode: code, details});
}

function requireStoreId(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw containerError('INVALID_PARAMETER', 'cookieStoreId must be a nonempty string');
  }
}

async function queryContainers() {
  if (typeof browser.contextualIdentities?.query !== 'function') {
    throw containerError('UNSUPPORTED_API', 'Firefox contextualIdentities API is unavailable');
  }
  try {
    return await browser.contextualIdentities.query({});
  } catch (error) {
    // Fixed nonlocalized ExtensionError from Gecko's checkAPIEnabled().
    if (error.message === 'Contextual identities are currently disabled') {
      throw containerError('CONTAINERS_UNAVAILABLE', 'Firefox containers are disabled');
    }
    throw error;
  }
}

async function validateCookieStore(cookieStoreId, allowPrivate = false) {
  requireStoreId(cookieStoreId);
  if (cookieStoreId === 'firefox-private') {
    if (!allowPrivate) {
      throw containerError('INVALID_PARAMETER', 'Private stores cannot be selected for tab creation');
    }
    return;
  }
  if (cookieStoreId === 'firefox-default') return;
  const identities = await queryContainers();
  if (!identities.some(identity => identity.cookieStoreId === cookieStoreId)) {
    throw containerError('CONTAINER_NOT_FOUND', 'No named container has this cookieStoreId');
  }
}

function serializeContainer(identity) {
  return {cookie_store_id: identity.cookieStoreId, name: identity.name,
          color: identity.color, icon: identity.icon};
}

async function readContainerProperties(data) {
  const properties = {};
  if (data.name !== undefined) {
    if (typeof data.name !== 'string' || !data.name.trim()) {
      throw containerError('INVALID_PARAMETER', 'Container name must be a nonempty string');
    }
    properties.name = data.name;
  }
  // Older supported Firefox versions have no enumeration APIs. Keep their
  // container values separate from the unrelated tab-group colors.
  const defaults = {
    color: ['blue', 'turquoise', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'toolbar'],
    icon: ['fingerprint', 'briefcase', 'dollar', 'cart', 'circle', 'gift', 'vacation', 'food', 'fruit', 'pet', 'tree', 'chill']
  };
  for (const [field, method] of [['color', 'getSupportedColors'], ['icon', 'getSupportedIcons']]) {
    if (data[field] === undefined) continue;
    const supported = typeof browser.contextualIdentities[method] === 'function'
      ? (await browser.contextualIdentities[method]()).map(value => value[field]) : defaults[field];
    if (typeof data[field] !== 'string' || !supported.includes(data[field])) {
      throw containerError('INVALID_PARAMETER', `Unsupported container ${field}`, {supported});
    }
    properties[field] = data[field];
  }
  return properties;
}

async function requireNamedContainer(cookieStoreId) {
  requireStoreId(cookieStoreId);
  if (cookieStoreId === 'firefox-default' || cookieStoreId === 'firefox-private') {
    throw containerError('INVALID_PARAMETER', 'Default and private stores are not named containers');
  }
  await validateCookieStore(cookieStoreId);
}

async function handleContainersAction(id, action, data) {
  try {
    switch (action) {
      case 'containers.list': {
        const identities = await queryContainers();
        sendResponse(id, action, {containers: identities.map(serializeContainer),
                                 default_cookie_store_id: 'firefox-default'});
        break;
      }
      case 'containers.create': {
        await queryContainers(); // Check availability even on Firefox versions whose create skips it.
        if (typeof browser.contextualIdentities.create !== 'function') {
          throw containerError('UNSUPPORTED_API', 'Container creation is unavailable');
        }
        if (data.name === undefined) {
          throw containerError('INVALID_PARAMETER', 'Container name is required');
        }
        const properties = await readContainerProperties({color:'blue', icon:'fingerprint', ...data});
        const identity = await browser.contextualIdentities.create(properties);
        sendResponse(id, action, {container: serializeContainer(identity)});
        break;
      }
      case 'containers.update': {
        await requireNamedContainer(data.cookieStoreId);
        if (typeof browser.contextualIdentities.update !== 'function') {
          throw containerError('UNSUPPORTED_API', 'Container updates are unavailable');
        }
        const properties = await readContainerProperties(data);
        if (Object.keys(properties).length === 0) {
          throw containerError('INVALID_PARAMETER', 'Supply at least one container property');
        }
        const identity = await browser.contextualIdentities.update(data.cookieStoreId, properties);
        sendResponse(id, action, {container: serializeContainer(identity)});
        break;
      }
      case 'containers.remove': {
        await requireNamedContainer(data.cookieStoreId);
        if (typeof browser.contextualIdentities.remove !== 'function') {
          throw containerError('UNSUPPORTED_API', 'Container removal is unavailable');
        }
        const tabs = await browser.tabs.query({cookieStoreId: data.cookieStoreId});
        if (tabs.length) {
          throw containerError('CONTAINER_IN_USE', 'Close container tabs before removal',
                               {tab_ids: tabs.map(tab => tab.id)});
        }
        // This cannot exclude a new tab opened concurrently by browser UI.
        await browser.contextualIdentities.remove(data.cookieStoreId);
        sendResponse(id, action, {removed: true, cookie_store_id: data.cookieStoreId});
        break;
      }
      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown containers action: ${action}`);
    }
  } catch (error) {
    sendError(id, error.containerCode || 'API_ERROR', error.message, error.details || {});
  }
}

// Tabs handlers
async function handleTabsAction(id, action, data) {
  try {
    switch (action) {
      case 'tabs.list':
        // No windowId means every window, which is what the tool has always claimed to return.
        //
        // The query object must omit the filter entirely rather than pass a falsy one:
        // `{windowId: undefined}` matches nothing. This used to read
        // `currentWindow: data.currentWindow || true`, where the `|| true` made the filter
        // unconditional and left no way to ask for anything but the current window.
        const tabQuery = data.windowId ? { windowId: data.windowId } : {};
        if (data.cookieStoreId !== undefined) {
          await validateCookieStore(data.cookieStoreId, true);
          tabQuery.cookieStoreId = data.cookieStoreId;
        }
        const tabs = await browser.tabs.query(tabQuery);
        // Include all tabs, even about:blank for debugging
        sendResponse(id, action, {
          tabs: tabs.map(tab => ({url: tab.url, id: tab.id, title: tab.title, active: tab.active, windowId: tab.windowId, pinned: tab.pinned, index: tab.index, cookieStoreId: tab.cookieStoreId})),
          debug: {
            totalFound: tabs.length,
            tabUrls: tabs.map(tab => tab.url)
          }
        });
        break;

      case 'tabs.create':
      case 'tabs.create_in_store':
        const createTabOptions = {
          url: data.url,
          active: data.active || false
        };
        
        // Add windowId if provided
        if (data.windowId) {
          createTabOptions.windowId = data.windowId;
        }
        
        // Add pinned status if provided
        if (data.pinned !== undefined) {
          createTabOptions.pinned = data.pinned;
        }
        
        if (action === 'tabs.create_in_store') {
          await validateCookieStore(data.cookieStoreId);
          const targetWindow = data.windowId !== undefined
            ? await browser.windows.get(data.windowId) : await browser.windows.getLastFocused();
          if (targetWindow.incognito) {
            throw containerError('INVALID_PARAMETER', 'Explicit cookie-store selection requires a normal window');
          }
          // Pin the validated window, avoiding a focus change during creation.
          createTabOptions.windowId = targetWindow.id;
          createTabOptions.cookieStoreId = data.cookieStoreId;
        }
        const newTab = await browser.tabs.create(createTabOptions);
        if (action === 'tabs.create_in_store' && newTab.cookieStoreId !== data.cookieStoreId) {
          throw containerError('API_ERROR', 'Created tab has an unexpected cookie store',
                               {tab_id: newTab.id, actual_cookie_store_id: newTab.cookieStoreId});
        }
        sendResponse(id, action, { tab: newTab });
        break;

      case 'tabs.close':
        await browser.tabs.remove(data.tabId);
        sendResponse(id, action, { success: true });
        break;

      case 'tabs.update':
        const updatedTab = await browser.tabs.update(data.tabId, {
          url: data.url,
          active: data.active
        });
        sendResponse(id, action, { tab: updatedTab });
        break;

      case 'tabs.switch':
        await browser.tabs.update(data.tabId, { active: true });
        sendResponse(id, action, { success: true });
        break;

      case 'tabs.group': {
        // Check both APIs before mutating: grouping arrived in 138, styling in 139.
        if (typeof browser.tabs.group !== 'function' ||
            typeof browser.tabGroups?.update !== 'function') {
          sendError(id, 'UNSUPPORTED_API', 'Tab grouping requires Firefox 139+ and the tabGroups permission');
          return;
        }
        const properties = readGroupProperties(data);
        if (!Array.isArray(data.tabIds) || data.tabIds.length === 0 ||
            !data.tabIds.every(isBrowserId) ||
            (data.groupId !== undefined && !isBrowserId(data.groupId)) ||
            properties === null) {
          sendError(id, 'INVALID_PARAMETER', 'Provide non-empty tabIds, an optional non-negative groupId, string title and valid color');
          return;
        }
        const groupOptions = { tabIds: data.tabIds };
        if (data.groupId === undefined) {
          // Without a window, Firefox creates the group in the focused one.
          const firstTab = await browser.tabs.get(data.tabIds[0]);
          groupOptions.createProperties = { windowId: firstTab.windowId };
        } else {
          groupOptions.groupId = data.groupId;
        }
        const groupId = await browser.tabs.group(groupOptions);
        if (Object.keys(properties).length) {
          // The tabs are grouped by now, and nothing undoes that, so a styling
          // failure is reported alongside the group ID rather than as an error.
          try {
            await browser.tabGroups.update(groupId, properties);
          } catch (error) {
            sendResponse(id, action, { groupId, styleError: error.message });
            return;
          }
        }
        sendResponse(id, action, { groupId });
        break;
      }

      case 'tabs.ungroup':
        if (typeof browser.tabs.ungroup !== 'function') {
          sendError(id, 'UNSUPPORTED_API', 'Tab ungrouping requires Firefox 138+');
          return;
        }
        if (!Array.isArray(data.tabIds) || data.tabIds.length === 0 ||
            !data.tabIds.every(isBrowserId)) {
          sendError(id, 'INVALID_PARAMETER', 'Provide a non-empty array of non-negative tabIds');
          return;
        }
        await browser.tabs.ungroup(data.tabIds);
        sendResponse(id, action, { success: true });
        break;

      case 'tabs.move':
        if (data.tabIds === undefined || data.tabIds === null) {
          sendError(id, 'INVALID_PARAMETER', 'tabIds is required for tabs.move');
          return;
        }

        // Report how many tabs actually moved, because a refused move is not an error.
        //
        // browser.tabs.move returns [] instead of throwing when it declines — moving an
        // unpinned tab in front of a pinned one is the common case. Without the counts, a
        // caller cannot tell a silent refusal from a successful move.
        const tabIdsToMove = Array.isArray(data.tabIds) ? data.tabIds : [data.tabIds];
        const moveProperties = { index: data.index === undefined ? -1 : data.index };
        if (data.windowId) {
          moveProperties.windowId = data.windowId;
        }

        const movedResult = await browser.tabs.move(tabIdsToMove, moveProperties);
        const movedTabs = Array.isArray(movedResult) ? movedResult : [movedResult];
        sendResponse(id, action, {
          tabs: movedTabs.map(tab => ({id: tab.id, url: tab.url, title: tab.title, windowId: tab.windowId, index: tab.index, pinned: tab.pinned})),
          requested: tabIdsToMove.length,
          moved: movedTabs.length
        });
        break;

      case 'tabs.captureVisibleTab':
        const windowId = data.windowId || null;
        let visibleRegion;
        try {
          visibleRegion = captureRegionOptions(data);
          screenshotUploadUrl(data.upload);
        } catch (regionError) {
          sendError(id, 'INVALID_PARAMETER', regionError.message);
          break;
        }
        const options = {
          format: data.format || 'png',
          quality: data.quality || 90,
          ...visibleRegion
        };

        try {
          const dataUrl = await browser.tabs.captureVisibleTab(windowId, options);
          const transferred = await transferScreenshot(dataUrl, data.upload, options.format);
          sendResponse(id, action, {
            ...transferred,
            format: options.format,
            quality: options.quality,
            windowId: windowId
          });
        } catch (captureError) {
          sendError(id, 'CAPTURE_ERROR', `Failed to capture screenshot: ${captureError.message}`);
        }
        break;

      // A screen recording sends small JPEG captures of one tab to a receiver on this machine,
      // over HTTP or a websocket, until it is stopped or reaches maxFrames. The first frame is
      // sent here, so a receiver that is not there, or that refuses it, is an error right away.
      case 'tabs.record_start': {
        const recordTabId = data.tabId;
        if (!isBrowserId(recordTabId)) {
          sendError(id, 'INVALID_PARAMETER', 'tabs.record_start needs a non-negative integer tabId');
          break;
        }
        const { intervalMs, maxFrames, quality, scale } = data;
        if (!Number.isInteger(intervalMs) || intervalMs < 100 || intervalMs > 5000) {
          sendError(id, 'INVALID_PARAMETER', 'intervalMs must be an integer from 100 to 5000');
          break;
        }
        if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 300) {
          sendError(id, 'INVALID_PARAMETER', 'maxFrames must be an integer from 1 to 300');
          break;
        }
        if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
          sendError(id, 'INVALID_PARAMETER', 'quality must be an integer from 1 to 100');
          break;
        }
        if (!Number.isFinite(scale) || scale <= 0 || scale > 1) {
          sendError(id, 'INVALID_PARAMETER', 'scale must be a finite number above 0 and at most 1');
          break;
        }
        let target;
        try {
          target = recordingTarget(data.url);
        } catch (targetError) {
          sendError(id, 'INVALID_PARAMETER', targetError.message);
          break;
        }
        addRecordingListeners();
        // Each start gets its own ID, including concurrent starts on the same tab.
        const recordingId = `rec-${crypto.randomUUID()}`;
        const recording = {
          id: recordingId, tabId: recordTabId, url: target, socket: null, sent: 0, skipped: 0,
          busy: true, timer: null, error: null, maxFrames, intervalMs, started: performance.now(),
          options: { format: 'jpeg', quality, scale }
        };
        recordings.set(recordingId, recording);
        try {
          if (target.protocol === 'ws:' || target.protocol === 'wss:') {
            await openRecordingSocket(recording);
          }
          await captureRecordingFrame(recording);
        } catch (startError) {
          closeRecording(recording);
          if (recordings.get(recordingId) === recording) recordings.delete(recordingId);
          sendError(id, 'API_ERROR',
            `Cannot record tab ${recordTabId} to ${target.href}: ${startError.message}`);
          break;
        }
        // The tab closing, or the connection ending, may have dropped the recording while the
        // first frame was on its way.
        if (recordings.get(recordingId) !== recording || recording.closed) {
          closeRecording(recording);
          sendError(id, 'API_ERROR',
            `The recording of tab ${recordTabId} was dropped before it started`);
          break;
        }
        recording.busy = false;
        if (recording.sent < maxFrames) {
          recording.timer = setInterval(() => tickRecording(recording), intervalMs);
        } else {
          closeRecording(recording);
        }
        sendResponse(id, action, { recordingId, url: target.href, intervalMs, maxFrames });
        break;
      }

      case 'tabs.record_stop': {
        const recording = recordings.get(data.recordingId);
        if (!recording) {
          sendError(id, 'RECORDING_NOT_FOUND', `No recording ${data.recordingId}`);
          break;
        }
        stopRecordingTimer(recording);
        // A frame that hangs must not hold the request until the server gives up.
        for (let waited = 0; recording.busy && waited < 10000; waited += 50) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        closeRecording(recording);
        const summary = {
          frames: recording.sent, skipped: recording.skipped,
          durationMs: Math.round(recording.ended - recording.started), error: recording.error
        };
        recordings.delete(data.recordingId);
        sendResponse(id, action, summary);
        break;
      }

      case 'tabs.captureTab': {
        // One given tab, wherever it is: in the background, or in a window that is not in front.
        // captureVisibleTab above can only see the tab a window is showing.
        const captureTabId = data.tabId;
        if (!isBrowserId(captureTabId)) {
          sendError(id, 'INVALID_PARAMETER', 'tabs.captureTab needs a non-negative integer tabId');
          break;
        }
        let tabRegion;
        try {
          tabRegion = captureRegionOptions(data);
          screenshotUploadUrl(data.upload);
        } catch (regionError) {
          sendError(id, 'INVALID_PARAMETER', regionError.message);
          break;
        }
        const captureOptions = {
          format: data.format || 'png',
          quality: data.quality || 90,
          ...tabRegion
        };

        try {
          const dataUrl = await browser.tabs.captureTab(captureTabId, captureOptions);
          const transferred = await transferScreenshot(dataUrl, data.upload, captureOptions.format);
          sendResponse(id, action, {
            ...transferred,
            format: captureOptions.format,
            quality: captureOptions.quality,
            tabId: captureTabId
          });
        } catch (captureError) {
          sendError(id, 'CAPTURE_ERROR', `Failed to capture screenshot of tab ${captureTabId}: ${captureError.message}`);
        }
        break;
      }

      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown tabs action: ${action}`);
    }
  } catch (error) {
    sendError(id, error.containerCode || 'API_ERROR', `Tabs API error: ${error.message}`, error.details || {});
  }
}

// Tab groups handlers
async function handleTabGroupsAction(id, action, data) {
  try {
    switch (action) {
      case 'tabGroups.update': {
        if (typeof browser.tabGroups?.update !== 'function') {
          sendError(id, 'UNSUPPORTED_API', 'tabGroups.update requires Firefox 139+ and the tabGroups permission');
          return;
        }
        const properties = readGroupProperties(data);
        if (!isBrowserId(data.groupId) || properties === null ||
            Object.keys(properties).length === 0) {
          sendError(id, 'INVALID_PARAMETER', 'Provide a non-negative groupId and at least one of title, color or collapsed');
          return;
        }
        const group = await browser.tabGroups.update(data.groupId, properties);
        sendResponse(id, action, { group });
        break;
      }

      case 'tabGroups.query': {
        if (typeof browser.tabGroups?.query !== 'function') {
          sendError(id, 'UNSUPPORTED_API', 'tabGroups.query requires Firefox 139+ and the tabGroups permission');
          return;
        }
        const queryInfo = readGroupProperties(data);
        if ((data.windowId !== undefined && !isBrowserId(data.windowId)) || queryInfo === null) {
          sendError(id, 'INVALID_PARAMETER', 'windowId must be a non-negative integer, title a string, color valid and collapsed a boolean');
          return;
        }
        if (data.windowId !== undefined) queryInfo.windowId = data.windowId;
        const groups = await browser.tabGroups.query(queryInfo);
        // Always include id: callers need it for tabs.group and tabGroups.update.
        sendResponse(id, action, {
          groups: groups.map(group => ({
            id: group.id,
            title: group.title,
            color: group.color,
            collapsed: group.collapsed,
            windowId: group.windowId
          }))
        });
        break;
      }

      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown tabGroups action: ${action}`);
    }
  } catch (error) {
    sendError(id, 'API_ERROR', `Tab groups API error: ${error.message}`);
  }
}

// Helper function to get current tab URL
async function getCurrentTabUrl(tabId) {
  try {
    const tab = await browser.tabs.get(tabId);
    return tab.url;
  } catch (error) {
    return "Unknown URL";
  }
}

// Tabs Firefox restored after a restart, or unloaded to save memory, have no
// page and so no content script: nothing could answer until they are loaded.
// Reload such a tab and wait for it, as the person opening it would.
//
// Requests that arrive while a tab is being loaded join that load, so concurrent
// requests on the same tab reload it once.
const discardedTabLoads = new Map();

function loadDiscardedTab(tab, timeoutMs = 15000) {
  const inProgress = discardedTabLoads.get(tab.id);
  if (inProgress) {
    return inProgress;
  }
  if (!tab.discarded) {
    return Promise.resolve(tab);
  }
  const load = (async () => {
    await browser.tabs.reload(tab.id);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const current = await browser.tabs.get(tab.id);
      if (!current.discarded && current.status === 'complete') {
        return current;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error('The tab was discarded and did not finish loading in time');
  })().finally(() => discardedTabLoads.delete(tab.id));
  discardedTabLoads.set(tab.id, load);
  return load;
}

// Helper function to send message with retry logic for content script
async function sendMessageWithRetry(tabId, message, maxRetries = 5, delayMs = 2000) {
  // A discarded tab is loaded once, before the retries. Waiting for it on every attempt
  // could outlast the server's own request timeout, and a failed load is not worth retrying.
  let initial = null;
  try {
    initial = await browser.tabs.get(tabId);
  } catch (error) {
    // A missing tab is reported by the loop below, as before.
  }
  if (initial) {
    await loadDiscardedTab(initial);
  }

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      // Check if tab exists and is accessible
      const tab = await browser.tabs.get(tabId);
      if (!tab) {
        throw new Error('Tab not found');
      }

      // Skip status check for now and try to send message
      // The content script should be available on all URLs except chrome:// pages
      if (tab.url && (tab.url.startsWith('chrome://') || tab.url.startsWith('moz-extension://'))) {
        throw new Error('Cannot access content script on system pages');
      }

      const result = await browser.tabs.sendMessage(tabId, message);
      return result;
    } catch (error) {
      if (attempt === maxRetries) {
        throw new Error(`Content script not available after ${maxRetries} attempts: ${error.message}`);
      }

      // Wait longer before retry
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
}

function describeDownload(item) {
  return {
    id: item.id, filename: item.filename, url: item.url, state: item.state,
    bytes: item.fileSize >= 0 ? item.fileSize : item.bytesReceived, mime: item.mime,
    startTime: item.startTime, error: item.error || null
  };
}

// Download watches in progress, by watch ID (see content.watch_download). Each holds a timer
// and the ID of the download it follows, and is dropped when it ends or the connection does.
const downloadWatches = new Map();

// Where a notification may be sent: a web server on this machine. The extension can reach any
// site, so it does not send the details of a download anywhere else.
function callbackTarget(value) {
  let url;
  try {
    url = new URL(value);
  } catch (error) {
    throw new Error('callbackUrl must be a valid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('callbackUrl must start with http:// or https://');
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('callbackUrl must point to this machine: 127.0.0.1, localhost or [::1]');
  }
  if (url.username || url.password) {
    throw new Error('callbackUrl must not carry credentials');
  }
  return url;
}

function downloadWatchMatches(watch, item) {
  if (item.incognito) return false;
  if (watch.urlContains === null) return true;
  return typeof item.url === 'string' && item.url.includes(watch.urlContains);
}

// One POST of the outcome. No cookies, no redirects and a time limit, so a receiver that moves
// the request elsewhere or never answers cannot hold anything up. A receiver that cannot be
// reached loses the notice: the watch is over either way.
async function sendDownloadNotice(watch, state, item) {
  const info = item ? describeDownload(item) : null;
  const notice = {
    watchId: watch.id, state,
    downloadId: info ? info.id : null, path: info ? info.filename : null,
    bytes: info ? info.bytes : null, url: info ? info.url : null,
    error: info ? info.error : null
  };
  try {
    const response = await fetch(watch.url.href, {
      method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(notice)
    });
    if (!response.ok) {
      console.warn(`Download watch ${watch.id}: receiver answered HTTP ${response.status}`);
    }
  } catch (error) {
    console.warn(`Download watch ${watch.id}: receiver not reached: ${error.message}`);
  }
}

function finishDownloadWatch(watch, state, item) {
  // Only the first ending counts: a timeout and a change of state can arrive together.
  if (!downloadWatches.delete(watch.id)) return;
  clearTimeout(watch.timer);
  sendDownloadNotice(watch, state, item);
}

async function checkDownloadWatch(watch) {
  if (watch.followId === null) return;
  try {
    const [item] = await browser.downloads.search({ id: watch.followId });
    if (item && item.state !== 'in_progress') finishDownloadWatch(watch, item.state, item);
  } catch (error) {
    console.warn(`Download watch ${watch.id}: cannot read download: ${error.message}`);
  }
}

async function timeOutDownloadWatch(watch) {
  let item = null;
  if (watch.followId !== null) {
    try {
      [item] = await browser.downloads.search({ id: watch.followId });
    } catch (error) {
      item = null;
    }
  }
  // A download that ended while the timer ran is reported as it ended, not as a timeout.
  const ended = item && item.state !== 'in_progress';
  finishDownloadWatch(watch, ended ? item.state : 'timeout', item || null);
}

function clearAllDownloadWatches() {
  for (const watch of downloadWatches.values()) clearTimeout(watch.timer);
  downloadWatches.clear();
}

// The two listeners are added by the first watch, not when this script loads: nothing is
// listening for downloads until someone asks, and a script that is loaded where the
// downloads API is missing (a test with a minimal browser object) still loads.
let downloadListenersAdded = false;

function addDownloadListeners() {
  if (downloadListenersAdded) return;
  downloadListenersAdded = true;
  browser.downloads.onCreated.addListener(item => {
    for (const watch of downloadWatches.values()) {
      if (watch.followId === null && downloadWatchMatches(watch, item)) {
        watch.followId = item.id;
        checkDownloadWatch(watch);
      }
    }
  });

  browser.downloads.onChanged.addListener(delta => {
    if (!delta.state && !delta.error) return;
    for (const watch of downloadWatches.values()) {
      if (watch.followId === delta.id) checkDownloadWatch(watch);
    }
  });
}

// Content handlers
async function handleContentAction(id, action, data) {
  try {
    switch (action) {
      case 'content.load_file': {
        const url = new URL(data.url);
        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
            !url.port || !/^\/files\/[A-Za-z0-9_-]{43}$/.test(url.pathname) ||
            url.username || url.password || url.search || url.hash) {
          throw new Error('Invalid local file transfer URL');
        }
        const tab = await browser.tabs.get(data.tabId);
        if (tab.incognito) {
          throw new Error('Local file loading is unavailable in private tabs');
        }
        const prepare = { action: 'prepareFile', data: { fileId: data.fileId } };
        let ready;
        try {
          ready = await browser.tabs.sendMessage(data.tabId, prepare);
        } catch (error) {
          if (!error.message.includes('Receiving end does not exist')) throw error;
          await browser.tabs.executeScript(data.tabId, { file: '/content.js' });
          ready = await browser.tabs.sendMessage(data.tabId, prepare);
        }
        if (!ready || ready.error) throw new Error(ready?.error || 'Content script unavailable');
        const response = await fetch(url.href, {
          credentials: 'omit', redirect: 'error', cache: 'no-store',
          signal: AbortSignal.timeout(110000)
        });
        if (!response.ok) throw new Error(`Local file transfer returned HTTP ${response.status}`);
        const blob = await response.blob();
        if (blob.size !== data.size) throw new Error('File size changed during transfer');
        const file = new File([blob], data.name, {
          type: data.type, lastModified: data.lastModified
        });
        const result = await browser.tabs.sendMessage(data.tabId, {
          action: 'storeFile', data: { fileId: data.fileId, file }
        });
        if (!result || result.error) throw new Error(result?.error || 'Content script unavailable');
        sendResponse(id, action, result);
        break;
      }

      // Files the browser has downloaded, newest first
      case 'content.list_downloads': {
        if (!Number.isInteger(data.limit) || data.limit < 1 || data.limit > 100) {
          sendError(id, 'INVALID_PARAMETER', 'limit must be an integer from 1 to 100');
          break;
        }
        const orderBy = ['-startTime'];
        const searchLimit = data.limit + 20;
        const recent = await browser.downloads.search({ orderBy, limit: searchLimit });
        let visible = recent.filter(item => !item.incognito);
        // A full search window can hide older public downloads behind private ones.
        if (visible.length < data.limit && recent.length === searchLimit) {
          visible = (await browser.downloads.search({ orderBy })).filter(item => !item.incognito);
        }
        sendResponse(id, action, { downloads: visible.slice(0, data.limit).map(describeDownload) });
        break;
      }

      // Watches for a download and tells a receiver on this machine how it ended, so the caller
      // can go on with something else meanwhile. The watch is registered before this answers, so a
      // download that starts right after cannot be missed. It follows the first matching download
      // that starts, or the one it was given, until it ends or the time is up.
      case 'content.watch_download': {
        let callback;
        try {
          callback = callbackTarget(data.callbackUrl);
        } catch (callbackError) {
          sendError(id, 'INVALID_PARAMETER', callbackError.message);
          break;
        }
        if (!Number.isInteger(data.timeoutMs) || data.timeoutMs < 1 || data.timeoutMs > 3600000) {
          sendError(id, 'INVALID_PARAMETER', 'timeoutMs must be an integer from 1 to 3600000');
          break;
        }
        const watchedId = data.downloadId === undefined ? null : data.downloadId;
        if (watchedId !== null && (!Number.isInteger(watchedId) || watchedId < 0)) {
          sendError(id, 'INVALID_PARAMETER', 'downloadId must be a non-negative integer');
          break;
        }
        const urlContains = data.urlContains === undefined ? null : data.urlContains;
        if (urlContains !== null && (typeof urlContains !== 'string' || urlContains === ''
            || urlContains.length > 2048)) {
          sendError(id, 'INVALID_PARAMETER', 'urlContains must be a string of 1 to 2048 characters');
          break;
        }
        if (watchedId !== null && urlContains !== null) {
          sendError(id, 'INVALID_PARAMETER', 'downloadId and urlContains cannot be used together');
          break;
        }
        if (watchedId !== null) {
          const socket = requestSockets.get(id);
          const [known] = await browser.downloads.search({ id: watchedId });
          // Disconnect cleanup can run while Firefox looks up the download.
          if (!isConnected || websocket !== socket || requestSockets.get(id) !== socket
              || socket?.readyState !== WebSocket.OPEN) {
            return;
          }
          if (!known || known.incognito) {
            sendError(id, 'INVALID_PARAMETER', `No download with downloadId ${watchedId}`);
            break;
          }
        }
        const watch = {
          id: `watch-${crypto.randomUUID()}`, url: callback, downloadId: watchedId, urlContains,
          followId: watchedId, timer: null
        };
        addDownloadListeners();
        downloadWatches.set(watch.id, watch);
        watch.timer = setTimeout(() => timeOutDownloadWatch(watch), data.timeoutMs);
        sendResponse(id, action, {
          watchId: watch.id, callbackUrl: callback.href, timeoutMs: data.timeoutMs
        });
        // A download that was given may have ended already.
        if (watch.followId !== null) checkDownloadWatch(watch);
        break;
      }

      // Runs a script in the tab again and again until it returns something other than null
      // (or undefined), then answers that value. The script goes through the same consent
      // gate as content.execute_script, so a tab that needs approval is asked once and the
      // later runs reuse the answer. The first run may wait for the person to approve, so
      // the time limit starts after it; every later run has to end within what is left.
      case 'content.wait': {
        if (typeof data.script !== 'string' || data.script.trim() === '') {
          sendError(id, 'INVALID_PARAMETER', 'script must be a nonempty string');
          break;
        }
        if (!Number.isInteger(data.timeoutMs) || data.timeoutMs < 1 || data.timeoutMs > 120000) {
          sendError(id, 'INVALID_PARAMETER', 'timeoutMs must be an integer from 1 to 120000');
          break;
        }
        if (!Number.isInteger(data.intervalMs) || data.intervalMs < 100 || data.intervalMs > 5000) {
          sendError(id, 'INVALID_PARAMETER', 'intervalMs must be an integer from 100 to 5000');
          break;
        }
        // The script runs as an indirect eval, so in the global scope of the content script and not in
        // the scope of this wrapper: it cannot collide with, or see, anything the wrapper declares. The wrapper
        // answers {value} or {error}, so an error of the script is told apart from the errors of
        // a tab that cannot be scripted yet (still loading, navigating), and a returned object
        // cannot be mistaken for an error. The value is cloned once in the page, so one that cannot
        // be returned (a DOM node, a function) is an error of the script, not a failure to retry.
        const wrapped = '(async () => { try { return await Promise.resolve((0, eval)(' +
          JSON.stringify(data.script) + ')).then(result => { structuredClone(result);' +
          ' return { value: result }; }); } catch (error) {' +
          ' return { error: String((error && error.message) || error) }; } })()';
        const started = Date.now();
        let deadline = null;
        let attempts = 0;
        let lastProblem = null;
        let finished = false;
        while (!finished) {
          const attemptDeadline = deadline === null ? Date.now() + 90000 : deadline;
          const remaining = attemptDeadline - Date.now();
          // Timers can fire a little early, so a sliver of time left is no time to run again.
          if (remaining <= 0 || (deadline !== null && remaining < 20)) break;
          attempts++;
          try {
            const results = await scriptConsent.run(id, data.tabId, wrapped,
              {deadline: attemptDeadline});
            const outcome = results && results.length > 0 ? results[0] : null;
            if (outcome && typeof outcome === 'object' && 'error' in outcome) {
              sendError(id, 'SCRIPT_ERROR', `Wait script failed: ${outcome.error}`);
              finished = true;
            } else if (outcome && outcome.value !== null && outcome.value !== undefined) {
              sendResponse(id, action, {
                result: outcome.value, waitedMs: Date.now() - started, attempts,
                url: await getCurrentTabUrl(data.tabId)
              });
              finished = true;
            }
            lastProblem = null;
          } catch (waitError) {
            if (waitError.code === 'WAIT_TIMEOUT') {
              lastProblem = 'a run of the script did not finish';
              break;
            } else if (typeof waitError.code === 'string' && waitError.code) {
              // Consent was denied or cancelled, or the origin changed: not worth another run.
              sendError(id, waitError.code, `Wait script not run: ${waitError.message}`);
              finished = true;
            } else {
              // The tab cannot be scripted right now (loading, navigating): look again, unless
              // it is gone.
              try {
                await browser.tabs.get(data.tabId);
              } catch (tabError) {
                sendError(id, 'API_ERROR', `Tab ${data.tabId} not found: ${tabError.message}`);
                finished = true;
              }
              lastProblem = `the tab could not be scripted (${waitError.message})`;
            }
          }
          if (finished) break;
          if (deadline === null) deadline = Date.now() + data.timeoutMs;
          // Sleep no longer than the time left, so the wait does not overshoot its limit.
          await new Promise(resolve => setTimeout(resolve, Math.min(data.intervalMs, Math.max(0, deadline - Date.now()))));
        }
        if (!finished) {
          sendError(id, 'WAIT_TIMEOUT', `Timed out after ${data.timeoutMs} ms: ${lastProblem || 'the script kept returning null'}`);
        }
        break;
      }

      case 'content.get_text':
        const textResult = await sendMessageWithRetry(data.tabId, {
          action: 'extractText'
        });
        sendResponse(id, action, { text: textResult.text });
        break;

      case 'content.get_html':
        const htmlResult = await sendMessageWithRetry(data.tabId, {
          action: 'extractHTML'
        });
        sendResponse(id, action, { html: htmlResult.html });
        break;

      case 'content.execute_script':
        try {
          const executeResults = await scriptConsent.run(id, data.tabId, data.script);
          // executeScript returns an array of results from each frame
          const result = executeResults && executeResults.length > 0 ? executeResults[0] : null;
          sendResponse(id, action, { 
            result: result,
            url: await getCurrentTabUrl(data.tabId)
          });
        } catch (scriptError) {
          sendError(id, scriptError.code || 'SCRIPT_ERROR', `Script execution failed: ${scriptError.message}`);
        }
        break;

      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown content action: ${action}`);
    }
  } catch (error) {
    sendError(id, 'API_ERROR', `Content API error: ${error.message}`);
  }
}

// Navigation handlers
async function handleNavigationAction(id, action, data) {
  try {
    switch (action) {
      case 'navigation.go_to_url':
        await browser.tabs.update(data.tabId, { url: data.url });
        sendResponse(id, action, { success: true });
        break;

      case 'navigation.back':
        await browser.tabs.goBack(data.tabId);
        sendResponse(id, action, { success: true });
        break;

      case 'navigation.forward':
        await browser.tabs.goForward(data.tabId);
        sendResponse(id, action, { success: true });
        break;

      case 'navigation.reload':
        await browser.tabs.reload(data.tabId, { bypassCache: data.bypassCache || false });
        sendResponse(id, action, { success: true });
        break;

      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown navigation action: ${action}`);
    }
  } catch (error) {
    sendError(id, 'API_ERROR', `Navigation API error: ${error.message}`);
  }
}

// Bookmarks handlers

// Why a bookmark cannot go under parentId, or null when it can.
//
// Firefox only checks that a new parent exists, so it accepts a plain
// bookmark or a separator as one. The item it puts there is listed nowhere
// afterwards: getTree leaves it out and getChildren on the parent returns
// nothing, while the caller is told it worked. An unknown ID makes
// bookmarks.get throw, which reaches the caller as an API_ERROR.
async function nonFolderParentReason(parentId) {
  const [parent] = await browser.bookmarks.get(parentId);
  if (parent.type !== 'folder') {
    return `Parent ${parentId} is a ${parent.type}, not a folder`;
  }
  return null;
}

async function handleBookmarksAction(id, action, data) {
  try {
    if (['bookmarks.create', 'bookmarks.createFolder', 'bookmarks.move'].includes(action)
        && data && data.parentId !== undefined) {
      const reason = await nonFolderParentReason(data.parentId);
      if (reason) {
        sendError(id, 'INVALID_PARAMETER', reason);
        return;
      }
    }

    switch (action) {
      case 'bookmarks.list':
        let bookmarks;

        // Check if folder filtering is requested
        if (data && data.folderId) {
          try {
            // Get bookmarks from specific folder
            const folderChildren = await browser.bookmarks.getChildren(data.folderId);
            bookmarks = folderChildren.map(node => ({
              id: node.id,
              title: node.title,
              url: node.url,
              isFolder: !node.url,
              parentId: node.parentId,
              index: node.index
            }));
          } catch (folderError) {
            // Handle invalid folder ID
            sendError(id, 'INVALID_FOLDER_ID', `Invalid folder ID: ${data.folderId}. ${folderError.message}`);
            return;
          }
        } else {
          // Get all bookmarks (existing behavior)
          const bookmarkTree = await browser.bookmarks.getTree();
          // Flatten the tree structure into a flat array
          function flattenBookmarks(nodes) {
            let result = [];
            for (const node of nodes) {
              // Add current node if it's a folder or has a URL (bookmark)
              result.push({
                id: node.id,
                title: node.title,
                url: node.url,
                isFolder: !node.url,
                parentId: node.parentId,
                index: node.index
              });
              // Recursively add children
              if (node.children) {
                result = result.concat(flattenBookmarks(node.children));
              }
            }
            return result;
          }
          bookmarks = flattenBookmarks(bookmarkTree);
        }

        sendResponse(id, action, { bookmarks });
        break;

      case 'bookmarks.search':
        const searchResults = await browser.bookmarks.search(data.query);
        sendResponse(id, action, { bookmarks: searchResults });
        break;

      case 'bookmarks.create':
        const newBookmark = await browser.bookmarks.create({
          parentId: data.parentId,
          title: data.title,
          url: data.url
        });
        sendResponse(id, action, { bookmark: newBookmark });
        break;

      case 'bookmarks.createFolder':
        const newFolder = await browser.bookmarks.create({
          parentId: data.parentId,
          title: data.title
          // No URL - creates a folder
        });
        sendResponse(id, action, { folder: newFolder });
        break;

      case 'bookmarks.update':
        const updateData = {};
        if (data.title !== undefined) {
          updateData.title = data.title;
        }
        if (data.url !== undefined) {
          updateData.url = data.url;
        }
        const updatedBookmark = await browser.bookmarks.update(data.bookmarkId, updateData);
        sendResponse(id, action, { bookmark: updatedBookmark });
        break;

      case 'bookmarks.move': {
        const destination = {};
        if (data.parentId !== undefined) {
          destination.parentId = data.parentId;
        }
        if (data.index !== undefined) {
          destination.index = data.index;
        }
        const movedBookmark = await browser.bookmarks.move(data.bookmarkId, destination);
        sendResponse(id, action, { bookmark: movedBookmark });
        break;
      }

      case 'bookmarks.delete':
        await browser.bookmarks.remove(data.bookmarkId);
        sendResponse(id, action, { success: true });
        break;

      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown bookmarks action: ${action}`);
    }
  } catch (error) {
    sendError(id, 'API_ERROR', `Bookmarks API error: ${error.message}`);
  }
}

// Windows handlers
async function handleWindowsAction(id, action, data) {
  try {
    switch (action) {
      case 'windows.list':
        const windows = await browser.windows.getAll({
          populate: data.populate !== false, // default to true
          windowTypes: ['normal', 'popup', 'panel', 'devtools']
        });
        sendResponse(id, action, { windows });
        break;

      case 'windows.get':
        if (!data.windowId) {
          sendError(id, 'INVALID_PARAMETER', 'windowId is required for windows.get');
          return;
        }
        const window = await browser.windows.get(data.windowId, {
          populate: data.populate !== false
        });
        sendResponse(id, action, { window });
        break;

      case 'windows.get_current':
        const currentWindow = await browser.windows.getCurrent({
          populate: data.populate !== false
        });
        sendResponse(id, action, { window: currentWindow });
        break;

      case 'windows.create': {
        const createOptions = {};
        if (data.url) createOptions.url = data.url;
        if (data.type) createOptions.type = data.type;
        if (data.state) createOptions.state = data.state;
        if (data.width) createOptions.width = data.width;
        if (data.height) createOptions.height = data.height;
        if (data.top) createOptions.top = data.top;
        if (data.left) createOptions.left = data.left;
        if (data.incognito !== undefined) createOptions.incognito = data.incognito;

        // Firefox always focuses a new window: its schema marks `focused: false` as
        // "Opening inactive windows is not supported" and ignores it. So for a
        // background window, hand focus back to the window that had it. If no
        // Firefox window had focus, there is nothing of ours to hand it back to.
        const previous = data.focused === false ? await browser.windows.getLastFocused() : null;
        let newWindow = await browser.windows.create(createOptions);
        if (previous?.focused) {
          await browser.windows.update(previous.id, { focused: true });
          newWindow = await browser.windows.get(newWindow.id, { populate: true });
        }
        sendResponse(id, action, { window: newWindow });
        break;
      }

      case 'windows.close':
        if (!data.windowId) {
          sendError(id, 'INVALID_PARAMETER', 'windowId is required for windows.close');
          return;
        }
        await browser.windows.remove(data.windowId);
        sendResponse(id, action, { success: true, windowId: data.windowId });
        break;

      case 'windows.focus':
        if (!data.windowId) {
          sendError(id, 'INVALID_PARAMETER', 'windowId is required for windows.focus');
          return;
        }
        await browser.windows.update(data.windowId, { focused: true });
        sendResponse(id, action, { success: true, windowId: data.windowId });
        break;

      case 'windows.update':
        if (!data.windowId) {
          sendError(id, 'INVALID_PARAMETER', 'windowId is required for windows.update');
          return;
        }
        const updateOptions = {};
        if (data.state) updateOptions.state = data.state;
        if (data.focused !== undefined) updateOptions.focused = data.focused;
        if (data.width) updateOptions.width = data.width;
        if (data.height) updateOptions.height = data.height;
        if (data.top !== undefined) updateOptions.top = data.top;
        if (data.left !== undefined) updateOptions.left = data.left;
        
        const updatedWindow = await browser.windows.update(data.windowId, updateOptions);
        sendResponse(id, action, { window: updatedWindow });
        break;

      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown windows action: ${action}`);
    }
  } catch (error) {
    // Handle specific window errors
    if (error.message && error.message.includes('No window with id')) {
      sendError(id, 'WINDOW_NOT_FOUND', `Window with ID ${data.windowId} not found`);
    } else if (error.message && error.message.includes('Invalid window state')) {
      sendError(id, 'INVALID_WINDOW_STATE', error.message);
    } else if (error.message && error.message.includes('Invalid window type')) {
      sendError(id, 'INVALID_WINDOW_TYPE', error.message);
    } else {
      sendError(id, 'API_ERROR', `Windows API error: ${error.message}`);
    }
  }
}

// REMOVED: onStartup listener to prevent race conditions during testing
// Extension will only connect on explicit user actions or valid storage events

// Request monitoring state
const activeMonitors = new Map(); // monitor_id -> monitor config
const capturedRequests = new Map(); // monitor_id -> array of requests
const requestDetails = new Map(); // request_id -> full request details
// Initial metadata survives rejected hops, but only while the chain is in flight.
const requestStarts = new Map();
const capturedResponseBodies = new Map(); // [monitor_id, request_id] -> body projection
const monitorCaptureOptions = new Map(); // kept after stop while captured data is readable
const MAX_STORED_RESPONSE_BODIES = 200;

// Validate raw protocol requests too; MCP schema validation is only one entry point.
function normalizeMonitorOptions(options) {
  if (options === undefined || options === null) options = {};
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('options must be an object');
  }
  const defaults = {
    capture_request_bodies: true,
    capture_response_bodies: true,
    max_body_size: 50000,
    content_types_to_capture: ['application/json', 'text/plain'],
    // Capture filters: empty or null selects everything.
    methods: [],
    resource_types: [],
    min_status: null,
    failed_only: false
  };
  for (const key of Object.keys(options)) {
    if (!Object.prototype.hasOwnProperty.call(defaults, key)) {
      throw new Error(`Unsupported monitoring option: ${key}`);
    }
  }
  const result = { ...defaults, ...options };
  for (const key of ['capture_request_bodies', 'capture_response_bodies']) {
    if (typeof result[key] !== 'boolean') throw new Error(`${key} must be a boolean`);
  }
  if (!Number.isInteger(result.max_body_size) || result.max_body_size <= 0) {
    throw new Error('max_body_size must be a positive integer');
  }
  if (!Array.isArray(result.content_types_to_capture) ||
      !result.content_types_to_capture.every(type => typeof type === 'string' && type.length > 0)) {
    throw new Error('content_types_to_capture must be an array of nonempty strings');
  }
  result.content_types_to_capture = Object.freeze([...result.content_types_to_capture]);
  for (const key of ['methods', 'resource_types']) {
    if (!Array.isArray(result[key]) ||
        !result[key].every(value => typeof value === 'string' && value.length > 0)) {
      throw new Error(`${key} must be an array of nonempty strings`);
    }
  }
  // HTTP methods are case-insensitive; webRequest reports them in upper case.
  result.methods = Object.freeze(result.methods.map(method => method.toUpperCase()));
  result.resource_types = Object.freeze([...result.resource_types]);
  if (result.min_status !== null &&
      (!Number.isInteger(result.min_status) || result.min_status < 100 || result.min_status > 599)) {
    throw new Error('min_status must be null or an integer from 100 to 599');
  }
  if (typeof result.failed_only !== 'boolean') throw new Error('failed_only must be a boolean');
  return Object.freeze(result);
}

function responseBodyKey(monitorId, requestId) {
  return JSON.stringify([monitorId, requestId]);
}

// Public results keep the original request at the top level. Internally the
// complete hop list is still needed to correlate response streams and filters.
function redirectMetadata(request) {
  const hops = request?.hops || [];
  return {
    initial_status_code: hops[0]?.status_code,
    initial_redirect_url: hops[0]?.redirect_url,
    redirects: hops.slice(1)
  };
}

// WebRequest listener functions
let onBeforeRequestListener = null;
let onBeforeSendHeadersListener = null;
let onSendHeadersListener = null;
let onHeadersReceivedListener = null;
let onResponseStartedListener = null;
let onBeforeRedirectListener = null;
let onCompletedListener = null;
let onErrorOccurredListener = null;


function startWebRequestMonitoring(monitor) {
  console.log(`🔍 Starting WebRequest monitoring for monitor ${monitor.id}`);
  setupWebRequestListeners();
}

function setupWebRequestListeners() {
  if (onBeforeRequestListener) {
    // Already set up
    return;
  }

  console.log('🔧 Setting up WebRequest API listeners');

  // Before request - captures initial request data
  onBeforeRequestListener = function(details) {
    handleWebRequestEvent('onBeforeRequest', details);
    captureResponseBody(details);
  };

  // Headers received - captures response headers and status
  onHeadersReceivedListener = function(details) {
    handleWebRequestEvent('onHeadersReceived', details);
  };

  onBeforeRedirectListener = details => handleWebRequestEvent('onBeforeRedirect', details);

  // Completed - captures final timing and status
  onCompletedListener = function(details) {
    handleWebRequestEvent('onCompleted', details);
  };

  // Error - captures failed requests
  onErrorOccurredListener = function(details) {
    handleWebRequestEvent('onErrorOccurred', details);
  };

  // "blocking" is what makes captureResponseBody possible, not a wish to block
  // anything: Firefox only lets filterResponseData reach a request whose
  // extension registered a blocking listener for it. The listener returns
  // nothing, so no request is delayed, cancelled or redirected.
  browser.webRequest.onBeforeRequest.addListener(
    onBeforeRequestListener,
    { urls: ["<all_urls>"] },
    ["requestBody", "blocking"]
  );

  browser.webRequest.onHeadersReceived.addListener(
    onHeadersReceivedListener,
    { urls: ["<all_urls>"] },
    // Record the MIME type before response filters can finish. With an
    // asynchronous header notification, a tiny response can reach onstop first
    // and be stored as having no content type. No headers are changed.
    ["responseHeaders", "blocking"]
  );

  browser.webRequest.onBeforeRedirect.addListener(
    onBeforeRedirectListener, { urls: ["<all_urls>"] }
  );

  browser.webRequest.onCompleted.addListener(
    onCompletedListener,
    { urls: ["<all_urls>"] }
  );

  browser.webRequest.onErrorOccurred.addListener(
    onErrorOccurredListener,
    { urls: ["<all_urls>"] }
  );

  console.log('✅ WebRequest listeners registered');
}

// Drop every monitor and everything they captured.
//
// A monitor lives in this page, which outlives any one server, and only the
// client that started it knows its id. Once the connection carrying that client
// is gone the monitor can never be read or stopped again, while it goes on
// holding the webRequest listeners up and filtering response bodies for nobody.
// The captured data goes with the monitors for the same reason: the request ids
// that reach it come from requests.list_captured.
function clearAllMonitors(reason) {
  clearAllRecordings();
  const monitorCount = activeMonitors.size;

  clearAllDownloadWatches();

  activeMonitors.clear();
  capturedRequests.clear();
  requestDetails.clear();
  requestStarts.clear();
  capturedResponseBodies.clear();
  monitorCaptureOptions.clear();

  if (monitorCount > 0) {
    stopWebRequestMonitoring();
    console.log(`🧹 Cleared ${monitorCount} monitor(s): ${reason}`);
  }
}

function stopWebRequestMonitoring() {
  if (activeMonitors.size > 0) {
    // Still have active monitors
    return;
  }

  requestStarts.clear();
  console.log('🛑 Stopping WebRequest monitoring - removing listeners');

  if (onBeforeRequestListener) {
    browser.webRequest.onBeforeRequest.removeListener(onBeforeRequestListener);
    onBeforeRequestListener = null;
  }

  if (onHeadersReceivedListener) {
    browser.webRequest.onHeadersReceived.removeListener(onHeadersReceivedListener);
    onHeadersReceivedListener = null;
  }

  if (onBeforeRedirectListener) {
    browser.webRequest.onBeforeRedirect.removeListener(onBeforeRedirectListener);
    onBeforeRedirectListener = null;
  }

  if (onCompletedListener) {
    browser.webRequest.onCompleted.removeListener(onCompletedListener);
    onCompletedListener = null;
  }

  if (onErrorOccurredListener) {
    browser.webRequest.onErrorOccurred.removeListener(onErrorOccurredListener);
    onErrorOccurredListener = null;
  }

  console.log('✅ WebRequest listeners removed');
}

function handleWebRequestEvent(eventType, details) {
  if (!requestStarts.has(details.requestId)) {
    requestStarts.set(details.requestId, {
      url: details.url, method: details.method || 'GET',
      type: details.type, tabId: details.tabId
    });
  }
  const monitors = Array.from(activeMonitors.values()).filter(monitor =>
    shouldCaptureRequest(monitor, details));
  if (monitors.length > 0) captureRequestEvent(monitors, eventType, details);
  if (eventType === 'onCompleted' || eventType === 'onErrorOccurred') {
    requestStarts.delete(details.requestId);
  }
}

function shouldCaptureRequest(monitor, details) {
  // Select the chain by its initial metadata, including chains rejected by all
  // monitors. Redirects reuse requestId and may change both method and URL.
  const initial = requestStarts.get(details.requestId) || details;
  if (monitor.tab_id && initial.tabId !== monitor.tab_id) return false;
  const filters = monitor.options;
  const method = (initial.method || 'GET').toUpperCase();
  if (filters.methods.length > 0 && !filters.methods.includes(method)) return false;
  if (filters.resource_types.length > 0 && !filters.resource_types.includes(initial.type)) return false;

  // Check URL patterns
  if (monitor.url_patterns && monitor.url_patterns.length > 0) {
    const url = initial.url;
    return monitor.url_patterns.some(pattern => {
      // <all_urls> is not glob syntax, but it is what a WebExtensions caller
      // reaches for, and as a glob it matches nothing at all.
      if (pattern === '*' || pattern === '<all_urls>') return true;

      // Convert glob pattern to regex
      const regexPattern = pattern
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.');

      try {
        return new RegExp(regexPattern).test(url);
      } catch (e) {
        console.warn(`Invalid URL pattern: ${pattern}`, e);
        return false;
      }
    });
  }

  return true; // No filters, capture all
}

// The filters that need the outcome of a request, so they are checked when it completes.
// A request that failed has no status code, and a status filter does not match it.
function passesOutcomeFilters(options, request) {
  if (!options) return true;
  const failed = !!request.error || (request.status_code >= 400);
  if (options.failed_only && !failed) return false;
  if (options.min_status !== null && !(request.status_code >= options.min_status)) return false;
  return true;
}

function captureRequestEvent(monitors, eventType, details) {
  const requestId = details.requestId;
  const timestamp = new Date().toISOString();

  // One record per request id, shared by every monitor that matches it.
  //
  // The WebRequest API delivers each event once however many monitors want it,
  // and requests.get_content reads the record by request id alone. Anything
  // per-monitor therefore has to be keyed by monitor: listed_by holds the
  // monitors that already have this request in capturedRequests, so each of
  // them lists it exactly once.
  let request = requestDetails.get(requestId);
  if (!request) {
    request = {
      request_id: requestId,
      url: details.url,
      method: details.method || 'GET',
      tab_id: details.tabId,
      frame_id: details.frameId,
      type: details.type,
      timestamp: timestamp,
      events: [],
      hops: [],
      listed_by: new Set()
    };
    requestDetails.set(requestId, request);
  }

  // One event/hop update per Firefox notification, regardless of monitor count.
  if (eventType === 'onBeforeRequest' || request.hops.length === 0) {
    request.hops.push({ url: details.url, method: details.method || 'GET' });
    delete request.status_code;
    delete request.response_headers;
    delete request.response_content_type;
    delete request.response_content_length;
    delete request.response_body_size;
    for (const monitor of monitors) {
      capturedResponseBodies.delete(responseBodyKey(monitor.id, requestId));
    }
  }
  const hop = request.hops[request.hops.length - 1];
  const event = {
    type: eventType,
    timestamp: timestamp,
    timeStamp: details.timeStamp
  };

  switch (eventType) {
    case 'onBeforeRequest':
      event.url = details.url;
      event.method = details.method;
      if (monitors.some(monitor => monitor.options.capture_request_bodies)) {
        event.requestBody = details.requestBody;
      }
      break;

    case 'onHeadersReceived':
      event.responseHeaders = details.responseHeaders;
      event.statusCode = details.statusCode;
      event.statusLine = details.statusLine;
      request.status_code = details.statusCode;
      hop.status_code = details.statusCode;
      request.response_headers = details.responseHeaders;

      // Extract content length and type from headers
      if (details.responseHeaders) {
        for (const header of details.responseHeaders) {
          if (header.name.toLowerCase() === 'content-length') {
            request.response_content_length = parseInt(header.value) || 0;
          }
          if (header.name.toLowerCase() === 'content-type') {
            request.response_content_type = header.value;
          }
        }
      }
      break;

    case 'onBeforeRedirect':
      hop.status_code = details.statusCode;
      hop.redirect_url = details.redirectUrl;
      event.redirectUrl = details.redirectUrl;
      break;

    case 'onCompleted':
      hop.status_code = details.statusCode;
      event.statusCode = details.statusCode;
      request.status_code = details.statusCode;
      request.completed = true;
      request.duration_ms = details.timeStamp - (request.events[0]?.timeStamp || details.timeStamp);

      break;

    case 'onErrorOccurred':
      event.error = details.error;
      request.error = details.error;
      hop.error = details.error;
      request.completed = true;
      break;
  }

  request.events.push(event);

  // Completion is projected independently into every matching monitor.
  for (const { id: monitorId } of monitors) {
    if (request.completed && !request.listed_by.has(monitorId) &&
        passesOutcomeFilters(monitorCaptureOptions.get(monitorId), request)) {
      const captured = capturedRequests.get(monitorId) || [];
      captured.push({
        request_id: requestId,
        url: request.url,
        method: request.method,
        status_code: request.status_code,
        duration_ms: request.duration_ms || 0,
        timestamp: request.timestamp,
        tab_id: request.tab_id,
        type: request.type,
        error: request.error,
        response_size_bytes: request.response_content_length || 0,
        response_content_type: request.response_content_type || null
      });
      capturedRequests.set(monitorId, captured);
      request.listed_by.add(monitorId);

      const sizeInfo = request.response_content_length ? ` (${request.response_content_length} bytes)` : '';
      console.log(`📋 Captured request: ${request.method} ${request.url} -> ${request.status_code || 'ERROR'}${sizeInfo}`);
    }
  }
}

// Keep a copy of one request's response body for requests.get_content.
//
// Call from onBeforeRequest only; the response stream can no longer be tapped
// once it has started. Does nothing unless an active monitor matches the
// request and asked for response bodies. What it keeps lands in
// capturedResponseBodies under a monitor/request key. Request ids are the same
// ones requests.list_captured reports.
//
// browser.webRequest.filterResponseData puts this code in the path of the bytes
// on their way to the page, so every byte read here has to be written back or
// the page gets a truncated response. That is why write() comes first and the
// bookkeeping cannot throw past it. Firefox has already undone any
// Content-Encoding by this point, so the bytes are the real body. Only the
// largest prefix requested by a matching monitor is buffered. Each monitor's
// own size/type projection is retained, while every body reports its full size.
function captureResponseBody(details) {
  const monitors = Array.from(activeMonitors.values()).filter(monitor =>
    monitor.options.capture_response_bodies && shouldCaptureRequest(monitor, details));
  if (monitors.length === 0) return;

  let filter;
  try {
    filter = browser.webRequest.filterResponseData(details.requestId);
  } catch (error) {
    // Not every request can be filtered - a cached alt-data response and a
    // redirect both refuse. The request is still captured, just without a body.
    console.log(`No response filter for ${details.url}: ${error.message}`);
    return;
  }

  // Intercept once and buffer the largest prefix needed by any interested monitor.
  const hop = requestDetails.get(details.requestId)?.hops.at(-1);
  const maxSize = Math.max(...monitors.map(monitor => monitor.options.max_body_size));
  const kept = [];
  let totalBytes = 0;
  let keptBytes = 0;

  filter.ondata = (event) => {
    filter.write(event.data);

    try {
      totalBytes += event.data.byteLength;

      const room = maxSize - keptBytes;
      if (room <= 0) {
        return;
      }

      const chunk = event.data.byteLength > room ? event.data.slice(0, room) : event.data;
      kept.push(chunk);
      keptBytes += chunk.byteLength;
    } catch (error) {
      console.error(`Error buffering response body for ${details.url}: ${error.message}`);
    }
  };

  filter.onstop = () => {
    filter.close();

    try {
      for (const monitor of monitors) {
        // Neither a disconnected profile nor an earlier redirect hop may
        // repopulate the final response cache from a stale stream.
        if (monitorCaptureOptions.get(monitor.id) === monitor.options &&
            requestDetails.get(details.requestId)?.hops.at(-1) === hop) {
          storeResponseBody(details.requestId, monitor, kept, totalBytes);
        }
      }
    } catch (error) {
      console.error(`Error storing response body for ${details.url}: ${error.message}`);
    }
  };

  filter.onerror = () => {
    console.log(`Response filter for ${details.url} stopped: ${filter.error}`);
  };
}

// Record what captureResponseBody read, as text when the content type allows it.
//
// size_bytes is the whole body even when content is null, so a caller that
// cannot get the bytes still learns how many there were.
//
// Only the last MAX_STORED_RESPONSE_BODIES are kept. A monitor on "*" sees
// every request the browser makes, and holding max_body_size for each of them
// would grow without limit for as long as monitoring runs. The size recorded on
// the request itself survives eviction, so an evicted request still reports how
// large its body was.
function storeResponseBody(requestId, monitor, chunks, totalBytes) {
  const requestDetail = requestDetails.get(requestId);
  const contentType = requestDetail?.response_content_type || '';

  if (requestDetail) {
    requestDetail.response_body_size = totalBytes;
  }

  const wanted = shouldCaptureContentType(contentType, monitor.options.content_types_to_capture);

  let remaining = monitor.options.max_body_size;
  const prefix = [];
  for (const chunk of chunks) {
    if (remaining <= 0) break;
    prefix.push(chunk.byteLength > remaining ? chunk.slice(0, remaining) : chunk);
    remaining -= prefix[prefix.length - 1].byteLength;
  }
  capturedResponseBodies.set(responseBodyKey(monitor.id, requestId), {
    content: wanted ? decodeResponseText(prefix, contentType) : null,
    content_type: contentType || null,
    size_bytes: totalBytes,
    truncated: totalBytes > monitor.options.max_body_size
  });

  while (capturedResponseBodies.size > MAX_STORED_RESPONSE_BODIES) {
    capturedResponseBodies.delete(capturedResponseBodies.keys().next().value);
  }
}

// Whether a response's content type is one the monitor asked to capture.
//
// An empty captureTypes means every type. A response with no content type at
// all matches nothing, since there is no way to tell what it holds.
function shouldCaptureContentType(contentType, captureTypes) {
  if (!captureTypes || captureTypes.length === 0) {
    return true;
  }
  if (!contentType) {
    return false;
  }

  return captureTypes.some(type => {
    if (type.includes('*')) {
      return contentType.startsWith(type.split('/')[0]);
    }
    return contentType.includes(type);
  });
}

// Join response chunks into a string, or null if the body is not text.
//
// Honours the charset the response declared, falling back to UTF-8 when it
// names one TextDecoder does not know.
function decodeResponseText(chunks, contentType) {
  if (!/^\s*(text\/|application\/(json|xml|javascript|xhtml\+xml))/i.test(contentType)) {
    return null;
  }

  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
  }

  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] || 'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch (error) {
    return new TextDecoder('utf-8').decode(body);
  }
}

// Request monitoring handlers
async function handleRequestsAction(id, action, data) {
  try {
    switch (action) {
      case 'requests.start_monitoring':
        // Always send debug message to test if WebSocket works
        console.log('📡 ALWAYS: requests.start_monitoring called');

        let captureOptions;
        try {
          captureOptions = normalizeMonitorOptions(data.options);
        } catch (error) {
          sendError(id, 'INVALID_PARAMETER', error.message);
          break;
        }
        const monitor_id = `mon_${Date.now()}`;
        const monitor = {
          id: monitor_id,
          url_patterns: data.url_patterns || [],
          options: captureOptions,
          tab_id: data.tab_id || null,
          started_at: new Date().toISOString(),
          status: 'active'
        };

        // Debug: Check what options we received
        console.log(`📡 DEBUG: Monitor options received: ${JSON.stringify(monitor.options)}`);

        // Register the monitor before the listeners go up, so the first request
        // through onBeforeRequest can already find it and tap its body.
        monitorCaptureOptions.set(monitor_id, captureOptions);
        activeMonitors.set(monitor_id, monitor);
        capturedRequests.set(monitor_id, []);
        startWebRequestMonitoring(monitor);

        sendResponse(id, action, {
          monitor_id: monitor_id,
          status: 'active',
          started_at: monitor.started_at,
          url_patterns: monitor.url_patterns,
          options: monitor.options
        });
        break;

      case 'requests.stop_monitoring':
        const monitorToStop = activeMonitors.get(data.monitor_id);
        if (!monitorToStop) {
          sendError(id, 'MONITOR_NOT_FOUND', `Monitor ${data.monitor_id} not found`);
          break;
        }

        // Calculate statistics
        const captured = capturedRequests.get(data.monitor_id) || [];
        const startTime = new Date(monitorToStop.started_at).getTime();
        const stopTime = Date.now();
        const durationSeconds = (stopTime - startTime) / 1000;

        // Remove monitor
        activeMonitors.delete(data.monitor_id);

        // Stop listeners if no more monitors
        if (activeMonitors.size === 0) {
          stopWebRequestMonitoring();
        }

        sendResponse(id, action, {
          monitor_id: data.monitor_id,
          status: 'stopped',
          stopped_at: new Date().toISOString(),
          total_requests_captured: captured.length,
          statistics: {
            duration_seconds: durationSeconds,
            requests_per_second: captured.length / Math.max(durationSeconds, 1),
            total_data_size: captured.reduce((sum, req) => sum + (req.response_size_bytes || 0), 0)
          }
        });
        break;

      case 'requests.list_captured':
        // An id nobody knows is an error rather than an empty list, which reads
        // the same as a monitor that is running and has caught nothing yet.
        // Monitors do not always end where the caller ended them: losing the
        // server connection clears every one of them.
        if (!capturedRequests.has(data.monitor_id)) {
          sendError(id, 'MONITOR_NOT_FOUND',
            `Monitor ${data.monitor_id} not found. It was never started, or the connection that started it has since closed.`);
          break;
        }

        const monitorRequests = capturedRequests.get(data.monitor_id);

        sendResponse(id, action, {
          monitor_id: data.monitor_id,
          total_requests: monitorRequests.length,
          requests: monitorRequests.map(req => ({
            request_id: req.request_id,
            url: req.url,
            method: req.method,
            status_code: req.status_code,
            duration_ms: req.duration_ms,
            timestamp: req.timestamp,
            tab_id: req.tab_id,
            type: req.type,
            error: req.error,
            ...redirectMetadata(requestDetails.get(req.request_id))
          }))
        });
        break;

      case 'requests.get_content':
        if (!capturedRequests.has(data.monitor_id)) {
          sendError(id, 'MONITOR_NOT_FOUND', `Monitor ${data.monitor_id} not found`);
          break;
        }
        if (!capturedRequests.get(data.monitor_id).some(item => item.request_id === data.request_id)) {
          sendError(id, 'REQUEST_NOT_FOUND', `Request ${data.request_id} was not captured by this monitor`);
          break;
        }
        const requestDetail = requestDetails.get(data.request_id);
        if (!requestDetail) {
          sendError(id, 'REQUEST_NOT_FOUND', `Request ${data.request_id} not found`);
          break;
        }

        // Extract headers from events
        let requestHeaders = {};
        let responseHeaders = {};
        let requestBody = null;

        for (const event of requestDetail.events) {
          if (monitorCaptureOptions.get(data.monitor_id)?.capture_request_bodies &&
              event.type === 'onBeforeRequest' && event.requestBody) {
            requestBody = event.requestBody;
          }
          if (event.type === 'onHeadersReceived' && event.responseHeaders) {
            responseHeaders = event.responseHeaders.reduce((acc, header) => {
              acc[header.name] = header.value;
              return acc;
            }, {});
          }
        }


        sendResponse(id, action, {
          request_id: data.request_id,
          url: requestDetail.url,
          method: requestDetail.method,
          status_code: requestDetail.status_code,
          error: requestDetail.error,
          ...redirectMetadata(requestDetail),
          request_headers: requestHeaders,
          response_headers: responseHeaders,
          request_body: {
            included: !!requestBody,
            content: requestBody ? JSON.stringify(requestBody) : null,
            content_type: requestHeaders['content-type'] || null,
            encoding: 'utf-8',
            size_bytes: requestBody ? JSON.stringify(requestBody).length : 0,
            truncated: false,
            saved_to_file: null
          },
          response_body: (() => {
            const capturedBody = capturedResponseBodies.get(responseBodyKey(data.monitor_id, data.request_id));

            if (capturedBody && capturedBody.content !== null) {
              return {
                included: true,
                content: capturedBody.content,
                content_type: capturedBody.content_type,
                encoding: 'utf-8',
                size_bytes: capturedBody.size_bytes,
                truncated: capturedBody.truncated,
                saved_to_file: null,
                note: "Response body read from the response stream"
              };
            }

            // No body to hand back, so say which of the reasons it was and give
            // the size anyway. The measured size is the body Firefox actually
            // delivered; Content-Length is only what the server claimed, and is
            // absent from most compressed responses.
            let note;
            if (!capturedBody) {
              note = "Response body not captured: monitoring did not ask for response bodies, or the response could not be filtered";
            } else if (capturedBody.content_type) {
              note = `Response body not captured: ${capturedBody.content_type} is not one of content_types_to_capture, or is not text`;
            } else {
              note = "Response body not captured: the response declared no content type";
            }

            const measured = requestDetail.response_body_size;
            const declared = requestDetail.response_content_length;

            return {
              included: false,
              content: null,
              content_type: responseHeaders['content-type'] || requestDetail.response_content_type || null,
              encoding: null,
              size_bytes: measured !== undefined ? measured : (declared !== undefined ? declared : null),
              truncated: false,
              saved_to_file: null,
              note: note
            };
          })()
        });
        break;

      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown requests action: ${action}`);
    }
  } catch (error) {
    sendError(id, 'API_ERROR', `Requests API error: ${error.message}`);
  }
}

// Test helper action handler
async function handleTestAction(id, action, data) {
  try {
    switch (action) {
      case 'test.get_popup_state':
        await handleGetPopupState(id, data);
        break;
        
      case 'test.get_options_state':
        await handleGetOptionsState(id, data);
        break;
        
      case 'test.get_storage_values':
        await handleGetStorageValues(id, data);
        break;
        
      case 'test.validate_ui_sync':
        await handleValidateUISync(id, data);
        break;
        
      case 'test.refresh_ui_state':
        await handleRefreshUIState(id, data);
        break;
        
      case 'test.visit_url':
        await handleVisitURL(id, data);
        break;
        
      case 'test.visit_multiple_urls':
        await handleVisitMultipleURLs(id, data);
        break;
        
      case 'test.clear_test_history':
        await handleClearTestHistory(id, data);
        break;
        

      default:
        sendError(id, 'UNKNOWN_ACTION', `Unknown test action: ${action}`);
    }
  } catch (error) {
    console.error(`Error handling test action ${action}:`, error);
    sendError(id, 'TEST_ERROR', `Test action failed: ${error.message}`, { action, error: error.toString() });
  }
}

// Legacy test.* storage projection, retained for protocol compatibility.
// These helpers do not inspect UI; real UI checks execute the page scripts.
async function handleGetPopupState(id, data) {
  try {
    const storageConfig = await browser.storage.sync.get({
      hostname: 'localhost',
      port: 8765,
      retryInterval: FoxMCPConfig.defaults.retryInterval,
      maxRetries: -1,
      pingTimeout: 5000,
      testPort: null,
      testHostname: null
    });
    
    const effective = FoxMCPConfig.effective(storageConfig);
    const effectiveHostname = effective.hostname;
    const effectivePort = effective.port;
    const serverUrl = FoxMCPConfig.socketUrl(effective);
    const hasTestOverrides = storageConfig.testPort !== null || storageConfig.testHostname !== null;
    
    sendResponse(id, 'test.get_popup_state', {
      ...(data?.includeConsentDiagnostics ? {consentDiagnostics: await scriptConsent.diagnostics()} : {}),
      serverUrl: serverUrl,
      retryInterval: storageConfig.retryInterval,
      maxRetries: storageConfig.maxRetries,
      pingTimeout: storageConfig.pingTimeout,
      hasTestOverrides: hasTestOverrides,
      effectiveHostname: effectiveHostname,
      effectivePort: effectivePort,
      testIndicatorShown: hasTestOverrides,
      storageValues: storageConfig
    });
  } catch (error) {
    sendError(id, 'STORAGE_ERROR', `Failed to get popup state: ${error.message}`);
  }
}

// Legacy test.* effective configuration projection (not editable UI fields).
async function handleGetOptionsState(id, data) {
  try {
    const storageConfig = await browser.storage.sync.get({
      hostname: 'localhost',
      port: 8765,
      retryInterval: FoxMCPConfig.defaults.retryInterval,
      maxRetries: -1,
      pingTimeout: 5000,
      testPort: null,
      testHostname: null
    });
    
    const effective = FoxMCPConfig.effective(storageConfig);
    const displayHostname = effective.hostname;
    const displayPort = effective.port;
    const webSocketUrl = FoxMCPConfig.socketUrl(effective);
    const hasTestOverrides = storageConfig.testPort !== null || storageConfig.testHostname !== null;
    
    sendResponse(id, 'test.get_options_state', {
      displayHostname: displayHostname,
      displayPort: displayPort,
      retryInterval: storageConfig.retryInterval,
      maxRetries: storageConfig.maxRetries,
      pingTimeout: storageConfig.pingTimeout,
      webSocketUrl: webSocketUrl,
      hasTestOverrides: hasTestOverrides,
      testOverrideWarningShown: hasTestOverrides,
      storageValues: storageConfig
    });
  } catch (error) {
    sendError(id, 'STORAGE_ERROR', `Failed to get options state: ${error.message}`);
  }
}

// Get raw storage values
async function handleGetStorageValues(id, data) {
  try {
    const storageConfig = await browser.storage.sync.get();
    sendResponse(id, 'test.get_storage_values', storageConfig);
  } catch (error) {
    sendError(id, 'STORAGE_ERROR', `Failed to get storage values: ${error.message}`);
  }
}

// Validate UI-storage synchronization
async function handleValidateUISync(id, data) {
  try {
    const { expectedValues } = data;
    
    // Get current storage values
    const storageConfig = await browser.storage.sync.get();
    
    // Get popup state
    const popupState = await getPopupStateForValidation(storageConfig);
    
    // Get options state  
    const optionsState = await getOptionsStateForValidation(storageConfig);
    
    // Check storage matches expected values
    let storageMatches = true;
    const issues = [];
    
    if (expectedValues) {
      for (const [key, expectedValue] of Object.entries(expectedValues)) {
        if (storageConfig[key] !== expectedValue) {
          storageMatches = false;
          issues.push(`Storage ${key}: expected ${expectedValue}, got ${storageConfig[key]}`);
        }
      }
    }
    
    // Validate popup displays correct effective values
    const effectiveHostname = storageConfig.testHostname || storageConfig.hostname || 'localhost';
    const effectivePort = storageConfig.testPort || storageConfig.port || 8765;
    
    const popupSyncValid = popupState.effectiveHostname === effectiveHostname && 
                          popupState.effectivePort === effectivePort;
    
    const optionsSyncValid = optionsState.displayHostname === effectiveHostname &&
                            optionsState.displayPort === effectivePort;
    
    if (!popupSyncValid) {
      issues.push(`Popup sync invalid: expected ${effectiveHostname}:${effectivePort}, got ${popupState.effectiveHostname}:${popupState.effectivePort}`);
    }
    
    if (!optionsSyncValid) {
      issues.push(`Options sync invalid: expected ${effectiveHostname}:${effectivePort}, got ${optionsState.displayHostname}:${optionsState.displayPort}`);
    }
    
    sendResponse(id, 'test.validate_ui_sync', {
      popupSyncValid: popupSyncValid,
      optionsSyncValid: optionsSyncValid,
      storageMatches: storageMatches,
      effectiveValues: {
        hostname: effectiveHostname,
        port: effectivePort
      },
      issues: issues
    });
  } catch (error) {
    sendError(id, 'VALIDATION_ERROR', `Failed to validate UI sync: ${error.message}`);
  }
}

// Trigger UI state refresh
async function handleRefreshUIState(id, data) {
  try {
    // This simulates what happens when popup/options pages refresh
    // In practice, this would trigger any cached state to be cleared
    // and force re-reading from storage
    
    // For now, we just confirm the action was received
    sendResponse(id, 'test.refresh_ui_state', {
      refreshed: true,
      popupStateUpdated: true,
      optionsStateUpdated: true,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    sendError(id, 'REFRESH_ERROR', `Failed to refresh UI state: ${error.message}`);
  }
}

// Helper function for validation
async function getPopupStateForValidation(storageConfig) {
  const effectiveHostname = storageConfig.testHostname || storageConfig.hostname || 'localhost';
  const effectivePort = storageConfig.testPort || storageConfig.port || 8765;
  
  return {
    effectiveHostname,
    effectivePort,
    hasTestOverrides: storageConfig.testPort !== null || storageConfig.testHostname !== null
  };
}

// Helper function for validation
async function getOptionsStateForValidation(storageConfig) {
  const displayHostname = storageConfig.testHostname || storageConfig.hostname;
  const displayPort = storageConfig.testPort || storageConfig.port;
  
  return {
    displayHostname,
    displayPort,
    hasTestOverrides: storageConfig.testPort !== null || storageConfig.testHostname !== null
  };
}

// Test Helper: Visit a URL to create browser history
async function handleVisitURL(id, data) {
  try {
    const url = data.url;
    const waitTime = data.waitTime || 8000; // Increased default wait time

    if (!url) {
      sendError(id, 'INVALID_PARAMETERS', 'URL is required for test.visit_url');
      return;
    }

    console.log(`[FoxMCP] Starting visit to URL: ${url}`);

    // Create a new tab with the URL
    const tab = await browser.tabs.create({
      url: url,
      active: false // Don't make it active to avoid disrupting tests
    });

    console.log(`[FoxMCP] Created tab ${tab.id} for URL: ${url}`);

    // Wait for the tab to actually complete loading
    let tabLoaded = false;
    let loadStartTime = Date.now();
    const maxWaitTime = Math.max(waitTime, 10000); // At least 10 seconds

    // Set up a listener for tab updates
    const tabUpdateListener = (tabId, changeInfo, updatedTab) => {
      if (tabId === tab.id && changeInfo.status === 'complete') {
        console.log(`[FoxMCP] Tab ${tab.id} finished loading`);
        tabLoaded = true;
      }
    };

    browser.tabs.onUpdated.addListener(tabUpdateListener);

    try {
      // Wait for either tab to load or timeout
      while (!tabLoaded && (Date.now() - loadStartTime) < maxWaitTime) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }

      if (tabLoaded) {
        console.log(`[FoxMCP] Tab loaded in ${Date.now() - loadStartTime}ms`);
        // Give additional time for history to be recorded
        console.log(`[FoxMCP] Waiting additional time for history recording...`);
        await new Promise(resolve => setTimeout(resolve, 3000));
      } else {
        console.log(`[FoxMCP] Tab did not complete loading within ${maxWaitTime}ms, proceeding anyway`);
        // Still wait the original wait time as fallback
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }

    } finally {
      // Clean up the listener
      browser.tabs.onUpdated.removeListener(tabUpdateListener);
    }

    console.log(`[FoxMCP] Closing tab ${tab.id}`);

    // Close the tab
    await browser.tabs.remove(tab.id);

    console.log(`[FoxMCP] Successfully visited and closed: ${url}`);

    sendResponse(id, 'test.visit_url', {
      success: true,
      url: url,
      tabId: tab.id,
      visitTime: new Date().toISOString(),
      loadTime: Date.now() - loadStartTime,
      tabLoaded: tabLoaded,
      message: `Successfully visited ${url} (loaded: ${tabLoaded})`
    });
    
  } catch (error) {
    sendError(id, 'VISIT_URL_ERROR', `Failed to visit URL: ${error.message}`);
  }
}

// Test Helper: Visit multiple URLs to create test history
async function handleVisitMultipleURLs(id, data) {
  try {
    const urls = data.urls || [];
    const waitTime = data.waitTime || 8000; // Increased time to wait at each URL
    const delayBetween = data.delayBetween || 3000; // Increased delay between visits

    if (!Array.isArray(urls) || urls.length === 0) {
      sendError(id, 'INVALID_PARAMETERS', 'urls array is required for test.visit_multiple_urls');
      return;
    }

    console.log(`[FoxMCP] Starting visit to ${urls.length} URLs`);
    const results = [];

    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      console.log(`[FoxMCP] Visiting URL ${i + 1}/${urls.length}: ${url}`);

      try {
        // Use the same improved logic as single URL visit
        const tab = await browser.tabs.create({
          url: url,
          active: false
        });

        let tabLoaded = false;
        let loadStartTime = Date.now();
        const maxWaitTime = Math.max(waitTime, 10000);

        // Set up tab update listener
        const tabUpdateListener = (tabId, changeInfo, updatedTab) => {
          if (tabId === tab.id && changeInfo.status === 'complete') {
            console.log(`[FoxMCP] Tab ${tab.id} finished loading URL ${i + 1}`);
            tabLoaded = true;
          }
        };

        browser.tabs.onUpdated.addListener(tabUpdateListener);

        try {
          // Wait for tab to load or timeout
          while (!tabLoaded && (Date.now() - loadStartTime) < maxWaitTime) {
            await new Promise(resolve => setTimeout(resolve, 500));
          }

          if (tabLoaded) {
            console.log(`[FoxMCP] URL ${i + 1} loaded in ${Date.now() - loadStartTime}ms`);
            // Extra wait for history recording
            await new Promise(resolve => setTimeout(resolve, 2000));
          } else {
            console.log(`[FoxMCP] URL ${i + 1} did not complete loading within ${maxWaitTime}ms`);
            await new Promise(resolve => setTimeout(resolve, waitTime));
          }

        } finally {
          browser.tabs.onUpdated.removeListener(tabUpdateListener);
        }

        // Close the tab
        await browser.tabs.remove(tab.id);

        results.push({
          url: url,
          success: true,
          tabId: tab.id,
          visitTime: new Date().toISOString(),
          loadTime: Date.now() - loadStartTime,
          tabLoaded: tabLoaded
        });
        
        // Small delay between visits
        if (i < urls.length - 1) {
          await new Promise(resolve => setTimeout(resolve, delayBetween));
        }
        
      } catch (error) {
        results.push({
          url: url,
          success: false,
          error: error.message
        });
      }
    }
    
    const successCount = results.filter(r => r.success).length;
    
    sendResponse(id, 'test.visit_multiple_urls', {
      success: true,
      totalUrls: urls.length,
      successfulVisits: successCount,
      failedVisits: urls.length - successCount,
      results: results,
      message: `Visited ${successCount}/${urls.length} URLs successfully`
    });
    
  } catch (error) {
    sendError(id, 'VISIT_MULTIPLE_URLS_ERROR', `Failed to visit multiple URLs: ${error.message}`);
  }
}

// Test Helper: Clear test history (for cleanup)
async function handleClearTestHistory(id, data) {
  try {
    const urls = data.urls || [];
    const clearAll = data.clearAll || false;
    
    if (clearAll) {
      // Clear all history (use with caution in tests)
      await browser.history.deleteAll();
      
      sendResponse(id, 'test.clear_test_history', {
        success: true,
        action: 'cleared_all',
        message: 'All browser history cleared'
      });
    } else if (urls.length > 0) {
      // Clear specific URLs
      const results = [];
      
      for (const url of urls) {
        try {
          await browser.history.deleteUrl({ url: url });
          results.push({ url: url, success: true });
        } catch (error) {
          results.push({ url: url, success: false, error: error.message });
        }
      }
      
      const successCount = results.filter(r => r.success).length;
      
      sendResponse(id, 'test.clear_test_history', {
        success: true,
        action: 'cleared_specific_urls',
        totalUrls: urls.length,
        successfulClears: successCount,
        failedClears: urls.length - successCount,
        results: results,
        message: `Cleared ${successCount}/${urls.length} URLs from history`
      });
    } else {
      sendError(id, 'INVALID_PARAMETERS', 'Either clearAll:true or urls array is required');
    }
    
  } catch (error) {
    sendError(id, 'CLEAR_HISTORY_ERROR', `Failed to clear test history: ${error.message}`);
  }
}


// React to actual sync changes, including updates made by another Firefox.
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  const relevant = Object.keys(FoxMCPConfig.storageDefaults).some(key =>
    changes[key] && changes[key].newValue !== changes[key].oldValue);
  if (relevant) serializeConfiguration(loadConfig);
});

// Queue initialization ahead of any UI/storage operation. A delayed initial
// read can never replace settings saved afterwards, and invalid config never
// falls back to connecting to a different server.
serializeConfiguration(async () => {
  try {
    await loadConfig();
  } catch (error) {
    configError = `Could not load settings: ${error.message}`;
    connectionState = 'configuration_error';
  }
});
