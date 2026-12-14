const $ = id => document.getElementById(id);
const armBtn = $("armBtn"), armLabel = $("armLabel"), armIcon = $("armIcon");
const chip = $("chip"), chipText = $("chipText"), saved = $("saved"), pauseBtn = $("pauseBtn");
let armed = false, paused = false, runState = "idle", lastBeat = 0, saveTimer = null, flashTimer = null;

const staleRun = () => runState === "running" && Date.now() - lastBeat > 20000;

function paintToggle(el, on) {
  el.dataset.on = on ? "1" : "0";
  el.querySelector(".lab").textContent = on ? "ON" : "OFF";
  el.setAttribute("aria-pressed", String(on));
}
function bindToggle(el, key, onChange) {
  el.addEventListener("click", () => {
    const on = el.dataset.on !== "1";
    paintToggle(el, on);
    onChange?.(on);
    if (key) persist({ [key]: on });
  });
}

function flashSaved() {
  saved.classList.add("show");
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => saved.classList.remove("show"), 1800);
}
function persist(sync, local) {
  if (sync) chrome.storage.sync.set(sync);
  if (local) chrome.storage.local.set(local);
  flashSaved();
}
const debounced = (fn, ms = 350) => (...a) => { clearTimeout(saveTimer); saveTimer = setTimeout(() => fn(...a), ms); };

function paintArm() {
  if (staleRun()) runState = "idle";
  armBtn.dataset.armed = armed ? "1" : "0";
  armLabel.textContent = armed ? "Stop solver" : "Start solver";
  armIcon.innerHTML = armed
    ? '<rect x="3.5" y="3.5" width="9" height="9" rx="1.4"/>'
    : '<path d="M4 2.5l9 5.5-9 5.5z"/>';
  if (pauseBtn) {
    pauseBtn.hidden = !armed;
    pauseBtn.textContent = paused ? "Resume" : "Pause";
  }
  if (!armed) { chip.dataset.s = "off"; chipText.textContent = "Solver off"; }
  else if (paused) { chip.dataset.s = "paused"; chipText.textContent = "Paused"; }
  else if (runState === "running") { chip.dataset.s = "running"; chipText.textContent = "Running"; }
  else { chip.dataset.s = "armed"; chipText.textContent = "Armed"; }
}
armBtn.addEventListener("click", () => {
  armed = !armed;
  if (!armed) paused = false;
  runState = "idle";
  chrome.storage.local.set({ armed, paused, userDisarmed: !armed, runState: "idle" });
  paintArm();
});
if (pauseBtn) pauseBtn.addEventListener("click", async () => {
  paused = !paused;
  pauseBtn.textContent = paused ? "Resume" : "Pause";
  await persist(null, { paused });
  paintArm();
});

[["advBtn", "advBody"], ["advBtn2", "advBody2"]].forEach(([b, p]) => {
  const btn = $(b), panel = $(p);
  btn.addEventListener("click", () => {
    const open = panel.dataset.open !== "1";
    panel.dataset.open = open ? "1" : "0";
    btn.dataset.open = open ? "1" : "0";
  });
});

let realKey = "", revealed = false;
$("eyeBtn").addEventListener("click", () => {
  const inp = $("apiKey");
  revealed = !revealed;
  inp.type = revealed ? "text" : "password";
  inp.value = revealed ? realKey : (realKey ? "•".repeat(12) : "");
});

$("testBtn").addEventListener("click", async () => {
  const out = $("testOut");
  out.style.color = "#6b7a90";
  out.textContent = "Testing…";
  try {
    const r = await Promise.race([
      chrome.runtime.sendMessage({ type: "test", payload: { apiKey: realKey, provider: $("provider").value, model: $("modelSelect").value } }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("worker unreachable (no reply in 15s) — reload the extension at chrome://extensions")), 15000))
    ]);
    if (r && r.ok !== false && !r.error) { out.style.color = "#14804a"; out.textContent = `Connection OK (${r.provider || $("provider").value}: ${r.model || $("modelSelect").value || "default"}).`; }
    else { out.style.color = "#d92d20"; out.textContent = "Failed: " + (r?.error || "unknown"); }
  } catch (e) {
    out.style.color = "#d92d20";
    out.textContent = "Failed: " + (e?.message || String(e));
  }
});

async function loadModels(provider, key, selected = "") {
  const sel = $("modelSelect");
  sel.innerHTML = "<option>Loading…</option>";
  let models = [];
  try {
    if (provider === "openai") {
      const r = await fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${key}` } });
      models = ((await r.json()).data || []).map(m => m.id)
        .filter(m => m.includes("gpt") && !/embedding|whisper|tts|audio|realtime|transcribe|babbage|davinci|dall-e|preview|antigravity/i.test(m))
        .sort();
    } else if (provider === "groq") {
      const r = await fetch("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${key}` } });
      models = ((await r.json()).data || []).map(m => m.id);
    } else {
      models = ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.8-flash"];
    }
  } catch { models = []; }
  sel.innerHTML = models.length ? "" : "<option value=''>—</option>";
  models.forEach(m => {
    const o = document.createElement("option");
    o.value = m; o.textContent = m;
    if (m === selected) o.selected = true;
    sel.appendChild(o);
  });
}

chrome.storage.local.get(["armed", "runState", "lastBeat", "paused"], r => {
  armed = r.armed === true;
  paused = r.paused === true;
  lastBeat = r.lastBeat || 0;
  runState = r.runState || "idle";
  if (staleRun()) runState = "idle";
  paintArm();
});

chrome.storage.sync.get(
  ["API_KEY", "provider", "selectedModel", "extraInstructions", "autoClick", "autoNext",
   "autoSubmit", "disarmAfter", "disarmOnLeave", "minConfidence", "hideIndicator", "debugMode", "panicModifier", "panicKey"],
  r => {
    realKey = r.API_KEY || "";
    $("apiKey").value = realKey ? "•".repeat(12) : "";
    if (r.provider) $("provider").value = r.provider;
    paintToggle($("autoClick"), !!r.autoClick);
    paintToggle($("autoNext"), r.autoNext !== false);
    paintToggle($("askBeforeSubmit"), r.autoSubmit !== true);
    paintToggle($("disarmAfter"), !!r.disarmAfter);
    paintToggle($("disarmOnLeave"), r.disarmOnLeave !== false);
    paintToggle($("hideIndicator"), !!r.hideIndicator);
    paintToggle($("debugMode"), !!r.debugMode);
    const cf = Math.round((r.minConfidence ?? 0.75) * 100);
    $("minConfidence").value = cf;
    $("cfVal").textContent = cf + "%";
    if (r.panicModifier) $("panicModifier").value = r.panicModifier;
    if (r.panicKey) $("panicKey").value = r.panicKey;
    if (realKey) loadModels(r.provider || "openai", realKey, r.selectedModel);
  }
);

$("apiKey").addEventListener("input", debounced(() => {
  const v = $("apiKey").value.trim();
  realKey = v.includes("•") ? realKey : v;
  persist({ API_KEY: realKey });
  if (realKey) loadModels($("provider").value, realKey);
}));

$("provider").addEventListener("change", () => {
  persist({ provider: $("provider").value });
  if (realKey) loadModels($("provider").value, realKey);
});

$("modelSelect").addEventListener("change", () => persist({ selectedModel: $("modelSelect").value }));

bindToggle($("autoClick"), "autoClick");
bindToggle($("autoNext"), "autoNext");
bindToggle($("askBeforeSubmit"), null, on => persist({ autoSubmit: !on }));
bindToggle($("disarmAfter"), "disarmAfter");
bindToggle($("disarmOnLeave"), "disarmOnLeave");
bindToggle($("hideIndicator"), "hideIndicator");
bindToggle($("debugMode"), "debugMode");

$("minConfidence").addEventListener("input", e => {
  $("cfVal").textContent = e.target.value + "%";
  persist({ minConfidence: parseInt(e.target.value, 10) / 100 });
});

$("panicModifier").addEventListener("change", () => persist({ panicModifier: $("panicModifier").value }));
$("panicKey").addEventListener("change", () => persist({ panicKey: $("panicKey").value }));

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== "local") return;
  if (ch.lastBeat) lastBeat = ch.lastBeat.newValue || 0;
  if (ch.paused) paused = ch.paused.newValue === true;
  if (ch.armed) { armed = ch.armed.newValue === true; if (!armed) paused = false; }
  if (ch.runState) runState = ch.runState.newValue || "idle";
  if (ch.armed || ch.paused || ch.runState) paintArm();
});
