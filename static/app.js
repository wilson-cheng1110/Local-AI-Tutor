// ── State ────────────────────────────────────────────────────────────────────
let currentMode = "A";
let currentModel = ""; // "" = server default
let chatHistory = []; // {role, content} pairs for LLM context
let currentQuiz = null; // active quiz data for Mode B
let pendingImage = null; // {base64, mimeType, name} for Mode E
let isListening = false; // STT active
let ttsEnabled = false; // auto-read responses
let recognition = null; // SpeechRecognition instance
let isGenerating = false;

const MODES = {
  A: { title: "A: Socratic Guide", subtitle: "Concept Scaffolding", welcome: "Ask me any AI concept and I'll guide you to the answer through questions — I won't give it away!" },
  B: { title: "B: Exam Simulator", subtitle: "Active Recall MCQ", welcome: "Click **Generate Question** to get a multiple-choice question from your uploaded lecture slides." },
  C: { title: "C: Answer Feedback", subtitle: "Constructive Feedback", welcome: "Type a definition or answer, and I'll compare it strictly against the official lecture slides." },
  D: { title: "D: The Council", subtitle: "Multi-Perspective", welcome: "Ask a question and three personas — **The Theorist**, **The Engineer**, and **The Simplifier** — will each give their take." },
  E: { title: "E: Visual Solver", subtitle: "Snap & Solve", welcome: "Upload a photo of a worksheet or problem, and I'll transcribe it, find relevant slides, and solve it step-by-step." },
};

// ── Initialization ───────────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", () => {
  loadSlides();
  loadModels();
  setMode("A");
  document.getElementById("message-input").addEventListener("input", updateSendBtn);
  updateDueBadge();
  window.matchMedia("(min-width: 768px)").addEventListener("change", () => {
    document.getElementById("sidebar").classList.add("-translate-x-full");
    document.getElementById("sidebar-overlay").classList.add("hidden");
  });
  document.getElementById("sidebar").addEventListener("click", event => {
    if (event.target.closest("button")) closeSidebar();
  });
  // Show tunnel popup if accessed via Cloudflare tunnel
  if (window.location.hostname.includes('trycloudflare.com')) {
    document.getElementById('tunnel-popup').classList.remove('hidden');
  }
  // Tab key handling for code editor
  document.getElementById("code-editor").addEventListener("keydown", function(e) {
    if (e.key === "Tab") {
      e.preventDefault();
      var s = this.selectionStart, end = this.selectionEnd;
      this.value = this.value.substring(0, s) + "    " + this.value.substring(end);
      this.selectionStart = this.selectionEnd = s + 4;
    }
  });
});

async function loadModels() {
  try {
    const res = await fetch("/api/models");
    const data = await res.json();
    const select = document.getElementById("model-selector");
    const footer = document.getElementById("model-footer");
    footer.textContent = data.models?.length ? "Ollama connected · local inference" : "Ollama unavailable · start Ollama and install a model";
    (data.models || []).filter(name => !/embed|embedding|bge-|e5-/i.test(name)).forEach((name) => {
      const opt = document.createElement("option");
      opt.value = name;
      // Show friendly short name (strip :latest tag)
      opt.textContent = name.replace(":latest", "");
      select.appendChild(opt);
    });
  } catch (err) {
    console.warn("[Models] Failed to load model list:", err);
  }
}

function onModelChange(value) {
  currentModel = value;
  const footer = document.getElementById("model-footer");
  footer.textContent = value ? `Model: ${value.replace(":latest", "")}` : "Powered by Ollama";
}

async function loadHistory(mode) {
  try {
    const res = await fetch(`/api/history?mode=${mode}`);
    const data = await res.json();
    chatHistory = []; // Reset local LLM context

    // Clear UI messages first (except welcome)
    const messages = document.getElementById("messages");
    // Keep the first child if it's the welcome message (usually it is)
    // But setMode clears everything and adds welcome, so we just append.
    // Actually setMode is called first, so we should just append.

    if (data.history) {
      data.history.forEach(msg => {
        // Add to local context
        chatHistory.push({ role: msg.role === "user" ? "user" : "model", content: msg.content });

        // Render to UI
        if (msg.role === "user") {
          addUserMessage(msg.content);
        } else {
          // Check if it's a Council message (contains "Theorist:")
          if (mode === "D" && msg.content.includes("Theorist:")) {
            // Parse back the composite message is hard, so we just render as markdown for now
            // Or we could try to re-structure it. 
            // For simplicity in this "history" view, we render as AI message.
            addAIMessage(msg.content);
          } else {
            addAIMessage(msg.content);
          }
        }
      });
      scrollToBottom();
    }
  } catch (err) {
    console.error("Failed to load history", err);
  }
}

// ── Clear Chat ──────────────────────────────────────────────────────────────
async function clearCurrentChat() {
  try {
    await fetch("/api/history/clear", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: currentMode }),
    });
  } catch (err) {
    console.warn("[Chat] Failed to clear server history:", err);
  }
  chatHistory = [];
  const messages = document.getElementById("messages");
  messages.innerHTML = "";
  addAIMessage(MODES[currentMode].welcome);
}

// ── Mode Switching ───────────────────────────────────────────────────────────
function setMode(mode) {
  currentMode = mode;
  chatHistory = [];
  currentQuiz = null;
  clearImage();

  // Switch back to chat view
  showChatView();

  // Update sidebar buttons
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });

  // Update header
  document.getElementById("mode-title").textContent = MODES[mode].title;
  document.getElementById("mode-subtitle").textContent = MODES[mode].subtitle;

  // Show/hide input elements based on mode
  const textWrapper = document.getElementById("text-input-wrapper");
  const sendBtn = document.getElementById("btn-send");
  const quizBtn = document.getElementById("btn-generate-quiz");
  const imgBtn = document.getElementById("btn-upload-image");

  // Show export button and difficulty badge for applicable modes
  document.getElementById("btn-export").classList.remove("hidden");
  if (mode === "B") {
    showDifficultyBadge(currentDifficulty);
  } else {
    document.getElementById("difficulty-badge").classList.add("hidden");
  }

  if (mode === "B") {
    textWrapper.classList.add("hidden");
    sendBtn.classList.add("hidden");
    quizBtn.classList.remove("hidden");
    imgBtn.classList.add("hidden");
  } else if (mode === "E") {
    textWrapper.classList.remove("hidden");
    sendBtn.classList.remove("hidden");
    quizBtn.classList.add("hidden");
    imgBtn.classList.remove("hidden");
  } else {
    textWrapper.classList.remove("hidden");
    sendBtn.classList.remove("hidden");
    quizBtn.classList.add("hidden");
    imgBtn.classList.add("hidden");
  }

  // Clear and add welcome message
  const messages = document.getElementById("messages");
  messages.innerHTML = "";
  addAIMessage(MODES[mode].welcome);

  // Load history from DB
  loadHistory(mode);

  // Close sidebar on mobile
  closeSidebar();
}

// ── Page Switching ───────────────────────────────────────────────────────────
const ALL_PAGES = ["chat-area", "flashcard-page", "visualizer-page", "concept-map-page", "code-page", "progress-page"];
const ALL_PAGE_BTNS = ["btn-flashcard-page", "btn-visualizer-page", "btn-concept-map", "btn-code-page", "btn-progress-page"];

function hideAllPages() {
  ALL_PAGES.forEach(id => document.getElementById(id).classList.add("hidden"));
  document.querySelectorAll(".mode-btn").forEach(b => b.classList.remove("active"));
  document.getElementById("btn-export").classList.add("hidden");
  document.getElementById("export-menu").classList.add("hidden");
  document.getElementById("difficulty-badge").classList.add("hidden");
}

function showChatView() {
  hideAllPages();
  document.getElementById("chat-area").classList.remove("hidden");
  document.getElementById("input-area").classList.remove("hidden");
  document.getElementById("btn-export").classList.remove("hidden");
}

function showFlashcards() {
  hideAllPages();
  document.getElementById("flashcard-page").classList.remove("hidden");
  document.getElementById("input-area").classList.add("hidden");
  document.getElementById("btn-flashcard-page").classList.add("active");
  document.getElementById("mode-title").textContent = "Flashcards";
  document.getElementById("mode-subtitle").textContent = "SM-2 Spaced Review";
  loadDueFlashcards();
  closeSidebar();
}

function showVisualizer() {
  hideAllPages();
  document.getElementById("visualizer-page").classList.remove("hidden");
  document.getElementById("input-area").classList.add("hidden");
  setVizCategory("search");
  document.getElementById("btn-visualizer-page").classList.add("active");
  document.getElementById("mode-title").textContent = "Algorithm Visualizer";
  document.getElementById("mode-subtitle").textContent = "Search Algorithms";
  closeSidebar();
}

function showConceptMap() {
  hideAllPages();
  document.getElementById("concept-map-page").classList.remove("hidden");
  document.getElementById("input-area").classList.add("hidden");
  document.getElementById("btn-concept-map").classList.add("active");
  document.getElementById("mode-title").textContent = "Concept Map";
  document.getElementById("mode-subtitle").textContent = "Knowledge Graph";
  initConceptMap();
  closeSidebar();
}

function showCodePlayground() {
  hideAllPages();
  document.getElementById("code-page").classList.remove("hidden");
  document.getElementById("input-area").classList.add("hidden");
  document.getElementById("btn-code-page").classList.add("active");
  document.getElementById("mode-title").textContent = "Code Lab";
  document.getElementById("mode-subtitle").textContent = "Python Exercises";
  loadExercises();
  closeSidebar();
}

function showProgressDashboard() {
  hideAllPages();
  document.getElementById("progress-page").classList.remove("hidden");
  document.getElementById("input-area").classList.add("hidden");
  document.getElementById("btn-progress-page").classList.add("active");
  document.getElementById("mode-title").textContent = "Progress Dashboard";
  document.getElementById("mode-subtitle").textContent = "Learning Analytics";
  document.getElementById("btn-export").classList.remove("hidden");
  loadProgressData();
  closeSidebar();
}

// ── Sidebar Toggle (Mobile) ──────────────────────────────────────────────────
function toggleSidebar() {
  const sidebar = document.getElementById("sidebar");
  const overlay = document.getElementById("sidebar-overlay");
  sidebar.classList.toggle("-translate-x-full");
  overlay.classList.toggle("hidden");
}

function closeSidebar() {
  const sidebar = document.getElementById("sidebar");
  const overlay = document.getElementById("sidebar-overlay");
  if (!sidebar.classList.contains("-translate-x-full") && window.innerWidth < 768) {
    sidebar.classList.add("-translate-x-full");
    overlay.classList.add("hidden");
  }
}

// ── Chat Submission ──────────────────────────────────────────────────────────
function handleSubmit(e) {
  e.preventDefault();
  if (isGenerating) return;
  const input = document.getElementById("message-input");
  const text = input.value.trim();

  if (currentMode === "E" && pendingImage) {
    // Send image for visual solving
    addUserMessage(text || "(Image uploaded)");
    sendVisual(text);
    input.value = "";
    autoResize(input);
    return;
  }

  if (!text) return;

  addUserMessage(text);
  input.value = "";
  autoResize(input);
  updateSendBtn();

  sendChat(text);
}

function handleKeyDown(e) {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    document.getElementById("chat-form").dispatchEvent(new Event("submit"));
  }
}

function autoResize(el) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 150) + "px";
}

function updateSendBtn() {
  const btn = document.getElementById("btn-send");
  const input = document.getElementById("message-input");
  btn.disabled = isGenerating || (!input.value.trim() && !pendingImage);
}

// ── API Calls ────────────────────────────────────────────────────────────────
async function sendChat(message) {
  if (isGenerating) return;
  isGenerating = true;
  updateSendBtn();
  try {
    await performChat(message);
  } finally {
    isGenerating = false;
    updateSendBtn();
  }
}

async function performChat(message) {
  showLoading();

  // Mode D (Council) uses non-streaming parallel calls
  if (currentMode === "D") {
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "D", message, model: currentModel || undefined }),
      });
      const data = await res.json();
      removeLoading();
      if (data.error) { addErrorMessage(data.error); return; }
      if (data.council) {
        addCouncilMessage(data.council);
        chatHistory.push({ role: "user", content: message });
        chatHistory.push({ role: "assistant", content: `Theorist: ${data.council.theorist}\nEngineer: ${data.council.engineer}\nSimplifier: ${data.council.simplifier}` });
      }
    } catch (err) {
      removeLoading();
      addErrorMessage("Failed to connect. Check your server and API key.");
    }
    return;
  }

  // Streaming for modes A, C (and fallback for others)
  try {
    const res = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: currentMode, message, model: currentModel || undefined }),
    });

    if (!res.ok) {
      removeLoading();
      addErrorMessage("Server error. Please try again.");
      return;
    }

    removeLoading();

    // Create a streaming AI message bubble
    const el = document.createElement("div");
    el.className = "msg msg-ai";
    el.innerHTML = `
      <div class="msg-avatar">AI</div>
      <div class="msg-body" id="streaming-body"></div>`;
    document.getElementById("messages").appendChild(el);
    scrollToBottom();

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let fullText = "";
    let pending = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop(); // Network chunks can split an SSE record anywhere.

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        try {
          const data = JSON.parse(line.slice(6));
          if (data.error) {
            addErrorMessage(data.error);
            break;
          }
          if (data.token) {
            fullText += data.token;
            document.getElementById("streaming-body").innerHTML = renderMarkdown(fullText);
            scrollToBottom();
          }
          if (data.done) {
            // Finalize
            chatHistory.push({ role: "user", content: message });
            chatHistory.push({ role: "assistant", content: fullText });
            if (ttsEnabled && fullText) speakText(fullText);
          }
        } catch (e) {
          // skip malformed lines
        }
      }
    }

    // Remove the streaming ID so it doesn't conflict
    const streamBody = document.getElementById("streaming-body");
    if (streamBody) streamBody.removeAttribute("id");

  } catch (err) {
    removeLoading();
    addErrorMessage("Could not connect. Check that the tutor server and Ollama are running.");
  }
}

async function generateQuiz() {
  const btn = document.getElementById("btn-generate-quiz");
  btn.disabled = true;
  btn.textContent = "Generating...";
  showLoading();

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "B", action: "generate", model: currentModel || undefined }),
    });
    const data = await res.json();
    removeLoading();

    if (data.error) {
      addErrorMessage(data.error);
    } else if (data.quiz) {
      currentQuiz = data.quiz;
      if (data.difficulty) {
        currentDifficulty = data.difficulty;
        showDifficultyBadge(data.difficulty);
      }
      addQuizCard(data.quiz);
    }
  } catch (err) {
    removeLoading();
    addErrorMessage("Failed to generate quiz. Check your connection.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Generate Question";
  }
}

async function answerQuiz(letter) {
  if (!currentQuiz) return;

  // Disable all option buttons
  document.querySelectorAll(".quiz-opt").forEach((b) => (b.disabled = true));

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "B",
        action: "answer",
        user_answer: letter,
        correct_answer: currentQuiz.answer,
        explanation: currentQuiz.explanation,
        slide_ref: currentQuiz.slide_ref,
        question: currentQuiz.question || "",
        model: currentModel || undefined,
      }),
    });
    const data = await res.json();

    // Track streak
    if (data.correct) quizStreak++;
    else quizStreak = 0;

    // Highlight correct/wrong options
    document.querySelectorAll(".quiz-opt").forEach((btn) => {
      const optLetter = btn.dataset.letter;
      if (optLetter === currentQuiz.answer.toUpperCase()) {
        btn.classList.add("correct");
      } else if (optLetter === letter) {
        btn.classList.add("wrong");
      }
    });

    // Show feedback
    const card = document.querySelector(".quiz-card:last-of-type");
    if (card) {
      const fb = document.createElement("div");
      fb.className = `quiz-feedback ${data.correct ? "correct-fb" : "wrong-fb"}`;
      fb.textContent = data.reply + (quizStreak > 2 ? ` (Streak: ${quizStreak})` : "");
      card.appendChild(fb);
    }

    // Handle difficulty change
    if (data.difficulty_hint && data.difficulty_hint !== currentDifficulty) {
      flashDifficultyChange(data.difficulty_hint);
    }

    currentQuiz = null;
  } catch (err) {
    addErrorMessage("Failed to grade answer.");
  }
}

async function sendVisual(text) {
  if (!pendingImage) {
    addErrorMessage("Please upload an image first.");
    return;
  }

  showLoading();

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "E",
        message: text,
        image: pendingImage.base64,
        mime_type: pendingImage.mimeType,
        model: currentModel || undefined,
      }),
    });
    const data = await res.json();
    removeLoading();

    if (data.error) {
      addErrorMessage(data.error);
    } else {
      addVisualResult(data);
    }
  } catch (err) {
    removeLoading();
    addErrorMessage("Failed to process image.");
  }

  clearImage();
}

// ── Image Handling (Mode E) ──────────────────────────────────────────────────
function handleImageSelect(input) {
  const file = input.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    const base64 = reader.result.split(",")[1];
    pendingImage = { base64, mimeType: file.type, name: file.name };

    // Show preview
    document.getElementById("image-preview-bar").classList.remove("hidden");
    document.getElementById("image-preview-bar").classList.add("flex");
    document.getElementById("image-thumb").style.backgroundImage = `url(${reader.result})`;
    document.getElementById("image-name").textContent = file.name;
    updateSendBtn();
  };
  reader.readAsDataURL(file);
  input.value = "";
}

function clearImage() {
  pendingImage = null;
  document.getElementById("image-preview-bar").classList.add("hidden");
  document.getElementById("image-preview-bar").classList.remove("flex");
  updateSendBtn();
}

// ── Slide Upload ─────────────────────────────────────────────────────────────
async function uploadSlide(input) {
  const file = input.files[0];
  if (!file) return;

  const formData = new FormData();
  formData.append("file", file);

  // Show uploading state
  const list = document.getElementById("slide-list");
  const temp = document.createElement("div");
  temp.className = "slide-item";
  temp.innerHTML = `<span class="text-primary-400">Uploading ${escapeHtml(file.name)}...</span>`;
  list.prepend(temp);

  try {
    const res = await fetch("/api/upload", { method: "POST", body: formData });
    const data = await res.json();
    temp.remove();

    if (data.error) {
      alert(data.error);
    } else {
      loadSlides();
    }
  } catch (err) {
    temp.remove();
    alert("Upload failed. Check your connection.");
  }

  input.value = "";
}

async function loadSlides() {
  try {
    const res = await fetch("/api/slides");
    const data = await res.json();
    const list = document.getElementById("slide-list");
    list.innerHTML = data.slides?.length ? "" : '<p class="text-xs text-gray-500 px-2">No documents yet. Upload your own PDF to ground answers in your notes.</p>';

    data.slides.forEach((name) => {
      const el = document.createElement("div");
      el.className = "slide-item";
      el.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        <span class="truncate flex-1">${escapeHtml(name)}</span>
        <button onclick="deleteSlide('${escapeHtml(name)}')" class="slide-delete-btn" title="Remove file">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>`;
      list.appendChild(el);
    });

    const countEl = document.getElementById("chunk-count");
    countEl.textContent = data.chunks > 0 ? `${data.chunks} chunks indexed` : "";
  } catch (err) {
    console.warn("[Slides] Failed to load slide list:", err);
  }
}

async function deleteSlide(name) {
  if (!confirm(`Remove "${name}" and its indexed chunks?`)) return;
  try {
    const res = await fetch(`/api/slides/${encodeURIComponent(name)}`, { method: "DELETE" });
    const data = await res.json();
    if (data.error) {
      alert(data.error);
    } else {
      loadSlides();
    }
  } catch (err) {
    alert("Failed to delete file.");
  }
}

// ── Message Rendering ────────────────────────────────────────────────────────
function addUserMessage(text) {
  const el = document.createElement("div");
  el.className = "msg msg-user";
  el.innerHTML = `
    <div class="msg-avatar">U</div>
    <div class="msg-body">${escapeHtml(text)}</div>`;
  document.getElementById("messages").appendChild(el);
  scrollToBottom();
}

function addAIMessage(text) {
  const el = document.createElement("div");
  el.className = "msg msg-ai";
  el.innerHTML = `
    <div class="msg-avatar">AI</div>
    <div class="msg-body">${renderMarkdown(text)}</div>`;
  document.getElementById("messages").appendChild(el);
  scrollToBottom();

  // Auto-read if TTS is enabled
  if (ttsEnabled && text) {
    speakText(text);
  }
}

function addErrorMessage(text) {
  const el = document.createElement("div");
  el.className = "msg msg-ai";
  el.innerHTML = `
    <div class="msg-avatar" style="background:#dc2626">!</div>
    <div class="msg-body" style="border-color:#fecaca;color:#991b1b;background:#fef2f2">${escapeHtml(text)}</div>`;
  document.getElementById("messages").appendChild(el);
  scrollToBottom();
}

function addQuizCard(quiz) {
  const el = document.createElement("div");
  el.className = "quiz-card";

  let optionsHtml = "";
  for (const [letter, text] of Object.entries(quiz.options)) {
    optionsHtml += `
      <button class="quiz-opt" data-letter="${letter}" onclick="answerQuiz('${letter}')">
        <span class="opt-letter">${letter}</span>
        <span>${escapeHtml(text)}</span>
      </button>`;
  }

  el.innerHTML = `
    <div class="quiz-question">${escapeHtml(quiz.question)}</div>
    <div class="quiz-options">${optionsHtml}</div>`;
  document.getElementById("messages").appendChild(el);
  scrollToBottom();
}

function addCouncilMessage(council) {
  const el = document.createElement("div");
  el.className = "council-grid";
  el.innerHTML = `
    <div class="council-card theorist">
      <div class="council-card-header">The Theorist</div>
      <div class="council-card-body">${renderMarkdown(council.theorist)}</div>
    </div>
    <div class="council-card engineer">
      <div class="council-card-header">The Engineer</div>
      <div class="council-card-body">${renderMarkdown(council.engineer)}</div>
    </div>
    <div class="council-card simplifier">
      <div class="council-card-header">The Simplifier</div>
      <div class="council-card-body">${renderMarkdown(council.simplifier)}</div>
    </div>`;
  document.getElementById("messages").appendChild(el);
  scrollToBottom();
}

function addVisualResult(data) {
  const el = document.createElement("div");
  el.className = "visual-result";
  el.innerHTML = `
    <div class="visual-section">
      <div class="visual-section-title">OCR Transcription</div>
      <div class="visual-section-body">${escapeHtml(data.transcription)}</div>
    </div>
    <div class="visual-section">
      <div class="visual-section-title">Step-by-Step Solution ${data.context_used ? '(with slide context)' : ''}</div>
      <div class="visual-section-body">${renderMarkdown(data.solution)}</div>
    </div>`;
  document.getElementById("messages").appendChild(el);
  scrollToBottom();
}

function showLoading() {
  const el = document.createElement("div");
  el.id = "loading-indicator";
  el.className = "msg msg-ai";
  el.innerHTML = `
    <div class="msg-avatar">AI</div>
    <div class="loading-dots"><span></span><span></span><span></span></div>`;
  document.getElementById("messages").appendChild(el);
  scrollToBottom();
}

function removeLoading() {
  const el = document.getElementById("loading-indicator");
  if (el) el.remove();
}

function scrollToBottom() {
  const area = document.getElementById("chat-area");
  area.scrollTop = area.scrollHeight;
}

// ── Markdown Rendering (lightweight) ─────────────────────────────────────────
function renderMarkdown(text) {
  if (!text) return "";
  let html = escapeHtml(text);

  // Code blocks
  html = html.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) => {
    return `<pre><code>${code}</code></pre>`;
  });

  // Inline code
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");

  // Bold
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

  // Italic
  html = html.replace(/\*(.+?)\*/g, "<em>$1</em>");

  // Headers
  html = html.replace(/^### (.+)$/gm, "<h4>$1</h4>");
  html = html.replace(/^## (.+)$/gm, "<h3>$1</h3>");
  html = html.replace(/^# (.+)$/gm, "<h3>$1</h3>");

  // Unordered lists
  html = html.replace(/^[\-\*] (.+)$/gm, "<li>$1</li>");
  html = html.replace(/((?:<li>.*<\/li>\n?)+)/g, "<ul>$1</ul>");

  // Ordered lists
  html = html.replace(/^\d+\. (.+)$/gm, "<li>$1</li>");

  // Line breaks → paragraphs
  html = html.replace(/\n\n/g, "</p><p>");
  html = html.replace(/\n/g, "<br>");
  html = `<p>${html}</p>`;

  // Clean up empty paragraphs
  html = html.replace(/<p>\s*<\/p>/g, "");

  return html;
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

// ── Voice: Speech-to-Text (STT) ──────────────────────────────────────────────
let sttAutoSubmitTimer = null;

function initRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) return null;

  const rec = new SpeechRecognition();
  rec.continuous = false;
  rec.interimResults = true;
  rec.lang = "en-US";

  rec.onresult = (e) => {
    let transcript = "";
    let isFinal = false;
    for (let i = e.resultIndex; i < e.results.length; i++) {
      transcript += e.results[i][0].transcript;
      if (e.results[i].isFinal) isFinal = true;
    }
    const input = document.getElementById("message-input");
    input.value = transcript;
    autoResize(input);
    updateSendBtn();

    // Auto-submit 1.5s after final result
    if (isFinal) {
      clearTimeout(sttAutoSubmitTimer);
      sttAutoSubmitTimer = setTimeout(() => {
        if (input.value.trim()) {
          document.getElementById("chat-form").dispatchEvent(new Event("submit"));
        }
      }, 1500);
    }
  };

  rec.onend = () => {
    isListening = false;
    stopMicAnimation();
  };

  rec.onerror = (e) => {
    isListening = false;
    stopMicAnimation();
    if (e.error !== "aborted" && e.error !== "no-speech") {
      addErrorMessage("Microphone error: " + e.error);
    }
  };

  return rec;
}

function toggleMic() {
  if (!recognition) {
    recognition = initRecognition();
  }
  if (!recognition) {
    addErrorMessage("Speech recognition is not supported in this browser. Try Chrome.");
    return;
  }

  if (isListening) {
    recognition.stop();
    isListening = false;
    stopMicAnimation();
  } else {
    recognition.start();
    isListening = true;
    startMicAnimation();
  }
}

// Mic wave animation
function startMicAnimation() {
  const btn = document.getElementById("btn-mic");
  btn.classList.add("mic-active");
  btn.innerHTML = `<div class="mic-wave"><span></span><span></span><span></span><span></span><span></span></div>`;
}

function stopMicAnimation() {
  const btn = document.getElementById("btn-mic");
  btn.classList.remove("mic-active");
  btn.innerHTML = `<svg id="mic-icon" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`;
}

// ── Voice: Text-to-Speech (TTS) ──────────────────────────────────────────────
function toggleTTS() {
  ttsEnabled = !ttsEnabled;
  const btn = document.getElementById("btn-tts");
  btn.classList.toggle("tts-active", ttsEnabled);

  if (!ttsEnabled) {
    window.speechSynthesis.cancel();
  }
}

function speakText(text) {
  // Strip markdown for cleaner speech
  const clean = text
    .replace(/```[\s\S]*?```/g, " code block ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/^#{1,4}\s+/gm, "")
    .replace(/[\-\*] /g, "")
    .replace(/\n/g, " ");

  const utter = new SpeechSynthesisUtterance(clean);
  utter.rate = 1.0;
  utter.pitch = 1.0;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utter);
}

// ── Flashcard Generator (Spaced Repetition) ─────────────────────────────────
let flashcards = [];
let flashcardIndex = 0;
let fcStats = { known: 0, unknown: 0, total: 0 };
let currentFcTab = "due";
let currentDifficulty = "medium";
let quizStreak = 0;

async function generateFlashcards() {
  const btn = document.getElementById("btn-gen-flashcards");
  btn.disabled = true;
  btn.textContent = "Generating...";

  try {
    const res = await fetch("/api/flashcards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: currentModel || undefined }),
    });
    const data = await res.json();

    if (data.error) {
      alert(data.error);
    } else {
      // Save cards to SM-2 persistent storage
      try {
        await fetch("/api/flashcards/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cards: data.cards }),
        });
      } catch (e) { console.warn("Failed to save cards to SM-2:", e); }
      // Add spaced-repetition metadata to each card
      flashcards = data.cards.map(c => ({ ...c, score: 0, seen: 0 }));
      flashcardIndex = 0;
      fcStats = { known: 0, unknown: 0, total: flashcards.length };
      currentFcTab = "new";
      document.querySelectorAll(".fc-tab").forEach(t => t.classList.toggle("active", t.dataset.tab === "new"));
      renderFlashcardDeck();
      updateDueBadge();
    }
  } catch (err) {
    alert("Failed to generate flashcards.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Generate Flashcards";
  }
}

function renderFlashcardDeck() {
  const container = document.getElementById("flashcard-area");
  if (!flashcards.length) {
    container.innerHTML = '<p class="text-sm text-slate-500">No flashcards yet. Click Generate.</p>';
    return;
  }

  // Check if all cards reviewed
  const allReviewed = flashcards.every(c => c.seen > 0);
  if (allReviewed && flashcardIndex >= flashcards.length) {
    const pct = Math.round((fcStats.known / fcStats.total) * 100);
    container.innerHTML = `
      <div class="fc-complete">
        <div class="fc-complete-icon">${pct >= 80 ? "&#x1F389;" : "&#x1F4AA;"}</div>
        <h3>Round Complete!</h3>
        <div class="fc-score-bar">
          <div class="fc-score-fill" style="width:${pct}%"></div>
        </div>
        <p class="fc-score-text">${fcStats.known} / ${fcStats.total} correct (${pct}%)</p>
        ${fcStats.unknown > 0 ? `<button class="fc-retry-btn" onclick="retryWeakCards()">Retry ${fcStats.unknown} weak cards</button>` : ""}
        <button class="fc-retry-btn" style="background:#6b7280" onclick="resetFlashcards()">Start Over</button>
      </div>`;
    return;
  }

  const card = flashcards[flashcardIndex];
  container.innerHTML = `
    <div class="fc-progress">
      <div class="fc-progress-bar">
        <div class="fc-progress-fill" style="width:${((flashcardIndex) / flashcards.length) * 100}%"></div>
      </div>
      <div class="fc-progress-stats">
        <span class="fc-stat-known">${fcStats.known} known</span>
        <span class="fc-stat-count">${flashcardIndex + 1} / ${flashcards.length}</span>
        <span class="fc-stat-unknown">${fcStats.unknown} review</span>
      </div>
    </div>
    <div class="flashcard" id="active-flashcard" onclick="flipFlashcard()">
      <div class="flashcard-inner">
        <div class="flashcard-front">
          <div class="flashcard-label">Question</div>
          <div class="flashcard-text">${escapeHtml(card.front)}</div>
          <div class="flashcard-hint">Click to flip</div>
        </div>
        <div class="flashcard-back">
          <div class="flashcard-label">Answer</div>
          <div class="flashcard-text">${renderMarkdown(card.back)}</div>
          ${card.slide_ref ? `<div class="flashcard-ref">${escapeHtml(card.slide_ref)}</div>` : ""}
        </div>
      </div>
    </div>
    <div class="fc-actions" id="fc-actions" style="display:none">
      ${currentFcTab === 'due' && card.id ? `
      <div class="fc-sm2-actions">
        <button class="fc-sm2-btn again" onclick="rateSM2(${card.id}, 1)">Again</button>
        <button class="fc-sm2-btn hard" onclick="rateSM2(${card.id}, 2)">Hard</button>
        <button class="fc-sm2-btn good" onclick="rateSM2(${card.id}, 3)">Good</button>
        <button class="fc-sm2-btn easy" onclick="rateSM2(${card.id}, 5)">Easy</button>
      </div>` : `
      <button class="fc-action-btn fc-dont-know" onclick="rateFlashcard(false)">Don't Know</button>
      <button class="fc-action-btn fc-know" onclick="rateFlashcard(true)">Know It!</button>
      `}
    </div>
    <div class="flashcard-nav">
      <button onclick="prevFlashcard()" ${flashcardIndex === 0 ? "disabled" : ""} class="fc-nav-btn">&larr; Prev</button>
      <button onclick="skipFlashcard()" class="fc-nav-btn">Skip &rarr;</button>
    </div>`;
}

function flipFlashcard() {
  const fc = document.getElementById("active-flashcard");
  fc.classList.toggle("flipped");
  // Show rate buttons when flipped to back
  if (fc.classList.contains("flipped")) {
    document.getElementById("fc-actions").style.display = "flex";
  } else {
    document.getElementById("fc-actions").style.display = "none";
  }
}

function rateFlashcard(known) {
  const card = flashcards[flashcardIndex];
  card.seen++;
  if (known) {
    card.score++;
    fcStats.known++;
  } else {
    card.score--;
    fcStats.unknown++;
  }
  flashcardIndex++;
  renderFlashcardDeck();
}

function skipFlashcard() {
  flashcardIndex++;
  if (flashcardIndex >= flashcards.length) flashcardIndex = flashcards.length;
  renderFlashcardDeck();
}

function prevFlashcard() {
  if (flashcardIndex > 0) {
    flashcardIndex--;
    renderFlashcardDeck();
  }
}

function retryWeakCards() {
  // Keep only cards that were marked "Don't Know"
  flashcards = flashcards.filter(c => c.score < 1);
  flashcardIndex = 0;
  fcStats = { known: 0, unknown: 0, total: flashcards.length };
  // Reset seen
  flashcards.forEach(c => { c.seen = 0; c.score = 0; });
  renderFlashcardDeck();
}

function resetFlashcards() {
  flashcardIndex = 0;
  fcStats = { known: 0, unknown: 0, total: flashcards.length };
  flashcards.forEach(c => { c.seen = 0; c.score = 0; });
  renderFlashcardDeck();
}


// ── Algorithm Visualizers ────────────────────────────────────────────────────
let vizAnimationId = null;
let vizAnimationIds = [];
let vizSpeed = 1.0;
let vizCurrentAlgo = null;
let vizSetupState = null;

function getDelay(baseMs) { return Math.max(10, baseMs / vizSpeed); }

function setVizMouseHandler(handler) {
  const c = document.getElementById('viz-canvas');
  c.onmousedown = c.onmousemove = c.onmouseup = c.onclick = null;
  c.style.cursor = handler ? 'crosshair' : 'default';
  if (!handler) return;
  let down = false;
  const pos = e => { const r = c.getBoundingClientRect(); return { x: (e.clientX - r.left) * (c.width / r.width), y: (e.clientY - r.top) * (c.height / r.height) }; };
  c.onmousedown = e => { down = true; handler({ ...pos(e), type: 'down' }); };
  c.onmousemove = e => { if (down) handler({ ...pos(e), type: 'move' }); };
  c.onmouseup = e => { down = false; };
  c.onclick = e => handler({ ...pos(e), type: 'click' });
}

function makeControlGroup(label, html) {
  const d = document.createElement('div');
  d.className = 'viz-control-group';
  d.innerHTML = (label ? '<label class="viz-ctrl-label">' + label + '</label>' : '') + html;
  return d;
}

function buildVizControls(algoKey) {
  const p = document.getElementById('viz-controls');
  if (!p) return;
  p.innerHTML = ''; p.classList.remove('hidden');
  p.appendChild(makeControlGroup('Speed', '<input type="range" min="0.25" max="4" step="0.25" value="' + vizSpeed + '" class="viz-slider" oninput="vizSpeed=parseFloat(this.value);this.nextElementSibling.textContent=this.value+\'x\'"><span class="viz-slider-val">' + vizSpeed + 'x</span>'));
  var run = '<button class="viz-run-btn" onclick="if(vizSetupState)vizSetupState.run()">Run &#9654;</button>';
  var hint = function(t) { return '<span class="viz-hint">' + t + '</span>'; };
  switch (algoKey) {
    case 'bfs': case 'dfs': case 'astar':
      p.appendChild(makeControlGroup('Grid', '<select id="viz-grid-size" class="viz-select"><option value="10x7">10x7</option><option value="14x9" selected>14x9</option><option value="18x12">18x12</option></select>'));
      p.appendChild(makeControlGroup('Tool', '<div class="viz-btn-group"><button class="viz-ctrl-btn active" data-tool="wall">Wall</button><button class="viz-ctrl-btn" data-tool="start">Start</button><button class="viz-ctrl-btn" data-tool="end">End</button><button class="viz-ctrl-btn" data-tool="erase">Erase</button></div>'));
      p.appendChild(makeControlGroup('', run + hint('Draw on grid, then Run')));
      break;
    case 'minimax': case 'alphabeta':
      p.appendChild(makeControlGroup('Leaves', '<select id="viz-leaf-count" class="viz-select"><option value="4">4</option><option value="8" selected>8</option><option value="16">16</option></select>'));
      p.appendChild(makeControlGroup('', run + hint('Click leaves to edit')));
      break;
    case 'csp':
      p.appendChild(makeControlGroup('Colors', '<select id="viz-color-count" class="viz-select"><option value="2">2 (may fail!)</option><option value="3" selected>3</option><option value="4">4</option></select>'));
      p.appendChild(makeControlGroup('Strategy', '<select id="viz-csp-strategy" class="viz-select"><option value="bt">Backtracking</option><option value="mrv">MRV (Most Constrained)</option><option value="lcv">LCV (Least Constraining)</option><option value="mrv+lcv" selected>MRV + LCV</option></select>'));
      p.appendChild(makeControlGroup('', run + hint('Click regions to pre-assign')));
      break;
    case 'hillclimb':
      p.appendChild(makeControlGroup('Step', '<input type="range" id="viz-hc-step" min="0.05" max="0.5" step="0.05" value="0.15" class="viz-slider" oninput="this.nextElementSibling.textContent=parseFloat(this.value).toFixed(2)"><span class="viz-slider-val">0.15</span>'));
      p.appendChild(makeControlGroup('', run + hint('Click to set start')));
      break;
    case 'annealing':
      p.appendChild(makeControlGroup('Temp', '<input type="range" id="viz-sa-temp" min="0.5" max="3" step="0.1" value="1.0" class="viz-slider" oninput="this.nextElementSibling.textContent=parseFloat(this.value).toFixed(1)"><span class="viz-slider-val">1.0</span>'));
      p.appendChild(makeControlGroup('Cool', '<input type="range" id="viz-sa-cool" min="0.9" max="0.99" step="0.01" value="0.97" class="viz-slider" oninput="this.nextElementSibling.textContent=this.value"><span class="viz-slider-val">0.97</span>'));
      p.appendChild(makeControlGroup('', run + hint('Click to set start')));
      break;
    case 'genetic':
      p.appendChild(makeControlGroup('Pop', '<input type="range" id="viz-ga-pop" min="4" max="16" step="2" value="10" class="viz-slider" oninput="this.nextElementSibling.textContent=this.value"><span class="viz-slider-val">10</span>'));
      p.appendChild(makeControlGroup('Mut', '<input type="range" id="viz-ga-mut" min="0.01" max="0.3" step="0.01" value="0.1" class="viz-slider" oninput="this.nextElementSibling.textContent=parseFloat(this.value).toFixed(2)"><span class="viz-slider-val">0.10</span>'));
      p.appendChild(makeControlGroup('Genes', '<select id="viz-ga-genes" class="viz-select"><option value="6">6</option><option value="8" selected>8</option><option value="12">12</option></select>'));
      p.appendChild(makeControlGroup('', run));
      break;
    case 'linreg':
      p.appendChild(makeControlGroup('LR', '<input type="range" id="viz-lr-rate" min="0.001" max="0.05" step="0.001" value="0.01" class="viz-slider" oninput="this.nextElementSibling.textContent=parseFloat(this.value).toFixed(3)"><span class="viz-slider-val">0.010</span>'));
      p.appendChild(makeControlGroup('', run + hint('Click to add points')));
      break;
    case 'kmeans':
      p.appendChild(makeControlGroup('K', '<input type="range" id="viz-km-k" min="2" max="5" step="1" value="3" class="viz-slider" oninput="this.nextElementSibling.textContent=this.value"><span class="viz-slider-val">3</span>'));
      p.appendChild(makeControlGroup('', run + hint('Click to add points')));
      break;
    case 'knn':
      p.appendChild(makeControlGroup('K', '<input type="range" id="viz-knn-k" min="1" max="9" step="2" value="5" class="viz-slider" oninput="this.nextElementSibling.textContent=this.value"><span class="viz-slider-val">5</span>'));
      p.appendChild(makeControlGroup('', run + hint('Click to move query')));
      break;
    case 'perceptron':
      p.appendChild(makeControlGroup('Gate', '<select id="viz-perc-gate" class="viz-select"><option value="AND">AND</option><option value="OR">OR</option><option value="XOR">XOR (will fail!)</option></select>'));
      p.appendChild(makeControlGroup('LR', '<input type="range" id="viz-perc-lr" min="0.01" max="0.5" step="0.01" value="0.1" class="viz-slider" oninput="this.nextElementSibling.textContent=parseFloat(this.value).toFixed(2)"><span class="viz-slider-val">0.10</span>'));
      p.appendChild(makeControlGroup('', run));
      break;
    case 'gradient':
      p.appendChild(makeControlGroup('LR', '<input type="range" id="viz-gd-lr" min="0.005" max="0.05" step="0.005" value="0.02" class="viz-slider" oninput="this.nextElementSibling.textContent=parseFloat(this.value).toFixed(3)"><span class="viz-slider-val">0.020</span>'));
      p.appendChild(makeControlGroup('', run + hint('Click to set start')));
      break;
    case 'qlearn':
      p.appendChild(makeControlGroup('LR', '<input type="range" id="viz-ql-lr" min="0.1" max="0.5" step="0.1" value="0.3" class="viz-slider" oninput="this.nextElementSibling.textContent=parseFloat(this.value).toFixed(1)"><span class="viz-slider-val">0.3</span>'));
      p.appendChild(makeControlGroup('Disc', '<input type="range" id="viz-ql-gamma" min="0.5" max="0.99" step="0.01" value="0.9" class="viz-slider" oninput="this.nextElementSibling.textContent=parseFloat(this.value).toFixed(2)"><span class="viz-slider-val">0.90</span>'));
      p.appendChild(makeControlGroup('Eps', '<input type="range" id="viz-ql-eps" min="0.1" max="0.9" step="0.1" value="0.5" class="viz-slider" oninput="this.nextElementSibling.textContent=parseFloat(this.value).toFixed(1)"><span class="viz-slider-val">0.5</span>'));
      p.appendChild(makeControlGroup('', run + hint('Click to toggle walls')));
      break;
    case 'collab':
      p.appendChild(makeControlGroup('', run + hint('Click cells to edit ratings')));
      break;
  }
}

var VIZ_LEGENDS = {
  search: [
    { color: "#22c55e", label: "Start" }, { color: "#ef4444", label: "Goal" },
    { color: "#334155", label: "Wall" }, { color: "#1e3a5f", label: "Visited" },
    { color: "#4338ca", label: "Frontier" }, { color: "#6366f1", label: "Path" },
  ],
  game: [
    { color: "#4f46e5", label: "MAX node" }, { color: "#0f766e", label: "MIN node" },
    { color: "#fbbf24", label: "Active" }, { color: "#22c55e", label: "Chosen" },
    { color: "#ef4444", label: "Pruned" },
  ],
  csp: [
    { color: "#ef4444", label: "Red" }, { color: "#22c55e", label: "Green" },
    { color: "#3b82f6", label: "Blue" }, { color: "#a855f7", label: "Purple" },
    { color: "#fbbf24", label: "MRV pick" }, { color: "#fb923c", label: "Backtrack" },
  ],
  optim: [
    { color: "#6366f1", label: "Landscape" }, { color: "#22c55e", label: "Current" },
    { color: "#ef4444", label: "Best" }, { color: "#fbbf24", label: "Candidate" },
  ],
  ml: [
    { color: "#ef4444", label: "Class A" }, { color: "#3b82f6", label: "Class B" },
    { color: "#22c55e", label: "Fit / Centroid" }, { color: "#fbbf24", label: "Selected" },
  ],
  nn: [
    { color: "#6366f1", label: "Neuron" }, { color: "#22c55e", label: "Signal" },
    { color: "#ef4444", label: "Error" }, { color: "#fbbf24", label: "Active" },
  ],
  acnn: [
    { color: "#fbbf24", label: "Kernel" }, { color: "#22c55e", label: "Output" },
    { color: "#6366f1", label: "Input" }, { color: "#ef4444", label: "Max value" },
  ],
  acseq: [
    { color: "#6366f1", label: "State/Token" }, { color: "#22c55e", label: "Reward/Weight" },
    { color: "#ef4444", label: "Penalty" }, { color: "#fbbf24", label: "Active" },
  ],
  acrecsys: [
    { color: "#6366f1", label: "Known" }, { color: "#22c55e", label: "Similar" },
    { color: "#fbbf24", label: "Predicted" }, { color: "#334155", label: "Unknown" },
  ],
};

var ALGORITHMS = {
  bfs:         { name: "Breadth-First Search",  cat: "search", type: "grid" },
  dfs:         { name: "Depth-First Search",    cat: "search", type: "grid" },
  astar:       { name: "A* Search",             cat: "search", type: "grid" },
  minimax:     { name: "Minimax Game Tree",     cat: "game",   type: "custom" },
  alphabeta:   { name: "Alpha-Beta Pruning",    cat: "game",   type: "custom" },
  csp:         { name: "CSP Map Coloring",      cat: "csp",    type: "custom" },
  dtree:       { name: "Decision Tree (ID3)",   cat: "csp",    type: "custom" },
  hillclimb:   { name: "Hill Climbing",         cat: "optim",  type: "custom" },
  annealing:   { name: "Simulated Annealing",   cat: "optim",  type: "custom" },
  genetic:     { name: "Genetic Algorithm",     cat: "optim",  type: "custom" },
  linreg:      { name: "Linear Regression",     cat: "ml",     type: "custom" },
  kmeans:      { name: "K-Means Clustering",    cat: "ml",     type: "custom" },
  knn:         { name: "K-Nearest Neighbors",   cat: "ml",     type: "custom" },
  perceptron:  { name: "Perceptron",            cat: "nn",     type: "custom" },
  neuralnet:   { name: "Neural Network",        cat: "nn",     type: "custom" },
  gradient:    { name: "Gradient Descent",      cat: "nn",     type: "custom" },
  convolution: { name: "CNN Convolution",       cat: "acnn",   type: "custom" },
  pooling:     { name: "Max Pooling",           cat: "acnn",   type: "custom" },
  qlearn:      { name: "Q-Learning",            cat: "acseq",  type: "custom" },
  bayesnet:    { name: "Bayesian Network",      cat: "acseq",  type: "custom" },
  attention:   { name: "Self-Attention",         cat: "acseq",  type: "custom" },
  collab:      { name: "Collaborative Filtering",cat: "acrecsys",type: "custom" },
};

function setVizCategory(cat) {
  document.querySelectorAll(".viz-cat").forEach(function(b) { b.classList.toggle("active", b.dataset.cat === cat); });
  document.querySelectorAll(".viz-algo-group").forEach(function(g) { g.classList.toggle("hidden", g.dataset.cat !== cat); });
  var legend = document.getElementById("viz-legend");
  var items = VIZ_LEGENDS[cat] || VIZ_LEGENDS.search;
  legend.innerHTML = items.map(function(i) { return '<div class="viz-legend-item"><div class="viz-legend-swatch" style="background:' + i.color + '"></div>' + i.label + '</div>'; }).join("");
}

function initVisualizer(algoKey) {
  stopVisualization();
  var canvas = document.getElementById("viz-canvas");
  var ctx = canvas.getContext("2d");
  canvas.width = canvas.offsetWidth;
  canvas.height = canvas.offsetHeight;
  var algo = ALGORITHMS[algoKey];
  if (!algo) return;
  vizCurrentAlgo = algoKey;
  var legend = document.getElementById("viz-legend");
  var items = VIZ_LEGENDS[algo.cat] || VIZ_LEGENDS.search;
  legend.innerHTML = items.map(function(i) { return '<div class="viz-legend-item"><div class="viz-legend-swatch" style="background:' + i.color + '"></div>' + i.label + '</div>'; }).join("");
  buildVizControls(algoKey);
  var fns = {
    bfs: runBFS, dfs: runDFS, astar: runAStar,
    minimax: runMinimax, alphabeta: runAlphaBeta,
    csp: runCSP, dtree: runDecisionTree,
    hillclimb: runHillClimb, annealing: runAnnealing, genetic: runGenetic,
    linreg: runLinReg, kmeans: runKMeans, knn: runKNN,
    perceptron: runPerceptron, neuralnet: runNeuralNet, gradient: runGradientDescent,
    convolution: runConvolution, pooling: runPooling,
    qlearn: runQLearning, bayesnet: runBayesNet, attention: runAttention,
    collab: runCollabFilter,
  };
  if (fns[algoKey]) fns[algoKey](canvas, ctx);
}

function stopVisualization() {
  if (vizAnimationId) { clearTimeout(vizAnimationId); vizAnimationId = null; }
  vizAnimationIds.forEach(function(id) { clearTimeout(id); });
  vizAnimationIds = [];
  setVizMouseHandler(null);
  vizSetupState = null;
  var p = document.getElementById('viz-controls');
  if (p) { p.innerHTML = ''; p.classList.add('hidden'); }
}

function neighbors(grid, r, c, rows, cols) {
  var dirs = [[0,1],[1,0],[0,-1],[-1,0]];
  return dirs.map(function(d) { return [r+d[0], c+d[1]]; }).filter(function(rc) { return rc[0]>=0 && rc[0]<rows && rc[1]>=0 && rc[1]<cols && !grid[rc[0]][rc[1]].wall; }).map(function(rc) { return grid[rc[0]][rc[1]]; });
}

function animateSteps(steps, draw, resolve) {
  var i = 0;
  function tick() {
    if (i >= steps.length) { if (resolve) resolve(); return; }
    steps[i](); draw(); i++;
    vizAnimationId = setTimeout(tick, getDelay(50));
  }
  tick();
}

// ── Search Grid: Shared Setup ────────────────────────────────────────────────
function setupSearchGrid(canvas, ctx, algoKey) {
  var gs = document.getElementById('viz-grid-size');
  var parts = gs ? gs.value.split('x') : ['14','9'];
  var cols = parseInt(parts[0]), rows = parseInt(parts[1]);
  var cellW = canvas.width / cols, cellH = canvas.height / rows;
  var grid = [], startR = 0, startC = 0, endR = rows - 1, endC = cols - 1;
  var tool = 'wall';

  function makeGrid() {
    grid = [];
    for (var r = 0; r < rows; r++) {
      grid[r] = [];
      for (var c = 0; c < cols; c++)
        grid[r][c] = { r: r, c: c, wall: false, visited: false, path: false, frontier: false };
    }
    for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) {
      if ((r === startR && c === startC) || (r === endR && c === endC)) continue;
      if (Math.random() < 0.15) grid[r][c].wall = true;
    }
    var nbrs = [[0,1],[1,0],[0,-1],[-1,0]];
    for (var i = 0; i < nbrs.length; i++) {
      var nr = startR+nbrs[i][0], nc = startC+nbrs[i][1];
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) grid[nr][nc].wall = false;
      nr = endR+nbrs[i][0]; nc = endC+nbrs[i][1];
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) grid[nr][nc].wall = false;
    }
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) {
      var cell = grid[r][c], x = c * cellW, y = r * cellH;
      if (cell.wall) ctx.fillStyle = '#334155';
      else if (cell.path) ctx.fillStyle = '#6366f1';
      else if (cell.visited) ctx.fillStyle = '#1e3a5f';
      else if (cell.frontier) ctx.fillStyle = '#4338ca';
      else ctx.fillStyle = '#0f172a';
      ctx.fillRect(x + 1, y + 1, cellW - 2, cellH - 2);
      ctx.strokeStyle = '#1e293b'; ctx.strokeRect(x, y, cellW, cellH);
    }
    ctx.fillStyle = '#22c55e'; ctx.fillRect(startC * cellW + 1, startR * cellH + 1, cellW - 2, cellH - 2);
    ctx.fillStyle = '#ef4444'; ctx.fillRect(endC * cellW + 1, endR * cellH + 1, cellW - 2, cellH - 2);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 11px Inter,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('S', startC * cellW + cellW / 2, startR * cellH + cellH / 2);
    ctx.fillText('G', endC * cellW + cellW / 2, endR * cellH + cellH / 2);
  }

  makeGrid(); draw();

  setVizMouseHandler(function(e) {
    var col = Math.floor(e.x / cellW), row = Math.floor(e.y / cellH);
    if (row < 0 || row >= rows || col < 0 || col >= cols) return;
    if (tool === 'wall' && (e.type === 'down' || e.type === 'move')) {
      if ((row === startR && col === startC) || (row === endR && col === endC)) return;
      grid[row][col].wall = true; draw();
    } else if (tool === 'erase' && (e.type === 'down' || e.type === 'move')) {
      grid[row][col].wall = false; draw();
    } else if (tool === 'start' && e.type === 'click') {
      if (!grid[row][col].wall && !(row === endR && col === endC)) { startR = row; startC = col; draw(); }
    } else if (tool === 'end' && e.type === 'click') {
      if (!grid[row][col].wall && !(row === startR && col === startC)) { endR = row; endC = col; draw(); }
    }
  });

  document.querySelectorAll('.viz-btn-group .viz-ctrl-btn').forEach(function(b) {
    b.onclick = function() {
      document.querySelectorAll('.viz-btn-group .viz-ctrl-btn').forEach(function(x) { x.classList.remove('active'); });
      b.classList.add('active'); tool = b.dataset.tool;
    };
  });
  if (gs) gs.onchange = function() {
    var p2 = gs.value.split('x');
    cols = parseInt(p2[0]); rows = parseInt(p2[1]);
    cellW = canvas.width / cols; cellH = canvas.height / rows;
    startR = 0; startC = 0; endR = rows - 1; endC = cols - 1;
    makeGrid(); draw();
  };

  vizSetupState = {
    run: function() {
      setVizMouseHandler(null);
      for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) {
        grid[r][c].visited = false; grid[r][c].path = false; grid[r][c].frontier = false;
      }
      draw();
      var start = grid[startR][startC], end = grid[endR][endC];
      if (algoKey === 'bfs') execBFS(grid, rows, cols, start, end, draw, canvas, ctx);
      else if (algoKey === 'dfs') execDFS(grid, rows, cols, start, end, draw, canvas, ctx);
      else execAStar(grid, rows, cols, start, end, draw, canvas, ctx);
    }
  };
}

function runBFS(canvas, ctx) { setupSearchGrid(canvas, ctx, 'bfs'); }
function runDFS(canvas, ctx) { setupSearchGrid(canvas, ctx, 'dfs'); }
function runAStar(canvas, ctx) { setupSearchGrid(canvas, ctx, 'astar'); }

function execBFS(grid, rows, cols, start, end, draw, canvas, ctx) {
  var queue = [start], parent = new Map(), steps = [], found = false;
  start.visited = true;
  while (queue.length && !found) {
    var cur = queue.shift();
    var nbs = neighbors(grid, cur.r, cur.c, rows, cols);
    for (var ni = 0; ni < nbs.length; ni++) {
      var nb = nbs[ni];
      if (!nb.visited) {
        nb.visited = true; parent.set(nb, cur);
        steps.push((function(n){return function(){n.frontier=true;};})(nb));
        steps.push((function(n){return function(){n.frontier=false;n.visited=true;};})(nb));
        if (nb === end) { found = true; break; }
        queue.push(nb);
      }
    }
  }
  if (found) { var c2=end,p2=[]; while(c2){p2.push(c2);c2=parent.get(c2);} p2.reverse(); for(var i=0;i<p2.length;i++) steps.push((function(c){return function(){c.path=true;};})(p2[i])); }
  for(var r=0;r<rows;r++) for(var c=0;c<cols;c++) { grid[r][c].visited=false;grid[r][c].path=false;grid[r][c].frontier=false; }
  animateSteps(steps, draw, function() {
    if (!found) { ctx.fillStyle='#fca5a5';ctx.font='bold 16px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('No path found!',canvas.width/2,canvas.height/2); }
  });
}

function execDFS(grid, rows, cols, start, end, draw, canvas, ctx) {
  var stack = [start], parent = new Map(), vis = new Set(), steps = [], found = false;
  while (stack.length) {
    var cur = stack.pop();
    if (vis.has(cur)) continue; vis.add(cur);
    steps.push((function(n){return function(){n.visited=true;};})(cur));
    if (cur === end) { found = true; break; }
    var nbs = neighbors(grid, cur.r, cur.c, rows, cols);
    for (var i = 0; i < nbs.length; i++) { if (!vis.has(nbs[i])) { parent.set(nbs[i], cur); stack.push(nbs[i]); } }
  }
  if (found) { var c2=end,p2=[]; while(c2){p2.push(c2);c2=parent.get(c2);} p2.reverse(); for(var i=0;i<p2.length;i++) steps.push((function(c){return function(){c.path=true;};})(p2[i])); }
  for(var r=0;r<rows;r++) for(var c=0;c<cols;c++) { grid[r][c].visited=false;grid[r][c].path=false;grid[r][c].frontier=false; }
  animateSteps(steps, draw, function() {
    if (!found) { ctx.fillStyle='#fca5a5';ctx.font='bold 16px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('No path found!',canvas.width/2,canvas.height/2); }
  });
}

function execAStar(grid, rows, cols, start, end, draw, canvas, ctx) {
  var h = function(a,b) { return Math.abs(a.r-b.r)+Math.abs(a.c-b.c); };
  var open = [start], gS = new Map([[start,0]]), fS = new Map([[start,h(start,end)]]);
  var parent = new Map(), closed = new Set(), steps = [], found = false;
  while (open.length) {
    open.sort(function(a,b){return (fS.get(a)||Infinity)-(fS.get(b)||Infinity);});
    var cur = open.shift();
    if (cur === end) { found = true; break; }
    closed.add(cur); steps.push((function(n){return function(){n.visited=true;};})(cur));
    var nbs = neighbors(grid, cur.r, cur.c, rows, cols);
    for (var i = 0; i < nbs.length; i++) {
      var nb = nbs[i];
      if (closed.has(nb)) continue;
      var tg = (gS.get(cur)||0)+1;
      if (tg < (gS.get(nb)||Infinity)) { parent.set(nb,cur); gS.set(nb,tg); fS.set(nb,tg+h(nb,end)); if(!open.includes(nb)){open.push(nb);steps.push((function(n){return function(){n.frontier=true;};})(nb));} }
    }
  }
  if (found) { var c2=end,p2=[]; while(c2){p2.push(c2);c2=parent.get(c2);} p2.reverse(); for(var i=0;i<p2.length;i++) steps.push((function(c){return function(){c.path=true;};})(p2[i])); }
  for(var r=0;r<rows;r++) for(var c=0;c<cols;c++) { grid[r][c].visited=false;grid[r][c].path=false;grid[r][c].frontier=false; }
  animateSteps(steps, draw, function() {
    if (!found) { ctx.fillStyle='#fca5a5';ctx.font='bold 16px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('No path found!',canvas.width/2,canvas.height/2); }
  });
}

// ── Minimax Game Tree ────────────────────────────────────────────────────────
var _mmId = 0;
function buildMM(leaves, depth) { var id = _mmId++; if (leaves.length===1) return {id:id, value:leaves[0]}; var m = Math.floor(leaves.length/2); return {id:id, children:[buildMM(leaves.slice(0,m),depth+1), buildMM(leaves.slice(m),depth+1)]}; }
function solveMM(node, isMax, steps, states) {
  steps.push(function(){states.set(node.id,{state:"active"});});
  if (!node.children) { steps.push(function(){states.set(node.id,{state:"done",value:node.value});}); return node.value; }
  var best = isMax?-Infinity:Infinity, bc=null;
  for (var i=0;i<node.children.length;i++) { var v=solveMM(node.children[i],!isMax,steps,states); if(isMax?v>best:v<best){best=v;bc=node.children[i];} }
  var fv=best, fc=bc;
  steps.push(function(){ states.set(node.id,{state:"done",value:fv}); if(fc){ var old=states.get(fc.id)||{}; old.state="chosen"; states.set(fc.id,old); } });
  return best;
}
function drawGameTree(canvas, ctx, tree, states, nodeR, lvlH, startY) {
  function pos(node,x,y,sp) { node.x=x; node.y=y; if(node.children){var cs=sp/2; node.children.forEach(function(ch,i){pos(ch,x+(i===0?-sp:sp),y+lvlH,cs);});} }
  pos(tree, canvas.width/2, startY, canvas.width/5);
  ctx.clearRect(0,0,canvas.width,canvas.height);
  function edges(n) { if(n.children) for(var i=0;i<n.children.length;i++) { var ch=n.children[i]; var s=states.get(ch.id); ctx.beginPath(); ctx.moveTo(n.x,n.y); ctx.lineTo(ch.x,ch.y); ctx.strokeStyle=(s&&s.state==="chosen")?"#22c55e":(s&&s.state==="pruned")?"#ef4444":"#334155"; ctx.lineWidth=(s&&s.state==="chosen")?3:1; ctx.setLineDash((s&&s.state==="pruned")?[4,4]:[]); ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth=1; edges(ch); } }
  edges(tree);
  function nodes(n,d) {
    var isMax=d%2===0, s=states.get(n.id);
    ctx.fillStyle = s&&s.state==="active"?"#fbbf24":s&&s.state==="chosen"?"#22c55e":s&&s.state==="pruned"?"#7f1d1d":s&&s.state==="done"?(isMax?"#4f46e5":"#0f766e"):"#1e293b";
    if(n.children){ctx.beginPath();if(isMax){ctx.moveTo(n.x,n.y-nodeR);ctx.lineTo(n.x-nodeR,n.y+nodeR*0.7);ctx.lineTo(n.x+nodeR,n.y+nodeR*0.7);}else{ctx.moveTo(n.x,n.y+nodeR);ctx.lineTo(n.x-nodeR,n.y-nodeR*0.7);ctx.lineTo(n.x+nodeR,n.y-nodeR*0.7);}ctx.closePath();ctx.fill();ctx.strokeStyle="#475569";ctx.stroke();}
    else{ctx.beginPath();ctx.arc(n.x,n.y,nodeR*0.8,0,Math.PI*2);ctx.fill();ctx.strokeStyle="#475569";ctx.stroke();}
    ctx.fillStyle="#e2e8f0";ctx.font="bold 11px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";
    if(s&&s.value!==undefined)ctx.fillText(s.value,n.x,n.y); else if(n.value!==undefined&&!n.children)ctx.fillText(n.value,n.x,n.y);
    if(s&&s.alpha!==undefined){ctx.fillStyle="#94a3b8";ctx.font="9px Inter,sans-serif";ctx.fillText("\u03B1="+s.alpha+" \u03B2="+s.beta,n.x,n.y-nodeR-8);}
    else if(d<2){ctx.fillStyle="#94a3b8";ctx.font="9px Inter,sans-serif";ctx.fillText(isMax?"MAX":"MIN",n.x,n.y-nodeR-8);}
    if(n.children) n.children.forEach(function(c){nodes(c,d+1);});
  }
  nodes(tree,0);
}
function getLeafNodes(node) { if (!node.children) return [node]; var r=[]; node.children.forEach(function(c){r=r.concat(getLeafNodes(c));}); return r; }

function runMinimax(canvas, ctx) {
  var lcEl = document.getElementById('viz-leaf-count');
  var leafCount = lcEl ? parseInt(lcEl.value) : 8;
  var lv = []; for(var i=0;i<leafCount;i++) lv.push(Math.floor(Math.random()*20)-5);
  _mmId=0; var tree=buildMM(lv,0); var states=new Map();
  var nodeR=18, lvlH=70, startY2=40;
  var draw=function(){drawGameTree(canvas,ctx,tree,states,nodeR,lvlH,startY2);};
  draw();
  var leaves = getLeafNodes(tree);
  setVizMouseHandler(function(e) {
    if (e.type !== 'click') return;
    for (var i=0;i<leaves.length;i++) {
      if (Math.hypot(e.x - leaves[i].x, e.y - leaves[i].y) < nodeR) {
        var val = prompt('Enter new leaf value:', leaves[i].value);
        if (val !== null && !isNaN(parseInt(val))) { leaves[i].value = parseInt(val); draw(); }
        return;
      }
    }
  });
  vizSetupState = {
    run: function() {
      setVizMouseHandler(null); states.clear();
      var steps = []; solveMM(tree,true,steps,states); draw();
      var i=0;
      function tick(){if(i>=steps.length){
        var vals=leaves.map(function(l){return l.value;});
        if(vals.every(function(v){return v===vals[0];})){ctx.fillStyle="#fde68a";ctx.font="bold 12px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("All values equal \u2014 trivial game",canvas.width/2,canvas.height-30);}
        return;}steps[i]();draw();i++;vizAnimationId=setTimeout(tick,getDelay(400));}
      vizAnimationId=setTimeout(tick,500);
    }
  };
}

// ── Alpha-Beta Pruning ───────────────────────────────────────────────────────
function solveAB(node, isMax, alpha, beta, steps, states) {
  steps.push(function(){states.set(node.id,{state:"active",alpha:alpha,beta:beta});});
  if(!node.children){steps.push(function(){states.set(node.id,{state:"done",value:node.value});});return node.value;}
  var best=isMax?-Infinity:Infinity, bc=null;
  for(var ci=0;ci<node.children.length;ci++){
    var ch=node.children[ci];
    var v=solveAB(ch,!isMax,alpha,beta,steps,states);
    if(isMax){if(v>best){best=v;bc=ch;}alpha=Math.max(alpha,v);} else {if(v<best){best=v;bc=ch;}beta=Math.min(beta,v);}
    if(beta<=alpha){
      for(var j=ci+1;j<node.children.length;j++){var pr=node.children[j];steps.push((function(p){return function(){states.set(p.id,{state:"pruned"});function markP(n){states.set(n.id,{state:"pruned"});if(n.children)n.children.forEach(markP);}if(p.children)p.children.forEach(markP);};})(pr));}
      break;
    }
  }
  var fv=best,fc=bc;
  steps.push(function(){states.set(node.id,{state:"done",value:fv,alpha:alpha,beta:beta});if(fc){var o=states.get(fc.id)||{};o.state="chosen";states.set(fc.id,o);}});
  return best;
}

function runAlphaBeta(canvas, ctx) {
  var lcEl = document.getElementById('viz-leaf-count');
  var leafCount = lcEl ? parseInt(lcEl.value) : 8;
  var lv=[]; for(var i=0;i<leafCount;i++) lv.push(Math.floor(Math.random()*20)-5);
  _mmId=0; var tree=buildMM(lv,0); var states=new Map();
  var nodeR=18, lvlH=70, startY2=40;
  var draw=function(){drawGameTree(canvas,ctx,tree,states,nodeR,lvlH,startY2);};
  draw();
  var leaves = getLeafNodes(tree);
  setVizMouseHandler(function(e) {
    if (e.type !== 'click') return;
    for (var i=0;i<leaves.length;i++) {
      if (Math.hypot(e.x - leaves[i].x, e.y - leaves[i].y) < nodeR) {
        var val = prompt('Enter new leaf value:', leaves[i].value);
        if (val !== null && !isNaN(parseInt(val))) { leaves[i].value = parseInt(val); draw(); }
        return;
      }
    }
  });
  vizSetupState = {
    run: function() {
      setVizMouseHandler(null); states.clear();
      var steps = []; solveAB(tree,true,-Infinity,Infinity,steps,states); draw();
      var i=0;
      function tick(){if(i>=steps.length)return;steps[i]();draw();i++;vizAnimationId=setTimeout(tick,getDelay(400));}
      vizAnimationId=setTimeout(tick,500);
    }
  };
}

// ── CSP Map Coloring (Australia) ─────────────────────────────────────────────
function runCSP(canvas, ctx) {
  var regions = [
    {name:"WA", x:0.15, y:0.5, adj:["NT","SA"]}, {name:"NT", x:0.35, y:0.3, adj:["WA","SA","Q"]},
    {name:"SA", x:0.40, y:0.6, adj:["WA","NT","Q","NSW","V"]}, {name:"Q",  x:0.65, y:0.3, adj:["NT","SA","NSW"]},
    {name:"NSW",x:0.70, y:0.55, adj:["Q","SA","V"]}, {name:"V",  x:0.60, y:0.75, adj:["SA","NSW"]},
    {name:"T",  x:0.65, y:0.92, adj:[]},
  ];
  var allColors = ["#ef4444","#22c55e","#3b82f6","#a855f7"];
  var colorNames = ["Red","Green","Blue","Purple"];
  var ccEl = document.getElementById('viz-color-count');
  var stratEl = document.getElementById('viz-csp-strategy');
  var numColors = ccEl ? parseInt(ccEl.value) : 3;
  var strategy = stratEl ? stratEl.value : 'mrv+lcv';
  var colors = allColors.slice(0, numColors);
  var regionMap = {}; regions.forEach(function(r){regionMap[r.name]=r;});
  var assignment = {}, preAssigned = {};
  var infoText = '';  // heuristic reasoning line
  var stepCount = 0, backtrackCount = 0;
  regions.forEach(function(r){ r.px = r.x * canvas.width; r.py = r.y * canvas.height; });

  var stratLabels = {bt:'Backtracking',mrv:'MRV',lcv:'LCV','mrv+lcv':'MRV + LCV'};

  // Compute legal colors for a region given current assignment
  function getLegalColors(rName) {
    var used = {};
    regionMap[rName].adj.forEach(function(a){ if (assignment[a] !== undefined) used[assignment[a]] = true; });
    var legal = [];
    for (var c = 0; c < numColors; c++) { if (!used[c]) legal.push(c); }
    return legal;
  }

  function draw(active, backtracking, mrvHighlight) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Draw constraint edges
    ctx.lineWidth = 1;
    regions.forEach(function(r){ r.adj.forEach(function(a){
      var o = regionMap[a]; if (!o) return;
      // Highlight constraint edges for conflicting assignments
      if (assignment[r.name] !== undefined && assignment[a] !== undefined && assignment[r.name] === assignment[a]) {
        ctx.strokeStyle = "#ef4444"; ctx.lineWidth = 3;
      } else {
        ctx.strokeStyle = "#334155"; ctx.lineWidth = 1;
      }
      ctx.beginPath(); ctx.moveTo(r.px, r.py); ctx.lineTo(o.px, o.py); ctx.stroke();
    }); });
    ctx.lineWidth = 1;
    // Draw regions
    regions.forEach(function(r) {
      var legal = getLegalColors(r.name);
      var isActive = r.name === active;
      var isMRV = mrvHighlight === r.name;
      ctx.beginPath(); ctx.arc(r.px, r.py, 30, 0, Math.PI*2);
      if (isActive && backtracking) ctx.fillStyle = "#fb923c";
      else if (assignment[r.name] !== undefined) ctx.fillStyle = colors[assignment[r.name]];
      else if (preAssigned[r.name] !== undefined) { ctx.fillStyle = colors[preAssigned[r.name]]; ctx.globalAlpha = 0.5; }
      else if (isMRV) ctx.fillStyle = "#fbbf24";
      else if (isActive) ctx.fillStyle = "#fbbf24";
      else ctx.fillStyle = "#1e293b";
      ctx.fill(); ctx.globalAlpha = 1;
      // Border: white for pre-assigned, gold+thick for MRV pick, normal otherwise
      if (isMRV) { ctx.strokeStyle = "#fbbf24"; ctx.lineWidth = 3; }
      else if (preAssigned[r.name] !== undefined) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; }
      else { ctx.strokeStyle = "#475569"; ctx.lineWidth = 1; }
      ctx.stroke(); ctx.lineWidth = 1;
      // Region name
      ctx.fillStyle = "#e2e8f0"; ctx.font = "bold 12px Inter,sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(r.name, r.px, r.py - 4);
      // Show domain size for unassigned regions
      if (assignment[r.name] === undefined && preAssigned[r.name] === undefined) {
        ctx.fillStyle = "#94a3b8"; ctx.font = "9px Inter,sans-serif";
        ctx.fillText("d=" + legal.length, r.px, r.py + 10);
      }
      // Show small color dots for legal domain below unassigned nodes
      if (assignment[r.name] === undefined && preAssigned[r.name] === undefined) {
        var dotY = r.py + 38;
        var dotSpacing = 10;
        var startX = r.px - ((legal.length - 1) * dotSpacing) / 2;
        legal.forEach(function(c, idx) {
          ctx.beginPath(); ctx.arc(startX + idx * dotSpacing, dotY, 4, 0, Math.PI*2);
          ctx.fillStyle = colors[c]; ctx.fill();
        });
      }
    });
    // Footer: strategy + colors + stats
    ctx.fillStyle = "#64748b"; ctx.font = "10px Inter,sans-serif"; ctx.textAlign = "left";
    ctx.fillText("CSP Map Coloring \u2014 " + stratLabels[strategy] + " with " + numColors + " colors" +
      (stepCount ? "  |  Steps: " + stepCount + "  Backtracks: " + backtrackCount : ""), 10, canvas.height - 10);
    // Info line: heuristic reasoning
    if (infoText) {
      ctx.fillStyle = "#e2e8f0"; ctx.font = "11px Inter,sans-serif"; ctx.textAlign = "center";
      ctx.fillText(infoText, canvas.width / 2, 18);
    }
  }
  draw(null, false, null);

  setVizMouseHandler(function(e) {
    if (e.type !== 'click') return;
    for (var i=0;i<regions.length;i++) {
      var r = regions[i];
      if (Math.hypot(e.x - r.px, e.y - r.py) < 30) {
        if (preAssigned[r.name] === undefined) preAssigned[r.name] = 0;
        else if (preAssigned[r.name] < numColors - 1) preAssigned[r.name]++;
        else delete preAssigned[r.name];
        infoText = '';
        draw(null, false, null);
        // Check for conflicts
        for (var j=0;j<regions.length;j++) {
          var rr=regions[j]; if (preAssigned[rr.name] === undefined) continue;
          for (var k=0;k<rr.adj.length;k++) {
            if (preAssigned[rr.adj[k]] !== undefined && preAssigned[rr.adj[k]] === preAssigned[rr.name]) {
              ctx.fillStyle="#fca5a5";ctx.font="bold 12px Inter,sans-serif";ctx.textAlign="center";
              ctx.fillText("Conflict: " + rr.name + " \u2194 " + rr.adj[k], canvas.width/2, 20);
            }
          }
        }
        return;
      }
    }
  });
  function refreshControls() {
    numColors = ccEl ? parseInt(ccEl.value) : 3;
    colors = allColors.slice(0, numColors);
    strategy = stratEl ? stratEl.value : 'mrv+lcv';
    Object.keys(preAssigned).forEach(function(k){ if (preAssigned[k] >= numColors) delete preAssigned[k]; });
    infoText = ''; stepCount = 0; backtrackCount = 0;
    draw(null, false, null);
  }
  if (ccEl) ccEl.onchange = refreshControls;
  if (stratEl) stratEl.onchange = refreshControls;

  vizSetupState = {
    run: function() {
      setVizMouseHandler(null);
      // Reset
      Object.keys(assignment).forEach(function(k){ delete assignment[k]; });
      Object.keys(preAssigned).forEach(function(k){ assignment[k] = preAssigned[k]; });
      stepCount = 0; backtrackCount = 0;

      var useMRV = (strategy === 'mrv' || strategy === 'mrv+lcv');
      var useLCV = (strategy === 'lcv' || strategy === 'mrv+lcv');

      var steps = [], solved = false;

      // MRV: pick unassigned variable with fewest legal values
      function selectMRV(unassigned) {
        var best = null, bestLen = numColors + 1, bestName = '';
        unassigned.forEach(function(r) {
          var legal = getLegalColors(r.name);
          if (legal.length < bestLen) { bestLen = legal.length; best = r; bestName = r.name; }
        });
        return best;
      }

      // LCV: order colors so the one ruling out fewest neighbor options comes first
      function orderLCV(r, legalColors) {
        return legalColors.slice().sort(function(a, b) {
          var countA = 0, countB = 0;
          r.adj.forEach(function(n) {
            if (assignment[n] !== undefined) return;
            var nLegal = getLegalColors(n);
            if (nLegal.indexOf(a) !== -1) countA++;
            if (nLegal.indexOf(b) !== -1) countB++;
          });
          return countA - countB;  // prefer color that constrains fewer neighbors
        });
      }

      function backtrack(remaining) {
        if (remaining.length === 0) return true;

        // Select variable
        var r;
        if (useMRV) {
          r = selectMRV(remaining);
        } else {
          r = remaining[0];
        }
        var rest = remaining.filter(function(x){ return x.name !== r.name; });

        // Handle pre-assigned
        if (preAssigned[r.name] !== undefined) {
          var ci = preAssigned[r.name];
          var conflict = r.adj.some(function(a){return assignment[a] === ci;});
          steps.push((function(name, c, conf){return function(){
            stepCount++;
            assignment[name] = c;
            infoText = 'Pre-assigned: ' + name + ' = ' + colorNames[c];
            draw(name, conf, null);
          };})(r.name, ci, conflict));
          if (!conflict) return backtrack(rest);
          steps.push((function(name){return function(){
            backtrackCount++;
            delete assignment[name];
            infoText = 'Backtrack from ' + name + ' (pre-assigned conflict)';
            draw(name, true, null);
          };})(r.name));
          return false;
        }

        // Determine legal colors and order them
        var legal = getLegalColors(r.name);
        var orderedColors;
        var orderReason = '';
        if (useLCV && legal.length > 1) {
          orderedColors = orderLCV(r, legal);
          // Build reason string
          var parts = orderedColors.map(function(c) {
            var cnt = 0;
            r.adj.forEach(function(n) {
              if (assignment[n] !== undefined) return;
              var nLegal = getLegalColors(n);
              if (nLegal.indexOf(c) !== -1) cnt++;
            });
            return colorNames[c] + '(' + cnt + ')';
          });
          orderReason = 'LCV order: ' + parts.join(' \u2264 ');
        } else {
          orderedColors = legal;
        }

        // MRV info step: show why this variable was picked
        if (useMRV) {
          steps.push((function(name, domSize, reason){return function(){
            infoText = 'MRV picks ' + name + ' (domain=' + domSize + ')' + (reason ? '  |  ' + reason : '');
            draw(null, false, name);
          };})(r.name, legal.length, orderReason));
        } else if (useLCV && orderReason) {
          steps.push((function(name, reason){return function(){
            infoText = 'Trying ' + name + '  |  ' + reason;
            draw(name, false, null);
          };})(r.name, orderReason));
        }

        for (var oi = 0; oi < orderedColors.length; oi++) {
          var ci = orderedColors[oi];
          var conflict = r.adj.some(function(a){return assignment[a] === ci;});
          steps.push((function(name, c, conf){return function(){
            stepCount++;
            assignment[name] = c;
            infoText = 'Assign ' + name + ' = ' + colorNames[c] + (conf ? ' \u2014 CONFLICT!' : ' \u2714');
            draw(name, conf, null);
          };})(r.name, ci, conflict));
          if (!conflict) {
            if (backtrack(rest)) return true;
            steps.push((function(name){return function(){
              backtrackCount++;
              delete assignment[name];
              infoText = 'Backtrack from ' + name;
              draw(name, true, null);
            };})(r.name));
          } else {
            steps.push((function(name){return function(){
              delete assignment[name];
              draw(name, false, null);
            };})(r.name));
          }
        }
        return false;
      }

      // Build unassigned list (exclude pre-assigned for ordering, but include in backtrack)
      var unassigned = regions.slice();
      solved = backtrack(unassigned);
      steps.push(function(){
        infoText = solved ? 'Solution found! Steps: ' + stepCount + ', Backtracks: ' + backtrackCount :
                            'No valid coloring found!';
        draw(null, false, null);
      });
      draw(null, false, null);
      var i = 0;
      function tick() {
        if(i>=steps.length) {
          if (!solved) { ctx.fillStyle='#fca5a5';ctx.font='bold 16px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('No valid coloring \u2014 backtracking exhausted!',canvas.width/2,canvas.height/2); }
          return;
        }
        steps[i](); i++; vizAnimationId = setTimeout(tick, getDelay(300));
      }
      vizAnimationId = setTimeout(tick, 500);
    }
  };
}

// ── Decision Tree (ID3) ─────────────────────────────────────────────────────
function runDecisionTree(canvas, ctx) {
  var data = [
    {outlook:"Sunny",temp:"Hot",play:"No"},{outlook:"Sunny",temp:"Mild",play:"No"},
    {outlook:"Overcast",temp:"Hot",play:"Yes"},{outlook:"Rain",temp:"Mild",play:"Yes"},
    {outlook:"Rain",temp:"Cool",play:"Yes"},{outlook:"Rain",temp:"Hot",play:"No"},
    {outlook:"Overcast",temp:"Cool",play:"Yes"},{outlook:"Sunny",temp:"Cool",play:"Yes"},
  ];
  var nodeId = 0;
  function entropy(items) { var total = items.length; if (!total) return 0; var yes = items.filter(function(i){return i.play==="Yes";}).length; var pY = yes/total, pN = 1-pY; if(pY===0||pN===0) return 0; return -(pY*Math.log2(pY) + pN*Math.log2(pN)); }
  var nodes = [];
  var root = {id:nodeId++, label:"All data", x:canvas.width/2, y:35, children:[], info:"H="+entropy(data).toFixed(2)};
  nodes.push(root);
  var outlooks = ["Sunny","Overcast","Rain"];
  var spread = canvas.width / 4;
  outlooks.forEach(function(val, i) {
    var subset = data.filter(function(d){return d.outlook===val;});
    var e = entropy(subset);
    var child = {id:nodeId++, label:val, x: canvas.width/2 + (i-1)*spread, y:140, children:[], info:"H="+e.toFixed(2)+" ("+subset.length+")", leaf: e===0, result: e===0?(subset[0].play):null};
    root.children.push(child); nodes.push(child);
    if (e > 0) {
      var temps = []; subset.forEach(function(d){if(temps.indexOf(d.temp)<0)temps.push(d.temp);});
      temps.forEach(function(tv, j) {
        var sub2 = subset.filter(function(d){return d.temp===tv;});
        var leaf = {id:nodeId++, label:tv, x: child.x + (j - (temps.length-1)/2)*80, y:245, children:[], info:sub2[0].play, leaf:true, result:sub2[0].play};
        child.children.push(leaf); nodes.push(leaf);
      });
    }
  });
  var builtIdx = 0;
  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    var shown = nodes.slice(0, builtIdx + 1);
    shown.forEach(function(n) {
      n.children.forEach(function(ch) {
        if (shown.indexOf(ch)>=0) {
          ctx.beginPath(); ctx.moveTo(n.x, n.y+15); ctx.lineTo(ch.x, ch.y-15);
          ctx.strokeStyle = "#475569"; ctx.lineWidth = 1; ctx.stroke();
          ctx.fillStyle = "#94a3b8"; ctx.font = "9px Inter,sans-serif"; ctx.textAlign = "center";
          ctx.fillText(ch.label, (n.x+ch.x)/2 + (ch.x>n.x?15:-15), (n.y+ch.y)/2);
        }
      });
    });
    shown.forEach(function(n, idx) {
      ctx.fillStyle = idx===builtIdx ? "#fbbf24" : n.leaf ? (n.result==="Yes"?"#166534":"#7f1d1d") : "#1e293b";
      ctx.beginPath();
      if (n.leaf) { ctx.arc(n.x, n.y, 18, 0, Math.PI*2); }
      else { ctx.roundRect(n.x-35, n.y-15, 70, 30, 6); }
      ctx.fill(); ctx.strokeStyle = "#475569"; ctx.stroke();
      ctx.fillStyle = "#e2e8f0"; ctx.font = "bold 10px Inter,sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(n.leaf ? n.result : n.label, n.x, n.y);
      ctx.fillStyle = "#94a3b8"; ctx.font = "9px Inter,sans-serif";
      ctx.fillText(n.info, n.x, n.y + (n.leaf ? 25 : 22));
    });
    ctx.fillStyle = "#64748b"; ctx.font = "10px Inter,sans-serif"; ctx.textAlign = "left";
    ctx.fillText("ID3 Decision Tree \u2014 Splitting by Information Gain", 10, canvas.height - 10);
  }
  builtIdx = 0; draw();
  function tick() { if (builtIdx >= nodes.length - 1) return; builtIdx++; draw(); vizAnimationId = setTimeout(tick, getDelay(600)); }
  vizAnimationId = setTimeout(tick, 800);
}

// ── Hill Climbing ────────────────────────────────────────────────────────────
function runHillClimb(canvas, ctx) {
  var w = canvas.width, h = canvas.height;
  var landscape = function(x) { return 0.5*Math.sin(x*0.8) + 0.3*Math.sin(x*2.1+1) + 0.2*Math.sin(x*3.5+2) + 0.15*Math.sin(x*5+0.5); };
  var xMin = 0, xMax = 10;
  function toScreen(x, y) { return [(x-xMin)/(xMax-xMin)*w, h*0.5 - y*(h*0.35)]; }
  var pos = 1.0 + Math.random()*2;
  function drawL() {
    ctx.clearRect(0, 0, w, h);
    ctx.beginPath(); var s=toScreen(xMin, landscape(xMin)); ctx.moveTo(s[0],s[1]);
    for (var x = xMin; x <= xMax; x += 0.05) { s=toScreen(x, landscape(x)); ctx.lineTo(s[0],s[1]); }
    ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath();
    ctx.fillStyle = "rgba(99,102,241,0.15)"; ctx.fill();
    ctx.beginPath(); s=toScreen(xMin, landscape(xMin)); ctx.moveTo(s[0],s[1]);
    for (var x = xMin; x <= xMax; x += 0.05) { s=toScreen(x, landscape(x)); ctx.lineTo(s[0],s[1]); }
    ctx.strokeStyle = "#6366f1"; ctx.lineWidth = 2; ctx.stroke(); ctx.lineWidth = 1;
  }
  function draw() {
    drawL();
    var s = toScreen(pos, landscape(pos));
    ctx.beginPath(); ctx.arc(s[0], s[1], 8, 0, Math.PI*2);
    ctx.fillStyle = "#22c55e"; ctx.fill(); ctx.strokeStyle = "#fff"; ctx.stroke();
    ctx.fillStyle = "#64748b"; ctx.font = "10px Inter,sans-serif"; ctx.textAlign = "left";
    ctx.fillText("Hill Climbing \u2014 pos="+pos.toFixed(2)+", val="+landscape(pos).toFixed(3), 10, h - 10);
  }
  draw();
  setVizMouseHandler(function(e) {
    if (e.type !== 'click') return;
    pos = Math.max(xMin, Math.min(xMax, xMin + (e.x / w) * (xMax - xMin)));
    draw();
  });
  vizSetupState = {
    run: function() {
      setVizMouseHandler(null);
      var stepEl = document.getElementById('viz-hc-step');
      var step = stepEl ? parseFloat(stepEl.value) : 0.15;
      function tick() {
        var cur = landscape(pos), left = landscape(pos - step), right = landscape(pos + step);
        if (right > cur && right >= left) pos += step;
        else if (left > cur) pos -= step;
        else { draw(); ctx.fillStyle="#fbbf24";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Stuck at local maximum!",w/2,30); return; }
        draw(); vizAnimationId = setTimeout(tick, getDelay(200));
      }
      vizAnimationId = setTimeout(tick, 300);
    }
  };
}

// ── Simulated Annealing ──────────────────────────────────────────────────────
function runAnnealing(canvas, ctx) {
  var w = canvas.width, h = canvas.height;
  var landscape = function(x) { return 0.5*Math.sin(x*0.8)+0.3*Math.sin(x*2.1+1)+0.2*Math.sin(x*3.5+2)+0.15*Math.sin(x*5+0.5); };
  var xMin=0,xMax=10;
  function toScreen(x,y){return [(x-xMin)/(xMax-xMin)*w, h*0.5-y*(h*0.35)];}
  var pos = 1.0+Math.random()*2, bestPos=pos, trail = [];
  function draw(T, iter) {
    ctx.clearRect(0,0,w,h);
    ctx.beginPath(); var s=toScreen(xMin,landscape(xMin)); ctx.moveTo(s[0],s[1]);
    for(var x=xMin;x<=xMax;x+=0.05){s=toScreen(x,landscape(x));ctx.lineTo(s[0],s[1]);}
    ctx.lineTo(w,h); ctx.lineTo(0,h); ctx.closePath();
    ctx.fillStyle="rgba(99,102,241,0.15)"; ctx.fill();
    ctx.beginPath(); s=toScreen(xMin,landscape(xMin)); ctx.moveTo(s[0],s[1]);
    for(var x=xMin;x<=xMax;x+=0.05){s=toScreen(x,landscape(x));ctx.lineTo(s[0],s[1]);}
    ctx.strokeStyle="#6366f1";ctx.lineWidth=2;ctx.stroke();ctx.lineWidth=1;
    trail.forEach(function(p,i){ var ss=toScreen(p,landscape(p)); ctx.beginPath();ctx.arc(ss[0],ss[1],3,0,Math.PI*2);ctx.fillStyle="rgba(251,191,36,"+(0.3+0.7*i/trail.length)+")";ctx.fill(); });
    var bs=toScreen(bestPos,landscape(bestPos));
    ctx.beginPath();ctx.arc(bs[0],bs[1],6,0,Math.PI*2);ctx.fillStyle="#ef4444";ctx.fill();ctx.strokeStyle="#fff";ctx.stroke();
    var cs=toScreen(pos,landscape(pos));
    ctx.beginPath();ctx.arc(cs[0],cs[1],8,0,Math.PI*2);ctx.fillStyle="#22c55e";ctx.fill();ctx.strokeStyle="#fff";ctx.stroke();
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";
    ctx.fillText("Sim. Annealing \u2014 T="+(T||0).toFixed(3)+", iter="+(iter||0)+", best="+landscape(bestPos).toFixed(3),10,h-10);
  }
  draw(0, 0);
  setVizMouseHandler(function(e) {
    if (e.type !== 'click') return;
    pos = Math.max(xMin, Math.min(xMax, xMin + (e.x / w) * (xMax - xMin)));
    bestPos = pos; trail.length = 0; draw(0, 0);
  });
  vizSetupState = {
    run: function() {
      setVizMouseHandler(null);
      var tempEl = document.getElementById('viz-sa-temp'), coolEl = document.getElementById('viz-sa-cool');
      var T = tempEl ? parseFloat(tempEl.value) : 1.0;
      var coolRate = coolEl ? parseFloat(coolEl.value) : 0.97;
      var iter = 0; bestPos = pos; trail.length = 0;
      function tick() {
        if (T < 0.001 || iter > 200) { draw(T,iter); ctx.fillStyle="#22c55e";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Converged!",w/2,30); return; }
        var neighbor = pos + (Math.random()-0.5)*2;
        var clamped = Math.max(xMin,Math.min(xMax,neighbor));
        var delta = landscape(clamped) - landscape(pos);
        if (delta > 0 || Math.random() < Math.exp(delta/T)) { trail.push(pos); if(trail.length>50)trail.shift(); pos = clamped; }
        if(landscape(pos)>landscape(bestPos)) bestPos=pos;
        T *= coolRate; iter++; draw(T, iter);
        vizAnimationId = setTimeout(tick, getDelay(80));
      }
      vizAnimationId = setTimeout(tick, 300);
    }
  };
}

// ── Genetic Algorithm ────────────────────────────────────────────────────────
function runGenetic(canvas, ctx) {
  var w = canvas.width, h = canvas.height;
  var genesEl = document.getElementById('viz-ga-genes'), popEl = document.getElementById('viz-ga-pop'), mutEl = document.getElementById('viz-ga-mut');
  var GENES = genesEl ? parseInt(genesEl.value) : 8;
  var POP = popEl ? parseInt(popEl.value) : 10;
  var mutRate = mutEl ? parseFloat(mutEl.value) : 0.1;
  var target = []; for(var i=0;i<GENES;i++) target.push(Math.random()>0.5?1:0);
  var pop = []; for(var i=0;i<POP;i++){var ind=[];for(var j=0;j<GENES;j++)ind.push(Math.random()>0.5?1:0);pop.push(ind);}
  var gen = 0;
  function fitness(ind) { var s=0; for(var i=0;i<ind.length;i++) if(ind[i]===target[i])s++; return s; }
  function crossover(a,b) { var pt=Math.floor(Math.random()*(GENES-1))+1; return [a.slice(0,pt).concat(b.slice(pt)), b.slice(0,pt).concat(a.slice(pt))]; }
  function mutate(ind) { return ind.map(function(g){return Math.random()<mutRate?(1-g):g;}); }
  function draw() {
    ctx.clearRect(0,0,w,h);
    var cellW=30, cellH=20, startX2=40, startY2=40;
    ctx.fillStyle="#e2e8f0";ctx.font="bold 12px Inter,sans-serif";ctx.textAlign="left";ctx.fillText("Generation "+gen, startX2, 25);
    ctx.fillStyle="#94a3b8";ctx.font="10px Inter,sans-serif";ctx.fillText("Target: ["+target.join("")+"]", startX2+120, 25);
    pop.forEach(function(ind, i) {
      var y = startY2 + i*(cellH+4), fit = fitness(ind);
      ind.forEach(function(g, j) {
        var x = startX2 + j*(cellW+2);
        ctx.fillStyle = g===target[j] ? "#22c55e" : g ? "#ef4444" : "#1e293b";
        ctx.fillRect(x, y, cellW, cellH); ctx.strokeStyle = "#475569"; ctx.strokeRect(x, y, cellW, cellH);
        ctx.fillStyle = "#e2e8f0"; ctx.font = "bold 11px Inter,sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(g, x+cellW/2, y+cellH/2);
      });
      ctx.fillStyle="#94a3b8";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="middle";
      ctx.fillText("fit="+fit+"/"+GENES, startX2+GENES*(cellW+2)+10, y+cellH/2);
    });
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";
    ctx.fillText("Genetic Algorithm \u2014 Selection, Crossover, Mutation",10,h-10);
  }
  vizSetupState = {
    run: function() {
      setVizMouseHandler(null); gen = 0;
      pop = []; for(var i=0;i<POP;i++){var ind=[];for(var j=0;j<GENES;j++)ind.push(Math.random()>0.5?1:0);pop.push(ind);}
      draw();
      function tick() {
        if (pop.some(function(ind){return fitness(ind)===GENES;}) || gen > 50) {
          draw(); ctx.fillStyle="#22c55e";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="alphabetic";
          ctx.fillText(pop.some(function(ind){return fitness(ind)===GENES;})?"Solution found!":"Max generations reached",w/2,h-30); return;
        }
        var sorted = pop.slice().sort(function(a,b){return fitness(b)-fitness(a);});
        var parents = sorted.slice(0, Math.ceil(POP/2));
        var newPop = [];
        while (newPop.length < POP) {
          var p1 = parents[Math.floor(Math.random()*parents.length)];
          var p2 = parents[Math.floor(Math.random()*parents.length)];
          var ch = crossover(p1,p2);
          newPop.push(mutate(ch[0])); if(newPop.length<POP) newPop.push(mutate(ch[1]));
        }
        pop = newPop; gen++; draw(); vizAnimationId = setTimeout(tick, getDelay(500));
      }
      vizAnimationId = setTimeout(tick, 500);
    }
  };
  draw();
}

// ── Linear Regression ────────────────────────────────────────────────────────
function runLinReg(canvas, ctx) {
  var w = canvas.width, h = canvas.height, pad = 40;
  var trueM = 1.5 + Math.random(), trueB = -0.5 + Math.random();
  var points = []; for(var i=0;i<15;i++){var x=Math.random()*6-1;points.push({x:x, y:trueM*x+trueB+(Math.random()-0.5)*2});}
  function toSX(x){return pad+(x+1)/7*(w-2*pad);} function toSY(y){return h-pad-(y+3)/12*(h-2*pad);}
  function fromSX(sx){return (sx-pad)/(w-2*pad)*7-1;} function fromSY(sy){return -((sy-(h-pad))/(h-2*pad)*12+3);}
  function draw(m, b, iter) {
    m=m||0;b=b||0;iter=iter||0;
    ctx.clearRect(0,0,w,h);
    ctx.strokeStyle="#334155";ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(pad,pad);ctx.lineTo(pad,h-pad);ctx.lineTo(w-pad,h-pad);ctx.stroke();
    points.forEach(function(p){ctx.beginPath();ctx.arc(toSX(p.x),toSY(p.y),4,0,Math.PI*2);ctx.fillStyle="#3b82f6";ctx.fill();});
    if(iter>0){
      ctx.beginPath();ctx.moveTo(toSX(-1),toSY(m*-1+b));ctx.lineTo(toSX(6),toSY(m*6+b));ctx.strokeStyle="#22c55e";ctx.lineWidth=2;ctx.stroke();ctx.lineWidth=1;
      points.forEach(function(p){var py=m*p.x+b;ctx.beginPath();ctx.moveTo(toSX(p.x),toSY(p.y));ctx.lineTo(toSX(p.x),toSY(py));ctx.strokeStyle="rgba(239,68,68,0.3)";ctx.stroke();});
      var mse=0;points.forEach(function(p){mse+=Math.pow(p.y-(m*p.x+b),2);});mse/=points.length;
      ctx.fillStyle="#e2e8f0";ctx.font="11px Inter,sans-serif";ctx.textAlign="left";
      ctx.fillText("iter="+iter+"  y="+m.toFixed(2)+"x+"+b.toFixed(2)+"  MSE="+mse.toFixed(3),pad,25);
    }
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";
    ctx.fillText("Linear Regression \u2014 Click to add points, then Run",10,h-10);
  }
  draw();
  setVizMouseHandler(function(e){
    if(e.type!=='click')return;if(e.x<pad||e.x>w-pad||e.y<pad||e.y>h-pad)return;
    points.push({x:fromSX(e.x),y:fromSY(e.y)});draw();
  });
  vizSetupState={run:function(){
    setVizMouseHandler(null);var lrEl=document.getElementById('viz-lr-rate');var lr=lrEl?parseFloat(lrEl.value):0.01;var m=0,b=0,iter=0;
    function tick(){if(iter>200){draw(m,b,iter);return;}var dm=0,db=0;points.forEach(function(p){var err=(m*p.x+b)-p.y;dm+=err*p.x;db+=err;});dm/=points.length;db/=points.length;m-=lr*dm;b-=lr*db;iter++;draw(m,b,iter);vizAnimationId=setTimeout(tick,getDelay(60));}
    vizAnimationId=setTimeout(tick,300);
  }};
}

// ── K-Means Clustering ───────────────────────────────────────────────────────
function runKMeans(canvas, ctx) {
  var w=canvas.width,h=canvas.height,pad=30;
  var clusterColors=["#ef4444","#3b82f6","#22c55e","#a855f7","#f97316"];
  var points=[];
  for(var c=0;c<3;c++){var cx2=1+Math.random()*6,cy2=1+Math.random()*6;for(var i=0;i<10;i++)points.push({x:cx2+(Math.random()-0.5)*3,y:cy2+(Math.random()-0.5)*3,cluster:-1});}
  function toSX(x){return pad+(x/8)*(w-2*pad);} function toSY(y){return h-pad-(y/8)*(h-2*pad);}
  function fromSX(sx){return(sx-pad)/(w-2*pad)*8;} function fromSY(sy){return(h-pad-sy)/(h-2*pad)*8;}
  function draw(centroids,K,iter){
    ctx.clearRect(0,0,w,h);
    points.forEach(function(p){ctx.beginPath();ctx.arc(toSX(p.x),toSY(p.y),4,0,Math.PI*2);ctx.fillStyle=p.cluster>=0?clusterColors[p.cluster%5]:"#64748b";ctx.fill();});
    if(centroids)centroids.forEach(function(c,i){ctx.beginPath();ctx.arc(toSX(c.x),toSY(c.y),10,0,Math.PI*2);ctx.fillStyle=clusterColors[i%5];ctx.fill();ctx.strokeStyle="#fff";ctx.lineWidth=2;ctx.stroke();ctx.lineWidth=1;ctx.fillStyle="#fff";ctx.font="bold 10px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText("C",toSX(c.x),toSY(c.y));});
    ctx.fillStyle="#e2e8f0";ctx.font="11px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";
    ctx.fillText("K-Means \u2014 K="+(K||"?")+", iter="+(iter||0)+", pts="+points.length,pad,20);
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.fillText("K-Means \u2014 Click to add points, then Run",10,h-10);
  }
  draw(null,0,0);
  setVizMouseHandler(function(e){if(e.type!=='click')return;if(e.x<pad||e.x>w-pad||e.y<pad||e.y>h-pad)return;points.push({x:fromSX(e.x),y:fromSY(e.y),cluster:-1});draw(null,0,0);});
  vizSetupState={run:function(){
    setVizMouseHandler(null);var kEl=document.getElementById('viz-km-k');var K=kEl?parseInt(kEl.value):3;
    if(K>points.length){draw(null,K,0);ctx.fillStyle='#fca5a5';ctx.font='bold 14px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('Not enough points for K='+K+'!',w/2,h/2);return;}
    var centroids=[];for(var i=0;i<K;i++)centroids.push({x:1+Math.random()*6,y:1+Math.random()*6});
    points.forEach(function(p){p.cluster=-1;});var iter=0;
    function tick(){
      if(iter>20){draw(centroids,K,iter);return;}
      var changed=false;
      points.forEach(function(p){var best=0,bestD=Infinity;centroids.forEach(function(c,i){var d=Math.hypot(p.x-c.x,p.y-c.y);if(d<bestD){bestD=d;best=i;}});if(p.cluster!==best)changed=true;p.cluster=best;});
      if(!changed&&iter>0){draw(centroids,K,iter);ctx.fillStyle="#22c55e";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Converged!",w/2,h-30);return;}
      draw(centroids,K,iter);
      vizAnimationId=setTimeout(function(){
        centroids=centroids.map(function(_,i){var members=points.filter(function(p){return p.cluster===i;});if(!members.length)return centroids[i];return{x:members.reduce(function(s,p){return s+p.x;},0)/members.length,y:members.reduce(function(s,p){return s+p.y;},0)/members.length};});
        iter++;draw(centroids,K,iter);vizAnimationId=setTimeout(tick,getDelay(400));
      },getDelay(400));
    }
    vizAnimationId=setTimeout(tick,300);
  }};
}

// ── K-Nearest Neighbors ──────────────────────────────────────────────────────
function runKNN(canvas, ctx) {
  var w=canvas.width,h=canvas.height,pad=30;
  var classColors=["#ef4444","#3b82f6"];
  var data=[];
  for(var i=0;i<15;i++)data.push({x:1+Math.random()*3,y:1+Math.random()*3,cls:0});
  for(var i=0;i<15;i++)data.push({x:4+Math.random()*3,y:4+Math.random()*3,cls:1});
  var query={x:3+Math.random()*2,y:3+Math.random()*2};
  function toSX(x){return pad+(x/8)*(w-2*pad);}function toSY(y){return h-pad-(y/8)*(h-2*pad);}
  function fromSX(sx){return(sx-pad)/(w-2*pad)*8;}function fromSY(sy){return(h-pad-sy)/(h-2*pad)*8;}
  function draw(K,revealed){
    K=K||5;revealed=revealed||0;ctx.clearRect(0,0,w,h);
    data.forEach(function(p){ctx.beginPath();ctx.arc(toSX(p.x),toSY(p.y),5,0,Math.PI*2);ctx.fillStyle=classColors[p.cls];ctx.fill();});
    if(revealed>0){
      var sorted=data.map(function(p){return{x:p.x,y:p.y,cls:p.cls,dist:Math.hypot(p.x-query.x,p.y-query.y)};}).sort(function(a,b){return a.dist-b.dist;});
      for(var i=0;i<revealed&&i<sorted.length;i++){var p=sorted[i];ctx.beginPath();ctx.arc(toSX(p.x),toSY(p.y),8,0,Math.PI*2);ctx.strokeStyle="#fbbf24";ctx.lineWidth=2;ctx.stroke();ctx.lineWidth=1;ctx.beginPath();ctx.setLineDash([3,3]);ctx.moveTo(toSX(query.x),toSY(query.y));ctx.lineTo(toSX(p.x),toSY(p.y));ctx.strokeStyle="rgba(251,191,36,0.4)";ctx.stroke();ctx.setLineDash([]);}
      if(revealed>=K){var r=sorted[K-1].dist;ctx.beginPath();ctx.arc(toSX(query.x),toSY(query.y),(r/8)*(w-2*pad),0,Math.PI*2);ctx.strokeStyle="rgba(99,102,241,0.4)";ctx.setLineDash([5,5]);ctx.stroke();ctx.setLineDash([]);
      var votes=0;for(var i=0;i<K;i++)votes+=sorted[i].cls===0?-1:1;var pred=votes<0?0:1;
      ctx.fillStyle=classColors[pred];ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Predicted: Class "+(pred===0?"A":"B"),w/2,25);}
    }
    ctx.beginPath();ctx.arc(toSX(query.x),toSY(query.y),7,0,Math.PI*2);ctx.fillStyle="#fbbf24";ctx.fill();ctx.strokeStyle="#fff";ctx.lineWidth=2;ctx.stroke();ctx.lineWidth=1;
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("KNN \u2014 Click to move query",10,h-10);
  }
  draw();
  setVizMouseHandler(function(e){if(e.type!=='click')return;if(e.x<pad||e.x>w-pad||e.y<pad||e.y>h-pad)return;query={x:fromSX(e.x),y:fromSY(e.y)};draw();});
  vizSetupState={run:function(){setVizMouseHandler(null);var kEl=document.getElementById('viz-knn-k');var K=kEl?parseInt(kEl.value):5;var revealed=0;
    function tick(){if(revealed>K+2){draw(K,revealed);return;}revealed++;draw(K,revealed);vizAnimationId=setTimeout(tick,getDelay(400));}vizAnimationId=setTimeout(tick,300);}};
}

// ── Perceptron ───────────────────────────────────────────────────────────────
function runPerceptron(canvas, ctx) {
  var w=canvas.width,h=canvas.height;
  var gateEl=document.getElementById('viz-perc-gate'),lrEl=document.getElementById('viz-perc-lr');
  var gateName=gateEl?gateEl.value:'AND';
  var gates={AND:[{x:[0,0],y:0},{x:[0,1],y:0},{x:[1,0],y:0},{x:[1,1],y:1}],OR:[{x:[0,0],y:0},{x:[0,1],y:1},{x:[1,0],y:1},{x:[1,1],y:1}],XOR:[{x:[0,0],y:0},{x:[0,1],y:1},{x:[1,0],y:1},{x:[1,1],y:0}]};
  var data=gates[gateName]||gates.AND;
  ctx.clearRect(0,0,w,h);ctx.fillStyle="#e2e8f0";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Perceptron \u2014 "+gateName+" Gate",w/2,30);
  ctx.fillStyle="#94a3b8";ctx.font="11px Inter,sans-serif";ctx.fillText("Truth table:",w/2,55);
  data.forEach(function(d,i){ctx.fillStyle="#cbd5e1";ctx.font="11px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("["+d.x[0]+","+d.x[1]+"] \u2192 "+d.y,w/2,80+i*20);});
  if(gateName==='XOR'){ctx.fillStyle="#fde68a";ctx.font="bold 12px Inter,sans-serif";ctx.fillText("Warning: XOR is not linearly separable!",w/2,h-40);}
  ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.fillText("Perceptron ("+gateName+") \u2014 Click Run",10,h-10);

  vizSetupState={run:function(){
    setVizMouseHandler(null);var lr=lrEl?parseFloat(lrEl.value):0.1;
    var weights=[Math.random()-0.5,Math.random()-0.5],bias=Math.random()-0.5,iter=0;
    function sigmoid(x){return 1/(1+Math.exp(-x));}
    function predict(x){return sigmoid(weights[0]*x[0]+weights[1]*x[1]+bias);}
    function draw(){
      ctx.clearRect(0,0,w,h);var cx=w/2,cy=h/2;
      ctx.beginPath();ctx.arc(cx,cy,40,0,Math.PI*2);ctx.fillStyle="#1e293b";ctx.fill();ctx.strokeStyle="#6366f1";ctx.lineWidth=2;ctx.stroke();ctx.lineWidth=1;
      ctx.fillStyle="#e2e8f0";ctx.font="bold 11px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText("\u03A3\u2192\u03C3",cx,cy);
      var inputs=["x\u2081","x\u2082","bias"],iy=[cy-60,cy+60,cy],ix=cx-160;
      inputs.forEach(function(label,i){
        var y=iy[i];ctx.beginPath();ctx.arc(ix,y,20,0,Math.PI*2);ctx.fillStyle=i<2?"#3b82f6":"#64748b";ctx.fill();ctx.strokeStyle="#475569";ctx.stroke();
        ctx.fillStyle="#e2e8f0";ctx.font="bold 10px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(label,ix,y);
        ctx.beginPath();ctx.moveTo(ix+20,y);ctx.lineTo(cx-40,cy);var wVal=i<2?weights[i]:bias;
        ctx.strokeStyle=wVal>0?"#22c55e":"#ef4444";ctx.lineWidth=Math.min(4,Math.abs(wVal)*4+0.5);ctx.stroke();ctx.lineWidth=1;
        ctx.fillStyle="#94a3b8";ctx.font="9px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";
        ctx.fillText((i<2?"w"+(i+1)+"=":"b=")+wVal.toFixed(2),(ix+cx-40)/2,y+(i===0?-12:i===1?12:15));
      });
      ctx.beginPath();ctx.moveTo(cx+40,cy);ctx.lineTo(cx+120,cy);ctx.strokeStyle="#fbbf24";ctx.lineWidth=2;ctx.stroke();ctx.lineWidth=1;
      ctx.beginPath();ctx.arc(cx+140,cy,20,0,Math.PI*2);ctx.fillStyle="#fbbf24";ctx.fill();
      ctx.fillStyle="#0f172a";ctx.font="bold 10px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText("out",cx+140,cy);
      var dx=w-120,dy=40;ctx.fillStyle="#e2e8f0";ctx.font="bold 10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("Pred / Target",dx-20,dy-10);
      data.forEach(function(d,i){var pred=predict(d.x);var correct=Math.round(pred)===d.y;ctx.fillStyle=correct?"#22c55e":"#ef4444";ctx.font="10px Inter,sans-serif";ctx.fillText("["+d.x+"] \u2192 "+pred.toFixed(2)+" / "+d.y,dx-20,dy+15+i*18);});
      ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.fillText("Perceptron ("+gateName+") \u2014 iter="+iter,10,h-10);
    }
    draw();
    function tick(){
      if(iter>200){draw();if(gateName==='XOR'){ctx.fillStyle="#fca5a5";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("XOR is not linearly separable! Perceptron cannot learn this.",w/2,30);}return;}
      var allCorrect=true;
      data.forEach(function(d){var pred=predict(d.x);var err=d.y-pred;var grad=pred*(1-pred);if(Math.round(pred)!==d.y)allCorrect=false;weights[0]+=lr*err*grad*d.x[0];weights[1]+=lr*err*grad*d.x[1];bias+=lr*err*grad;});
      iter++;draw();
      if(allCorrect){ctx.fillStyle="#22c55e";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Learned!",w/2,30);return;}
      vizAnimationId=setTimeout(tick,getDelay(150));
    }
    vizAnimationId=setTimeout(tick,300);
  }};
}

// ── Neural Network Forward Propagation ───────────────────────────────────────
function runNeuralNet(canvas, ctx) {
  var w=canvas.width,h=canvas.height,layers=[3,4,4,2],nodeR=14;
  var layerX=layers.map(function(_,i){return 80+i*(w-160)/(layers.length-1);});
  var nodes=layers.map(function(sz,li){var arr=[];for(var ni=0;ni<sz;ni++)arr.push({x:layerX[li],y:h/2+(ni-(sz-1)/2)*45,val:li===0?Math.random():0});return arr;});
  var weights=[];for(var l=0;l<layers.length-1;l++){weights[l]=[];for(var i=0;i<layers[l];i++){weights[l][i]=[];for(var j=0;j<layers[l+1];j++)weights[l][i][j]=Math.random()-0.5;}}
  var activeLayer=0,signalProgress=0;
  function draw(){
    ctx.clearRect(0,0,w,h);var labels=["Input","Hidden 1","Hidden 2","Output"];
    layers.forEach(function(_,i){ctx.fillStyle="#94a3b8";ctx.font="9px Inter,sans-serif";ctx.textAlign="center";ctx.fillText(labels[i],layerX[i],25);});
    for(var l=0;l<layers.length-1;l++)for(var i=0;i<layers[l];i++)for(var j=0;j<layers[l+1];j++){
      var wt=weights[l][i][j];ctx.beginPath();ctx.moveTo(nodes[l][i].x+nodeR,nodes[l][i].y);ctx.lineTo(nodes[l+1][j].x-nodeR,nodes[l+1][j].y);
      ctx.strokeStyle=(l<activeLayer)?"rgba(34,197,94,"+Math.min(1,Math.abs(wt)*2)+")":(l===activeLayer)?"rgba(251,191,36,"+signalProgress*Math.min(1,Math.abs(wt)*2)+")":"rgba(51,65,85,"+Math.min(1,Math.abs(wt)*2+0.1)+")";
      ctx.lineWidth=Math.abs(wt)*3+0.5;ctx.stroke();ctx.lineWidth=1;
    }
    nodes.forEach(function(layer,li){layer.forEach(function(n){ctx.beginPath();ctx.arc(n.x,n.y,nodeR,0,Math.PI*2);ctx.fillStyle=li<activeLayer?"#22c55e":li===activeLayer&&signalProgress>0.5?"#fbbf24":"#1e293b";ctx.fill();ctx.strokeStyle="#6366f1";ctx.stroke();ctx.fillStyle="#e2e8f0";ctx.font="bold 9px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(n.val.toFixed(1),n.x,n.y);});});
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("Neural Network \u2014 Forward Propagation",10,h-10);
  }
  draw();
  function tick(){
    signalProgress+=0.25;
    if(signalProgress>1){signalProgress=0;if(activeLayer<layers.length-1){for(var j=0;j<layers[activeLayer+1];j++){var sum=0;for(var i=0;i<layers[activeLayer];i++)sum+=nodes[activeLayer][i].val*weights[activeLayer][i][j];nodes[activeLayer+1][j].val=1/(1+Math.exp(-sum));}activeLayer++;}else{draw();return;}}
    draw();vizAnimationId=setTimeout(tick,getDelay(120));
  }
  vizAnimationId=setTimeout(tick,500);
}

// ── Gradient Descent ─────────────────────────────────────────────────────────
function runGradientDescent(canvas, ctx) {
  var w=canvas.width,h=canvas.height;
  var f=function(x){return x*x*x*x-3*x*x+x;};var df=function(x){return 4*x*x*x-6*x+1;};
  var startX2=-2+Math.random()*0.5;var xMin=-2.5,xMax=2.5,yMin=-4,yMax=6;
  function toSX(xv){return 40+(xv-xMin)/(xMax-xMin)*(w-80);}function toSY(yv){return h-40-(yv-yMin)/(yMax-yMin)*(h-80);}
  function fromSX(sx){return xMin+(sx-40)/(w-80)*(xMax-xMin);}
  function drawCurve(){ctx.clearRect(0,0,w,h);ctx.beginPath();ctx.moveTo(toSX(xMin),toSY(f(xMin)));for(var xv=xMin;xv<=xMax;xv+=0.05)ctx.lineTo(toSX(xv),toSY(f(xv)));ctx.strokeStyle="#6366f1";ctx.lineWidth=2;ctx.stroke();ctx.lineWidth=1;}
  function drawPos(x){ctx.beginPath();ctx.arc(toSX(x),toSY(f(x)),8,0,Math.PI*2);ctx.fillStyle="#22c55e";ctx.fill();ctx.strokeStyle="#fff";ctx.stroke();}
  drawCurve();drawPos(startX2);
  ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.fillText("Gradient Descent \u2014 Click to set start, then Run",10,h-10);

  setVizMouseHandler(function(e){if(e.type!=='click')return;startX2=Math.max(xMin,Math.min(xMax,fromSX(e.x)));drawCurve();drawPos(startX2);ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.fillText("Start: x="+startX2.toFixed(2),10,h-10);});
  vizSetupState={run:function(){
    setVizMouseHandler(null);var lrEl=document.getElementById('viz-gd-lr');var lr=lrEl?parseFloat(lrEl.value):0.02;var x=startX2,iter=0,trail=[];
    function tick(){
      if(iter>150||Math.abs(df(x))<0.01){drawCurve();trail.forEach(function(tx,i){ctx.beginPath();ctx.arc(toSX(tx),toSY(f(tx)),3,0,Math.PI*2);ctx.fillStyle="rgba(251,191,36,"+(0.3+0.7*i/trail.length)+")";ctx.fill();});drawPos(x);ctx.fillStyle="#22c55e";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Converged to minimum!",w/2,h-30);return;}
      trail.push(x);if(trail.length>40)trail.shift();x-=lr*df(x);iter++;
      drawCurve();var grad=df(x);var arrowLen=Math.min(60,Math.abs(grad)*20);ctx.beginPath();ctx.moveTo(toSX(x),toSY(f(x)));ctx.lineTo(toSX(x)-Math.sign(grad)*arrowLen,toSY(f(x)));ctx.strokeStyle="#ef4444";ctx.lineWidth=2;ctx.stroke();ctx.lineWidth=1;
      trail.forEach(function(tx,i){ctx.beginPath();ctx.arc(toSX(tx),toSY(f(tx)),3,0,Math.PI*2);ctx.fillStyle="rgba(251,191,36,"+(0.3+0.7*i/trail.length)+")";ctx.fill();});
      drawPos(x);ctx.fillStyle="#e2e8f0";ctx.font="11px Inter,sans-serif";ctx.textAlign="left";ctx.fillText("x="+x.toFixed(3)+", f(x)="+f(x).toFixed(3)+", iter="+iter,40,25);
      ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.fillText("Gradient Descent",10,h-10);
      vizAnimationId=setTimeout(tick,getDelay(80));
    }
    vizAnimationId=setTimeout(tick,300);
  }};
}

// ── CNN Convolution ──────────────────────────────────────────────────────────
function runConvolution(canvas, ctx) {
  var w=canvas.width,h=canvas.height,inSize=7,kernSize=3,outSize=inSize-kernSize+1,cellSz=32;
  var input=[],kernel=[[1,0,-1],[1,0,-1],[1,0,-1]],output=[];
  for(var r=0;r<inSize;r++){input[r]=[];for(var c=0;c<inSize;c++)input[r][c]=Math.floor(Math.random()*10);}
  for(var r=0;r<outSize;r++){output[r]=[];for(var c=0;c<outSize;c++)output[r][c]=null;}
  var kr=0,kc=0;
  function draw(){
    ctx.clearRect(0,0,w,h);var inX=30,inY=50,outX=inX+(inSize+2)*cellSz,outY=50,kernX=outX,kernY=inY+(outSize+1.5)*cellSz;
    ctx.fillStyle="#e2e8f0";ctx.font="bold 11px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Input",inX+inSize*cellSz/2,35);ctx.fillText("Output",outX+outSize*cellSz/2,35);ctx.fillText("Kernel",kernX+kernSize*cellSz/2,kernY-12);
    for(var r=0;r<inSize;r++)for(var c=0;c<inSize;c++){var x=inX+c*cellSz,y=inY+r*cellSz;var inK=r>=kr&&r<kr+kernSize&&c>=kc&&c<kc+kernSize;ctx.fillStyle=inK?"rgba(251,191,36,0.3)":"#1e293b";ctx.fillRect(x,y,cellSz,cellSz);ctx.strokeStyle="#475569";ctx.strokeRect(x,y,cellSz,cellSz);ctx.fillStyle="#e2e8f0";ctx.font="10px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(input[r][c],x+cellSz/2,y+cellSz/2);}
    ctx.strokeStyle="#fbbf24";ctx.lineWidth=2;ctx.strokeRect(inX+kc*cellSz,inY+kr*cellSz,kernSize*cellSz,kernSize*cellSz);ctx.lineWidth=1;
    for(var r=0;r<kernSize;r++)for(var c=0;c<kernSize;c++){var x=kernX+c*cellSz,y=kernY+r*cellSz;ctx.fillStyle="#334155";ctx.fillRect(x,y,cellSz,cellSz);ctx.strokeStyle="#475569";ctx.strokeRect(x,y,cellSz,cellSz);ctx.fillStyle="#fbbf24";ctx.font="bold 10px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(kernel[r][c],x+cellSz/2,y+cellSz/2);}
    for(var r=0;r<outSize;r++)for(var c=0;c<outSize;c++){var x=outX+c*cellSz,y=outY+r*cellSz;ctx.fillStyle=output[r][c]!==null?(r===kr&&c===kc?"#22c55e":"#1e3a5f"):"#0f172a";ctx.fillRect(x,y,cellSz,cellSz);ctx.strokeStyle="#475569";ctx.strokeRect(x,y,cellSz,cellSz);if(output[r][c]!==null){ctx.fillStyle="#e2e8f0";ctx.font="10px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(output[r][c],x+cellSz/2,y+cellSz/2);}}
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("CNN Convolution \u2014 Kernel slides over input",10,h-10);
  }
  draw();
  function tick(){var sum=0;for(var r=0;r<kernSize;r++)for(var c=0;c<kernSize;c++)sum+=input[kr+r][kc+c]*kernel[r][c];output[kr][kc]=sum;draw();kc++;if(kc>outSize-1){kc=0;kr++;}if(kr>outSize-1)return;vizAnimationId=setTimeout(tick,getDelay(350));}
  vizAnimationId=setTimeout(tick,getDelay(600));
}

// ── Max Pooling ──────────────────────────────────────────────────────────────
function runPooling(canvas, ctx) {
  var w=canvas.width,h=canvas.height,inSize=6,poolSize=2,outSize=inSize/poolSize,cellSz=38;
  var input=[],output=[];
  for(var r=0;r<inSize;r++){input[r]=[];for(var c=0;c<inSize;c++)input[r][c]=Math.floor(Math.random()*20);}
  for(var r=0;r<outSize;r++){output[r]=[];for(var c=0;c<outSize;c++)output[r][c]=null;}
  var pr=0,pc=0;
  function draw(){
    ctx.clearRect(0,0,w,h);var inX=40,inY=50,outX=inX+(inSize+2)*cellSz,outY=50;
    ctx.fillStyle="#e2e8f0";ctx.font="bold 11px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Input (6\u00D76)",inX+inSize*cellSz/2,35);ctx.fillText("Output (3\u00D73)",outX+outSize*cellSz/2,35);
    for(var r=0;r<inSize;r++)for(var c=0;c<inSize;c++){var x=inX+c*cellSz,y=inY+r*cellSz;var inPool=Math.floor(r/poolSize)===pr&&Math.floor(c/poolSize)===pc;var isMax=inPool&&input[r][c]===Math.max(input[pr*poolSize][pc*poolSize],input[pr*poolSize][pc*poolSize+1],input[pr*poolSize+1][pc*poolSize],input[pr*poolSize+1][pc*poolSize+1]);ctx.fillStyle=isMax?"#ef4444":inPool?"rgba(251,191,36,0.3)":"#1e293b";ctx.fillRect(x,y,cellSz,cellSz);ctx.strokeStyle="#475569";ctx.strokeRect(x,y,cellSz,cellSz);ctx.fillStyle="#e2e8f0";ctx.font="10px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(input[r][c],x+cellSz/2,y+cellSz/2);}
    ctx.strokeStyle="#fbbf24";ctx.lineWidth=2;ctx.strokeRect(inX+pc*poolSize*cellSz,inY+pr*poolSize*cellSz,poolSize*cellSz,poolSize*cellSz);ctx.lineWidth=1;
    for(var r=0;r<outSize;r++)for(var c=0;c<outSize;c++){var x=outX+c*cellSz,y=outY+r*cellSz;ctx.fillStyle=output[r][c]!==null?(r===pr&&c===pc?"#22c55e":"#1e3a5f"):"#0f172a";ctx.fillRect(x,y,cellSz,cellSz);ctx.strokeStyle="#475569";ctx.strokeRect(x,y,cellSz,cellSz);if(output[r][c]!==null){ctx.fillStyle="#e2e8f0";ctx.font="bold 11px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(output[r][c],x+cellSz/2,y+cellSz/2);}}
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("Max Pooling (2\u00D72)",10,h-10);
  }
  draw();
  function tick(){var max=-Infinity;for(var dr=0;dr<poolSize;dr++)for(var dc=0;dc<poolSize;dc++)max=Math.max(max,input[pr*poolSize+dr][pc*poolSize+dc]);output[pr][pc]=max;draw();pc++;if(pc>=outSize){pc=0;pr++;}if(pr>=outSize)return;vizAnimationId=setTimeout(tick,getDelay(500));}
  vizAnimationId=setTimeout(tick,getDelay(600));
}

// ── Q-Learning Grid World ────────────────────────────────────────────────────
function runQLearning(canvas, ctx) {
  var w=canvas.width,h=canvas.height,rows=5,cols=5,cellSz=Math.min((w-60)/cols,(h-80)/rows);
  var startX2=(w-cols*cellSz)/2,startY2=40,goalR=rows-1,goalC=cols-1;
  var walls=[[1,1],[2,3],[3,1]];
  function isWall(r,c){for(var i=0;i<walls.length;i++)if(walls[i][0]===r&&walls[i][1]===c)return true;return false;}
  function draw(Q,agentR,agentC,episode,step,epsilon){
    ctx.clearRect(0,0,w,h);
    for(var r=0;r<rows;r++)for(var c=0;c<cols;c++){var x=startX2+c*cellSz,y=startY2+r*cellSz;ctx.fillStyle=isWall(r,c)?"#334155":(r===goalR&&c===goalC)?"rgba(34,197,94,0.3)":"#0f172a";ctx.fillRect(x+1,y+1,cellSz-2,cellSz-2);ctx.strokeStyle="#1e293b";ctx.strokeRect(x,y,cellSz,cellSz);
    if(Q&&!isWall(r,c)){var best=Math.max(Q[r][c][0],Q[r][c][1],Q[r][c][2],Q[r][c][3]);for(var d=0;d<4;d++){if(Q[r][c][d]!==0){ctx.fillStyle=Q[r][c][d]===best?"#22c55e":"#64748b";ctx.font="8px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";var ox=[0,12,0,-12][d],oy=[-12,0,12,0][d];ctx.fillText(Q[r][c][d].toFixed(1),x+cellSz/2+ox,y+cellSz/2+oy);}}}}
    if(agentR!==undefined){var ax=startX2+agentC*cellSz+cellSz/2,ay=startY2+agentR*cellSz+cellSz/2;ctx.beginPath();ctx.arc(ax,ay,cellSz/4,0,Math.PI*2);ctx.fillStyle="#fbbf24";ctx.fill();ctx.strokeStyle="#fff";ctx.stroke();}
    ctx.fillStyle="#22c55e";ctx.font="bold 12px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText("G",startX2+goalC*cellSz+cellSz/2,startY2+goalR*cellSz+cellSz/2);
    walls.forEach(function(ww){ctx.fillStyle="#94a3b8";ctx.font="bold 10px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText("W",startX2+ww[1]*cellSz+cellSz/2,startY2+ww[0]*cellSz+cellSz/2);});
    ctx.fillStyle="#e2e8f0";ctx.font="11px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("Q-Learning \u2014 Ep "+(episode||0)+", Step "+(step||0)+", \u03B5="+(epsilon||0).toFixed(2),10,h-10);
  }
  draw();
  setVizMouseHandler(function(e){
    if(e.type!=='click')return;var col=Math.floor((e.x-startX2)/cellSz),row=Math.floor((e.y-startY2)/cellSz);
    if(row<0||row>=rows||col<0||col>=cols)return;if(row===0&&col===0)return;if(row===goalR&&col===goalC)return;
    var idx=-1;for(var i=0;i<walls.length;i++)if(walls[i][0]===row&&walls[i][1]===col){idx=i;break;}
    if(idx>=0)walls.splice(idx,1);else walls.push([row,col]);draw();
  });
  vizSetupState={run:function(){
    setVizMouseHandler(null);
    var lrEl=document.getElementById('viz-ql-lr'),gammaEl=document.getElementById('viz-ql-gamma'),epsEl=document.getElementById('viz-ql-eps');
    var lr=lrEl?parseFloat(lrEl.value):0.3,gamma=gammaEl?parseFloat(gammaEl.value):0.9;
    var epsilon=epsEl?parseFloat(epsEl.value):0.5;
    // BFS reachability check
    var visited2=[];for(var r=0;r<rows;r++){visited2[r]=[];for(var c=0;c<cols;c++)visited2[r][c]=false;}
    var queue2=[[0,0]];visited2[0][0]=true;
    while(queue2.length){var pos=queue2.shift();if(pos[0]===goalR&&pos[1]===goalC)break;var dd=[[0,1],[1,0],[0,-1],[-1,0]];for(var i=0;i<dd.length;i++){var nr=pos[0]+dd[i][0],nc=pos[1]+dd[i][1];if(nr>=0&&nr<rows&&nc>=0&&nc<cols&&!visited2[nr][nc]&&!isWall(nr,nc)){visited2[nr][nc]=true;queue2.push([nr,nc]);}}}
    if(!visited2[goalR][goalC]){draw();ctx.fillStyle='#fca5a5';ctx.font='bold 16px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('Goal unreachable!',w/2,h/2);return;}
    var dirs=[[-1,0],[0,1],[1,0],[0,-1]];
    var Q=[];for(var r=0;r<rows;r++){Q[r]=[];for(var c=0;c<cols;c++)Q[r][c]=[0,0,0,0];}
    var agentR=0,agentC=0,episode=0,step=0;
    function reward(r,c){return r===goalR&&c===goalC?10:isWall(r,c)?-5:-0.1;}
    function tick(){
      if(episode>30){draw(Q,agentR,agentC,episode,step,epsilon);ctx.fillStyle="#22c55e";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Training complete!",w/2,25);return;}
      var action;if(Math.random()<epsilon)action=Math.floor(Math.random()*4);else{var maxQ=-Infinity,bestA=0;for(var a=0;a<4;a++)if(Q[agentR][agentC][a]>maxQ){maxQ=Q[agentR][agentC][a];bestA=a;}action=bestA;}
      var nr=agentR+dirs[action][0],nc=agentC+dirs[action][1];
      var validR=Math.max(0,Math.min(rows-1,nr)),validC=Math.max(0,Math.min(cols-1,nc));
      var nextR=isWall(validR,validC)?agentR:validR,nextC=isWall(validR,validC)?agentC:validC;
      var r=reward(nextR,nextC);var maxNQ=Math.max(Q[nextR][nextC][0],Q[nextR][nextC][1],Q[nextR][nextC][2],Q[nextR][nextC][3]);
      Q[agentR][agentC][action]+=lr*(r+gamma*maxNQ-Q[agentR][agentC][action]);
      agentR=nextR;agentC=nextC;step++;draw(Q,agentR,agentC,episode,step,epsilon);
      if(agentR===goalR&&agentC===goalC||step>50){agentR=0;agentC=0;episode++;step=0;epsilon*=0.95;}
      vizAnimationId=setTimeout(tick,getDelay(60));
    }
    vizAnimationId=setTimeout(tick,300);
  }};
}

// ── Bayesian Network ─────────────────────────────────────────────────────────
function runBayesNet(canvas, ctx) {
  var w=canvas.width,h=canvas.height;
  var bnNodes=[{id:"Rain",x:w*0.3,y:60,prob:0.3,active:false},{id:"Sprinkler",x:w*0.7,y:60,prob:0.4,active:false},{id:"Wet Grass",x:w*0.5,y:180,prob:0,active:false},{id:"Slippery",x:w*0.5,y:300,prob:0,active:false}];
  var edges=[["Rain","Wet Grass"],["Sprinkler","Wet Grass"],["Wet Grass","Slippery"]];
  var nodeMap={};bnNodes.forEach(function(n){nodeMap[n.id]=n;});
  function pWet(rain,sprink){if(rain&&sprink)return 0.99;if(rain)return 0.9;if(sprink)return 0.8;return 0.05;}
  var steps=[],rainVal=Math.random()<0.3,sprinkVal=Math.random()<0.4;
  steps.push(function(){nodeMap["Rain"].active=true;nodeMap["Rain"].prob=rainVal?1:0;});
  steps.push(function(){nodeMap["Sprinkler"].active=true;nodeMap["Sprinkler"].prob=sprinkVal?1:0;});
  var wetProb=pWet(rainVal,sprinkVal),wetVal=Math.random()<wetProb;
  steps.push(function(){nodeMap["Wet Grass"].active=true;nodeMap["Wet Grass"].prob=wetProb;});
  steps.push(function(){nodeMap["Slippery"].active=true;nodeMap["Slippery"].prob=wetVal?0.7:0.1;});
  function draw(){
    ctx.clearRect(0,0,w,h);
    edges.forEach(function(e){var f=nodeMap[e[0]],t=nodeMap[e[1]];ctx.beginPath();ctx.moveTo(f.x,f.y+22);ctx.lineTo(t.x,t.y-22);ctx.strokeStyle=f.active&&t.active?"#22c55e":"#334155";ctx.lineWidth=f.active&&t.active?2:1;ctx.stroke();ctx.lineWidth=1;});
    bnNodes.forEach(function(n){ctx.beginPath();ctx.ellipse(n.x,n.y,55,25,0,0,Math.PI*2);ctx.fillStyle=n.active?"rgba(99,102,241,0.3)":"#1e293b";ctx.fill();ctx.strokeStyle=n.active?"#6366f1":"#475569";ctx.lineWidth=n.active?2:1;ctx.stroke();ctx.lineWidth=1;ctx.fillStyle="#e2e8f0";ctx.font="bold 11px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(n.id,n.x,n.y-6);ctx.fillStyle=n.active?"#22c55e":"#64748b";ctx.font="10px Inter,sans-serif";ctx.fillText(n.active?"P="+n.prob.toFixed(2):"\u2014",n.x,n.y+10);});
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("Bayesian Network \u2014 Forward sampling",10,h-10);
  }
  draw();var si=0;
  function tick(){if(si>=steps.length)return;steps[si]();draw();si++;vizAnimationId=setTimeout(tick,getDelay(800));}
  vizAnimationId=setTimeout(tick,500);
}

// ── Self-Attention Mechanism ─────────────────────────────────────────────────
function runAttention(canvas, ctx) {
  var w=canvas.width,h=canvas.height,tokens=["The","cat","sat","on","the","mat"],n=tokens.length;
  var raw=[],attn=[];
  for(var i=0;i<n;i++){raw[i]=[];for(var j=0;j<n;j++)raw[i][j]=Math.random()*2-0.5;}
  for(var i=0;i<n;i++){var exps=[],s=0;for(var j=0;j<n;j++){exps[j]=Math.exp(raw[i][j]);s+=exps[j];}attn[i]=exps.map(function(e){return e/s;});}
  var tokenW=70,tokenH=30,matCellSz=36,tokY=40,matY=tokY+tokenH+50;
  var tokStartX=(w-n*tokenW)/2,matStartX=(w-n*matCellSz)/2;
  var revealRow=0,revealCol=-1,phase="tokens";
  function draw(){
    ctx.clearRect(0,0,w,h);
    tokens.forEach(function(t,i){var x=tokStartX+i*tokenW;ctx.fillStyle=phase!=="tokens"&&revealRow===i?"#fbbf24":"#1e293b";ctx.fillRect(x+2,tokY,tokenW-4,tokenH);ctx.strokeStyle="#6366f1";ctx.strokeRect(x+2,tokY,tokenW-4,tokenH);ctx.fillStyle="#e2e8f0";ctx.font="bold 11px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(t,x+tokenW/2,tokY+tokenH/2);});
    if(phase!=="tokens"){
      tokens.forEach(function(t,i){ctx.fillStyle="#94a3b8";ctx.font="9px Inter,sans-serif";ctx.textAlign="right";ctx.textBaseline="middle";ctx.fillText(t,matStartX-8,matY+i*matCellSz+matCellSz/2);});
      tokens.forEach(function(t,i){ctx.fillStyle="#94a3b8";ctx.font="9px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="bottom";ctx.fillText(t,matStartX+i*matCellSz+matCellSz/2,matY-4);});
      for(var r=0;r<n;r++)for(var c=0;c<n;c++){if(r>revealRow||(r===revealRow&&c>revealCol))continue;var x=matStartX+c*matCellSz,y=matY+r*matCellSz;var v=attn[r][c];ctx.fillStyle="rgba(99,102,241,"+v+")";ctx.fillRect(x+1,y+1,matCellSz-2,matCellSz-2);ctx.strokeStyle="#334155";ctx.strokeRect(x,y,matCellSz,matCellSz);ctx.fillStyle=v>0.3?"#fff":"#94a3b8";ctx.font="9px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";ctx.fillText(v.toFixed(2),x+matCellSz/2,y+matCellSz/2);}
      if(revealRow<n){tokens.forEach(function(_,c){if(revealRow*n+c>revealRow*n+revealCol)return;var v=attn[revealRow][c];ctx.beginPath();ctx.moveTo(tokStartX+revealRow*tokenW+tokenW/2,tokY+tokenH);ctx.lineTo(matStartX+c*matCellSz+matCellSz/2,matY+revealRow*matCellSz);ctx.strokeStyle="rgba(251,191,36,"+v+")";ctx.lineWidth=v*4+0.5;ctx.stroke();ctx.lineWidth=1;});}
    }
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("Self-Attention \u2014 Softmax(QK^T/\u221Ad) \u00D7 V",10,h-10);
  }
  draw();
  function tick(){if(phase==="tokens"){phase="weights";revealRow=0;revealCol=-1;draw();vizAnimationId=setTimeout(tick,getDelay(300));return;}revealCol++;if(revealCol>=n){revealCol=0;revealRow++;if(revealRow>=n){draw();return;}}draw();vizAnimationId=setTimeout(tick,getDelay(120));}
  vizAnimationId=setTimeout(tick,getDelay(600));
}

// ── Collaborative Filtering ──────────────────────────────────────────────────
function runCollabFilter(canvas, ctx) {
  var w=canvas.width,h=canvas.height;
  var users=["Alice","Bob","Carol","Dave","Eve"],items=["Movie A","Movie B","Movie C","Movie D","Movie E"];
  var ratings=[[5,4,null,1,2],[4,null,3,1,1],[null,3,5,null,2],[1,1,null,5,4],[2,null,2,4,null]];
  var cellW=64,cellH=32,sX=80,sY=60,targetR=0,targetC=2;
  function draw(highlightSim,showPrediction,sims,bestUser,predicted){
    ctx.clearRect(0,0,w,h);ctx.fillStyle="#94a3b8";ctx.font="bold 9px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";
    items.forEach(function(it,i){ctx.fillText(it,sX+i*cellW+cellW/2,sY-12);});ctx.textAlign="right";users.forEach(function(u,i){ctx.fillText(u,sX-8,sY+i*cellH+cellH/2);});
    for(var r=0;r<users.length;r++)for(var c=0;c<items.length;c++){var x=sX+c*cellW,y=sY+r*cellH;var val=ratings[r][c];var isT=r===targetR&&c===targetC;var isH=r===highlightSim&&c!==targetC&&val!==null;var isU=r===targetR&&val!==null;
    ctx.fillStyle=isT?(showPrediction?"#22c55e":"#fbbf24"):isH?"rgba(34,197,94,0.3)":isU?"rgba(99,102,241,0.2)":val!==null?"#1e293b":"#0f172a";ctx.fillRect(x+1,y+1,cellW-2,cellH-2);ctx.strokeStyle="#334155";ctx.strokeRect(x,y,cellW,cellH);ctx.fillStyle=isT?"#0f172a":val!==null?"#e2e8f0":"#334155";ctx.font="11px Inter,sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";
    if(isT&&showPrediction)ctx.fillText(predicted+"\u2605",x+cellW/2,y+cellH/2);else if(val!==null)ctx.fillText(val+"\u2605",x+cellW/2,y+cellH/2);else ctx.fillText("?",x+cellW/2,y+cellH/2);}
    if(highlightSim>=0&&sims){var sx2=sX+items.length*cellW+20;ctx.fillStyle="#e2e8f0";ctx.font="bold 10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("Similarity",sx2,sY-5);users.forEach(function(u,i){if(i===targetR)return;ctx.fillStyle=i===highlightSim?"#22c55e":"#94a3b8";ctx.font="10px Inter,sans-serif";ctx.fillText(u+": "+sims[i].toFixed(2),sx2,sY+i*cellH+cellH/2);});}
    ctx.fillStyle="#64748b";ctx.font="10px Inter,sans-serif";ctx.textAlign="left";ctx.textBaseline="alphabetic";ctx.fillText("Collab. Filtering \u2014 Click cells to edit, then Run",10,h-10);
  }
  draw(-1,false);
  setVizMouseHandler(function(e){
    if(e.type!=='click')return;var col=Math.floor((e.x-sX)/cellW),row=Math.floor((e.y-sY)/cellH);
    if(row<0||row>=users.length||col<0||col>=items.length)return;if(row===targetR&&col===targetC)return;
    var cur=ratings[row][col];var val=prompt('Rating (1-5) or empty to clear:',cur!==null?cur:'');
    if(val===null)return;if(val.trim()==='')ratings[row][col]=null;else{var n=parseInt(val);if(n>=1&&n<=5)ratings[row][col]=n;}draw(-1,false);
  });
  vizSetupState={run:function(){
    setVizMouseHandler(null);
    function cosineSim(u1,u2){var dot=0,n1=0,n2=0;for(var i=0;i<items.length;i++){if(ratings[u1][i]!==null&&ratings[u2][i]!==null){dot+=ratings[u1][i]*ratings[u2][i];n1+=ratings[u1][i]*ratings[u1][i];n2+=ratings[u2][i]*ratings[u2][i];}}return n1&&n2?dot/Math.sqrt(n1*n2):0;}
    var sims=users.map(function(_,i){return i===targetR?0:cosineSim(targetR,i);});
    var validUsers=[];for(var i=0;i<sims.length;i++){if(i!==targetR&&sims[i]>0&&ratings[i][targetC]!==null)validUsers.push(i);}
    if(validUsers.length===0){draw(-1,false);ctx.fillStyle='#fca5a5';ctx.font='bold 14px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('No overlapping ratings \u2014 cannot compute!',w/2,h/2);return;}
    var bestUser=validUsers[0];for(var i=1;i<validUsers.length;i++)if(sims[validUsers[i]]>sims[bestUser])bestUser=validUsers[i];
    var predicted=ratings[bestUser][targetC];var step2=0,highlightSim=-1;
    function tick(){
      step2++;
      if(step2<=4){highlightSim=step2>=targetR+1?step2:step2;if(highlightSim>=users.length)highlightSim=users.length-1;if(highlightSim===targetR)highlightSim++;draw(highlightSim,false,sims);vizAnimationId=setTimeout(tick,getDelay(800));}
      else if(step2===5){highlightSim=bestUser;draw(highlightSim,false,sims);vizAnimationId=setTimeout(tick,getDelay(800));}
      else if(step2===6){draw(bestUser,true,sims,bestUser,predicted);ctx.fillStyle="#22c55e";ctx.font="bold 14px Inter,sans-serif";ctx.textAlign="center";ctx.fillText("Predicted: "+predicted+"\u2605 (from "+users[bestUser]+", sim="+sims[bestUser].toFixed(2)+")",w/2,h-30);return;}
    }
    vizAnimationId=setTimeout(tick,500);
  }};
}


// ══════════════════════════════════════════════════════════════════════════════
// ── Feature: SM-2 Flashcard System ──────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

function setFcTab(tab) {
  currentFcTab = tab;
  document.querySelectorAll(".fc-tab").forEach(t => t.classList.toggle("active", t.dataset.tab === tab));
  if (tab === "due") {
    loadDueFlashcards();
  } else if (tab === "all") {
    loadAllFlashcards();
  } else {
    // "new" tab: show generate prompt
    flashcards = [];
    flashcardIndex = 0;
    const area = document.getElementById("flashcard-area");
    area.innerHTML = '<p class="text-sm text-slate-500 text-center py-8">Click "Generate New" to create flashcards from your lecture slides.</p>';
  }
}

async function loadDueFlashcards() {
  try {
    const res = await fetch("/api/flashcards/due");
    const data = await res.json();
    document.getElementById("fc-tab-due-count").textContent = data.due_count > 0 ? `(${data.due_count})` : "";
    if (data.cards.length === 0) {
      document.getElementById("flashcard-area").innerHTML = '<p class="text-sm text-slate-500 text-center py-8">No cards due for review today. Generate new cards or check back later!</p>';
      return;
    }
    flashcards = data.cards.map(c => ({ ...c, score: 0, seen: 0 }));
    flashcardIndex = 0;
    fcStats = { known: 0, unknown: 0, total: flashcards.length };
    renderFlashcardDeck();
  } catch (e) {
    console.warn("Failed to load due cards:", e);
  }
}

async function loadAllFlashcards() {
  try {
    const res = await fetch("/api/flashcards/all");
    const data = await res.json();
    if (data.cards.length === 0) {
      document.getElementById("flashcard-area").innerHTML = '<p class="text-sm text-slate-500 text-center py-8">No saved flashcards yet. Generate some first!</p>';
      return;
    }
    flashcards = data.cards.map(c => ({ ...c, score: 0, seen: 0 }));
    flashcardIndex = 0;
    fcStats = { known: 0, unknown: 0, total: flashcards.length };
    renderFlashcardDeck();
  } catch (e) {
    console.warn("Failed to load all cards:", e);
  }
}

async function rateSM2(cardId, quality) {
  try {
    const res = await fetch("/api/flashcards/review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ card_id: cardId, quality }),
    });
    const data = await res.json();
    if (data.success) {
      // Show next review info
      const container = document.getElementById("flashcard-area");
      const info = document.createElement("div");
      info.className = "fc-next-review";
      info.textContent = `Next review: in ${data.interval} day${data.interval > 1 ? "s" : ""}`;
      const actions = container.querySelector(".fc-actions");
      if (actions) actions.insertAdjacentElement("afterend", info);

      // Move to next card after short delay
      if (quality >= 3) fcStats.known++;
      else fcStats.unknown++;
      setTimeout(() => {
        flashcardIndex++;
        renderFlashcardDeck();
        updateDueBadge();
      }, 800);
    }
  } catch (e) {
    console.warn("SM-2 review failed:", e);
  }
}

async function updateDueBadge() {
  try {
    const res = await fetch("/api/flashcards/due-count");
    const data = await res.json();
    const badge = document.getElementById("fc-due-badge");
    if (data.due_count > 0) {
      badge.textContent = data.due_count;
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  } catch (e) { /* ignore */ }
}


// ══════════════════════════════════════════════════════════════════════════════
// ── Feature: Adaptive Difficulty (Mode B) ───────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

function showDifficultyBadge(difficulty) {
  const badge = document.getElementById("difficulty-badge");
  badge.className = "text-[10px] font-bold px-2 py-1 rounded-full diff-" + difficulty;
  badge.textContent = difficulty.charAt(0).toUpperCase() + difficulty.slice(1);
  badge.classList.remove("hidden");
}

function flashDifficultyChange(newDiff) {
  if (newDiff === currentDifficulty) return;
  const increased = (newDiff === "hard" || (newDiff === "medium" && currentDifficulty === "easy"));
  currentDifficulty = newDiff;
  showDifficultyBadge(newDiff);
  const msg = document.createElement("div");
  msg.className = "diff-flash " + (increased ? "diff-hard" : "diff-easy");
  msg.textContent = increased ? "Difficulty increased!" : "Difficulty adjusted";
  document.body.appendChild(msg);
  setTimeout(() => msg.remove(), 2500);
}


// ══════════════════════════════════════════════════════════════════════════════
// ── Feature: Concept Map ────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

let conceptData = null;
let conceptNodes = [];
let conceptAnimFrame = null;

const WEEK_COLORS = [
  "#16a34a", "#15803d", "#22c55e", "#059669", "#0d9488",
  "#0891b2", "#2563eb", "#7c3aed", "#9333ea", "#c026d3",
  "#e11d48", "#ea580c"
];

async function initConceptMap() {
  if (conceptData && conceptNodes.length) {
    drawConceptMap();
    return;
  }
  try {
    const res = await fetch("/api/concepts");
    conceptData = await res.json();
    layoutConceptGraph();
    drawConceptMap();
    setupConceptInteraction();
  } catch (e) {
    console.warn("Failed to load concept graph:", e);
  }
}

function layoutConceptGraph() {
  if (!conceptData) return;
  const canvas = document.getElementById("concept-canvas");
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * window.devicePixelRatio;
  canvas.height = rect.height * window.devicePixelRatio;
  const w = canvas.width, h = canvas.height;

  // Simple force-directed layout with initial positions by week
  const nodes = conceptData.nodes.map((n, i) => {
    const weekGroup = n.week - 1;
    const col = weekGroup % 4;
    const row = Math.floor(weekGroup / 4);
    return {
      ...n,
      x: (col + 0.5) * (w / 4) + (Math.random() - 0.5) * 80,
      y: (row + 0.5) * (h / 3) + (Math.random() - 0.5) * 60,
      vx: 0, vy: 0,
      color: WEEK_COLORS[(n.week - 1) % WEEK_COLORS.length],
    };
  });

  const nodeMap = {};
  nodes.forEach(n => nodeMap[n.id] = n);

  // Simple force simulation (30 iterations)
  for (let iter = 0; iter < 40; iter++) {
    // Repulsion
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        let dx = nodes[j].x - nodes[i].x;
        let dy = nodes[j].y - nodes[i].y;
        let dist = Math.sqrt(dx * dx + dy * dy) || 1;
        let force = 5000 / (dist * dist);
        let fx = (dx / dist) * force;
        let fy = (dy / dist) * force;
        nodes[i].vx -= fx;
        nodes[i].vy -= fy;
        nodes[j].vx += fx;
        nodes[j].vy += fy;
      }
    }
    // Attraction along edges
    conceptData.edges.forEach(e => {
      const a = nodeMap[e.from], b = nodeMap[e.to];
      if (!a || !b) return;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let dist = Math.sqrt(dx * dx + dy * dy) || 1;
      let force = (dist - 120) * 0.05;
      let fx = (dx / dist) * force;
      let fy = (dy / dist) * force;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    });
    // Apply velocity with damping
    nodes.forEach(n => {
      n.x += n.vx * 0.3;
      n.y += n.vy * 0.3;
      n.vx *= 0.7;
      n.vy *= 0.7;
      // Keep in bounds
      n.x = Math.max(60, Math.min(w - 60, n.x));
      n.y = Math.max(40, Math.min(h - 40, n.y));
    });
  }

  conceptNodes = nodes;
}

function drawConceptMap() {
  const canvas = document.getElementById("concept-canvas");
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const nodeMap = {};
  conceptNodes.forEach(n => nodeMap[n.id] = n);

  // Draw edges
  conceptData.edges.forEach(e => {
    const a = nodeMap[e.from], b = nodeMap[e.to];
    if (!a || !b) return;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = "rgba(100, 116, 139, 0.3)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Arrow head
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const dist = Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
    const arrowX = a.x + (b.x - a.x) * 0.7;
    const arrowY = a.y + (b.y - a.y) * 0.7;
    ctx.beginPath();
    ctx.moveTo(arrowX, arrowY);
    ctx.lineTo(arrowX - 8 * Math.cos(angle - 0.4), arrowY - 8 * Math.sin(angle - 0.4));
    ctx.lineTo(arrowX - 8 * Math.cos(angle + 0.4), arrowY - 8 * Math.sin(angle + 0.4));
    ctx.closePath();
    ctx.fillStyle = "rgba(100, 116, 139, 0.4)";
    ctx.fill();
  });

  // Draw nodes
  conceptNodes.forEach(n => {
    const r = 28;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fillStyle = n.color + "33";
    ctx.fill();
    ctx.strokeStyle = n.color;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Label
    ctx.fillStyle = "#e2e8f0";
    ctx.font = `bold ${10 * dpr / 2}px Inter, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const label = n.label.length > 12 ? n.label.substring(0, 11) + ".." : n.label;
    ctx.fillText(label, n.x, n.y);

    // Week badge
    ctx.fillStyle = n.color;
    ctx.font = `bold ${7 * dpr / 2}px Inter, sans-serif`;
    ctx.fillText("W" + n.week, n.x, n.y + r + 10);
  });
}

function setupConceptInteraction() {
  const canvas = document.getElementById("concept-canvas");
  const tooltip = document.getElementById("concept-tooltip");

  canvas.addEventListener("click", (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);

    let clicked = null;
    for (const n of conceptNodes) {
      const dx = n.x - x, dy = n.y - y;
      if (Math.sqrt(dx * dx + dy * dy) < 30) {
        clicked = n;
        break;
      }
    }

    if (clicked) {
      document.getElementById("ct-title").textContent = clicked.label;
      document.getElementById("ct-week").textContent = "Week " + clicked.week;
      const points = document.getElementById("ct-points");
      points.innerHTML = clicked.key_points.map(p => `<li>${p}</li>`).join("");
      tooltip.style.left = Math.min(e.clientX - canvas.getBoundingClientRect().left, canvas.getBoundingClientRect().width - 200) + "px";
      tooltip.style.top = (e.clientY - canvas.getBoundingClientRect().top + 15) + "px";
      tooltip.classList.remove("hidden");
    } else {
      tooltip.classList.add("hidden");
    }
  });
}


// ══════════════════════════════════════════════════════════════════════════════
// ── Feature: Code Playground ────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

let codeExercises = [];
let currentExerciseId = "";

async function loadExercises() {
  if (codeExercises.length) return;
  try {
    const res = await fetch("/api/code/exercises");
    const data = await res.json();
    codeExercises = data.exercises || [];
    const sel = document.getElementById("exercise-selector");
    sel.innerHTML = '<option value="">Select exercise...</option>';
    codeExercises.forEach(ex => {
      const opt = document.createElement("option");
      opt.value = ex.id;
      opt.textContent = `W${ex.week}: ${ex.title}`;
      sel.appendChild(opt);
    });
  } catch (e) {
    console.warn("Failed to load exercises:", e);
  }
}

function loadExercise(id) {
  const ex = codeExercises.find(e => e.id === id);
  if (!ex) return;
  currentExerciseId = id;
  document.getElementById("code-editor").value = ex.starter;
  document.getElementById("exercise-desc").textContent = ex.description;
  document.getElementById("exercise-desc").classList.remove("hidden");
  document.getElementById("code-output").innerHTML = '<span class="text-slate-500">Click Run to execute...</span>';
  document.getElementById("code-hint-area").classList.add("hidden");
}

function runCode() {
  const code = document.getElementById("code-editor").value;
  const output = document.getElementById("code-output");
  output.innerHTML = "";

  if (typeof Sk === "undefined") {
    output.innerHTML = '<span class="text-red-400">Skulpt not loaded. Check your internet connection.</span>';
    return;
  }

  let outputText = "";
  Sk.configure({
    output: function(text) {
      outputText += text;
    },
    read: function(x) {
      if (Sk.builtinFiles === undefined || Sk.builtinFiles["files"][x] === undefined) {
        throw "File not found: '" + x + "'";
      }
      return Sk.builtinFiles["files"][x];
    },
  });

  Sk.misceval.asyncToPromise(function() {
    return Sk.importMainWithBody("<stdin>", false, code, true);
  }).then(function() {
    output.innerHTML = '<span class="text-green-400">' + escapeHtml(outputText) + '</span>';
  }).catch(function(err) {
    const errStr = err.toString();
    output.innerHTML = '<span class="text-green-400">' + escapeHtml(outputText) + '</span>'
      + '<span class="text-red-400">\n' + escapeHtml(errStr) + '</span>';
  });
}

async function getCodeHint() {
  const code = document.getElementById("code-editor").value;
  const output = document.getElementById("code-output").textContent;
  const hintArea = document.getElementById("code-hint-area");
  const hintText = document.getElementById("code-hint-text");

  hintText.textContent = "Thinking...";
  hintArea.classList.remove("hidden");

  try {
    const res = await fetch("/api/code/hint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: code,
        error: output.includes("Error") ? output : "",
        exercise_id: currentExerciseId,
        model: currentModel || undefined,
      }),
    });
    const data = await res.json();
    hintText.innerHTML = renderMarkdown(data.hint || "No hint available.");
  } catch (e) {
    hintText.textContent = "Failed to get hint.";
  }
}


// ══════════════════════════════════════════════════════════════════════════════
// ── Feature: Progress Dashboard ─────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

const WEEK_TOPICS = [
  { week: 1, name: "Intro to AI" },
  { week: 2, name: "Search" },
  { week: 3, name: "RL & Agents" },
  { week: 4, name: "Logic" },
  { week: 5, name: "CSP" },
  { week: 6, name: "ML Basics" },
  { week: 7, name: "ML Advanced" },
  { week: 8, name: "Neural Nets" },
  { week: 9, name: "Deep Learning" },
  { week: 10, name: "NLP" },
  { week: 11, name: "Ethics" },
  { week: 12, name: "Advanced" },
];

const MODE_NAMES = { A: "Socratic", B: "Exam Sim", C: "Roast", D: "Council", E: "Visual" };
const EVENT_ICONS = { quiz_attempt: "\uD83D\uDCDD", flashcard_review: "\uD83C\uDFB4", chat_message: "\uD83D\uDCAC", code_run: "\uD83D\uDCBB" };

async function loadProgressData() {
  try {
    const [sumRes, recentRes] = await Promise.all([
      fetch("/api/progress/summary"),
      fetch("/api/progress/recent"),
    ]);
    const summary = await sumRes.json();
    const recent = await recentRes.json();

    // Stat cards
    document.getElementById("ps-questions").textContent = summary.quiz_count || 0;
    document.getElementById("ps-accuracy").textContent = (summary.quiz_accuracy || 0) + "%";
    document.getElementById("ps-mastery").textContent = (summary.flashcard_mastery || 0) + "%";
    document.getElementById("ps-streak").textContent = summary.streak || 0;

    // Topic heatmap
    const heatmap = document.getElementById("topic-heatmap");
    heatmap.innerHTML = WEEK_TOPICS.map(t => {
      const active = (summary.topics_studied || []).some(s => s && s.toLowerCase().includes("week " + t.week));
      return `<div class="topic-cell ${active ? 'active' : ''}">
        <div class="topic-week">Week ${t.week}</div>
        <div class="topic-name">${t.name}</div>
      </div>`;
    }).join("");

    // Mode usage bars
    const modeUsage = document.getElementById("mode-usage-bars");
    const modes = summary.messages_by_mode || {};
    const maxCount = Math.max(1, ...Object.values(modes));
    modeUsage.innerHTML = Object.entries(MODE_NAMES).map(([k, name]) => {
      const cnt = modes[k] || 0;
      const pct = (cnt / maxCount) * 100;
      return `<div class="mode-bar">
        <div class="mode-bar-label">${name}</div>
        <div class="mode-bar-track"><div class="mode-bar-fill" style="width:${pct}%"></div></div>
        <div class="mode-bar-count">${cnt}</div>
      </div>`;
    }).join("");

    // Recent activity
    const activityEl = document.getElementById("recent-activity");
    const events = recent.events || [];
    if (events.length === 0) {
      activityEl.innerHTML = '<p class="text-xs text-slate-500">No activity yet. Start learning!</p>';
    } else {
      activityEl.innerHTML = events.slice(0, 20).map(ev => {
        const icon = EVENT_ICONS[ev.event_type] || "\u2022";
        const scoreClass = ev.score !== null ? (ev.score >= 0.5 ? "pass" : "fail") : "";
        const scoreText = ev.score !== null ? (ev.score >= 0.5 ? "Correct" : "Wrong") : "";
        const time = ev.timestamp ? new Date(ev.timestamp).toLocaleString() : "";
        let desc = ev.event_type.replace(/_/g, " ");
        if (ev.topic) desc += " - " + ev.topic;
        return `<div class="activity-item">
          <span class="activity-icon">${icon}</span>
          <span class="activity-text">${desc}</span>
          ${scoreText ? `<span class="activity-score ${scoreClass}">${scoreText}</span>` : ""}
          <span class="activity-time">${time}</span>
        </div>`;
      }).join("");
    }
  } catch (e) {
    console.warn("Failed to load progress:", e);
  }
}


// ══════════════════════════════════════════════════════════════════════════════
// ── Feature: Export & Share ──────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

let currentExportContext = "chat"; // "chat" | "flashcards" | "progress"

function toggleExportMenu() {
  const menu = document.getElementById("export-menu");
  menu.classList.toggle("hidden");
}

// Close export menu when clicking outside
document.addEventListener("click", (e) => {
  const menu = document.getElementById("export-menu");
  const btn = document.getElementById("btn-export");
  if (menu && btn && !menu.contains(e.target) && !btn.contains(e.target)) {
    menu.classList.add("hidden");
  }
});

async function exportData(format) {
  document.getElementById("export-menu").classList.add("hidden");

  // Determine what to export based on current page
  const progressVisible = !document.getElementById("progress-page").classList.contains("hidden");
  const flashcardVisible = !document.getElementById("flashcard-page").classList.contains("hidden");

  let url, body;
  if (progressVisible) {
    url = "/api/export/progress";
    body = {};
  } else if (flashcardVisible) {
    url = "/api/export/flashcards";
    body = {};
  } else {
    url = "/api/export/chat";
    body = { mode: currentMode, format };
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (format === "pdf" && res.headers.get("content-type")?.includes("pdf")) {
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `comp4431_export_${Date.now()}.pdf`;
      a.click();
      URL.revokeObjectURL(a.href);
    } else {
      const data = await res.json();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `comp4431_export_${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    }
  } catch (e) {
    alert("Export failed. Try again.");
  }
}

async function exportFlashcards() {
  try {
    const res = await fetch("/api/export/flashcards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const data = await res.json();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `flashcards_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    alert("Export failed.");
  }
}

async function exportProgress() {
  try {
    const res = await fetch("/api/export/progress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const data = await res.json();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `progress_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    alert("Export failed.");
  }
}

// ── Tunnel Popup ────────────────────────────────────────────────────────────
function closeTunnelPopup() {
  document.getElementById('tunnel-popup').classList.add('hidden');
}
