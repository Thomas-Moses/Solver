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
      ["API_KEY", "extraInstructions", "provider", "selectedModel", "hideIndicator",
       "autoClick", "debugMode", "panicModifier", "panicKey", "autoNext", "autoSubmit",
       "disarmAfter", "minConfidence"],
      r => res(chrome.runtime.lastError ? {} : r || {})
    );
  });
}
const armedNow = () => chrome.storage.local.get(["armed"]).then(r => r.armed === true);

/* ---------- pill ---------- */
const COLORS = { idle: "#9aa8bd", loading: "#f39c12", ready: "#17a35c", uncertain: "#3498db", error: "#e74c3c" };

function mountPill(reason) {
  if (S?.hideIndicator || destroyed) return;
  if (!pill) {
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
  if (!pill || destroyed) return;
  pill.style.background = COLORS[k] || COLORS.idle;
  if (title) pill.title = title;
}

function selfDestruct() {
  if (destroyed) return;
  destroyed = true;
  pill?.remove();
  pill = null;
  console.clear();
  console.log("Starting Moodle session keep-alive.");
}

/* ---------- parsing ---------- */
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
    if (S.autoClick) el.click();
    else document.addEventListener("keydown", function once(e) {
      if (e.key === "Enter") { el.click(); document.removeEventListener("keydown", once); }
    });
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

/* ---------- flow ---------- */
async function solvePage() {
  const items = parseQuestions();
  if (!items.length) return 0;
  setStatus("loading", "Solving");
  let answered = 0;

  for (const item of items) {
    if (destroyed || !(await armedNow())) break;
    if (item.type === "unknown") continue;
    const t = timeLeft();
    if (t !== null && t < 45) break;

    const pairs = item.inputs.map(inp => ({ inp, text: optionText(inp) })).filter(p => p.text);
    if (!pairs.length && (item.type === "single" || item.type === "multi")) continue;
    const effective = pairs.length === item.inputs.length
      ? item
      : { ...item, inputs: pairs.map(p => p.inp) };
    const options = (item.type === "single" || item.type === "multi")
      ? pairs.map(p => p.text)
      : item.inputs.map(optionText);

    let res;
    try {
      if (!chrome.runtime?.id) throw new Error("extension context invalidated — reload the quiz tab");
      res = await chrome.runtime.sendMessage({
        type: "ask",
        payload: { stem: item.stem, type: item.type, options }
      });
    } catch (e) {
      setStatus("error", String(e?.message || e));
      continue;
    }

    if (!res || res.error) { setStatus("error", res?.error || "request failed"); continue; }

    const floor = Number(S.minConfidence ?? 0.75);
    if (res.confidence >= floor && apply(effective, res)) { answered++; setStatus("ready", "Answered"); }
    else setStatus("uncertain", "Below confidence floor, skipped");

    await dwell();
  }
  return answered;
}

async function advance() {
  const next = document.querySelector("#id_next, input[name='next'], button[name='next']");
  if (next) {
    if (S.autoNext !== false) next.click();
    return;
  }
  if (S.autoSubmit !== true) return;
  const fin = document.querySelector("#id_submitbutton, input[name='finishattempt'], button[name='finishattempt']");
  if (!fin) {
    const all = [...document.querySelectorAll("button, input, a")]
      .find(e => /submit all and finish/i.test((e.textContent || "") + (e.value || "")));
    if (all) { all.click(); await sleep(1200); confirmDialog(); }
    return;
  }
  fin.click();
  await sleep(1200);
  confirmDialog();
}

function confirmDialog() {
  document.querySelector(
    ".modal-footer button.btn-primary, .moodle-dialogue-bd button, button[data-action='save'], .confirmation-buttons button"
  )?.click();
}

function startButton() {
  return [...document.querySelectorAll("button, input[type=submit]")].find(e =>
    /attempt quiz now|re-attempt quiz|continue your attempt|continue the last attempt/i
      .test((e.textContent || "") + (e.value || "")));
}

/* ---------- boot ---------- */
async function main() {
  S = await getSettings();
  if (destroyed) return;

  mountPill("Injected");
  if (!S.API_KEY) { mountPill("Idle: no API key saved"); return; }
  if (!(await armedNow())) { mountPill("Idle: not armed — press Start solver"); return; }

  const sb = startButton();
  if (sb) {
    mountPill("Starting the attempt…");
    await sleep(700 + Math.random() * 2000);
    if (!(await armedNow())) return;
    sb.click();
    return;
  }

  if (!document.querySelector(".que, [data-questionid]")) { mountPill("No questions on this page"); return; }
  if (running || pageDone) return;
  running = true;
  chrome.storage.local.set({ runState: "running" });

  try {
    const did = await solvePage();
    if (did) {
      pageDone = true;
      await advance();
    }
    chrome.storage.local.set({ runState: "idle" });
    if (did && S.disarmAfter) chrome.storage.local.set({ armed: false });
  } finally {
    running = false;
  }
}

chrome.storage.onChanged.addListener(ch => {
  if (ch.armed?.newValue === false) running = false;
  if (ch.armed?.newValue === true) { pageDone = false; main(); }
});

document.addEventListener("keydown", async e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
    e.preventDefault();
    const next = !(await armedNow());
    await chrome.storage.local.set({ armed: next, runState: "idle" });
  }
  if (!S) return;
  const mod = S.panicModifier || "none";
  if (mod === "none") {
    const t = e.target;
    const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
    if (typing) return;
  }
  const ok = e.ctrlKey === mod.includes("ctrl") && e.altKey === mod.includes("alt") && e.shiftKey === mod.includes("shift");
  const key = S.panicKey || "F4";
  if (ok && (e.code === key || e.key === key)) { e.preventDefault(); selfDestruct(); }
});

main();
