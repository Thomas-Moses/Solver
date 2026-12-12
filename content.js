/* MoodleAISolver — Kisii University fork */
let S = null, destroyed = false, running = false;
const DWELL = [3500, 14000];

const port = chrome.runtime.connect({ name: "keepalive" });
setInterval(() => { try { port.postMessage({ ping: 1 }); } catch {} }, 20000);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jitter = () => sleep(DWELL[0] + Math.random() * (DWELL[1] - DWELL[0]));

function getSettings() {
  return new Promise(res => {
    if (!chrome.runtime?.id) return res({});
    chrome.storage.sync.get(
      ["API_KEY", "extraInstructions", "provider", "selectedModel", "hideIndicator",
       "autoClick", "debugMode", "panicModifier", "panicKey", "autoNext", "autoSubmit", "disarmAfter", "minConfidence"],
      r => res(chrome.runtime.lastError ? {} : r || {})
    );
  });
}

/* ---------- armed state (chrome.storage.local: armed / runState) ---------- */
let armed = false;

function getLocalState() {
  return new Promise(res => {
    if (!chrome.runtime?.id) return res({});
    chrome.storage.local.get(["armed", "runState"], r => res(chrome.runtime.lastError ? {} : r || {}));
  });
}

async function armedNow() {
  const local = await getLocalState();
  armed = !!local.armed;
  return armed;
}

function setRunState(runState) {
  if (!chrome.runtime?.id) return;
  try { Promise.resolve(chrome.storage.local.set({ runState })).catch(() => {}); } catch {}
}

async function disarm() {
  armed = false;
  if (!chrome.runtime?.id) return;
  try { await chrome.storage.local.set({ armed: false, runState: "idle" }); } catch {}
}

/* ---------- status pill ---------- */
let pill = null;
function mountPill() {
  if (S?.hideIndicator || pill?.isConnected) return;
  pill = document.createElement("div");
  pill.id = "moodle-solver-indicator";
  Object.assign(pill.style, {
    position: "fixed", bottom: "15px", right: "15px", width: "10px", height: "10px",
    borderRadius: "50%", background: "#777", zIndex: 999999,
    boxShadow: "0 0 6px rgba(0,0,0,.5)", transition: "background-color .3s", cursor: "pointer"
  });
  pill.title = "Injected — idle";
  pill.onclick = () => pill.remove();
  document.body.appendChild(pill);
}
const COLORS = { loading: "#f39c12", ready: "#2ecc71", uncertain: "#3498db", error: "#e74c3c" };
function setStatus(k) { if (pill && !destroyed) pill.style.background = COLORS[k] || "#777"; }

function selfDestruct() {
  if (destroyed) return;
  destroyed = true;
  pill?.remove();
  console.clear();
  console.log("Starting Moodle session keep-alive.");
}

/* ---------- parsing ---------- */
function optionText(input) {
  const lbl = input.closest("label") ||
    (input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`));
  const raw = lbl ? lbl.textContent : (input.parentElement?.textContent || "");
  return raw.replace(/\s+/g, " ").trim();
}

function parseQuestions() {
  const nodes = [...document.querySelectorAll(".que, [id^='question-']")];
  const out = [];
  for (const q of nodes) {
    const stem = q.querySelector(".qtext")?.textContent?.replace(/\s+/g, " ").trim();
    if (!stem) continue;
    const radio = [...q.querySelectorAll("input[type=radio]")];
    const check = [...q.querySelectorAll("input[type=checkbox]")];
    const text = [...q.querySelectorAll("input[type=text]")].filter(i => /_answer|shortanswer/.test(i.name + i.className));
    const sel = [...q.querySelectorAll("select")];
    const area = q.querySelector("textarea");

    if (radio.length) out.push({ q, stem, type: "single", inputs: radio });
    else if (check.length) out.push({ q, stem, type: "multi", inputs: check });
    else if (area) out.push({ q, stem, type: "essay", inputs: [area] });
    else if (text.length) out.push({ q, stem, type: "short", inputs: text });
    else if (sel.length) out.push({ q, stem, type: "match", inputs: sel });
    else out.push({ q, stem, type: "unknown", inputs: [] });
  }
  return out;
}

function timeLeft() {
  const el = document.querySelector("#quiz-timer, [data-region='quiz-timer'], .timer");
  if (!el) return null;
  const m = (el.textContent || "").match(/(\d+):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return m[3] !== undefined ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2];
}

/* ---------- applying ---------- */
function fire(el) {
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function apply(item, res) {
  if (item.type === "single") {
    const el = item.inputs[Number(res.choice) - 1];
    if (!el) return false;
    el.click();
    return true;
  }
  if (item.type === "multi") {
    const picks = Array.isArray(res.choice) ? res.choice : [res.choice];
    let hit = false;
    for (const n of picks) { const el = item.inputs[Number(n) - 1]; if (el) { el.click(); hit = true; } }
    return hit;
  }
  if (item.type === "short" || item.type === "essay") {
    if (!res.answer_text) return false;
    item.inputs[0].value = res.answer_text;
    fire(item.inputs[0]);
    return true;
  }
  if (item.type === "match") {
    const picks = Array.isArray(res.choice) ? res.choice : [];
    let hit = false;
    item.inputs.forEach((sel, i) => {
      if (!picks[i]) return;
      sel.selectedIndex = Number(picks[i]);
      fire(sel);
      hit = true;
    });
    return hit;
  }
  return false;
}

/* ---------- page flow ---------- */
async function solvePage() {
  if (!(await armedNow())) return false;
  const items = parseQuestions();
  if (!items.length) return false;
  setStatus("loading");
  setRunState("running");
  let answered = 0;

  for (const item of items) {
    if (destroyed || !(await armedNow())) break;
    const t = timeLeft();
    if (t !== null && t < 45) break;

    let res;
    try {
      res = await chrome.runtime.sendMessage({
        type: "ask",
        payload: { stem: item.stem, type: item.type, options: item.inputs.map(optionText) }
      });
    } catch (e) {
      // Worker unreachable: fail fast instead of hanging orange on every question.
      setStatus("error");
      if (S?.debugMode) console.error("[MoodleSolver] ask failed:", e);
      break;
    }

    if (destroyed || !(await armedNow())) break; // Stopped (or panic) during the API call: don't apply.
    if (!res || res.error) { setStatus("error"); continue; }

    const floor = Number(S.minConfidence ?? 0.8);
    if (res.confidence >= floor && apply(item, res)) {
      answered++;
      setStatus("ready");
    } else {
      setStatus("uncertain");
    }
    await jitter();
  }
  return answered > 0;
}

async function advance() {
  const next = document.querySelector("#id_next, input[name='next'], button[name='next']");
  if (next && S.autoNext) { next.click(); return false; }
  if (!S.autoSubmit) return false;
  const fin = document.querySelector("#id_submitbutton, input[name='finishattempt'], button[name='finishattempt']");
  if (!fin) {
    const all = [...document.querySelectorAll("button, input, a")]
      .find(e => /submit all and finish/i.test((e.textContent || "") + (e.value || "")));
    if (all) { all.click(); await sleep(1200); confirmDialog(); return true; }
    return false;
  }
  fin.click();
  await sleep(1200);
  confirmDialog();
  return true;
}

function confirmDialog() {
  const btn = document.querySelector(
    ".modal-footer button.btn-primary, .moodle-dialogue-bd button, button[data-action='save'], .confirmation-buttons button"
  );
  btn?.click();
}

function startButton() {
  return [...document.querySelectorAll("button, input[type=submit]")].find(e =>
    /attempt quiz now|re-attempt quiz|continue your attempt|continue the last attempt/i
      .test((e.textContent || "") + (e.value || "")));
}

/* ---------- boot ---------- */
async function tryRun() {
  if (destroyed || running) return;
  running = true; // Reserve synchronously, before any await, so retries can't interleave.
  try {
    if (!(await armedNow())) { if (pill) pill.title = "Idle — not armed (popup → Start solver)"; return; }
    if (!S?.API_KEY) { if (pill) pill.title = "Idle — no API key saved"; return; }

    const sb = startButton();
    if (sb) { await sleep(700 + Math.random() * 2000); if (await armedNow()) sb.click(); return; }

    if (!document.querySelector(".que, [id^='question-']")) return;
    mountPill();

    const did = await solvePage();
    if (did && (await armedNow())) {
      const submitted = await advance();
      if (submitted && S.disarmAfter) await disarm();
    }
  } finally {
    running = false;
    if (armed) setRunState("idle");
  }
}

async function main() {
  S = await getSettings();
  await armedNow();
  mountPill(); // Grey dot = script injected, regardless of armed/key/questions.
  if (pill) pill.title = armed ? "Armed" : "Idle — not armed (popup → Start solver)";
  if (destroyed) return;
  await tryRun();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync") {
    // Refresh cached settings live (provider/key/confidence/disarmAfter, ...),
    // then retry — e.g. API key saved after this page already loaded.
    getSettings().then(r => { S = { ...(S || {}), ...r }; mountPill(); if (!running) tryRun(); });
    return;
  }
  if (area !== "local") return;
  if (changes.armed) {
    armed = !!changes.armed.newValue;
    if (!armed) {
      // Stop != self-destruct: destroyed stays reserved for the panic key, pill stays mounted.
      // running is cleared by tryRun's finally; the in-flight loop breaks on its armedNow() checks.
      setRunState("idle");
      if (pill) { pill.title = "Idle — not armed (popup → Start solver)"; pill.style.background = "#777"; }
    }
    else if (!running) tryRun();
  }
});

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.type !== "diag") return;
  reply({
    injected: true,
    armed,
    hasKey: !!S?.API_KEY,
    questions: document.querySelectorAll(".que, [id^='question-']").length,
    stems: document.querySelectorAll(".qtext").length,
    pillTitle: pill?.title || null,
    pillVisible: !!pill?.isConnected,
    running,
    destroyed
  });
});

document.addEventListener("keydown", e => {
  if (!S) return;
  const mod = S.panicModifier || "none";
  const wantCtrl = mod.includes("ctrl"), wantAlt = mod.includes("alt"), wantShift = mod.includes("shift");
  if (e.ctrlKey === wantCtrl && e.altKey === wantAlt && e.shiftKey === wantShift &&
      (e.code === (S.panicKey || "F4") || e.key === (S.panicKey || "F4"))) {
    e.preventDefault();
    selfDestruct();
  }
});

main();