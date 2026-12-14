const SYSTEM =
  "You answer university exam questions. Reason briefly, then commit. " +
  "Reply with STRICT JSON only, no markdown fences. " +
  'Shape: {"reasoning":"<1-2 sentences>","choice":<n or array>,"confidence":<0..1>}. ' +
  "choice is the 1-based option number, or an array of numbers for multi-select. " +
  "For short answer or essay set choice to 0 and put the text in answer_text. " +
  "If genuinely unsure use choice 0 and confidence below 0.4.";

const STRONG = {
  openai: "gpt-4o",
  groq: "llama-3.3-70b-versatile",
  gemini: "gemini-2.5-pro"
};

const DEFAULT_MODEL = {
  openai: "gpt-4o-mini",
  groq: "llama-3.1-8b-instant",
  gemini: "gemini-2.0-flash"
};

const NON_CHAT_RE = /embedding|whisper|tts|audio|realtime|transcribe|babbage|davinci|dall-e|antigravity|preview|-1\.5(?:$|-)/i;

function resolveModel(provider, requested, source = "ask") {
  const fallback = DEFAULT_MODEL[provider] || DEFAULT_MODEL.openai;
  if (!requested) return fallback;
  if (NON_CHAT_RE.test(requested)) {
    console.warn(`[MoodleSolver] ${source}: rejecting non-chat/JSON-less model "${requested}" for ${provider}, using "${fallback}"`);
    return fallback;
  }
  return requested;
}

function shuffleMap(n) {
  const idx = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx;
}

function buildPrompt(p, shuffled) {
  const neg = /\b(not|except|incorrect|false|least|excluding)\b/i.test(p.stem)
    ? "Careful: this asks for the EXCLUDED or FALSE option."
    : "";
  const multi = p.type === "multi"
    ? "Select ALL that apply. Return an array of numbers."
    : "";
  const opts = shuffled.map((t, i) => `${i + 1}. ${t}`).join("\n");
  return [
    p.extra ? `Context: ${p.extra}` : "",
    neg, multi,
    `Question:\n${p.stem}`,
    opts ? `Options:\n${opts}` : ""
  ].filter(Boolean).join("\n\n");
}

async function callOpenAICompatible(base, key, model, prompt, jsonMode = true) {
  const body = {
    model,
    messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }],
    temperature: 0.7,
    max_tokens: 800
  };
  if (jsonMode) body.response_format = { type: "json_object" };
  const r = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.trim()}` },
    body: JSON.stringify(body)
  });
  if (!r.ok) {
    const text = (await r.text()).slice(0, 160);
    if (jsonMode && r.status === 400 && /json/i.test(text)) {
      return callOpenAICompatible(base, key, model, prompt, false);
    }
    throw new Error(`${r.status} ${text}`);
  }
  return (await r.json()).choices[0].message.content;
}

async function callGemini(key, model, prompt, jsonMode = true) {
  const generationConfig = { temperature: 0.7 };
  if (jsonMode) generationConfig.responseMimeType = "application/json";
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key.trim()}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${SYSTEM}\n\n${prompt}` }] }],
        generationConfig
      })
    }
  );
  if (!r.ok) {
    const text = (await r.text()).slice(0, 160);
    if (jsonMode && r.status === 400 && /json/i.test(text)) {
      return callGemini(key, model, prompt, false);
    }
    throw new Error(`${r.status} ${text}`);
  }
  return (await r.json()).candidates?.[0]?.content?.parts?.[0]?.text ?? "";
}

function parseJson(raw) {
  const m = String(raw).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

function clampConf(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

async function single(cfg, prompt) {
  const raw = cfg.provider === "gemini"
    ? await callGemini(cfg.key, cfg.model, prompt)
    : await callOpenAICompatible(
        cfg.provider === "groq" ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1",
        cfg.key, cfg.model, prompt);
  const j = parseJson(raw);
  if (!j) throw new Error("unparseable");
  return { choice: j.choice ?? 0, answer_text: (j.answer_text ?? "").toString(), confidence: clampConf(j.confidence) };
}

async function consensus(cfg, prompt) {
  const runs = (await Promise.all([0, 1, 2].map(() => single(cfg, prompt).catch(() => null)))).filter(Boolean);
  if (!runs.length) throw new Error("all-failed");
  const tally = {};
  for (const r of runs) {
    const k = JSON.stringify(r.choice);
    tally[k] = (tally[k] || 0) + 1;
  }
  const [best, votes] = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
  const winner = runs.find(r => JSON.stringify(r.choice) === best);
  return { choice: JSON.parse(best), answer_text: winner.answer_text, confidence: votes / runs.length };
}

async function ask(p) {
  const s = await chrome.storage.sync.get(["API_KEY", "provider", "selectedModel", "extraInstructions"]);
  if (!s.API_KEY) return { error: "no-key" };

  const provider = s.provider || (String(s.selectedModel || "").startsWith("gemini-") ? "gemini" : "openai");
  const model = resolveModel(provider, s.selectedModel, "ask");
  const order = p.options.length > 1 ? shuffleMap(p.options.length) : null;
  const shuffled = order ? order.map(i => p.options[i]) : p.options;
  const prompt = buildPrompt({ ...p, extra: s.extraInstructions }, shuffled);

  const toOriginal = r => {
    if (!order || !r.choice) return r;
    const map = c => (Array.isArray(c) ? c.map(n => order[n - 1] + 1) : order[c - 1] + 1);
    return { ...r, choice: map(r.choice) };
  };

  try {
    let out = toOriginal(await consensus({ provider, key: s.API_KEY, model }, prompt));
    if (out.confidence < 0.67 && STRONG[provider]) {
      const escModel = resolveModel(provider, STRONG[provider], "ask-escalation");
      const esc = await single({ provider, key: s.API_KEY, model: escModel }, prompt).catch(() => null);
      if (esc && esc.confidence > out.confidence) out = toOriginal(esc);
    }
    if (p.type === "single" && out.choice && (out.choice < 1 || out.choice > p.options.length)) out.choice = 0;
    return out;
  } catch (e) {
    return { error: String(e) };
  }
}

async function testConnection() {
  const s = await chrome.storage.sync.get(["API_KEY", "provider", "selectedModel"]);
  if (!s.API_KEY) return { error: "no-key: paste your API key first" };
  const provider = s.provider || (String(s.selectedModel || "").startsWith("gemini-") ? "gemini" : "openai");
  const model = resolveModel(provider, s.selectedModel, "test");
  try {
    await single({ provider, key: s.API_KEY, model }, "Reply with choice 1.");
    return { ok: true, provider, model };
  } catch (e) {
    return { error: String(e?.message || e) };
  }
}

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.type === "ask") { ask(msg.payload).then(reply).catch(e => reply({ error: String(e) })); return true; }
  if (msg?.type === "test") { testConnection().then(reply).catch(e => reply({ error: String(e) })); return true; }
  if (msg?.type === "ping") {
    chrome.storage.sync.get(["API_KEY", "provider", "selectedModel"]).then(s => {
      const provider = s.provider || (String(s.selectedModel || "").startsWith("gemini-") ? "gemini" : "openai");
      reply({ pong: true, hasKey: !!s.API_KEY, provider, model: resolveModel(provider, s.selectedModel, "ping") });
    }).catch(() => reply({ pong: true, hasKey: false }));
    return true;
  }
});
chrome.runtime.onConnect.addListener(p => p.onMessage.addListener(() => {}));
