// De aanbieders waar DawgAgent mee kan werken. Alle vier zijn OpenAI-compatibel
// (/chat/completions en /models); alleen het adres, de sleutel en de modellen verschillen.
// Deze lijst is de enige plek waar dat staat: het hoofdproces én de interface lezen hem hier.
const PROVIDERS = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    keyHint: 'sk-…',
    keyPrefixes: ['sk-'],
    keyUrl: 'https://platform.deepseek.com/api_keys',
    env: 'DEEPSEEK_API_KEY',
    defaultModel: 'deepseek-flash',
    cheapModel: 'deepseek-flash',
    thinking: 'deepseek', // thinking: {type} + reasoning_effort
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek Flash', desc: 'V4.1 · snel, goedkoop, ziet afbeeldingen', vision: true },
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', desc: 'Groot model · geen afbeeldingen', vision: false },
    ],
  },
  abliteration: {
    id: 'abliteration',
    label: 'Abliteration',
    baseUrl: 'https://api.abliteration.ai/v1',
    keyHint: 'ak_…',
    keyPrefixes: ['ak_'],
    keyUrl: 'https://abliteration.ai/console/api-keys',
    env: 'ABLIT_KEY',
    defaultModel: 'abliterated-model-large-v2',
    cheapModel: 'abliterated-model-large-flash',
    thinking: 'effort', // reasoning_effort: none | low | high | max
    models: [
      { id: 'abliterated-model-large-v2', label: 'Abliterated Large v2', desc: 'GLM-5.3 · 1M context · tekst', vision: false },
      { id: 'abliterated-model-large-flash', label: 'Abliterated Large Flash', desc: 'DeepSeek V4.1 Flash · 1M context · ziet afbeeldingen', vision: true },
      { id: 'abliterated-model', label: 'Abliterated Model', desc: '262k context · ziet afbeeldingen', vision: true },
      { id: 'abliterated-model-large', label: 'Abliterated Large (oud)', desc: 'Verouderd model, blijft werken', vision: false },
    ],
  },
  oathbreaker: {
    id: 'oathbreaker',
    label: 'Oathbreaker',
    baseUrl: 'https://oathbreaker.ai/v1',
    keyHint: 'plak je Oathbreaker-sleutel…',
    // Het sleutelformaat staat niet in de documentatie; niet op een prefix controleren.
    keyPrefixes: [],
    keyUrl: 'https://oathbreaker.ai/dashboard',
    env: 'OATHBREAKER_API_KEY',
    defaultModel: 'oathbreaker-glm-5.3',
    cheapModel: 'oathbreaker-glm-5.3-flash',
    thinking: 'oathbreaker', // reasoning_effort: low | high | max (altijd aan)
    alwaysReasoning: true, // de redenering telt mee in max_tokens: kleine budgetten geven een leeg antwoord
    vision: false, // deze modellen lezen alleen tekst; ook voor modellen die /models nog niet kende
    maxTools: 128, // harde limiet van de API: 400 "Provide between 1 and 128 function tools"
    maxToolDepth: 8, // dieper schema = 400 "Tool JSON is too complex" (8 objecten gaat net niet meer)
    models: [
      { id: 'oathbreaker-glm-5.3', label: 'Oathbreaker GLM-5.3', desc: 'GLM-5.3 Abliterated · 131k context · tekst · $3/$4 per 1M', vision: false },
      { id: 'oathbreaker-glm-5.3-flash', label: 'Oathbreaker Flash', desc: 'GLM-5.3 Flash · 131k context · tekst · $0,40/$1,20 per 1M', vision: false },
      { id: 'oathbreaker-deepseek-v4.1-flash', label: 'Oathbreaker DeepSeek V4.1 Flash', desc: 'DeepSeek V4.1 Flash Abliterated · 131k context · tekst · $0,40/$1,20 per 1M', vision: false },
      { id: 'oathbreaker-deepseek-v4.1-flash-fast', label: 'Oathbreaker DeepSeek Fast', desc: 'DeepSeek V4.1 Flash Fast · 131k context · tekst · $0,50/$1,50 per 1M', vision: false },
      { id: 'oathbreaker-kimi-k3.1-pro', label: 'Oathbreaker Kimi K3.1 Pro', desc: 'Kimi K3.1 Pro Abliterated · 131k context · tekst · $4,50/$9 per 1M', vision: false },
    ],
  },
  custom: {
    id: 'custom',
    label: 'Eigen API',
    baseUrl: 'https://api.openai.com/v1',
    keyHint: 'sleutel…',
    keyPrefixes: [],
    keyUrl: '',
    env: 'OPENAI_API_KEY',
    defaultModel: '',
    cheapModel: '',
    thinking: 'effort',
    models: [],
  },
};

const LIST = Object.values(PROVIDERS);

function list() {
  return LIST;
}

function get(id) {
  return PROVIDERS[id] || PROVIDERS.deepseek;
}

function isProvider(id) {
  return Boolean(PROVIDERS[id]);
}

// Welke aanbieder hoort bij deze configuratie? Het adres is leidend (ook voor oude
// configs die alleen een baseUrl hadden), daarna de provider-keuze.
function detect(cfg = {}) {
  const url = String(cfg.baseUrl || '');
  if (cfg.provider === 'custom') return 'custom';
  if (/deepseek\.com/i.test(url)) return 'deepseek';
  if (/abliteration\.(ai|cc)/i.test(url)) return 'abliteration';
  if (/oathbreaker\.ai/i.test(url)) return 'oathbreaker';
  if (isProvider(cfg.provider) && !url) return cfg.provider;
  if (isProvider(cfg.provider) && cfg.provider !== 'deepseek') return cfg.provider;
  return url ? 'custom' : 'deepseek';
}

function label(cfg = {}) {
  return get(detect(cfg)).label;
}

// Modellen van een aanbieder: de vaste lijst plus wat /v1/models teruggaf bij het
// controleren van de sleutel (config.providerModels).
function modelsFor(providerId, found = {}) {
  const provider = get(providerId);
  const models = provider.models.map((m) => ({ ...m, provider: provider.id, providerLabel: provider.label }));
  const known = new Set(models.map((m) => m.id));
  for (const id of found?.[provider.id] || []) {
    if (known.has(id)) continue;
    known.add(id);
    models.push({ id, label: id, desc: 'Ontdekt bij deze aanbieder', vision: provider.vision !== false, provider: provider.id, providerLabel: provider.label });
  }
  return models;
}

function modelInfo(providerId, modelId, found = {}) {
  return modelsFor(providerId, found).find((m) => m.id === modelId) || null;
}

// Het goedkoopste model van de aanbieder, voor achtergrondwerkjes (chattitels,
// samenvatten, The Brain). Leeg = laat het gekozen model staan.
function cheapModel(cfg = {}) {
  return get(detect(cfg)).cheapModel || '';
}

// De denkparameters per aanbieder.
// DeepSeek wil thinking:{type} en reasoning_effort; Abliteration kent alleen
// reasoning_effort met none/low/high/max (none = niet nadenken). Oathbreaker denkt
// altijd: low/high/max, en "uit" wordt daar het laagste niveau (low) — de gateway
// rondt none/minimal/medium zelf ook naar low af.
function thinkingParams(cfg = {}) {
  const id = detect(cfg);
  const level = cfg.thinking || 'high';
  if (id === 'deepseek') {
    if (level === 'off') return { thinking: { type: 'disabled' } };
    return { thinking: { type: 'enabled' }, reasoning_effort: level };
  }
  if (id === 'abliteration') return { reasoning_effort: level === 'off' ? 'none' : level };
  if (id === 'oathbreaker') return { reasoning_effort: level === 'off' ? 'low' : level };
  // Eigen API: niets meesturen als nadenken uit staat, anders de gevraagde inspanning.
  return level === 'off' ? {} : { reasoning_effort: level };
}

module.exports = { PROVIDERS, list, get, isProvider, detect, label, modelsFor, modelInfo, cheapModel, thinkingParams };
