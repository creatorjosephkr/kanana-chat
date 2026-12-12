(() => {
  const API_BASE = window.KANANA_API_BASE || "";
  const SESSION_ID = "local-" + Math.random().toString(36).slice(2, 10);

  // 3D Bear Character renderer (states: idle | listening | thinking)
  function bearSVG(mood = "idle", size = 34) {
    const badge =
      mood === "listening"
        ? `<span class="bear-mood-badge">🎧</span>`
        : mood === "thinking"
        ? `<span class="bear-mood-badge">💭</span>`
        : "";
    return `
      <div class="bear-3d-wrap mood-${mood}" style="width:${size}px;height:${size}px;">
        <img src="bear-3d.png" alt="카나나곰" class="bear-3d-img" />
        ${badge}
      </div>
    `;
  }

  // DOM Elements
  const setupOverlay = document.getElementById("setupOverlay");
  const setupBear = document.getElementById("setupBear");
  const setupTitle = document.getElementById("setupTitle");
  const setupMessage = document.getElementById("setupMessage");
  const setupProgressBar = document.getElementById("setupProgressBar");
  const setupSub = document.getElementById("setupSub");

  const headerBear = document.getElementById("headerBear");
  const statusDot = document.getElementById("statusDot");
  const headerBotName = document.getElementById("headerBotName");
  const devicePill = document.getElementById("devicePill");
  const headerSubtitle = document.getElementById("headerSubtitle");

  const chatBody = document.getElementById("chatBody");
  const dropHint = document.getElementById("dropHint");

  const attachmentBar = document.getElementById("attachmentBar");
  const imageChip = document.getElementById("imageChip");
  const imagePreview = document.getElementById("imagePreview");
  const removeImageBtn = document.getElementById("removeImageBtn");
  const audioChip = document.getElementById("audioChip");
  const audioDurationLabel = document.getElementById("audioDurationLabel");
  const removeAudioBtn = document.getElementById("removeAudioBtn");

  const attachBtn = document.getElementById("attachBtn");
  const imageInput = document.getElementById("imageInput");
  const textInput = document.getElementById("textInput");
  const micBtn = document.getElementById("micBtn");
  const sendBtn = document.getElementById("sendBtn");
  const recordingBanner = document.getElementById("recordingBanner");
  const recTimer = document.getElementById("recTimer");

  const resetBtn = document.getElementById("resetBtn");
  const copyChatBtn = document.getElementById("copyChatBtn");
  const downloadChatBtn = document.getElementById("downloadChatBtn");
  const toastEl = document.getElementById("toast");
  const sponsorBtn = document.getElementById("sponsorBtn");
  const sponsorModal = document.getElementById("sponsorModal");
  const closeSponsorBtn = document.getElementById("closeSponsorBtn");
  const settingsBtn = document.getElementById("settingsBtn");
  const profileModal = document.getElementById("profileModal");
  const modalBear = document.getElementById("modalBear");
  const closeModalBtn = document.getElementById("closeModalBtn");
  const profileForm = document.getElementById("profileForm");
  const botNameInput = document.getElementById("botNameInput");
  const userNameInput = document.getElementById("userNameInput");
  const honorificInput = document.getElementById("honorificInput");
  const honorificChips = document.getElementById("honorificChips");
  const styleChips = document.getElementById("styleChips");
  const customInstructionsInput = document.getElementById("customInstructionsInput");
  const profilePreview = document.getElementById("profilePreview");
  const updateBanner = document.getElementById("updateBanner");
  const updateBannerText = document.getElementById("updateBannerText");
  const updateDownloadLink = document.getElementById("updateDownloadLink");
  const dismissUpdateBtn = document.getElementById("dismissUpdateBtn");
  const versionLabel = document.getElementById("versionLabel");
  const manualUpdateBtn = document.getElementById("manualUpdateBtn");
  const updateStatusMsg = document.getElementById("updateStatusMsg");

  let latestUpdateVersion = null;

  // App State
  let settings = {
    bot_name: "카나나곰",
    user_name: "",
    honorific: "님",
    chat_style: "friendly",
    custom_instructions: "",
    onboarded: false,
  };
  let selectedStyle = "friendly";
  let isReady = false;
  let isBusy = false;
  let conversationLog = [];
  let toastTimer = null;
  let pendingImageFile = null;
  let pendingImageUrl = null;
  let pendingAudioBlob = null;
  let pendingAudioSeconds = 0;

  // Audio Recording State (Web Audio API -> 16kHz Mono PCM16 WAV)
  let isRecording = false;
  let audioCtx = null;
  let mediaStream = null;
  let scriptProcessor = null;
  let recordedChunks = [];
  let recordStartTime = 0;
  let recordTimerInterval = null;

  // Initialize Bear SVGs
  setupBear.innerHTML = bearSVG("idle", 84);
  modalBear.innerHTML = bearSVG("idle", 38);
  setBearMood("idle");

  function setBearMood(mood) {
    headerBear.innerHTML = bearSVG(mood, 34);
  }

  function formatTime(date = new Date()) {
    const h = date.getHours();
    const m = String(date.getMinutes()).padStart(2, "0");
    const period = h < 12 ? "오전" : "오후";
    const h12 = h % 12 || 12;
    return `${period} ${h12}:${m}`;
  }

  function formatDuration(sec) {
    const s = Math.max(1, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = String(s % 60).padStart(2, "0");
    return `${m}:${r}`;
  }

  function getCallName() {
    const u = (settings.user_name || "").trim();
    const h = (settings.honorific || "").trim();
    return u ? `${u}${h}` : "";
  }

  function updateProfilePreview() {
    const bot = (botNameInput.value || "카나나곰").trim() || "카나나곰";
    const u = (userNameInput.value || "").trim();
    const h = (honorificInput.value || "").trim();
    const call = u ? `${u}${h}` : "";
    const samples = {
      friendly: call ? `안녕, ${call}! 나는 ${bot}이야 🐻` : `안녕! 나는 ${bot}이야 🐻`,
      polite: call ? `안녕하세요, ${call}! ${bot}입니다 🐻` : `안녕하세요! ${bot}입니다 🐻`,
      concise: call ? `${call}, 무엇을 도와드릴까요?` : `${bot} 준비 완료. 질문해 주세요.`,
      teacher: call ? `${call}, 궁금한 걸 차근차근 같이 알아볼까요? 🐻` : `궁금한 걸 차근차근 같이 알아볼까요? 🐻`,
      playful: call ? `야호! ${call} 반가워요~ ${bot} 출동! 🐻✨` : `야호! 반가워요~ ${bot} 출동! 🐻✨`,
    };
    profilePreview.textContent = samples[selectedStyle] || samples.friendly;
  }

  function syncSettingsToUI() {
    headerBotName.textContent = settings.bot_name || "카나나곰";
    document.title = `${settings.bot_name || "카나나곰"} — 카나나곰 (KananaGom)`;
    const call = getCallName();
    headerSubtitle.textContent = call
      ? `${call}과 대화 중 · 텍스트·이미지·음성`
      : "텍스트 · 이미지 · 음성 챗봇";

    botNameInput.value = settings.bot_name || "카나나곰";
    userNameInput.value = settings.user_name || "";
    honorificInput.value = settings.honorific ?? "님";
    selectedStyle = settings.chat_style || "friendly";
    customInstructionsInput.value = settings.custom_instructions || "";

    Array.from(honorificChips.querySelectorAll(".chip")).forEach((chip) => {
      chip.classList.toggle("active", chip.dataset.val === honorificInput.value);
    });
    Array.from(styleChips.querySelectorAll(".chip")).forEach((chip) => {
      chip.classList.toggle("active", chip.dataset.style === selectedStyle);
    });
    updateProfilePreview();
  }

  const STYLE_LABELS = {
    friendly: "다정하게(반말)",
    polite: "공손하게(존댓말)",
    concise: "핵심만 간결히",
    teacher: "친절한 선생님",
    playful: "유쾌·귀엽게",
  };

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.add("hidden");
    }, 2400);
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  const COPY_ICON_SVG = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
  const DOWNLOAD_ICON_SVG = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
  const CHECK_ICON_SVG = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;

  function createMessageActions(rawText) {
    const wrap = document.createElement("div");
    wrap.className = "msg-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "msg-copy-btn";
    copyBtn.title = "메시지 복사";
    copyBtn.setAttribute("aria-label", "메시지 복사");
    copyBtn.innerHTML = COPY_ICON_SVG;
    copyBtn.addEventListener("click", async () => {
      const ok = await copyTextToClipboard(rawText);
      if (ok) {
        copyBtn.classList.add("copied");
        copyBtn.innerHTML = CHECK_ICON_SVG;
        showToast("메시지를 복사했어요");
        setTimeout(() => {
          copyBtn.classList.remove("copied");
          copyBtn.innerHTML = COPY_ICON_SVG;
        }, 1500);
      } else {
        showToast("복사에 실패했어요");
      }
    });

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "msg-download-btn";
    dlBtn.title = "메시지 마크다운(.md) 다운로드";
    dlBtn.setAttribute("aria-label", "메시지 마크다운 다운로드");
    dlBtn.innerHTML = DOWNLOAD_ICON_SVG;
    dlBtn.addEventListener("click", async () => {
      const filename = makeExportFilename("KananaGom-msg");
      const saved = await saveMarkdownFile(String(rawText).trimEnd() + "\n", filename);
      if (saved) {
        dlBtn.classList.add("copied");
        dlBtn.innerHTML = CHECK_ICON_SVG;
        setTimeout(() => {
          dlBtn.classList.remove("copied");
          dlBtn.innerHTML = DOWNLOAD_ICON_SVG;
        }, 1500);
      }
    });

    wrap.appendChild(copyBtn);
    wrap.appendChild(dlBtn);
    return wrap;
  }

  function buildConversationMarkdown() {
    if (!conversationLog.length) return "";
    const botName = settings.bot_name || "카나나곰";
    const userName = getCallName() || "나";
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const savedAt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const styleLabel = STYLE_LABELS[settings.chat_style] || STYLE_LABELS.friendly;

    const lines = [
      `# ${botName} 대화 기록`,
      "",
      `- 저장 시각: ${savedAt}`,
      `- 대화 스타일: ${styleLabel}`,
    ];
    if (settings.custom_instructions) {
      lines.push(`- 맞춤 지침: ${settings.custom_instructions.replace(/\r?\n/g, " ")}`);
    }
    lines.push("", "---", "");

    for (const item of conversationLog) {
      const speaker = item.role === "user" ? userName : botName;
      const ts = item.timestamp ? ` (${item.timestamp})` : "";
      lines.push(`### ${speaker}${ts}`, "");

      const tags = [];
      if (item.hasImage) tags.push("[이미지 첨부]");
      if (item.audioSec > 0) tags.push(`[음성 메시지 ${formatDuration(item.audioSec)}]`);
      if (tags.length) {
        lines.push(`> ${tags.join(" ")}`, "");
      }
      if (item.text) {
        lines.push(item.text, "");
      }
    }
    return lines.join("\n").trimEnd() + "\n";
  }

  function makeExportFilename(prefix = "KananaGom") {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `${prefix}-${stamp}.md`;
  }

  async function saveMarkdownFile(md, filename) {
    try {
      const res = await fetch(`${API_BASE}/api/export-markdown`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename, content: md, choose_path: true }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.cancelled) return false;
        showToast(`저장됨: ${data.filename || filename}`);
        return true;
      }
    } catch {}

    if (typeof window.showSaveFilePicker === "function") {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [
            {
              description: "Markdown 파일",
              accept: { "text/markdown": [".md"] },
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(md);
        await writable.close();
        showToast(`저장됨: ${handle.name || filename}`);
        return true;
      } catch (err) {
        if (err?.name === "AbortError") return false;
      }
    }

    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`마크다운 저장됨: ${filename}`);
    return true;
  }

  async function copyConversation() {
    const md = buildConversationMarkdown();
    if (!md) {
      showToast("복사할 대화 내용이 아직 없어요");
      return;
    }
    const ok = await copyTextToClipboard(md);
    showToast(ok ? "전체 대화 내용을 복사했어요" : "복사에 실패했어요");
  }

  async function downloadConversationMarkdown() {
    const md = buildConversationMarkdown();
    if (!md) {
      showToast("다운로드할 대화 내용이 아직 없어요");
      return;
    }
    await saveMarkdownFile(md, makeExportFilename("KananaGom"));
  }

  function addWelcomeMessage() {
    conversationLog = [];
    chatBody.querySelectorAll(".date-pill, .msg-row").forEach((el) => el.remove());

    const pill = document.createElement("div");
    pill.className = "date-pill";
    pill.textContent = new Date().toLocaleDateString("ko-KR", {
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "short",
    });
    chatBody.appendChild(pill);

    const call = getCallName();
    const greet = call
      ? `안녕, ${call}! 나는 ${settings.bot_name}이야 🐻\n글, 사진, 목소리 뭐든 편하게 보내줘!`
      : `안녕! 나는 ${settings.bot_name}이야 🐻\n글, 사진, 목소리 뭐든 편하게 보내줘!`;
    appendBotMessage(greet);
  }

  function appendUserMessage({ text, imageUrl, audioSec, timeText }) {
    const row = document.createElement("div");
    row.className = "msg-row user";

    const col = document.createElement("div");
    col.className = "msg-col";

    const line = document.createElement("div");
    line.className = "bubble-line";

    const bubble = document.createElement("div");
    bubble.className = "bubble";

    if (imageUrl) {
      const img = document.createElement("img");
      img.className = "msg-image";
      img.src = imageUrl;
      bubble.appendChild(img);
    }
    if (audioSec > 0) {
      const badge = document.createElement("div");
      badge.className = "voice-badge";
      badge.textContent = `🎤 음성 메시지 (${formatDuration(audioSec)})`;
      bubble.appendChild(badge);
    }
    if (text) {
      const p = document.createElement("div");
      p.textContent = text;
      bubble.appendChild(p);
    }

    const meta = document.createElement("div");
    meta.className = "msg-meta";
    if (text) {
      meta.appendChild(createMessageActions(text));
    }

    const time = document.createElement("span");
    time.className = "msg-time";
    time.textContent = timeText || formatTime();
    meta.appendChild(time);

    line.appendChild(bubble);
    line.appendChild(meta);
    col.appendChild(line);
    row.appendChild(col);
    chatBody.appendChild(row);
    chatBody.scrollTop = chatBody.scrollHeight;
  }

  // Safe Markdown + KaTeX (Math & Science/Chemistry via mhchem) renderer
  function renderMarkdownWithMath(rawText) {
    if (!rawText) return "";
    const text = String(rawText);

    // 1. Protect code blocks & inline code so $ inside code is untouched
    const codeTokens = [];
    let work = text.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => {
      const idx = codeTokens.length;
      codeTokens.push(m);
      return `@@CODE_TOKEN_${idx}@@`;
    });

    // 2. Extract LaTeX math expressions (display first, then inline)
    const mathTokens = [];
    const pushMath = (expr, displayMode) => {
      const idx = mathTokens.length;
      mathTokens.push({ expr: expr.trim(), displayMode });
      return `@@MATH_TOKEN_${idx}@@`;
    };

    work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => pushMath(expr, true));
    work = work.replace(/\\\[([\s\S]+?)\\\]/g, (_, expr) => pushMath(expr, true));
    work = work.replace(/\\\(([\s\S]+?)\\\)/g, (_, expr) => pushMath(expr, false));
    work = work.replace(/(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g, (m, pre, expr) => {
      return `${pre}${pushMath(expr, false)}`;
    });

    // 3. Escape raw HTML opening tags outside code blocks for XSS safety (preserves '>' blockquotes)
    work = work.replace(/</g, "&lt;");

    // 4. Restore code blocks before Markdown parsing
    work = work.replace(/@@CODE_TOKEN_(\d+)@@/g, (_, i) => codeTokens[Number(i)]);

    // 5. Parse Markdown
    let html = work;
    if (window.marked?.parse) {
      html = window.marked.parse(work, { breaks: true, gfm: true });
    } else {
      html = work.replace(/\n/g, "<br>");
    }

    // 6. Render math tokens with KaTeX (+ mhchem for chemistry/science)
    html = html.replace(/@@MATH_TOKEN_(\d+)@@/g, (_, i) => {
      const item = mathTokens[Number(i)];
      if (!item) return "";
      if (window.katex?.renderToString) {
        try {
          return window.katex.renderToString(item.expr, {
            displayMode: item.displayMode,
            throwOnError: false,
            strict: false,
          });
        } catch {
          return item.expr;
        }
      }
      return item.expr;
    });

    // 7. Ensure external links open safely in new tab
    html = html.replace(/<a\s+href=/gi, '<a target="_blank" rel="noopener noreferrer" href=');
    return html;
  }

  function appendBotMessage(text, isTyping = false, timeText = "") {
    const row = document.createElement("div");
    row.className = "msg-row bot";

    const avatar = document.createElement("div");
    avatar.className = "msg-avatar";
    avatar.innerHTML = bearSVG(isTyping ? "thinking" : "idle", 28);

    const col = document.createElement("div");
    col.className = "msg-col";

    const sender = document.createElement("div");
    sender.className = "msg-sender";
    sender.textContent = settings.bot_name || "카나나곰";

    const line = document.createElement("div");
    line.className = "bubble-line";

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (isTyping) {
      bubble.innerHTML = `<div class="typing-dots"><span></span><span></span><span></span></div>`;
    } else {
      bubble.classList.add("md-body");
      bubble.innerHTML = renderMarkdownWithMath(text);
    }

    const meta = document.createElement("div");
    meta.className = "msg-meta";
    if (!isTyping && text) {
      meta.appendChild(createMessageActions(text));
    }

    const time = document.createElement("span");
    time.className = "msg-time";
    time.textContent = isTyping ? "" : timeText || formatTime();
    meta.appendChild(time);

    line.appendChild(bubble);
    line.appendChild(meta);
    col.appendChild(sender);
    col.appendChild(line);
    row.appendChild(avatar);
    row.appendChild(col);
    chatBody.appendChild(row);
    chatBody.scrollTop = chatBody.scrollHeight;
    return row;
  }

  // Attachment helpers
  function updateAttachmentBar() {
    const hasImg = Boolean(pendingImageFile);
    const hasAud = Boolean(pendingAudioBlob);
    imageChip.classList.toggle("hidden", !hasImg);
    audioChip.classList.toggle("hidden", !hasAud);
    attachmentBar.classList.toggle("hidden", !hasImg && !hasAud);
  }

  function setPendingImage(file) {
    if (!file || !file.type.startsWith("image/")) return;
    if (pendingImageUrl) URL.revokeObjectURL(pendingImageUrl);
    pendingImageFile = file;
    pendingImageUrl = URL.createObjectURL(file);
    imagePreview.src = pendingImageUrl;
    updateAttachmentBar();
  }

  function clearPendingImage() {
    pendingImageFile = null;
    if (pendingImageUrl) {
      URL.revokeObjectURL(pendingImageUrl);
      pendingImageUrl = null;
    }
    imageInput.value = "";
    updateAttachmentBar();
  }

  function clearPendingAudio() {
    pendingAudioBlob = null;
    pendingAudioSeconds = 0;
    updateAttachmentBar();
  }

  // WAV Encoder (resamples browser AudioContext sampleRate -> 16kHz Mono PCM16)
  function encodeWav16k(chunks, inputSampleRate) {
    let totalLen = 0;
    for (const c of chunks) totalLen += c.length;
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }

    const targetRate = 16000;
    let resampled = merged;
    if (inputSampleRate !== targetRate) {
      const ratio = inputSampleRate / targetRate;
      const newLen = Math.max(1, Math.round(merged.length / ratio));
      resampled = new Float32Array(newLen);
      for (let i = 0; i < newLen; i++) {
        const idx = i * ratio;
        const i0 = Math.floor(idx);
        const i1 = Math.min(merged.length - 1, i0 + 1);
        const frac = idx - i0;
        resampled[i] = merged[i0] * (1 - frac) + merged[i1] * frac;
      }
    }

    const buffer = new ArrayBuffer(44 + resampled.length * 2);
    const view = new DataView(buffer);
    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + resampled.length * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, resampled.length * 2, true);

    let pos = 44;
    for (let i = 0; i < resampled.length; i++) {
      const s = Math.max(-1, Math.min(1, resampled[i]));
      view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      pos += 2;
    }
    return new Blob([buffer], { type: "audio/wav" });
  }

  async function toggleRecording() {
    if (isBusy || !isReady) return;
    if (!isRecording) {
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const source = audioCtx.createMediaStreamSource(mediaStream);
        scriptProcessor = audioCtx.createScriptProcessor(4096, 1, 1);
        recordedChunks = [];
        scriptProcessor.onaudioprocess = (e) => {
          if (!isRecording) return;
          recordedChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
        };
        source.connect(scriptProcessor);
        scriptProcessor.connect(audioCtx.destination);

        isRecording = true;
        recordStartTime = Date.now();
        micBtn.classList.add("recording");
        recordingBanner.classList.remove("hidden");
        statusDot.className = "status-dot recording";
        setBearMood("listening");
        recTimer.textContent = "0:00";

        recordTimerInterval = setInterval(() => {
          const sec = (Date.now() - recordStartTime) / 1000;
          recTimer.textContent = formatDuration(sec);
        }, 250);
      } catch (err) {
        alert("마이크 권한이 필요합니다: " + err.message);
      }
    } else {
      isRecording = false;
      clearInterval(recordTimerInterval);
      const sec = (Date.now() - recordStartTime) / 1000;
      const sr = audioCtx ? audioCtx.sampleRate : 16000;

      if (scriptProcessor) scriptProcessor.disconnect();
      if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop());
      if (audioCtx) await audioCtx.close();

      micBtn.classList.remove("recording");
      recordingBanner.classList.add("hidden");
      statusDot.className = "status-dot";
      setBearMood("idle");

      if (recordedChunks.length > 0 && sec >= 0.3) {
        pendingAudioBlob = encodeWav16k(recordedChunks, sr);
        pendingAudioSeconds = sec;
        audioDurationLabel.textContent = `음성 ${formatDuration(sec)}`;
        updateAttachmentBar();
      }
    }
  }

  async function sendMessage() {
    if (isBusy || !isReady) return;
    if (isRecording) await toggleRecording();

    const text = textInput.value.trim();
    if (!text && !pendingImageFile && !pendingAudioBlob) return;

    const imgFile = pendingImageFile;
    const imgUrlForBubble = imgFile ? URL.createObjectURL(imgFile) : null;
    const audBlob = pendingAudioBlob;
    const audSec = pendingAudioSeconds;

    const userTime = formatTime();
    appendUserMessage({ text, imageUrl: imgUrlForBubble, audioSec: audSec, timeText: userTime });
    conversationLog.push({
      role: "user",
      text,
      hasImage: Boolean(imgFile),
      audioSec: audSec,
      timestamp: userTime,
    });

    textInput.value = "";
    textInput.style.height = "auto";
    clearPendingImage();
    clearPendingAudio();

    isBusy = true;
    sendBtn.disabled = true;
    setBearMood("thinking");
    const typingRow = appendBotMessage("", true);

    try {
      const form = new FormData();
      form.append("session_id", SESSION_ID);
      form.append("text", text);
      form.append("timestamp", userTime);
      if (imgFile) form.append("image", imgFile, imgFile.name || "image.png");
      if (audBlob) form.append("audio", audBlob, "voice.wav");

      const res = await fetch(`${API_BASE}/api/chat`, {
        method: "POST",
        body: form,
      });
      const data = await res.json();
      typingRow.remove();

      if (!res.ok) {
        conversationLog.pop();
        appendBotMessage(`앗, 문제가 생겼어: ${data.detail || res.statusText}`);
      } else {
        const replyText = data.reply || "(응답이 비어 있어요)";
        const botTime = formatTime();
        appendBotMessage(replyText, false, botTime);
        conversationLog.push({
          role: "assistant",
          text: replyText,
          hasImage: false,
          audioSec: 0,
          timestamp: botTime,
        });
      }
    } catch (err) {
      typingRow.remove();
      conversationLog.pop();
      appendBotMessage(`서버 연결에 실패했어: ${err.message}`);
    } finally {
      isBusy = false;
      sendBtn.disabled = false;
      setBearMood("idle");
      textInput.focus();
    }
  }

  // Event Listeners
  attachBtn.addEventListener("click", () => imageInput.click());
  imageInput.addEventListener("change", (e) => {
    if (e.target.files?.[0]) setPendingImage(e.target.files[0]);
  });
  removeImageBtn.addEventListener("click", clearPendingImage);
  removeAudioBtn.addEventListener("click", clearPendingAudio);
  micBtn.addEventListener("click", toggleRecording);
  sendBtn.addEventListener("click", sendMessage);

  textInput.addEventListener("input", () => {
    textInput.style.height = "auto";
    textInput.style.height = Math.min(textInput.scrollHeight, 92) + "px";
  });

  textInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });

  // Paste image support
  document.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        setPendingImage(item.getAsFile());
        break;
      }
    }
  });

  // Drag & drop image support
  chatBody.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropHint.classList.remove("hidden");
  });
  chatBody.addEventListener("dragleave", () => dropHint.classList.add("hidden"));
  chatBody.addEventListener("drop", (e) => {
    e.preventDefault();
    dropHint.classList.add("hidden");
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith("image/")) setPendingImage(file);
  });

  // Reset chat
  resetBtn.addEventListener("click", async () => {
    if (isBusy) return;
    const form = new FormData();
    form.append("session_id", SESSION_ID);
    await fetch(`${API_BASE}/api/reset`, { method: "POST", body: form }).catch(() => {});
    addWelcomeMessage();
  });

  // Copy & Download Conversation
  copyChatBtn.addEventListener("click", copyConversation);
  downloadChatBtn.addEventListener("click", downloadConversationMarkdown);

  // Sponsor Modal
  sponsorBtn.addEventListener("click", () => sponsorModal.classList.remove("hidden"));
  closeSponsorBtn.addEventListener("click", () => sponsorModal.classList.add("hidden"));
  sponsorModal.addEventListener("click", (e) => {
    if (e.target === sponsorModal) sponsorModal.classList.add("hidden");
  });

  // Profile Modal
  settingsBtn.addEventListener("click", () => {
    syncSettingsToUI();
    profileModal.classList.remove("hidden");
  });
  closeModalBtn.addEventListener("click", () => profileModal.classList.add("hidden"));
  profileModal.addEventListener("click", (e) => {
    if (e.target === profileModal) profileModal.classList.add("hidden");
  });

  botNameInput.addEventListener("input", updateProfilePreview);
  userNameInput.addEventListener("input", updateProfilePreview);
  honorificInput.addEventListener("input", () => {
    Array.from(honorificChips.querySelectorAll(".chip")).forEach((chip) => {
      chip.classList.toggle("active", chip.dataset.val === honorificInput.value);
    });
    updateProfilePreview();
  });

  honorificChips.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    honorificInput.value = chip.dataset.val;
    Array.from(honorificChips.querySelectorAll(".chip")).forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    updateProfilePreview();
  });

  styleChips.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    selectedStyle = chip.dataset.style || "friendly";
    Array.from(styleChips.querySelectorAll(".chip")).forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    updateProfilePreview();
  });

  profileForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      bot_name: botNameInput.value.trim() || "카나나곰",
      user_name: userNameInput.value.trim(),
      honorific: honorificInput.value.trim(),
      chat_style: selectedStyle,
      custom_instructions: customInstructionsInput.value.trim(),
      onboarded: true,
    };
    try {
      const res = await fetch(`${API_BASE}/api/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const hadMessages = chatBody.querySelectorAll(".msg-row.user").length > 0;
        settings = await res.json();
        syncSettingsToUI();
        profileModal.classList.add("hidden");
        if (!hadMessages) {
          addWelcomeMessage();
        }
      }
    } catch (err) {
      alert("설정 저장 실패: " + err.message);
    }
  });

  // Tauri Bootstrap Event Listener (when running inside Tauri Desktop App)
  let tauriBootstrapActive = false;
  if (window.__TAURI__?.event?.listen) {
    window.__TAURI__.event.listen("setup-progress", (event) => {
      tauriBootstrapActive = true;
      const { title, message, percent } = event.payload || {};
      if (title) setupTitle.textContent = title;
      if (message) setupMessage.textContent = message;
      if (typeof percent === "number") {
        setupProgressBar.classList.remove("indeterminate");
        setupProgressBar.style.width = `${Math.max(5, Math.min(100, percent))}%`;
      }
    });
  }

  // Update Check & Notification
  async function checkForUpdates(force = false) {
    if (force) {
      manualUpdateBtn.disabled = true;
      manualUpdateBtn.textContent = "확인 중...";
      updateStatusMsg.classList.add("hidden");
    }
    try {
      const res = await fetch(`${API_BASE}/api/update-check${force ? "?force=true" : ""}`);
      if (!res.ok) throw new Error("check failed");
      const info = await res.json();
      if (info.current_version) {
        versionLabel.textContent = `현재 버전 v${info.current_version}`;
      }
      if (info.has_update) {
        latestUpdateVersion = info.latest_version;
        const dismissed = localStorage.getItem("kanana_dismissed_update");
        updateBannerText.textContent = `🎉 새 버전 v${info.latest_version} 출시!`;
        updateDownloadLink.href = info.download_url || info.release_url;
        if (force || dismissed !== info.latest_version) {
          updateBanner.classList.remove("hidden");
        }
        if (force) {
          updateStatusMsg.innerHTML = `새 버전 <strong>v${info.latest_version}</strong>이 있어요! <a href="${info.download_url || info.release_url}" target="_blank" rel="noopener">다운로드하기 →</a>`;
          updateStatusMsg.classList.remove("hidden");
        }
      } else if (force) {
        updateStatusMsg.textContent = info.error
          ? `업데이트 확인 실패: 네트워크 상태를 확인해 주세요.`
          : `현재 최신 버전(v${info.current_version})을 사용 중이에요 🐻`;
        updateStatusMsg.classList.remove("hidden");
      }
    } catch {
      if (force) {
        updateStatusMsg.textContent = "업데이트 서버에 연결할 수 없어요.";
        updateStatusMsg.classList.remove("hidden");
      }
    } finally {
      if (force) {
        manualUpdateBtn.disabled = false;
        manualUpdateBtn.textContent = "업데이트 확인";
      }
    }
  }

  dismissUpdateBtn.addEventListener("click", () => {
    updateBanner.classList.add("hidden");
    if (latestUpdateVersion) {
      localStorage.setItem("kanana_dismissed_update", latestUpdateVersion);
    }
  });

  manualUpdateBtn.addEventListener("click", () => checkForUpdates(true));

  // Poll Backend Health until Model Ready
  async function loadSettings() {
    try {
      const res = await fetch(`${API_BASE}/api/settings`);
      if (res.ok) {
        settings = await res.json();
        syncSettingsToUI();
      }
    } catch {}
  }

  async function restoreHistoryOrWelcome() {
    try {
      const res = await fetch(`${API_BASE}/api/history`);
      if (res.ok) {
        const data = await res.json();
        const msgs = data.messages || [];
        if (msgs.length > 0) {
          conversationLog = [];
          chatBody.querySelectorAll(".date-pill, .msg-row").forEach((el) => el.remove());
          const pill = document.createElement("div");
          pill.className = "date-pill";
          pill.textContent = "이전 대화 이어서 보기";
          chatBody.appendChild(pill);
          for (const m of msgs) {
            if (m.role === "user") {
              appendUserMessage({
                text: m.text,
                imageUrl: m.image_data_url,
                audioSec: m.audio_sec || 0,
                timeText: m.timestamp,
              });
              conversationLog.push({
                role: "user",
                text: m.text || "",
                hasImage: Boolean(m.image_data_url),
                audioSec: m.audio_sec || 0,
                timestamp: m.timestamp || "",
              });
            } else {
              appendBotMessage(m.text, false, m.timestamp);
              conversationLog.push({
                role: "assistant",
                text: m.text || "",
                hasImage: false,
                audioSec: 0,
                timestamp: m.timestamp || "",
              });
            }
          }
          return;
        }
      }
    } catch {}
    addWelcomeMessage();
  }

  async function pollHealth() {
    try {
      const res = await fetch(`${API_BASE}/api/health`);
      if (!res.ok) throw new Error("server starting");
      const data = await res.json();

      if (data.status === "ready") {
        isReady = true;
        statusDot.className = "status-dot";
        devicePill.textContent = (data.device || "CPU").toUpperCase();
        if (data.app_version) {
          versionLabel.textContent = `현재 버전 v${data.app_version}`;
        }
        await loadSettings();
        setupOverlay.classList.add("hidden");
        await restoreHistoryOrWelcome();
        checkForUpdates(false);
        if (!settings.onboarded) {
          profileModal.classList.remove("hidden");
        }
        return;
      }

      if (data.status === "error") {
        statusDot.className = "status-dot error";
        setupTitle.textContent = "모델 로딩에 실패했어요";
        setupMessage.textContent = data.error || data.message;
        setupProgressBar.classList.remove("indeterminate");
        setupProgressBar.style.width = "100%";
        setupProgressBar.style.background = "#FF4B4B";
        return;
      }

      setupMessage.textContent = data.message || "모델을 불러오는 중이에요...";
      if (data.device) {
        devicePill.textContent = data.device.toUpperCase();
      }
    } catch {
      if (!tauriBootstrapActive) {
        setupMessage.textContent = "로컬 AI 엔진을 시작하고 있어요...";
      }
    }
    setTimeout(pollHealth, 1200);
  }

  pollHealth();
})();
