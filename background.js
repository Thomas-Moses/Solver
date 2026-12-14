const SYSTEM =
  "You answer exam questions. Reason briefly, then commit. Reply with STRICT JSON only, no markdown fences.\n" +
  "<output_format>{\"reasoning\":\"<1-2 sentences>\",\"choice\":<n|array>,\"answer_text\":\"<string>\",\"confidence\":<0..1>}</output_format>\n" +
  "choice is the 1-based option number, or an array for multi-select. For short answer or essay set choice 0 and put the text in answer_text, wrapped as FINAL_ANSWER: [text]. " +
  "For matching, choice is an array of option indices in dropdown order. If genuinely unsure use choice 0 and confidence below 0.4.";

const STRONG = { openai: "gpt-4o", groq: "llama-3.3-70b-versatile", gemini: "gemini-3.5-flash" };
const FALLBACK = { openai: "gpt-4o-mini", groq: "llama-3.1-8b-instant", gemini: "gemini-3.5-flash-lite" };

const NON_CHAT_RE = /embedding|whisper|tts|audio|realtime|transcribe|babbage|davinci|dall-e|antigravity|preview|-1\.5(?:$|-)/i;

function resolveModel(provider, requested, source = "ask") {
  const fb = FALLBACK[provider] || FALLBACK.openai;
  if (!requested) return fb;
  if (NON_CHAT_RE.test(requested)) {
    console.warn(`[MoodleSolver] ${source}: rejecting non-chat/JSON-less model "${requested}" for ${provider}, using "${fb}"`);
    return fb;
  }
  if (provider === "gemini" && /^gemini-2\./i.test(requested)) {
    console.warn(`[MoodleSolver] ${source}: model "${requested}" retired by Google, using "${fb}"`);
    return fb;
  }
  return requested;
}

/* Per-(provider, model) cooldowns: in-memory only, cleared on service-worker restart. */
const cooldowns = new Map();
function cooling(provider, model) {
  const key = `${provider}:${model}`;
  const c = cooldowns.get(key);
  if (!c) return null;
  if (c.until <= Date.now()) { cooldowns.delete(key); return null; }
  return c;
}
function markCooldown(provider, model, ms) {
  const key = `${provider}:${model}`;
  const strikes = (cooldowns.get(key)?.strikes || 0) + 1;
  const scaled = Math.min(ms * Math.pow(2, strikes - 1), 15 * 60 * 1000);
  cooldowns.set(key, { until: Date.now() + scaled, strikes });
  console.warn(`[MoodleSolver] cooldown ${key} ${scaled}ms (strike ${strikes})`);
}
function classify(e) {
  const st = e?.status;
  if (st === 429) return 60000;
  if (st === 500 || st === 503 || /timeout|all-failed|fetch/i.test(e?.message || "")) return 20000;
  if (st === 400 || st === 403) return 300000;
  return 0;
}

function shuffleMap(n) {
  const idx = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  return idx;
}

const optText = o => (typeof o === "string" ? o : (o?.text ?? ""));
const optN = (o, i) => (typeof o === "object" && Number.isInteger(o?.n) ? o.n : i + 1);

function buildPrompt(p, shuffled) {
  const neg = /\b(not|except|incorrect|false|least|excluding)\b/i.test(p.stem)
    ? "<note>This asks for the EXCLUDED or FALSE option.</note>" : "";
  const multi = p.type === "multi" ? "<note>Select ALL that apply; return an array.</note>" : "";
  const opts = shuffled.map((o, i) => `${i + 1}. ${optText(o)}`).join("\n");
  return [
    "<context>" + (p.extra || "General academic knowledge.") + "</context>",
    neg, multi,
    "<question type='" + p.type + "'>" + p.stem + "</question>",
    opts ? "<options>\n" + opts + "\n</options>" : "",
    p.validationError ? `<validation_error>Previous answer rejected: ${p.validationError}. Return a valid choice.</validation_error>` : ""
  ].filter(Boolean).join("\n");
}

async function postJson(url, headers, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  if (!r.ok) {
    const text = (await r.text()).slice(0, 160);
    const e = new Error(`${r.status} ${text}`);
    e.status = r.status;
    throw e;
  }
  return r.json();
}

async function callProvider(cfg, prompt, jsonMode = true) {
  if (cfg.provider === "gemini") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${cfg.model}:generateContent?key=${encodeURIComponent(cfg.key)}`;
    try {
      const j = await postJson(url, {}, {
        contents: [{ parts: [{ text: `${SYSTEM}\n\n${prompt}` }] }],
        generationConfig: { temperature: 0.7, ...(jsonMode ? { responseMimeType: "application/json" } : {}) }
      });
      return j.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    } catch (e) {
      if (jsonMode && e.status === 400 && /json/i.test(e.message)) return callProvider(cfg, prompt, false);
      throw e;
    }
  }
  const base = cfg.provider === "groq" ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1";
  try {
    const j = await postJson(`${base}/chat/completions`, { Authorization: `Bearer ${cfg.key}` }, {
      model: cfg.model,
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }],
      temperature: 0.7, max_tokens: 800,
      ...(jsonMode ? { response_format: { type: "json_object" } } : {})
    });
    return j.choices?.[0]?.message?.content ?? "";
  } catch (e) {
    if (jsonMode && e.status === 400 && /json/i.test(e.message)) return callProvider(cfg, prompt, false);
    throw e;
  }
}

function parseJson(raw) {
  const m = String(raw).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
const clamp = v => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0; };

async function single(cfg, prompt) {
  const j = parseJson(await callProvider(cfg, prompt));
  if (!j) throw new Error("unparseable");
  return { choice: j.choice ?? 0, answer_text: (j.answer_text ?? "").toString(), confidence: clamp(j.confidence) };
}

async function consensus(cfg, prompt) {
  const runs = (await Promise.all([0, 1, 2].map(() => single(cfg, prompt).catch(() => null)))).filter(Boolean);
  if (!runs.length) throw new Error("all-failed");
  const tally = {};
  for (const r of runs) { const k = JSON.stringify(r.choice); tally[k] = (tally[k] || 0) + 1; }
  const [best, votes] = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
  const win = runs.find(r => JSON.stringify(r.choice) === best);
  return { choice: JSON.parse(best), answer_text: win.answer_text, confidence: votes / runs.length };
}

async function readConfig() {
  const s = await chrome.storage.sync.get(["API_KEY", "provider", "selectedModel", "extraInstructions"]);
  const provider = s.provider || (String(s.selectedModel || "").startsWith("gemini-") ? "gemini" : "openai");
  return { ...s, API_KEY: String(s.API_KEY || "").trim(), provider };
}

async function ask(p) {
  const s = await readConfig();
  if (!s.API_KEY) return { error: "no-key" };

  const requested = resolveModel(s.provider, s.selectedModel, "ask");
  const chain = [...new Set([requested, FALLBACK[s.provider] || FALLBACK.openai, STRONG[s.provider]].filter(Boolean))];
  const usable = chain.filter(m => !cooling(s.provider, m));
  if (!usable.length) {
    const wait = Math.min(...chain.map(m => cooling(s.provider, m)?.until || 0)) - Date.now();
    return { error: `all models cooling (${Math.max(0, Math.ceil(wait / 1000))}s)` };
  }

  const rawOptions = Array.isArray(p.options) ? p.options : [];
  const doShuffle = rawOptions.length > 1 && p.type !== "match";
  const order = doShuffle ? shuffleMap(rawOptions.length) : null;
  const shuffled = order ? order.map(i => rawOptions[i]) : rawOptions;
  const prompt = buildPrompt({ ...p, options: rawOptions, extra: s.extraInstructions }, shuffled);

  const back = r => {
    if (!order || !r.choice) return r;
    const mapOne = n => {
      const idx = Number(n) - 1;
      return idx >= 0 && idx < order.length ? optN(rawOptions[order[idx]], order[idx]) : n;
    };
    const choice = Array.isArray(r.choice) ? r.choice.map(mapOne) : mapOne(r.choice);
    return { ...r, choice };
  };

  let lastErr = null;
  for (const model of usable) {
    const cfg = { provider: s.provider, key: s.API_KEY, model };
    try {
      let out;
      if (p.validationError) {
        out = back(await single(cfg, prompt));
      } else {
        out = back(await consensus(cfg, prompt));
        if (out.confidence < 0.67 && STRONG[s.provider] && !cooling(s.provider, STRONG[s.provider])) {
          const esc = await single({ ...cfg, model: STRONG[s.provider] }, prompt).catch(() => null);
          if (esc && esc.confidence > out.confidence) out = back(esc);
        }
      }
      return out;
    } catch (e) {
      lastErr = e;
      const ms = classify(e);
      if (ms) markCooldown(s.provider, model, ms);
    }
  }
  return { error: lastErr ? String(lastErr?.message || lastErr) : "all models failed" };
}

async function testConnection(p = {}) {
  const s = await readConfig().catch(() => ({}));
  const key = String(p.apiKey || s.API_KEY || "").trim();
  if (!key) return { error: "no-key: paste your API key first" };
  const provider = p.provider || s.provider || "openai";
  const cfg = { provider, key, model: resolveModel(provider, p.model || s.selectedModel, "test") };
  try {
    const j = parseJson(await callProvider(cfg, 'Reply with STRICT JSON only: {"ok":true}'));
    if (!j) throw new Error("unparseable response");
    return { ok: true, provider, model: cfg.model };
  } catch (e) { return { error: String(e?.message || e) }; }
}

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  const fail = e => reply({ error: `worker: ${String(e?.message || e)}` });
  if (msg?.type === "ping") {
    readConfig().then(s => reply({ pong: true, hasKey: !!s.API_KEY, provider: s.provider, model: resolveModel(s.provider, s.selectedModel, "ping") }), fail);
    return true;
  }
  if (msg?.type === "ask") { ask(msg.payload || {}).then(reply, fail); return true; }
  if (msg?.type === "test") { testConnection(msg.payload || {}).then(reply, fail); return true; }
});
chrome.runtime.onConnect.addListener(p => p.onMessage.addListener(() => {}));
