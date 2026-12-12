const PROMPTS = {
  system:
    "You answer university exam questions. Reply with STRICT JSON only, no prose, no markdown fences. " +
    "Shape: {\"choice\":<number or array>, \"answer_text\":\"<string>\", \"confidence\":<0..1>}. " +
    "For single-answer questions choice is the 1-based option number. For multi-select it is an array of numbers. " +
    "For short answer or essay, set answer_text and choice to 0. If genuinely unsure, choice 0 and confidence below 0.4."
};

function buildPrompt(p) {
  const opts = p.options.map((t, i) => `${i + 1}. ${t}`).join("\n");
  return [
    p.extra ? `Course/lecturer context: ${p.extra}` : "",
    `Question type: ${p.type}`,
    `Question:\n${p.stem}`,
    opts ? `Options:\n${opts}` : ""
  ].filter(Boolean).join("\n\n");
}

async function callOpenAICompatible(base, key, model, prompt, jsonMode = true) {
  const r = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.trim()}` },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: PROMPTS.system }, { role: "user", content: prompt }],
      temperature: 0.2,
      max_tokens: 700,
      ...(jsonMode ? { response_format: { type: "json_object" } } : {})
    })
  });
  if (!r.ok) {
    const t = await r.text();
    if (jsonMode && r.status === 400 && /response_format|json_object|JSON mode/i.test(t)) {
      return callOpenAICompatible(base, key, model, prompt, false);
    }
    throw new Error(`${r.status} ${t}`);
  }
  return (await r.json()).choices[0].message.content;
}

async function callGemini(key, model, prompt, jsonMode = true) {
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key.trim()}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${PROMPTS.system}\n\n${prompt}` }] }],
        generationConfig: { temperature: 0.2, ...(jsonMode ? { responseMimeType: "application/json" } : {}) }
      })
    }
  );
  if (!r.ok) {
    const t = await r.text();
    if (jsonMode && r.status === 400 && /JSON mode/i.test(t)) {
      return callGemini(key, model, prompt, false);
    }
    throw new Error(`${r.status} ${t}`);
  }
  const j = await r.json();
  return j.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
}

function parseJson(raw) {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

async function ask(p) {
  const s = await chrome.storage.sync.get(["API_KEY", "provider", "selectedModel", "extraInstructions"]);
  if (!s.API_KEY) return { error: "no-key" };

  const prompt = buildPrompt({ ...p, extra: s.extraInstructions });
  const provider = s.provider || (String(s.selectedModel || "").startsWith("gemini-") ? "gemini" : "openai");
  const fallbackModel = provider === "gemini" ? "gemini-2.0-flash" : provider === "groq" ? "llama-3.1-8b-instant" : "gpt-4o-mini";
  let model = s.selectedModel || fallbackModel;
  if (/embedding|whisper|tts|audio|realtime|transcribe|babbage|davinci|dall-e/i.test(model)
    || (provider === "gemini" && /antigravity|preview|-1\.5($|-)/i.test(model))) {
    model = fallbackModel;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = provider === "gemini"
        ? await callGemini(s.API_KEY, model, prompt)
        : await callOpenAICompatible(
            provider === "groq" ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1",
            s.API_KEY, model, prompt);

      const j = parseJson(raw);
      if (!j) throw new Error("unparseable");
      return {
        choice: j.choice ?? 0,
        answer_text: (j.answer_text ?? "").toString(),
        confidence: Math.max(0, Math.min(1, Number(j.confidence) || 0))
      };
    } catch (e) {
      if (attempt === 2) return { error: String(e) };
      await new Promise(r => setTimeout(r, 900 * 2 ** attempt));
    }
  }
}

async function testConnection(p = {}) {
  const s = await chrome.storage.sync.get(["API_KEY", "provider", "selectedModel"]).catch(() => ({}));
  const key = String(p.apiKey || s.API_KEY || "").trim();
  if (!key) return { error: "no-key" };
  const provider = p.provider || s.provider || "openai";
  const fallbackModel = provider === "gemini" ? "gemini-2.0-flash" : provider === "groq" ? "llama-3.1-8b-instant" : "gpt-4o-mini";
  let model = p.model || s.selectedModel || fallbackModel;
  if (/embedding|whisper|tts|audio|realtime|transcribe|babbage|davinci|dall-e/i.test(model)
    || (provider === "gemini" && /antigravity|preview|-1\.5($|-)/i.test(model))) {
    model = fallbackModel;
  }
  try {
    const raw = provider === "gemini"
      ? await callGemini(key, model, 'Reply with STRICT JSON only: {"ok":true}')
      : await callOpenAICompatible(
          provider === "groq" ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1",
          key, model, 'Reply with STRICT JSON only: {"ok":true}');
    const j = parseJson(raw);
    if (!j) throw new Error("unparseable response");
    return { ok: true, model };
  } catch (e) {
    return { error: String(e) };
  }
}

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  const fail = (e) => reply({ error: `worker: ${String(e?.message || e)}` });
  if (msg?.type === "ping") {
    chrome.storage.sync.get(["API_KEY", "provider", "selectedModel"]).then(
      (s) => reply({ pong: true, hasKey: !!s.API_KEY, provider: s.provider || null, model: s.selectedModel || null }),
      fail
    );
    return true;
  }
  if (msg?.type === "ask") { ask(msg.payload).then(reply, fail); return true; }
  if (msg?.type === "test") { testConnection(msg.payload || {}).then(reply, fail); return true; }
});
chrome.runtime.onConnect.addListener(p => p.onMessage.addListener(() => {}));

try {
  chrome.commands?.onCommand.addListener(async (command) => {
    if (command !== "toggle-solver") return;

    const { armed = false } = await chrome.storage.local.get("armed");
    await chrome.storage.local.set({
      armed: !armed,
      runState: "idle"
    });
  });
} catch (e) {
  console.warn("toggle-solver command unavailable:", e);
}