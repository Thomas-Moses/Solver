# Moodle AI Solver

<p align="center">
  <img src="icon128.png" alt="Moodle AI Solver Logo" width="128" height="128">
</p>

<p align="center">
  <b>A full auto-solver for Kisii University Moodle quizzes.</b><br>
  Arm it from the popup and it answers each quiz page via your chosen AI provider, with customizable panic protocols and multi-provider support.
</p>

> **This is a fork of the original [lopeklol/MoodleAISolver](https://github.com/lopeklol/MoodleAISolver), not a rewrite.**

---

## Features

* **Direct Solver Panel:** The popup opens straight on the solver controls — no cover, no triple-click unlock. Arm/disarm, test the API connection, pick a model, and read the live diagnostic line from one panel.
* **Armed Gating:** Nothing solves until you press **Start solver**; Stop disarms instantly (including mid-flight answers) without destroying the page state.
* **Multi-Provider AI Support:** Seamlessly integrates with **OpenAI (ChatGPT)**, **Google Gemini**, and **Groq (Llama)** with dynamic model fetching.
* **Intelligent Auto-Answering:** Automatically parses Moodle quiz questions and options, evaluates them via AI, and can either **auto-click** the correct answer or wait for an `Enter` keystroke.
* **Uncertainty Fallback ("0" State):** If the AI is unsure about a question, it returns `0` and turns the status indicator **blue**, allowing you to distinguish between technical errors and AI hesitation.
* **Emergency Self-Destruct / Panic Protocol:** Instantly removes all DOM indicators, clears the console, and executes a clean exit routine.
* **1:1 Authentic Log Spoofing:** Overwrites the console on exit with a genuine, native Moodle system log (`first.js:1083: Starting Moodle session keep-alive.`) so any casual observer sees only routine background keep-alives instead of traces of a solver.
* **Configurable Panic Shortcuts:** Supports custom keys (`F4`, `F12`, `Esc`, `X`, `Q`) paired with all combinatory modifier keys (`Ctrl`, `Alt`, `Shift`, and combinations thereof).
* **Strict Domain Isolation:** Operates **exclusively** on active Moodle quiz pages; stays entirely dormant and invisible on any other tabs.
* **Built-in Debug Mode:** Toggleable debug logging (Advanced section) for full developer visibility.

---

## How to Install

1. Clone the repository or download it as a ZIP:
```bash
git clone https://github.com/Thomas-Moses/Solver.git
```

2. Open your browser and navigate to `chrome://extensions/`.
3. Enable **Developer mode** using the toggle switch in the top right corner.
4. Click **Load unpacked** in the top left and select the project folder containing your extension files.

---

## How to Configure

1. Click the extension icon on your browser toolbar to open the **Moodle Solver Panel** (shown immediately).
2. Select your preferred AI **Provider** (OpenAI, Gemini, or Groq).
3. Paste your **API Key** — models load automatically — and select your desired AI model.
4. Customize your settings (Auto-Click, Indicator visibility, Debug mode, and custom Self-Destruct panic keybinds).
5. Settings save automatically on change — then toggle with **Ctrl+J** (or **Start solver** in the popup) on the quiz page.

---

## How to Use

1. Navigate to your Moodle quiz page. (The script remains completely idle on non-quiz pages).
2. If the status indicator dot is enabled, it will automatically cycle through states:
* 🟡 **Orange:** Processing query through AI.
* 🟢 **Green:** Answer found and selected (Sure).
* 🔵 **Blue:** AI is uncertain (Returned `0`).
* 🔴 **Red:** Technical or API error.


3. If **Auto-Click** is disabled, press `Enter` to confirm and trigger the selected option.
4. **Emergency Panic:** Press your configured panic shortcut combination at any time to instantly wipe traces and restore the native console session log.

---

> [!WARNING]
> Use responsibly. This tool was built for educational and experimental testing on private environments.

> [!NOTE]
> I know the code probably sucks, but it works, and I honestly don't care. Enjoy!
