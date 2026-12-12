const coverTitle = document.getElementById("coverTitle");
const coverContent = document.getElementById("coverContent");
const secretPanel = document.getElementById("secretPanel");
const noteInput = document.getElementById("noteInput");
const noteStatus = document.getElementById("noteStatus");

let clickCount = 0;
let clickTimer = null;

coverTitle.addEventListener("click", () => {
    clickCount++;
    if (clickCount === 3) {
        secretPanel.style.display = "flex";
        coverContent.style.display = "none";
        coverTitle.textContent = "⚙️ Moodle Solver Panel";
        coverTitle.style.color = "#dcdcaa";
        clickCount = 0;
    }
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => { clickCount = 0; }, 600);
});

chrome.storage.local.get(["userNote"], (res) => {
    if (res.userNote) noteInput.value = res.userNote;
});

noteInput.addEventListener("input", () => {
    chrome.storage.local.set({ userNote: noteInput.value });
    noteStatus.textContent = "Saving changes...";
    setTimeout(() => { noteStatus.textContent = "Saved locally"; }, 1000);
});

const apiKeyInput = document.getElementById("apiKey");
const moreInput = document.getElementById("more");
const saveBtn = document.getElementById("save");
const outputSpan = document.getElementById("output");
const providerSelect = document.getElementById("provider");
const modelSelect = document.getElementById("modelSelect");
const hideIndicatorCheckbox = document.getElementById("hideIndicator");
const autoClickCheckbox = document.getElementById("autoClick");
const debugModeCheckbox = document.getElementById("debugMode");
const panicModifierSelect = document.getElementById("panicModifier");
const panicKeySelect = document.getElementById("panicKey");
const autoNextCheckbox = document.getElementById("autoNext");
const autoSubmitCheckbox = document.getElementById("autoSubmit");
const disarmAfterCheckbox = document.getElementById("disarmAfter");
const minConfidenceRange = document.getElementById("minConfidence");
const cfValSpan = document.getElementById("cfVal");
const chipEl = document.getElementById("chip");
const armBtn = document.getElementById("armBtn");
const stateLineEl = document.getElementById("stateLine");
const testBtn = document.getElementById("testBtn");
const testOutEl = document.getElementById("testOut");
const diagLineEl = document.getElementById("diagLine");
const advBtn = document.getElementById("advBtn");
const advBodyEl = document.getElementById("advBody");

let realKey = "";
let armed = false;
let runState = "idle";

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
        diagLineEl.textContent =
            `${where} • Armed: ${armed ? "yes" : "no"} • Key: ${realKey ? "saved" : "missing"} • ${injected}`;
    } catch (e) {
        diagLineEl.textContent = `Diagnostic failed: ${e}`;
    }
}

function paint() {
    chipEl.className = "";
    chipEl.id = "chip";
    if (!armed) {
        chipEl.textContent = "Idle";
        armBtn.textContent = "Start solver";
        armBtn.classList.remove("armed");
        stateLineEl.textContent = "Solver is off. Nothing runs until you arm it.";
    } else if (runState === "running") {
        chipEl.textContent = "Running";
        chipEl.classList.add("running");
        armBtn.textContent = "Stop solver";
        armBtn.classList.add("armed");
        stateLineEl.textContent = "Running — solving the current page…";
    } else {
        chipEl.textContent = "Armed";
        chipEl.classList.add("armed");
        armBtn.textContent = "Stop solver";
        armBtn.classList.add("armed");
        stateLineEl.textContent = realKey
            ? "Armed — open a quiz page and it will solve automatically."
            : "Armed, but no API key saved yet.";
    }
    refreshDiag();
}

function currentEnteredKey() {
    const entered = apiKeyInput.value.trim();
    return entered.includes("•") ? realKey : entered;
}

async function loadModelsForProvider(provider, apiKey, selectedModel = "") {
    modelSelect.innerHTML = '<option value="">Loading models...</option>';
    let models = [];
    try {
        if (provider === "openai") {
            const res = await fetch("https://api.openai.com/v1/models", {
                headers: { "Authorization": `Bearer ${apiKey}` }
            });
            const data = await res.json();
            if (data.data) models = data.data.filter(m => m.id.includes("gpt")).map(m => m.id).sort();
        } else if (provider === "groq") {
            const res = await fetch("https://api.groq.com/openai/v1/models", {
                headers: { "Authorization": `Bearer ${apiKey}` }
            });
            const data = await res.json();
            if (data.data) models = data.data.map(m => m.id);
        } else if (provider === "gemini") {
            models = ["gemini-2.0-flash", "gemini-1.5-flash", "gemini-1.5-pro"];
        }

        modelSelect.innerHTML = "";
        if (models.length === 0) {
            modelSelect.innerHTML = '<option value="">No models found</option>';
            return;
        }
        models.forEach(m => {
            const opt = document.createElement("option");
            opt.value = m;
            opt.textContent = m;
            if (m === selectedModel) opt.selected = true;
            modelSelect.appendChild(opt);
        });
    } catch (e) {
        modelSelect.innerHTML = '<option value="">Error fetching models</option>';
    }
}

if (apiKeyInput && saveBtn) {
    chrome.storage.local.get(["armed", "runState"], (res) => {
        armed = !!res.armed;
        runState = res.runState || "idle";
        paint();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local") return;
        if (changes.armed) armed = !!changes.armed.newValue;
        if (changes.runState) runState = changes.runState.newValue || "idle";
        paint();
    });

    chrome.storage.sync.get(["API_KEY", "extraInstructions", "provider", "selectedModel", "hideIndicator", "autoClick", "debugMode", "panicModifier", "panicKey", "autoNext", "autoSubmit", "disarmAfter", "minConfidence"], (res) => {
        if (res.API_KEY) {
            realKey = res.API_KEY;
            apiKeyInput.value = "•".repeat(Math.min(realKey.length, 20));
        } else {
            apiKeyInput.value = "";
        }
        if (res.extraInstructions) moreInput.value = res.extraInstructions;
        if (res.provider) providerSelect.value = res.provider;
        if (res.hideIndicator !== undefined) hideIndicatorCheckbox.checked = res.hideIndicator;
        if (res.autoClick !== undefined) autoClickCheckbox.checked = res.autoClick;
        if (res.debugMode !== undefined) debugModeCheckbox.checked = res.debugMode;
        if (res.panicModifier) panicModifierSelect.value = res.panicModifier;
        if (res.panicKey) panicKeySelect.value = res.panicKey;
        if (res.autoNext !== undefined) autoNextCheckbox.checked = res.autoNext;
        if (res.autoSubmit !== undefined) autoSubmitCheckbox.checked = res.autoSubmit;
        if (res.disarmAfter !== undefined) disarmAfterCheckbox.checked = res.disarmAfter;
        const pct = res.minConfidence !== undefined
            ? Math.round(Number(res.minConfidence) * 100)
            : 80;
        minConfidenceRange.value = String(Math.min(95, Math.max(30, pct)));
        cfValSpan.textContent = `${minConfidenceRange.value}%`;

        paint();

        if (res.API_KEY) {
            loadModelsForProvider(res.provider || "openai", res.API_KEY, res.selectedModel);
        }
    });

    providerSelect.addEventListener("change", () => {
        const key = currentEnteredKey();
        if (key) loadModelsForProvider(providerSelect.value, key);
        else modelSelect.innerHTML = '<option value="">Enter key first</option>';
    });

    minConfidenceRange.addEventListener("input", () => {
        cfValSpan.textContent = `${minConfidenceRange.value}%`;
    });

    advBtn.addEventListener("click", () => {
        const open = advBodyEl.style.display === "flex";
        advBodyEl.style.display = open ? "none" : "flex";
        advBtn.textContent = open ? "▸ Advanced" : "▾ Advanced";
    });

    armBtn.addEventListener("click", () => {
        armed = !armed;
        if (!armed) runState = "idle";
        chrome.storage.local.set({ armed, runState });
        paint();
    });

    testBtn.addEventListener("click", async () => {
        const key = currentEnteredKey();
        testOutEl.className = "";
        if (!key) {
            testOutEl.textContent = "Enter your API key first!";
            testOutEl.classList.add("err");
            return;
        }
        testBtn.disabled = true;
        testOutEl.textContent = "Testing…";
        try {
            const res = await chrome.runtime.sendMessage({
                type: "test",
                payload: { apiKey: key, provider: providerSelect.value, model: modelSelect.value }
            });
            if (res && res.ok) {
                testOutEl.textContent = `OK — connected${res.model ? ` (${res.model})` : ""}.`;
                testOutEl.classList.add("ok");
            } else {
                testOutEl.textContent = `Failed: ${(res && res.error) || "no response"}`;
                testOutEl.classList.add("err");
            }
        } catch (e) {
            testOutEl.textContent = `Failed: ${e}`;
            testOutEl.classList.add("err");
        } finally {
            testBtn.disabled = false;
        }
        // Refresh the model list with the key the user just tested.
        loadModelsForProvider(providerSelect.value, key, modelSelect.value);
    });

    saveBtn.addEventListener("click", () => {
        const API_KEY = currentEnteredKey();
        const extraInstructions = moreInput ? moreInput.value.trim() : "";
        const provider = providerSelect ? providerSelect.value : "openai";
        const selectedModel = modelSelect ? modelSelect.value : "";
        const hideIndicator = hideIndicatorCheckbox ? hideIndicatorCheckbox.checked : false;
        const autoClick = autoClickCheckbox ? autoClickCheckbox.checked : false;
        const debugMode = debugModeCheckbox ? debugModeCheckbox.checked : false;
        const panicModifier = panicModifierSelect ? panicModifierSelect.value : "none";
        const panicKey = panicKeySelect ? panicKeySelect.value : "F4";
        const autoNext = autoNextCheckbox ? autoNextCheckbox.checked : true;
        const autoSubmit = autoSubmitCheckbox ? autoSubmitCheckbox.checked : false;
        const disarmAfter = disarmAfterCheckbox ? disarmAfterCheckbox.checked : false;
        const minConfidence = parseInt(minConfidenceRange.value, 10) / 100 || 0.8;

        chrome.storage.sync.set({ API_KEY, extraInstructions, provider, selectedModel, hideIndicator, autoClick, debugMode, panicModifier, panicKey, autoNext, autoSubmit, disarmAfter, minConfidence }, () => {
            realKey = API_KEY;
            apiKeyInput.value = API_KEY ? "•".repeat(Math.min(API_KEY.length, 20)) : "";
            if (outputSpan) outputSpan.textContent = "Saved!";
            paint();
            if (API_KEY) loadModelsForProvider(provider, API_KEY, selectedModel);
        });
    });
}
