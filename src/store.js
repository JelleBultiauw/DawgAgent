// Opslag: instellingen, API-sleutel en chats in ~/Library/Application Support/DawgAgent
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = app.getPath('userData');
const PATHS = {
  data: DATA_DIR,
  sessions: path.join(DATA_DIR, 'sessions'),
  skills: path.join(DATA_DIR, 'skills'),
  snapshots: path.join(DATA_DIR, 'snapshots'),
  bin: path.join(DATA_DIR, 'bin'),
  tmp: path.join(DATA_DIR, 'tmp'),
};
for (const dir of Object.values(PATHS)) fs.mkdirSync(dir, { recursive: true });

const DEFAULTS = {
  provider: 'deepseek', // deepseek | abliteration | oathbreaker | custom — zie src/providers.js
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  providerModels: {}, // wat /v1/models per aanbieder teruggaf: { abliteration: ['…'] }
  thinking: 'high', // off | low | high | max
  vision: true,
  approval: 'edits', // ask | edits | auto
  workspace: os.homedir(),
  computerUse: false,
  hideDuringComputerUse: true,
  browser: true, // Chrome-extensie "DawgAgent Browser"

  customInstructions: '',
  connectors: [],
  disabledSkills: [],
  maxSteps: 150,
  // Gewone chats: boven dit aantal tokens aan context wordt het oudere deel van het gesprek
  // samengevat (0 = nooit). Elke stap in een beurt stuurt de hele geschiedenis opnieuw mee,
  // dus dit is de grootste besparing op lange chats zonder dat je iets kwijtraakt.
  compactAtTokens: 80000,

  autoTodos: false, // laat DawgAgent standaard een takenlijst bijhouden (Taken-paneel)
  secretAgent: false, // DawgSecretAgent-modus: alleen naam + logo veranderen, verder niets
  brain: { auto: true }, // The Brain: na elke beurt zelf herinneringen opschrijven en relevante herinneringen meesturen
  lang: 'auto', // taal van de app: 'auto' = die van de Mac, anders bijv. 'nl' of 'en'
  panelOpen: false, // zijpaneel open bij het starten
  panelTab: 'chat',
  panelWidth: 400,
  panelUrl: 'https://www.google.com', // startpagina van de browser in het zijpaneel
  chatGroups: [], // eigen chatgroepen in de zijbalk: [{ id, name, created }]
};

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

// ---------- instellingen ----------
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const KEY_FILE = path.join(DATA_DIR, 'credentials.json');

const providers = require('./providers');

function getConfig() {
  return { ...DEFAULTS, ...readJson(CONFIG_FILE, {}) };
}

function setConfig(patch) {
  const prev = getConfig();
  const next = { ...prev, ...patch };
  // Van aanbieder wisselen: het adres en (zo nodig) het model gaan mee, tenzij de
  // aanroeper ze zelf meegeeft. Zo blijft baseUrl altijd bij de gekozen aanbieder passen.
  if (patch.provider && patch.provider !== prev.provider && providers.isProvider(patch.provider)) {
    const provider = providers.get(patch.provider);
    if (!('baseUrl' in patch) && patch.provider !== 'custom') next.baseUrl = provider.baseUrl;
    // Naar "Eigen API" zonder eigen adres: een adres van een bekende aanbieder zou
    // anders blijven staan en de keuze meteen weer overschrijven.
    if (!('baseUrl' in patch) && patch.provider === 'custom' && providers.detect({ baseUrl: next.baseUrl }) !== 'custom') {
      next.baseUrl = provider.baseUrl;
    }
    const known = providers.modelsFor(patch.provider, next.providerModels).some((m) => m.id === next.model);
    if (!('model' in patch) && !known && provider.defaultModel) {
      next.model = provider.defaultModel;
      const info = providers.modelInfo(patch.provider, provider.defaultModel, next.providerModels);
      if (info && !('vision' in patch)) next.vision = info.vision !== false;
    }
    // Een aanbieder die alleen tekst leest (Oathbreaker): nooit afbeeldingen meesturen.
    if (!('vision' in patch) && provider.vision === false) next.vision = false;
  }
  writeJson(CONFIG_FILE, next);
  return next;
}

// De actieve aanbieder volgens de instellingen (het adres is leidend).
function activeProvider(cfg = getConfig()) {
  return providers.detect(cfg);
}

// Wat de interface mag weten: instellingen + welke sleutels er zijn (nooit de sleutels zelf).
function configSnapshot() {
  const cfg = getConfig();
  const provider = activeProvider(cfg);
  const keys = {};
  for (const p of providers.list()) keys[p.id] = Boolean(getApiKey(p.id));
  return { ...cfg, provider, hasKey: Boolean(getApiKey(provider)), keys };
}

// Haalt onzichtbare tekens, spaties, aanhalingstekens en een eventueel "Bearer " weg uit een geplakte sleutel.
function cleanApiKey(apiKey) {
  return String(apiKey || '')
    .replace(/^\s*(authorization:\s*)?bearer\s+/i, '')
    .replace(/[^\x21-\x7E]/g, '')
    .replace(/^["'`]+|["'`]+$/g, '');
}

// Elke aanbieder heeft zijn eigen sleutel. Oude installaties hebben één "apiKey"-veld
// (DeepSeek); dat blijft gewoon werken en wordt bij een nieuwe DeepSeek-sleutel bijgewerkt.
function readKeys() {
  const creds = readJson(KEY_FILE, {});
  return { legacy: creds.apiKey || '', keys: { ...(creds.keys || {}) } };
}

function getApiKey(providerId) {
  const id = providerId || activeProvider();
  const { legacy, keys } = readKeys();
  let key = keys[id];
  if (!key && id === 'deepseek') key = legacy;
  if (!key) key = process.env[providers.get(id).env] || '';
  if (!key && id === 'deepseek') key = process.env.DEEPSEEK_API_KEY || '';
  return cleanApiKey(key);
}

function setApiKey(apiKey, providerId) {
  const id = providerId || activeProvider();
  const clean = cleanApiKey(apiKey);
  const stored = readKeys();
  const keys = { ...stored.keys };
  if (clean) keys[id] = clean;
  else delete keys[id];
  const next = { keys };
  // Het oude veld blijft de DeepSeek-sleutel, zodat niets dat het nog leest omvalt.
  next.apiKey = id === 'deepseek' ? clean : stored.legacy;
  writeJson(KEY_FILE, next, 0o600);
  fs.chmodSync(KEY_FILE, 0o600);
}

function clearApiKey(providerId) {
  setApiKey('', providerId || activeProvider());
}

function hasApiKey(providerId) {
  return Boolean(getApiKey(providerId));
}

// Onthoud wat /v1/models teruggaf, zodat de modelkeuze ook nieuwe modellen toont.
function rememberModels(providerId, modelIds) {
  if (!Array.isArray(modelIds) || !modelIds.length) return getConfig();
  const known = getConfig().providerModels || {};
  const merged = [...new Set([...(known[providerId] || []), ...modelIds.filter((m) => typeof m === 'string')])].slice(0, 200);
  return setConfig({ providerModels: { ...known, [providerId]: merged } });
}

// ---------- chats ----------
const INDEX_FILE = path.join(PATHS.sessions, 'index.json');
let index = readJson(INDEX_FILE, {});

function saveIndex() {
  writeJson(INDEX_FILE, index);
}

function sessionFile(id) {
  return path.join(PATHS.sessions, `${id}.json`);
}

function filesDir(id) {
  const dir = path.join(PATHS.sessions, id, 'files');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function newSession(workspace) {
  const id = `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  return {
    id,
    title: require('./i18n').t('Nieuwe chat'),
    created: Date.now(),
    updated: Date.now(),
    workspace: workspace || getConfig().workspace,
    messages: [],
    todos: [],
    allow: {},
    usage: { input: 0, output: 0, cached: 0, lastPrompt: 0 },
  };
}

function loadSession(id) {
  return readJson(sessionFile(id), null);
}

function saveSession(s) {
  s.updated = Date.now();
  writeJson(sessionFile(s.id), s);
  const rec = { id: s.id, title: s.title, updated: s.updated, workspace: s.workspace, count: s.messages.length };
  if (s.parentId) rec.parentId = s.parentId; // zijchat: hoort bij de chat in het hoofdvenster
  if (s.kind) rec.kind = s.kind; // 'blox' = BloxCode staat aan in deze chat
  if (s.study && s.study !== 'off') rec.study = s.study; // 'study' | 'test' = study-modus in deze chat
  if (s.pinned) rec.pinned = true; // vastgezet bovenaan de zijbalk
  if (s.group) rec.group = s.group; // id van de chatgroep waarin hij zit
  index[s.id] = rec;
  saveIndex();
}

// Vastzetten of in een groep zetten (groupId null = uit de groep).
function setSessionFlags(id, patch = {}) {
  const s = loadSession(id);
  if (!s) return null;
  if ('pinned' in patch) s.pinned = Boolean(patch.pinned);
  if ('group' in patch) s.group = patch.group || null;
  saveSession(s);
  return index[id] || null;
}

// ---------- chatgroepen ----------
// Groepen staan in de instellingen (config.json): [{ id, name, created }]. De chats zelf
// wijzen met hun id naar de groep, zodat een groep verwijderen nooit chats kan kwijtraken.
function chatGroups() {
  const groups = getConfig().chatGroups;
  return Array.isArray(groups) ? groups : [];
}

function makeGroupId() {
  return `g${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
}

function createChatGroup(name) {
  const clean = String(name || '').trim().slice(0, 60);
  const group = { id: makeGroupId(), name: clean || require('./i18n').t('Nieuwe groep'), created: Date.now() };
  setConfig({ chatGroups: [...chatGroups(), group] });
  return group;
}

function renameChatGroup(id, name) {
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) return null;
  setConfig({ chatGroups: chatGroups().map((g) => (g.id === id ? { ...g, name: clean } : g)) });
  return clean;
}

// Groep weg: de chats blijven bestaan en vallen terug in de gewone lijst.
function deleteChatGroup(id) {
  setConfig({ chatGroups: chatGroups().filter((g) => g.id !== id) });
  for (const rec of Object.values(index)) {
    if (rec.group !== id) continue;
    const s = loadSession(rec.id);
    if (s && s.group === id) {
      s.group = null;
      saveSession(s); // werkt ook de index bij
    }
  }
  return true;
}

// Zijchats (het chatpaneel naast de chat) blijven uit de gewone chatlijst.
// Zonder kind: alle chats (ook die met BloxCode aan). Met kind: alleen 'chat' of 'blox'.
function listSessions(kind = null) {
  return Object.values(index)
    .filter((s) => s.count > 0 && !s.parentId && (!kind || (s.kind || 'chat') === kind))
    .sort((a, b) => b.updated - a.updated);
}

// De zijchat die bij deze chat hoort (de meest recente), of null.
function latestSide(parentId) {
  return (
    Object.values(index)
      .filter((s) => s.parentId === parentId)
      .sort((a, b) => b.updated - a.updated)[0] || null
  );
}

// Alle zijchats van een chat (bij het verwijderen van die chat).
function sideSessions(parentId) {
  return Object.values(index).filter((s) => s.parentId === parentId).map((s) => s.id);
}

function renameSession(id, title) {
  const s = loadSession(id);
  if (!s) return;
  s.title = title;
  saveSession(s);
}

async function deleteSession(id) {
  const { shell } = require('electron');
  for (const p of [sessionFile(id), path.join(PATHS.sessions, id)]) {
    if (fs.existsSync(p)) await shell.trashItem(p).catch(() => {});
  }
  delete index[id];
  saveIndex();
}

// Lege chats (nooit een bericht verstuurd) van meer dan een uur oud opruimen.
function cleanupEmptySessions() {
  const cutoff = Date.now() - 3600 * 1000;
  for (const s of Object.values(index)) {
    if (s.count > 0 || s.updated > cutoff) continue;
    fs.rmSync(sessionFile(s.id), { force: true });
    fs.rmSync(path.join(PATHS.sessions, s.id), { recursive: true, force: true });
    delete index[s.id];
  }
  saveIndex();
}

module.exports = {
  cleanupEmptySessions,
  PATHS,
  DEFAULTS,
  readJson,
  writeJson,
  getConfig,
  setConfig,
  configSnapshot,
  activeProvider,
  getApiKey,
  setApiKey,
  clearApiKey,
  hasApiKey,
  rememberModels,
  cleanApiKey,
  newSession,
  loadSession,
  saveSession,
  listSessions,
  latestSide,
  sideSessions,
  renameSession,
  deleteSession,
  setSessionFlags,
  chatGroups,
  createChatGroup,
  renameChatGroup,
  deleteChatGroup,
  filesDir,
};
