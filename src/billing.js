// Saldo (tegoed) van de gekozen aanbieder.
// DeepSeek: GET /user/balance → balance_infos[].total_balance (per valuta).
// Abliteration: GET /v1/credits → data.total_credits (gekocht) en data.total_usage (gebruikt),
// het overgebleven bedrag is het verschil. Oathbreaker: GET /v1/account/balance → total,
// held en available in USD (held = gereserveerd voor een lopend verzoek).
// Alle drie zijn OpenAI-achtige JSON met een bearer-token.
const crypto = require('crypto');
const { httpFetch, describeNetError } = require('./http');
const providers = require('./providers');

const CACHE_MS = 60000;
const ERROR_CACHE_MS = 15000;
const cache = new Map();

function friendly(status, body) {
  let msg = body;
  try {
    msg = JSON.parse(body).error?.message || body;
  } catch {}
  if (status === 401) return 'API-sleutel ongeldig (401)';
  if (status === 403) return 'Geen toegang tot het saldo (403)';
  if (status === 429) return 'Te veel verzoeken (429), probeer zo opnieuw';
  return `Saldo ophalen lukte niet (${status})${msg ? `: ${String(msg).slice(0, 200)}` : ''}`;
}

async function getJson(url, apiKey) {
  const res = await httpFetch(url, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(friendly(res.status, await res.text().catch(() => '')));
  return res.json();
}

async function fetchBalance(providerId, cfg, apiKey) {
  // Het adres waar de chat ook naartoe gaat als deze aanbieder actief is; anders het
  // vaste adres van de aanbieder (zo kan het saldo van beide opgevraagd worden).
  const base = String(
    cfg?.provider === providerId && cfg.baseUrl ? cfg.baseUrl : providers.get(providerId).baseUrl || '',
  ).replace(/\/+$/, '');

  if (providerId === 'deepseek') {
    // Het saldo staat op de root, ook als het chat-adres met /v1 eindigt.
    const json = await getJson(`${base.replace(/\/v1$/i, '')}/user/balance`, apiKey);
    const balances = (json.balance_infos || []).map((b) => ({
      currency: b.currency || 'CNY',
      amount: Number(b.total_balance),
      granted: Number(b.granted_balance || 0),
      toppedUp: Number(b.topped_up_balance || 0),
    }));
    return { ok: true, provider: providerId, available: json.is_available !== false, balances };
  }

  if (providerId === 'abliteration') {
    const json = await getJson(`${base}/credits`, apiKey);
    const d = json.data || {};
    const total = Number(d.total_credits) || 0;
    const used = Number(d.total_usage) || 0;
    return {
      ok: true,
      provider: providerId,
      currency: 'USD',
      remaining: Math.max(0, Math.round((total - used) * 100) / 100),
      total,
      used,
    };
  }

  if (providerId === 'oathbreaker') {
    const json = await getJson(`${base}/account/balance`, apiKey);
    // De velden staan los of onder "data"; namen zijn *_usd. Onbekend veld = overslaan.
    const d = json.data && typeof json.data === 'object' ? json.data : json;
    const num = (...names) => {
      for (const name of names) {
        const value = d[name];
        if (value !== undefined && value !== null && Number.isFinite(Number(value))) return Number(value);
      }
      return null;
    };
    const round = (n) => Math.round(n * 100) / 100;
    const total = num('total_usd', 'total');
    const held = num('held_usd', 'held', 'held_credit', 'held_balance');
    const available = num('available_usd', 'available', 'available_credit');
    const remaining = available ?? (total !== null && held !== null ? total - held : total);
    if (remaining === null) {
      return { ok: false, provider: providerId, error: 'Het antwoord van Oathbreaker bevatte geen saldo.' };
    }
    return {
      ok: true,
      provider: providerId,
      currency: 'USD',
      remaining: round(remaining),
      total: total === null ? round(remaining) : round(total),
      held: round(held || 0),
      chatOnly: round(num('chat_only_usd') || 0),
      live: typeof d.live === 'boolean' ? d.live : null,
      status: typeof d.status === 'string' ? d.status : '',
    };
  }

  return { ok: false, provider: providerId, error: 'Saldo is alleen bekend bij DeepSeek, Abliteration en Oathbreaker.' };
}

// `force` slaat de cache over (de knop "Verversen").
async function get({ providerId, cfg, apiKey, force = false }) {
  const id = providers.isProvider(providerId) ? providerId : 'deepseek';
  if (!apiKey) return { ok: false, provider: id, error: 'Nog geen API-sleutel voor deze aanbieder.' };

  const cacheKey = `${id}:${crypto.createHash('sha1').update(String(apiKey)).digest('hex').slice(0, 12)}`;
  const hit = cache.get(cacheKey);
  if (!force && hit && Date.now() - hit.at < (hit.value.ok ? CACHE_MS : ERROR_CACHE_MS)) return hit.value;

  let value;
  try {
    value = await fetchBalance(id, cfg || {}, apiKey);
  } catch (e) {
    value = { ok: false, provider: id, error: describeNetError(e) };
  }
  cache.set(cacheKey, { at: Date.now(), value });
  return value;
}

function clear(providerId) {
  for (const key of cache.keys()) if (!providerId || key.startsWith(`${providerId}:`)) cache.delete(key);
}

module.exports = { get, clear };
