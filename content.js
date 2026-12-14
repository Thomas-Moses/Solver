/* Moodle AI Solver — site-agnostic, validate-then-mutate */
let S = null, destroyed = false, running = false, pageDone = false, pill = null;

let port = null;
try {
  if (chrome.runtime?.id) port = chrome.runtime.connect({ name: "keepalive" });
} catch { port = null; }
setInterval(() => {
  if (!port || !chrome.runtime?.id) return;
  try { port.postMessage({ ping: 1 }); } catch {
    try { port = chrome.runtime.id ? chrome.runtime.connect({ name: "keepalive" }) : null; } catch { port = null; }
  }
}, 20000);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const dwell = () => sleep(3500 + Math.random() * 10500);

function getSettings() {
  return new Promise(res => {
    if (!chrome.runtime?.id) return res({});
    chrome.storage.sync.get(
      ["API_KEY", "provider", "selectedModel", "extraInstructions", "hideIndicator",
       "autoClick", "debugMode", "panicModifier", "panicKey", "autoNext", "autoSubmit",
       "disarmAfter", "disarmOnLeave", "minConfidence"],
      r => res(chrome.runtime.lastError ? {} : r || {})
    );
  });
}
const localGet = keys => chrome.storage.local.get(keys).then(r => r || {});
const armedNow = () => localGet(["armed"]).then(r => r.armed === true);
const pausedNow = () => localGet(["paused"]).then(r => r.paused === true);
const beat = () => { try { return chrome.storage.local.set({ lastBeat: Date.now() }).catch(() => {}); } catch { return Promise.resolve(); } };

/* ---------- detection ---------- */
function isMoodle() {
  const cls = document.body?.className || "";
  const id = document.body?.id || "";
  return cls.includes("path-mod-quiz") || id.startsWith("page-mod-quiz") ||
    location.pathname.includes("/mod/quiz/") ||
    !!document.querySelector("#page-mod-quiz-attempt, .que .qtext, #responseform");
}
function isQuizPage() {
  return /\/mod\/quiz\//.test(location.pathname) ||
    (document.body?.className || "").includes("path-mod-quiz") ||
    (document.body?.id || "").startsWith("page-mod-quiz");
}

/* ---------- pill ---------- */
const COLORS = { idle: "#9aa8bd", loading: "#f39c12", ready: "#17a35c", uncertain: "#3498db", error: "#e74c3c", paused: "#8e44ad" };

function mountPill(reason) {
  if (S?.hideIndicator || destroyed) return;
  if (!pill?.isConnected) {
    pill = document.createElement("div");
    pill.id = "moodle-solver-indicator";
    Object.assign(pill.style, {
      position: "fixed", bottom: "15px", right: "15px", width: "11px", height: "11px",
      borderRadius: "50%", background: COLORS.idle, zIndex: 999999,
      boxShadow: "0 0 6px rgba(0,0,0,.45)", cursor: "pointer", transition: "background .25s"
    });
    pill.onclick = () => { pill.remove(); pill = null; };
    document.body.appendChild(pill);
  }
  pill.title = reason;
  pill.style.background = COLORS.idle;
}
function setStatus(k, title) {
  if (!pill?.isConnected || destroyed) return;
  pill.style.background = COLORS[k] || COLORS.idle;
  if (title) pill.title = title;
}
function selfDestruct() {
  if (destroyed) return;
  destroyed = true;
  pill?.remove();
  pill = null;
  try { chrome.storage.local.set({ armed: false, paused: false, userDisarmed: true, runState: "idle" }).catch(() => {}); } catch {}
  console.clear();
  console.log("Starting Moodle session keep-alive.");
}

/* ---------- parser (the only Moodle-aware layer) ---------- */
function optionText(input) {
  const lbl = input.closest("label") ||
    (input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`));
  return (lbl ? lbl.textContent : input.parentElement?.textContent || "")
    .replace(/\s+/g, " ").trim();
}

function parseQuestions() {
  const nodes = [...document.querySelectorAll(".que, [data-questionid]")];
  const out = [];
  for (const q of nodes) {
    const stem = q.querySelector(".qtext")?.textContent?.replace(/\s+/g, " ").trim();
    if (!stem) continue;

    const wrap = (els, type) => ({
      slot: q.id || null, type, stem, inputs: els,
      options: els.map((el, i) => ({ n: i + 1, el, text: optionText(el) }))
    });

    const radio = [...q.querySelectorAll("input[type=radio]")];
    const check = [...q.querySelectorAll("input[type=checkbox]")];
    const text = [...q.querySelectorAll("input[type=text]")].filter(i => /_answer|shortanswer/.test(i.name + i.className));
    const sel = [...q.querySelectorAll("select")];
    const area = q.querySelector("textarea");

    if (radio.length) out.push(wrap(radio, "single"));
    else if (check.length) out.push(wrap(check, "multi"));
    else if (area) out.push(wrap([area], "essay"));
    else if (text.length) out.push(wrap(text, "short"));
    else if (sel.length) out.push(wrap(sel, "match"));
    else out.push({ slot: q.id || null, type: "unknown", stem, inputs: [], options: [] });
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

/* ---------- validator (runs before any DOM mutation, all-or-nothing) ---------- */
function validate(item, res) {
  if (!res) return { ok: false, reason: "empty response" };

  if (item.type === "single" || item.type === "multi") {
    const raw = Array.isArray(res.choice) ? res.choice : [res.choice];
    const nums = raw.map(Number);
    if (!nums.length || nums.some(n => !Number.isInteger(n) || n < 1 || n > item.inputs.length)) {
      return { ok: false, reason: `choice ${JSON.stringify(res.choice)} not within 1..${item.inputs.length}` };
    }
    const uniq = [...new Set(nums)];
    if (item.type === "single" && uniq.length !== 1) {
      return { ok: false, reason: `single-select returned ${uniq.length} choices` };
    }
    return { ok: true, choice: item.type === "multi" ? uniq : uniq[0] };
  }
  if (item.type === "short" || item.type === "essay") {
    const raw = String(res.answer_text || "").trim();
    if (!raw) return { ok: false, reason: "empty answer_text" };
    const m = raw.match(/FINAL_ANSWER:\s*\[([\s\S]+)\]\s*$/i);
    return { ok: true, text: (m ? m[1] : raw).trim() };
  }
  if (item.type === "match") {
    const raw = Array.isArray(res.choice) ? res.choice : [];
    if (raw.length !== item.inputs.length) {
      return { ok: false, reason: `match returned ${raw.length} picks for ${item.inputs.length} dropdowns` };
    }
    const picks = item.inputs.map((sel, i) => {
      const n = Number(raw[i]);
      return Number.isInteger(n) && n >= 0 && n < sel.options.length ? n : null;
    });
    if (picks.some(p => p === null)) return { ok: false, reason: "match pick out of range" };
    return { ok: true, picks };
  }
  return { ok: false, reason: `unsupported type ${item.type}` };
}

/* ---------- applier (only reached after validation) ---------- */
function fire(el) {
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function apply(item, v) {
  if (item.type === "single") {
    const el = item.inputs[v.choice - 1];
    if (!el) return false;
    if (S.autoClick === false) {
      document.addEventListener("keydown", function once(e) {
        if (e.key === "Enter") { if (!el.checked) el.click(); document.removeEventListener("keydown", once); }
      });
    } else if (!el.checked) {
      el.click();
    }
    return true;
  }
  if (item.type === "multi") {
    let hit = true;
    for (const n of v.choice) {
      const el = item.inputs[n - 1];
      if (!el) { hit = false; continue; }
      if (!el.checked) el.click();
    }
    return hit;
  }
  if (item.type === "short" || item.type === "essay") {
    const el = item.inputs[0];
    if (!el) return false;
    el.value = v.text;
    fire(el);
    return true;
  }
  if (item.type === "match") {
    let hit = true;
    item.inputs.forEach((sel, i) => {
      const idx = v.picks[i];
      if (idx === null) { hit = false; return; }
      if (sel.selectedIndex === idx) return;
      sel.selectedIndex = idx;
      fire(sel);
    });
    return hit;
  }
  return false;
}

/* ---------- ask with validation feedback (api vs parse kept separate) ---------- */
async function askValidated(item) {
  let validationError = null;
  const options = item.options.filter(o => o.text).map(o => ({ n: o.n, text: o.text }));

  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try {
      if (!chrome.runtime?.id) throw new Error("extension context invalidated — reload the quiz tab");
      res = await chrome.runtime.sendMessage({
        type: "ask",
        payload: { stem: item.stem, type: item.type, options, validationError }
      });
    } catch (e) {
      return { kind: "api", error: `worker unreachable: ${String(e?.message || e)}` };
    }
    if (!res) return { kind: "api", error: "no reply" };
    if (res.error) return { kind: "api", error: res.error };

    const v = validate(item, res);
    if (v.ok) return { kind: "ok", confidence: res.confidence ?? 0, ...v };

    validationError = v.reason;
    if (S?.debugMode) console.warn("[Solver] validation failed:", v.reason);
  }
  return { kind: "parse", error: validationError || "unvalidated" };
}

/* ---------- flow ---------- */
async function solvePage() {
  const items = parseQuestions().filter(i => i.type !== "unknown");
  if (!items.length) return 0;
  setStatus("loading", "Solving");
  let answered = 0;

  for (const item of items) {
    if (destroyed) break;
    if (!(await armedNow())) break;

    if (await pausedNow()) {
      setStatus("paused", "Paused");
      while (await pausedNow()) {
        if (destroyed || !(await armedNow())) break;
        beat();
        await sleep(1200);
      }
      if (!(await armedNow())) break;
      setStatus("loading", "Solving");
    }

    const t = timeLeft();
    if (t !== null && t < 45) break;

    beat();
    const out = await askValidated(item);

    if (out.kind === "api") { setStatus("error", out.error); await sleep(1500); continue; }
    if (out.kind === "parse") { setStatus("error", `unvalidated: ${out.error}`); continue; }

    const floor = Number(S.minConfidence ?? 0.75);
    if (out.confidence >= floor && apply(item, out)) { answered++; setStatus("ready", "Answered"); }
    else setStatus("uncertain", "Below confidence floor, skipped");

    await dwell();
  }
  return answered;
}

function startButton() {
  return [...document.querySelectorAll("button, input[type=submit], a[href*='attempt.php']")].find(e => {
    const t = ((e.textContent || "") + (e.value || "")).toLowerCase();
    if (/attempt quiz now|re-attempt|continue your attempt|continue the last attempt|start attempt|attempt now|resume attempt/.test(t)) return true;
    return e.matches?.("input[name='start']");
  });
}

function finishButton() {
  return document.querySelector(
    "#id_submitbutton, input[name='finishattempt'], button[name='finishattempt'], " +
    "input[value*='Submit all' i], button[value*='Submit all' i], a[href*='finishattempt=1']"
  ) || [...document.querySelectorAll("button, input, a")].find(e =>
    /submit all and finish/i.test((e.textContent || "") + (e.value || "")));
}

function confirmDialog() {
  document.querySelector(
    ".modal-footer button.btn-primary, [data-action='save'], .moodle-dialogue-base button[data-action='save'], " +
    "#id_yes, input[name='yes'], .confirmation-buttons input[type=submit], .moodle-dialogue-bd button"
  )?.click();
}

async function advance() {
  const next = document.querySelector("#id_next, input[name='next'], button[name='next']");
  if (next) {
    if (S.autoNext !== false) next.click();
    return false;
  }
  if (S.autoSubmit !== true) return false;
  const fin = finishButton();
  if (!fin) return false;
  fin.click();
  await sleep(1200);
  confirmDialog();
  return true;
}

/* ---------- boot ---------- */
async function tryRun() {
  if (destroyed || running) return;
  running = true;
  const beatTimer = setInterval(beat, 8000);
  try {
    if (!(await armedNow())) { mountPill("Idle — not armed"); return; }
    if (!S?.API_KEY) { mountPill("Idle — no API key saved"); return; }

    const sb = startButton();
    if (sb) {
      mountPill("Starting the attempt…");
      await sleep(700 + Math.random() * 2000);
      if (await armedNow()) sb.click();
      return;
    }
    if (!document.querySelector(".que, [data-questionid]")) { mountPill("No questions on this page"); return; }
    if (pageDone) return;

    mountPill("Armed");
    beat();

    const did = await solvePage();
    if (did) {
      pageDone = true;
      if (await armedNow()) {
        const submitted = await advance();
        if (submitted && S.disarmAfter) {
          await chrome.storage.local.set({ armed: false, paused: false, runState: "idle" });
        }
      }
    }
  } finally {
    clearInterval(beatTimer);
    running = false;
    chrome.storage.local.set({ runState: "idle" }).catch(() => {});
  }
}

async function main() {
  S = await getSettings();

  if (!isQuizPage()) {
    if ((await armedNow()) && S.disarmOnLeave !== false) {
      await chrome.storage.local.set({ armed: false, paused: false, userDisarmed: true, runState: "idle" });
    }
    return;
  }

  const hasQuestions = !!document.querySelector(".que, [data-questionid]");
  if (hasQuestions && S.API_KEY && !(await armedNow())) {
    const { userDisarmed } = await localGet(["userDisarmed"]);
    if (userDisarmed !== true) {
      await chrome.storage.local.set({ armed: true, paused: false });
    }
  }

  mountPill((await armedNow()) ? "Armed" : "Idle — not armed");
  if (destroyed) return;
  await tryRun();
}

window.addEventListener("pagehide", () => { try { chrome.storage.local.set({ runState: "idle" }).catch(() => {}); } catch {} });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync") {
    getSettings().then(async r => {
      S = { ...(S || {}), ...r };
      mountPill((await armedNow()) ? "Armed" : "Idle — not armed");
      if (!running && (await armedNow())) tryRun();
    });
    return;
  }
  if (area !== "local") return;
  if (changes.armed?.newValue === true) { pageDone = false; tryRun(); }
  if (changes.armed?.newValue === false) { setStatus("idle", "Idle — not armed"); chrome.storage.local.set({ runState: "idle" }).catch(() => {}); }
  if (changes.paused?.newValue === true) setStatus("paused", "Paused");
});

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.type !== "diag") return;
  (async () => reply({
    injected: true, isMoodle: isMoodle(), isQuiz: isQuizPage(),
    armed: await armedNow(), paused: await pausedNow(),
    hasKey: !!S?.API_KEY, questions: document.querySelectorAll(".que, [data-questionid]").length,
    pillTitle: pill?.title || null, running, destroyed
  }))().catch(() => reply({ injected: true, running, destroyed }));
  return true;
});

document.addEventListener("keydown", async e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
    e.preventDefault();
    const next = !(await armedNow());
    await chrome.storage.local.set({ armed: next, paused: false, userDisarmed: !next, runState: "idle" });
  }
  if (!S) return;
  const mod = S.panicModifier || "none";
  if (mod === "none") {
    const t = e.target;
    const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable || t.matches?.("input, textarea, select"));
    if (typing) return;
  }
  const ok = e.ctrlKey === mod.includes("ctrl") && e.altKey === mod.includes("alt") && e.shiftKey === mod.includes("shift");
  const key = S.panicKey || "F4";
  if (ok && (e.code === key || e.key === key)) { e.preventDefault(); selfDestruct(); }
});

main();
