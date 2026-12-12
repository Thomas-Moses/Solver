const $ = (id) => document.getElementById(id);

const armBtn = $("armBtn");
const armLabel = $("armLabel");
const armIcon = $("armIcon");
const chip = $("chip");
const chipText = $("chipText");
const saved = $("saved");
const savedText = $("savedText");
const apiKeyInput = $("apiKey");
const providerSelect = $("provider");
const modelSelect = $("modelSelect");
const diagLineEl = $("diagLine");

// Reflect the registered Chrome extension command rather than showing a hard-coded shortcut.
if (chrome.commands?.getAll) {
  chrome.commands.getAll((commands) => {
    const shortcut = commands.find((command) => command.name === "toggle-solver")?.shortcut;
    $("shortcutValue").textContent = shortcut || "Set in Chrome";
  });
}

let armed = false;
let runState = "idle";
let realKey = "";
let keyVisible = false;
let saveTimer = null;
let flashTimer = null;
let modelRequest = 0;

function flashSaved(message = "Settings saved", isError = false) {
  savedText.textContent = message;
  saved.style.color = isError ? "#bd2d2d" : "#147a4a";
  saved.classList.add("show");
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => saved.classList.remove("show"), 2200);
}

async function persist(syncValues = null, localValues = null) {
  try {
    if (syncValues) await chrome.storage.sync.set(syncValues);
    if (localValues) await chrome.storage.local.set(localValues);
    flashSaved();
  } catch (error) {
    console.error("Could not save Moodle Solver settings:", error);
    flashSaved("Could not save settings", true);
  }
}

function debounce(fn, delay = 350) {
  return (...args) => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => fn(...args), delay);
  };
}

function paintToggle(button, isOn) {
  button.setAttribute("aria-pressed", String(Boolean(isOn)));
}

function bindToggle(button, storageKey, toStoredValue = (value) => value) {
  button.addEventListener("click", () => {
    const isOn = button.getAttribute("aria-pressed") !== "true";
    paintToggle(button, isOn);
    void persist({ [storageKey]: toStoredValue(isOn) });
  });
}

async function refreshDiag() {
  if (!diagLineEl) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    let host = "", path = "";
    try { const u = new URL(tab?.url || ""); host = u.host; path = u.pathname; } catch {}
    const injectsHere = host === "elearning.kisiiuniversity.ac.ke" && path.startsWith("/mod/quiz/");
    let diag = null;
    if (tab?.id) {
      try { diag = await chrome.tabs.sendMessage(tab.id, { type: "diag" }); } catch {}
    }
    const where = host ? `${host}${path}` : "Tab URL unreadable (host not permitted)";
    const injected = diag
      ? `Injected: yes — Q:${diag.questions}, pill: ${diag.pillTitle || "hidden"}`
      : injectsHere
        ? "Injected: NO reply on a matched host — reload extension + tab"
        : "Injected: no — host/path not in manifest matches";
    let worker = "dead";
    try {
      const pong = await Promise.race([
        chrome.runtime.sendMessage({ type: "ping" }),
        new Promise((r) => setTimeout(() => r(null), 3000))
      ]);
      if (pong?.pong) worker = `ok (${pong.provider || "provider UNSET"} / ${pong.model || "no model"})`;
      else if (pong) worker = "error reply";
    } catch {}
    diagLineEl.textContent =
      `Page: ${where} • Armed: ${armed ? "yes" : "no"} • Key: ${realKey ? "saved" : "missing"} • Worker: ${worker} • ${injected}`;
  } catch (e) {
    diagLineEl.textContent = `Diagnostic failed: ${e}`;
  }
}

function paintArmedState() {
  armBtn.dataset.armed = armed ? "1" : "0";
  armLabel.textContent = armed ? "Stop solver" : "Start solver";
  armBtn.setAttribute("aria-pressed", String(armed));
  armIcon.innerHTML = armed
    ? '<rect x="3.5" y="3.5" width="9" height="9" rx="1.4"></rect>'
    : '<path d="M4 2.5l9 5.5-9 5.5z"></path>';

  if (armed && runState === "running") {
    chip.dataset.state = "running";
    chipText.textContent = "Running";
  } else if (armed) {
    chip.dataset.state = "armed";
    chipText.textContent = "Armed";
  } else {
    chip.dataset.state = "off";
    chipText.textContent = "Solver off";
  }
  void refreshDiag();
}

armBtn.addEventListener("click", async () => {
  armed = !armed;
  runState = "idle";
  paintArmedState();
  await persist(null, { armed, runState: "idle" });
});

const advancedButton = $("advBtn");
const advancedBody = $("advBody");
advancedButton.addEventListener("click", () => {
  const isExpanded = advancedButton.getAttribute("aria-expanded") === "true";
  advancedButton.setAttribute("aria-expanded", String(!isExpanded));
  advancedBody.hidden = isExpanded;
});

$("eyeBtn").addEventListener("click", () => {
  const eyeButton = $("eyeBtn");
  keyVisible = !keyVisible;
  apiKeyInput.type = keyVisible ? "text" : "password";
  eyeButton.setAttribute("aria-pressed", String(keyVisible));
  eyeButton.setAttribute("aria-label", keyVisible ? "Hide API key" : "Show API key");
});

function setModelMessage(message, disabled = true) {
  modelSelect.replaceChildren();
  const option = document.createElement("option");
  option.value = "";
  option.textContent = message;
  modelSelect.append(option);
  modelSelect.disabled = disabled;
}

async function getProviderModels(provider, apiKey) {
  let url;
  let headers = {};

  if (provider === "openai") {
    url = "https://api.openai.com/v1/models";
    headers = { Authorization: `Bearer ${apiKey}` };
  } else if (provider === "groq") {
    url = "https://api.groq.com/openai/v1/models";
    headers = { Authorization: `Bearer ${apiKey}` };
  } else {
    url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
  }

  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`Provider returned HTTP ${response.status}`);
  }

  const data = await response.json();
  if (provider === "gemini") {
    const chatModels = (data.models || [])
      .filter((model) => (model.supportedGenerationMethods || []).includes("generateContent"))
      .map((model) => (model.name || "").replace(/^models\//, ""))
      .filter((id) => id && !/embedding|aqa|imagen|antigravity|preview|-1\.5($|-)/i.test(id))
      .sort();
    if (chatModels.length) return chatModels;
    return (data.models || [])
      .filter((model) => (model.supportedGenerationMethods || []).includes("generateContent"))
      .map((model) => (model.name || "").replace(/^models\//, ""))
      .filter((id) => id && !/embedding|aqa|imagen/i.test(id))
      .sort();
  }

  const ids = (data.data || []).map((model) => model.id).filter((id) => typeof id === "string" && id.length > 0);
  if (provider === "openai") {
    return ids
      .filter((id) => /^(gpt-|chatgpt-|o[134]-)/.test(id) && !/instruct|audio|realtime|transcribe|tts|embedding|whisper/.test(id))
      .sort();
  }
  return ids
    .filter((id) => !/embedding|whisper|tts|audio|playai/.test(id))
    .sort();
}

async function loadModels(provider, apiKey, selectedModel = "") {
  const requestId = ++modelRequest;
  if (!apiKey) {
    setModelMessage("Add an API key to load models");
    return;
  }

  modelSelect.disabled = true;
  setModelMessage("Loading models…");

  try {
    const models = await getProviderModels(provider, apiKey);
    if (requestId !== modelRequest) return;

    modelSelect.replaceChildren();
    if (!models.length) {
      setModelMessage("No models available for this key");
      return;
    }

    for (const modelName of models) {
      const option = document.createElement("option");
      option.value = modelName;
      option.textContent = modelName;
      modelSelect.append(option);
    }

    modelSelect.disabled = false;
    if (selectedModel && models.includes(selectedModel)) {
      modelSelect.value = selectedModel;
    } else {
      const PREFERRED = {
        openai: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1"],
        groq: ["llama-3.1-8b-instant", "llama-3.3-70b-versatile"],
        gemini: ["gemini-2.0-flash", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash-lite"]
      };
      const pref = (PREFERRED[provider] || []).find((p) => models.includes(p));
      modelSelect.value = pref || models[0];
      await persist({ selectedModel: modelSelect.value });
    }
  } catch (error) {
    if (requestId !== modelRequest) return;
    console.warn("Could not load provider models:", error);
    setModelMessage("Could not load models — check key and permissions");
  }
}

async function directTest(apiKey, provider, model) {
  // Fallback used only when the service worker does not reply: test the provider
  // directly from the popup (host permissions allow this) to isolate worker vs API faults.
  const FALLBACK = { gemini: "gemini-2.0-flash", groq: "llama-3.1-8b-instant", openai: "gpt-4o-mini" };
  let m = model || FALLBACK[provider] || FALLBACK.openai;
  if (/embedding|whisper|tts|audio|realtime|transcribe|babbage|davinci|dall-e|antigravity/i.test(m)
    || (provider === "gemini" && /preview|-1\.5($|-)/i.test(m))) m = FALLBACK[provider] || FALLBACK.openai;
  const prompt = 'Reply with STRICT JSON only: {"ok":true}';
  if (provider === "gemini") {
    let useJson = true;
    for (;;) {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, ...(useJson ? { responseMimeType: "application/json" } : {}) }
          })
        }
      );
      if (r.ok) {
        const j = await r.json();
        if (!j.candidates?.[0]?.content?.parts?.[0]?.text) throw new Error("empty Gemini response");
        break;
      }
      const t = await r.text();
      if (useJson && r.status === 400 && /JSON mode/i.test(t)) { useJson = false; continue; }
      throw new Error(`${r.status} ${t.slice(0, 200)}`);
    }
  } else {
    const base = provider === "groq" ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1";
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: m,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2,
        max_tokens: 50
      })
    });
    if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    if (!j.choices?.[0]?.message?.content) throw new Error("empty provider response");
  }
  return { model: m };
}

$("testBtn").addEventListener("click", async () => {
  const output = $("testOut");
  output.dataset.kind = "";

  let currentKey = apiKeyInput.value.trim();
  if (!currentKey) {
    // Popup may have been tested before the initial sync load populated the field.
    const stored = await chrome.storage.sync.get("API_KEY").catch(() => ({}));
    currentKey = (stored.API_KEY || realKey || "").trim();
    if (currentKey) apiKeyInput.value = currentKey;
  }
  if (!currentKey) {
    output.dataset.kind = "error";
    output.textContent = "Enter your API key first.";
    apiKeyInput.focus();
    void refreshDiag();
    return;
  }

  realKey = currentKey;
  const settingsToSave = { API_KEY: realKey, provider: providerSelect.value };
  if (modelSelect.value) settingsToSave.selectedModel = modelSelect.value;
  try {
    await chrome.storage.sync.set(settingsToSave);
  } catch (error) {
    output.dataset.kind = "error";
    output.textContent = `Connection failed: could not save settings (${error.message || error}). Reload the extension at chrome://extensions and reopen this popup.`;
    void refreshDiag();
    return;
  }
  output.textContent = "Testing connection…";
  let workerNote = "no reply";

  try {
    const response = await Promise.race([
      chrome.runtime.sendMessage({
        type: "test",
        payload: { apiKey: currentKey, provider: providerSelect.value, model: modelSelect.value || undefined }
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 15000))
    ]);

    if (response && response.ok) {
      output.dataset.kind = "success";
      output.textContent = `Connection OK${response.model ? ` (${response.model})` : ""}.`;
    } else if (response && response.error && !String(response.error).startsWith("worker:")) {
      // Worker replied and the provider itself said no: surface that verbatim.
      output.dataset.kind = "error";
      output.textContent = `Connection failed: ${response.error}`;
    } else {
      if (response?.error) workerNote = String(response.error);
      throw new Error("worker-unreachable");
    }
  } catch (error) {
    if (error.message === "timeout") workerNote = "timeout";
    else if (error.message && error.message !== "worker-unreachable") workerNote = error.message;
    // Worker silent/timed out/internal error: test the provider directly from the popup.
    try {
      const direct = await directTest(currentKey, providerSelect.value, modelSelect.value);
      output.dataset.kind = "success";
      output.textContent = `Connection OK (${direct.model}) via direct test — but the extension worker is unreachable (${workerNote}), so the solver cannot run yet. Remove and re-add the extension at chrome://extensions.`;
    } catch (directError) {
      output.dataset.kind = "error";
      output.textContent = `Connection failed: worker unreachable (${workerNote}); direct test: ${directError.message || directError}`;
    }
  }
  void refreshDiag();
});

chrome.storage.local.get(["armed", "runState"], (result) => {
  armed = result.armed === true;
  runState = result.runState || "idle";
  paintArmedState();
});

chrome.storage.sync.get(
  ["API_KEY", "provider", "selectedModel", "autoClick", "autoNext", "autoSubmit", "disarmAfter", "minConfidence"],
  (result) => {
    realKey = result.API_KEY || "";
    apiKeyInput.value = realKey;

    const provider = result.provider || "gemini";
    providerSelect.value = provider;
    if (!result.provider) {
      // Persist the UI default so background/content never see an unset provider
      // paired with a Gemini model (OpenAI endpoint would reject it).
      chrome.storage.sync.set({ provider }).catch(() => {});
    }

    paintToggle($("autoClick"), result.autoClick === true);
    paintToggle($("autoNext"), result.autoNext !== false);
    paintToggle($("askBeforeSubmit"), result.autoSubmit !== true);
    paintToggle($("autoSubmit"), result.autoSubmit === true);
    paintToggle($("disarmAfter"), result.disarmAfter === true);

    const confidence = Math.min(95, Math.max(30, Math.round((result.minConfidence ?? 0.8) * 100)));
    $("minConfidence").value = String(confidence);
    $("cfVal").value = `${confidence}%`;
    $("cfVal").textContent = `${confidence}%`;

    void loadModels(provider, realKey, result.selectedModel || "");
    void refreshDiag();
  }
);

apiKeyInput.addEventListener("input", debounce(async () => {
  realKey = apiKeyInput.value.trim();
  await persist({ API_KEY: realKey });
  void loadModels(providerSelect.value, realKey);
  void refreshDiag();
}));

providerSelect.addEventListener("change", async () => {
  const provider = providerSelect.value;
  await persist({ provider, selectedModel: "" });
  void loadModels(provider, realKey);
});

modelSelect.addEventListener("change", () => {
  if (modelSelect.value) void persist({ selectedModel: modelSelect.value });
});

bindToggle($("autoClick"), "autoClick");
bindToggle($("autoNext"), "autoNext");

// Keep the two views of the same preference synchronized.
function bindSubmitToggle(button, representsAskBeforeSubmit) {
  button.addEventListener("click", () => {
    const isOn = button.getAttribute("aria-pressed") !== "true";
    const autoSubmit = representsAskBeforeSubmit ? !isOn : isOn;
    paintToggle($("askBeforeSubmit"), !autoSubmit);
    paintToggle($("autoSubmit"), autoSubmit);
    void persist({ autoSubmit });
  });
}
bindSubmitToggle($("askBeforeSubmit"), true);
bindSubmitToggle($("autoSubmit"), false);

bindToggle($("disarmAfter"), "disarmAfter");

$("minConfidence").addEventListener("input", (event) => {
  const value = Number(event.currentTarget.value);
  $("cfVal").value = `${value}%`;
  $("cfVal").textContent = `${value}%`;
});

$("minConfidence").addEventListener("change", (event) => {
  const value = Number(event.currentTarget.value) / 100;
  void persist({ minConfidence: value });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.runState) runState = changes.runState.newValue || "idle";
  if (changes.armed) armed = changes.armed.newValue === true;
  if (changes.runState || changes.armed) paintArmedState();
});
