/**
 * AI 备考助教前端模块 (ai.js)
 * 提供全局悬浮呼出、题目上下文联动、SSE 实时流式输出（含思考过程折叠）、
 * 安全 Markdown 渲染、以及一键将 AI 解析存入题目个人笔记。
 */

import { accountFetch } from "./api.js";
import { getNote, saveNote } from "./store.js";

const drawerEl = () => document.getElementById("aiDrawer");
const fabEl = () => document.getElementById("aiFabBtn");
const unreadDotEl = () => document.getElementById("aiFabUnreadDot");
const messagesEl = () => document.getElementById("aiMessages");
const quickEl = () => document.getElementById("aiQuickPrompts");
const promptInputEl = () => document.getElementById("aiPromptInput");
const statusHintEl = () => document.getElementById("aiStatusHint");

const FAB_POS_KEY = "tobacco_ai_fab_pos_v1";

// 点击这些 AI 触发控件时不触发“点击抽屉外自动收起”
const AI_TRIGGER_SELECTOR = [
  "#aiDrawer",
  "#aiToggleBtn",
  "#aiFabBtn",
  "#askAiBtn",
  "#askAiDeepBtn",
  "#matAiQuizBtn",
  "[data-report-ai]",
  "[data-profile-ai]",
  "[data-nb-ai]",
  "[data-search-ai]",
  "[data-slot-action]",
  "[data-ck-action]",
  "[data-home-action]",
  "#lightboxModal",
].join(",");

let uiHooks = {
  onToast: null,
  onNoteSaved: null,
};

let aiConfig = {
  baseUrl: "https://api.a6api.vip",
  model: "step-5-preview",
  hasKey: false,
  maskedKey: "",
};

// 当前对话状态：messages 每项为 { role: 'user'|'assistant', content: string, reasoning?: string, error?: string }
let enabled = false;
let configLoaded = false;
let chatMessages = [];
let boundContext = null; // { snapshot, userAnswer, userText, spoilAnswer }
let activeAbort = null;
let isStreaming = false;
let isPinned = false;
let suppressNextFabClick = false;

/**
 * HTML 安全转义
 */
function esc(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 轻量安全 Markdown 渲染（先转义所有 HTML 再格式化）
 */
function renderMarkdownSafe(rawText) {
  const safe = esc(rawText || "");
  const codeBlocks = [];
  let text = safe.replace(/```([\s\S]*?)```/g, (_, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${code.trim()}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  // 行内代码与加粗
  text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");

  const lines = text.split("\n");
  const htmlParts = [];
  let listType = null; // 'ul' | 'ol'

  const closeList = () => {
    if (listType) {
      htmlParts.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    if (trimmed.startsWith("@@CODEBLOCK_") && trimmed.endsWith("@@")) {
      closeList();
      const idx = Number(trimmed.slice(12, -2));
      htmlParts.push(codeBlocks[idx] || "");
      continue;
    }
    const h3 = trimmed.match(/^###\s+(.+)$/);
    const h2 = trimmed.match(/^##\s+(.+)$/);
    const h1 = trimmed.match(/^#\s+(.+)$/);
    if (h3 || h2 || h1) {
      closeList();
      const content = (h3 || h2 || h1)[1];
      htmlParts.push(`<h4>${content}</h4>`);
      continue;
    }
    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== "ul") {
        closeList();
        listType = "ul";
        htmlParts.push("<ul>");
      }
      htmlParts.push(`<li>${ulMatch[1]}</li>`);
      continue;
    }
    const olMatch = trimmed.match(/^\d+[.、)]\s+(.+)$/);
    if (olMatch) {
      if (listType !== "ol") {
        closeList();
        listType = "ol";
        htmlParts.push("<ol>");
      }
      htmlParts.push(`<li>${olMatch[1]}</li>`);
      continue;
    }
    closeList();
    htmlParts.push(`<p>${trimmed}</p>`);
  }
  closeList();

  return `<div class="ai-md">${htmlParts.join("")}</div>`;
}

/**
 * 同步加载服务端 AI 配置（不含明文 Key）
 */
let configRequest = 0;
let configPending = null;
function loadAiConfig() {
  if (configPending) return configPending;
  const pending = fetchAiConfig().finally(() => { if (configPending === pending) configPending = null; });
  configPending = pending;
  return pending;
}
async function fetchAiConfig() {
  const sequence = ++configRequest;
  try {
    const res = await accountFetch("/api/ai/config", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (sequence !== configRequest) return;
    aiConfig = data;
    configLoaded = true;
    refreshConfigUi();
  } catch {
    // 忽略离线情况
  }
}

function quickMode() {
  return Boolean(aiConfig.quickModel) && document.getElementById("aiMode")?.value !== "deep";
}

function refreshConfigUi() {
  const badge = document.getElementById("aiModelBadge");
  const baseInput = document.getElementById("aiBaseUrlInput");
  const modelInput = document.getElementById("aiModelInput");
  const maskedLabel = document.getElementById("aiMaskedKeyLabel");

  document.getElementById("aiModeLabel")?.classList.toggle("hidden", !aiConfig.quickModel);
  if (badge) badge.textContent = quickMode() ? aiConfig.quickModel : aiConfig.model || "未配置模型";
  if (!isStreaming) {
    const hint = statusHintEl();
    if (hint) hint.textContent = readyHint();
  }
  if (baseInput) baseInput.value = aiConfig.baseUrl || "";
  if (modelInput) modelInput.value = aiConfig.model || "";
  if (maskedLabel) {
    maskedLabel.textContent = aiConfig.hasKey ? `已设置 ${aiConfig.maskedKey}` : "未设置";
  }
}

/**
 * 刷新上下文条与快捷提问胶囊
 */
function renderContextAndPrompts() {
  const ctxBar = document.getElementById("aiContextBar");
  const ctxText = document.getElementById("aiContextSummary");
  const spoilToggle = document.getElementById("aiSpoilToggle");
  const qBox = quickEl();

  if (boundContext?.snapshot) {
    const snap = boundContext.snapshot;
    ctxBar?.classList.remove("hidden");
    if (ctxText) {
      ctxText.textContent = `关联题目：${snap.stem ? snap.stem.slice(0, 75) : "（附图题）"}`;
    }
    if (spoilToggle) {
      spoilToggle.checked = Boolean(boundContext.spoilAnswer);
    }

    const prompts = [];
    if (!boundContext.spoilAnswer && snap.type !== "subjective") {
      prompts.push({ label: "💡 给点思路(不剧透答案)", text: "请给我分析这道题的解题思路和切入点，不要直接说出正确答案字母。" });
    }
    if (snap.type === "subjective") {
      prompts.push({ label: "📝 梳理答题框架", text: "请为这道主观/申论/面试题梳理高分答题结构与核心采分点。" });
      if (boundContext.userText?.trim()) {
        prompts.push({ label: "✍️ 批改我的作答", text: "请逐条点评我写的作答内容，指出亮点、遗漏点并给出润色建议。" });
      }
    } else {
      prompts.push({ label: "📖 逐项深度精讲", text: "请逐一分析这道题的每个选项为什么对或为什么错，点明出题陷阱。" });
      if (boundContext.userAnswer?.length) {
        prompts.push({ label: "🔍 分析我的错因", text: "我选了这个答案，请帮我分析我可能是哪里理解偏差，并总结同类题避坑方法。" });
      }
    }
    prompts.push({ label: "🎯 总结高频考点", text: "请提炼这道题背后的烟草招聘考试高频考点与速记口诀。" });

    if (qBox) {
      qBox.innerHTML = prompts
        .map(
          (p) =>
            `<button type="button" class="ai-quick-chip" data-qprompt="${esc(p.text)}">${esc(
              p.label
            )}</button>`
        )
        .join("");
    }
  } else {
    ctxBar?.classList.add("hidden");
    if (qBox) {
      const generalPrompts = [
        { label: "⚖️ 烟草专卖法核心考点", text: "请帮我系统梳理《中华人民共和国烟草专卖法》的高频必考法条与数字考点。" },
        { label: "📊 资料分析速算技巧", text: "烟草笔试资料分析题时间紧，请总结基期、增长率、比重差的最实用速算技巧。" },
        { label: "💼 烟草面试常见追问", text: "中国烟草结构化面试高频问法有哪些？请给出通用高分作答逻辑。" },
      ];
      qBox.innerHTML = generalPrompts
        .map(
          (p) =>
            `<button type="button" class="ai-quick-chip" data-qprompt="${esc(p.text)}">${esc(
              p.label
            )}</button>`
        )
        .join("");
    }
  }

  qBox?.querySelectorAll("[data-qprompt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sendUserPrompt(btn.dataset.qprompt);
    });
  });
}

/**
 * 渲染消息列表
 */
let streamTimer = 0, scrollFrame = 0, focusTimer = 0;
function chatVisible() {
  return !document.hidden && drawerEl()?.classList.contains("hidden") === false;
}
function cancelChatPaint() {
  clearTimeout(streamTimer); clearTimeout(focusTimer); cancelAnimationFrame(scrollFrame);
  streamTimer = scrollFrame = focusTimer = 0;
}
function scheduleStreamPaint() {
  if (streamTimer || !chatVisible()) return;
  streamTimer = setTimeout(() => { streamTimer = 0; renderMessages(true); }, 60);
}
function scrollChat() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    if (chatVisible()) messagesEl().scrollTop = 1e9;
  });
}
function renderMessages(streamOnly = false) {
  if (!chatVisible()) return;
  const box = messagesEl();
  if (!box) return;

  if (!chatMessages.length) {
    box.innerHTML = `
      <div class="ai-empty-state">
        <strong>您好，我是您的烟草备考 AI 助教。</strong><br/>
        • 做题遇到卡壳或看不懂解析时，点击题目旁的 <strong>「问 AI」</strong>，我会自动带入题干、材料与您的选项为您精讲。<br/>
        • 也可以直接点击下方快捷提问，或在输入框提问行测技巧、烟草专卖法规、公基常识与申论写作。
      </div>
    `;
    return;
  }

  const messageHtml = (m, idx) => {
      if (m.role === "user") {
        return `
          <div class="ai-msg user">
            <div class="ai-bubble">${esc(m.content)}</div>
          </div>
        `;
      }
      const reasoningHtml = m.reasoning
        ? `<details class="ai-reasoning" ${isStreaming && idx === chatMessages.length - 1 && !m.content ? "open" : ""}>
             <summary>思考过程${isStreaming && idx === chatMessages.length - 1 && !m.content ? "（思考中...）" : ""}</summary>
             <div class="ai-reasoning-body">${esc(m.reasoning)}</div>
           </details>`
        : "";
      const bodyHtml = m.error
        ? `${m.content ? renderMarkdownSafe(m.content) : ""}<p style="color:var(--danger);margin:0">${esc(m.error)}</p>`
        : m.content
        ? renderMarkdownSafe(m.content)
        : isStreaming && idx === chatMessages.length - 1
        ? `<span class="muted-text">正在生成解答...</span>`
        : "";

      const showActions = !m.error && m.content && !(isStreaming && idx === chatMessages.length - 1);
      return `
        <div class="ai-msg assistant">
          <div class="ai-bubble">
            ${reasoningHtml}
            ${bodyHtml}
          </div>
          ${
            showActions
              ? `<div class="ai-msg-actions">
                   <button type="button" class="btn btn-ghost btn-sm" data-ai-copy="${idx}">复制回答</button>
                   ${
                     boundContext?.snapshot
                       ? `<button type="button" class="btn btn-outline btn-sm" data-ai-save-note="${idx}">存入本题笔记</button>`
                       : ""
                   }
                 </div>`
              : ""
          }
        </div>
      `;
  };
  // 流式片段仅重绘末条气泡，既有历史消息与操作按钮保持不动。
  if (streamOnly && isStreaming && box.children.length === chatMessages.length && box.lastElementChild?.matches(".assistant")) {
    box.lastElementChild.outerHTML = messageHtml(chatMessages.at(-1), chatMessages.length - 1).trim();
    scrollChat();
    return;
  }
  box.innerHTML = chatMessages.map(messageHtml).join("");

  box.querySelectorAll("[data-ai-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const msg = chatMessages[Number(btn.dataset.aiCopy)];
      if (!msg?.content) return;
      try {
        await navigator.clipboard.writeText(msg.content);
        uiHooks.onToast?.("已复制到剪贴板");
      } catch {
        uiHooks.onToast?.("复制失败，请手动选中文本复制");
      }
    });
  });

  box.querySelectorAll("[data-ai-save-note]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const msg = chatMessages[Number(btn.dataset.aiSaveNote)];
      if (!msg?.content || !boundContext?.snapshot) return;
      const snap = boundContext.snapshot;
      const existing = getNote(snap.dedupId);
      const merged = existing
        ? `${existing}\n\n【AI 助教解析】\n${msg.content}`
        : `【AI 助教解析】\n${msg.content}`;
      saveNote(snap, merged);
      uiHooks.onNoteSaved?.(snap.dedupId, merged);
      uiHooks.onToast?.("已将 AI 解析存入本题笔记");
    });
  });

  scrollChat();
}

function setStreamingState(streaming) {
  isStreaming = streaming;
  const sendBtn = document.getElementById("aiSendBtn");
  const stopBtn = document.getElementById("aiStopBtn");
  const hint = statusHintEl();
  const mode = document.getElementById("aiMode");
  if (mode) mode.disabled = streaming;
  if (sendBtn) sendBtn.disabled = streaming;
  if (stopBtn) stopBtn.classList.toggle("hidden", !streaming);
  if (hint) hint.textContent = streaming ? "正在生成回答…" : readyHint();
  fabEl()?.classList.toggle("is-thinking", streaming);
}

function readyHint() {
  if (aiConfig.enabled === false) return aiConfig.maintenanceMessage || "AI 助教服务当前已暂停";
  if (configLoaded && !aiConfig.hasKey) {
    return uiHooks.configEditable === false ? "尚未配置服务端 API Key" : "请在设置中配置 API Key";
  }
  return aiConfig.quickModel ? "就绪" : "就绪 · 实时流式解答";
}

// 部分模型会忽略第二条系统消息。题面随当轮提问一起发，不写回聊天记录。
function questionPrompt(context, prompt) {
  const { snapshot: q, userAnswer, userText, spoilAnswer } = context;
  const parts = ["【当前关联题目】"];
  const mat = q.material;
  const material = Array.isArray(mat?.table) && mat.table.length && mat.table.every(Array.isArray)
    ? [mat.title, mat.intro, ...mat.table.map(row => row.join(" | "))].filter(Boolean).join("\n")
    : mat?.text;
  if (material) parts.push(`背景材料：\n${String(material).slice(0, 2500)}`);
  if (q.stem) parts.push(`题干：${q.stem}`);
  if (q.options?.length) {
    parts.push("选项：\n" + q.options.map(o => `${o.key}. ${o.text || ""}`).join("\n"));
  }
  if (userAnswer?.length) parts.push(`考生当前选择：${userAnswer.join(", ")}`);
  else if (userText) parts.push(`考生作答：${userText.slice(0, 1500)}`);
  if (spoilAnswer) {
    if (q.answer?.length) parts.push(`参考标准答案：${q.answer.join(", ")}`);
    if (q.analysis) parts.push(`原卷参考解析：${q.analysis.slice(0, 2000)}`);
  }
  parts.push(`【考生提问】\n${prompt}`);
  if (!spoilAnswer) parts.push("请只提示思路，不要直接给出或暗示正确答案。");
  return parts.join("\n\n");
}

/**
 * 向服务端 /api/ai/chat 发起流式提问
 */
export async function sendUserPrompt(text) {
  if (!enabled) return;
  const trimmed = String(text || "").trim();
  if (!trimmed) return;
  if (isStreaming) {
    uiHooks.onToast?.("AI 正在回答中，请稍候或先停止生成");
    return;
  }

  if (aiConfig.enabled === false) {
    await loadAiConfig();
    if (aiConfig.enabled === false) return uiHooks.onToast?.(readyHint());
    if (!enabled || isStreaming) return;
  }
  chatMessages.push({ role: "user", content: trimmed });
  const assistantMsg = { role: "assistant", content: "", reasoning: "" };
  chatMessages.push(assistantMsg);
  if (promptInputEl()) promptInputEl().value = "";

  setStreamingState(true);
  renderMessages();

  activeAbort = new AbortController();

  // 组装上下文与最近历史消息
  const apiMessages = chatMessages
    .slice(0, -1)
    .filter((m) => !m.error && m.content)
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content }));

  const snap = boundContext?.snapshot;
  if (snap) apiMessages.at(-1).content = questionPrompt(boundContext, trimmed);
  const payload = {
    mode: document.getElementById("aiMode")?.value === "deep" ? "deep" : "quick",
    messages: apiMessages,
    spoilAnswer: Boolean(boundContext?.spoilAnswer),
    // 服务端仍根据题型和开关设置讲解规则，不重复发送题面。
    questionContext: snap ? { type: snap.type, sourceTitle: snap.sourceTitle } : null,
  };

  try {
    const res = await accountFetch("/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: activeAbort.signal,
    });

    if (!res.ok) {
      const errObj = await res.json().catch(() => ({}));
      if (res.status === 503) {
        aiConfig.enabled = false;
        aiConfig.maintenanceMessage = errObj.error || "AI 助教服务当前已暂停";
        assistantMsg.content = aiConfig.maintenanceMessage;
        return;
      }
      throw new Error(errObj.error || `请求失败 (${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let finished = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";

      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith("data:")) continue;
        const jsonStr = t.slice(5).trim();
        if (!jsonStr) continue;
        let evt = null;
        try {
          evt = JSON.parse(jsonStr);
        } catch {
          continue;
        }
        if (evt.type === "reasoning" && evt.text) {
          assistantMsg.reasoning += evt.text;
          scheduleStreamPaint();
        } else if (evt.type === "content" && evt.text) {
          assistantMsg.content += evt.text;
          scheduleStreamPaint();
        } else if (evt.type === "error") {
          assistantMsg.error = evt.message || "生成失败";
          scheduleStreamPaint();
        } else if (evt.type === "done") {
          finished = true;
        }
      }
    }
    if (!finished && !assistantMsg.error) assistantMsg.error = "连接提前结束，回答可能不完整，请重试。";
  } catch (err) {
    if (err.name === "AbortError") {
      assistantMsg.error ||= "已手动停止生成。";
    } else {
      assistantMsg.error ||= err instanceof TypeError ? "网络连接中断，回答可能不完整，请重试。" :
        err.message || "网络异常，请检查本地服务或 API 配置";
    }
  } finally {
    clearTimeout(streamTimer); streamTimer = 0;
    activeAbort = null;
    setStreamingState(false);
    // 若在后台生成完新回答时抽屉处于收起状态，在悬浮小球上显示未读提示角标
    if (
      drawerEl()?.classList.contains("hidden") &&
      (assistantMsg.content || assistantMsg.reasoning || assistantMsg.error)
    ) {
      unreadDotEl()?.classList.remove("hidden");
    }
    renderMessages();
  }
}

/**
 * 钳制悬浮球坐标在当前视口安全范围内
 */
function clampFabPosition(left, top, size = 56) {
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - size - margin);
  const maxTop = Math.max(margin, window.innerHeight - size - margin);
  return {
    left: Math.min(Math.max(margin, Math.round(left)), maxLeft),
    top: Math.min(Math.max(margin, Math.round(top)), maxTop),
  };
}

/**
 * 应用悬浮球坐标并可选持久化
 */
function applyFabPosition(left, top, persist = false, size) {
  const btn = fabEl();
  if (!btn) return;
  const pos = clampFabPosition(left, top, size || btn.offsetWidth || 56);
  btn.style.left = `${pos.left}px`;
  btn.style.top = `${pos.top}px`;
  btn.style.right = "auto";
  btn.style.bottom = "auto";
  if (persist) {
    try {
      localStorage.setItem(FAB_POS_KEY, JSON.stringify(pos));
    } catch {
      // 忽略本地存储异常
    }
  }
}

/**
 * 初始化悬浮小球全屏拖拽（区分点击与拖动，松手记住位置）
 */
function initDraggableFab() {
  const btn = fabEl();
  if (!btn) return;

  try {
    const saved = localStorage.getItem(FAB_POS_KEY);
    if (saved) {
      const pos = JSON.parse(saved);
      if (typeof pos?.left === "number" && typeof pos?.top === "number") {
        applyFabPosition(pos.left, pos.top, false);
      }
    }
  } catch {
    // 使用默认右下角位置
  }

  let dragState = null, dragFrame = 0, resizeFrame = 0;

  btn.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const rect = btn.getBoundingClientRect();
    dragState = {
      pointerId: e.pointerId,
      size: btn.offsetWidth,
      startX: e.clientX,
      startY: e.clientY,
      origLeft: rect.left,
      origTop: rect.top,
      moved: false,
    };
    try {
      btn.setPointerCapture(e.pointerId);
    } catch {
      // 忽略不支持指针捕获的容器
    }
  });

  btn.addEventListener("pointermove", (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) > 5) {
      dragState.moved = true;
      btn.classList.add("dragging");
    }
    if (dragState.moved) {
      dragState.left = dragState.origLeft + dx;
      dragState.top = dragState.origTop + dy;
      if (!dragFrame) dragFrame = requestAnimationFrame(() => {
        dragFrame = 0;
        if (dragState?.moved) applyFabPosition(dragState.left, dragState.top, false, dragState.size);
      });
    }
  });

  const finishDrag = (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const { moved: wasMoved, left, top, size } = dragState;
    cancelAnimationFrame(dragFrame); dragFrame = 0;
    dragState = null;
    btn.classList.remove("dragging");
    try {
      if (btn.hasPointerCapture(e.pointerId)) {
        btn.releasePointerCapture(e.pointerId);
      }
    } catch {
      // 忽略
    }

    if (wasMoved) {
      applyFabPosition(left, top, true, size);
      suppressNextFabClick = true;
      setTimeout(() => {
        suppressNextFabClick = false;
      }, 80);
    }
  };

  btn.addEventListener("pointerup", finishDrag);
  btn.addEventListener("pointercancel", finishDrag);

  window.addEventListener("resize", () => {
    if (resizeFrame || !btn.style.left || !btn.style.top) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      applyFabPosition(parseFloat(btn.style.left), parseFloat(btn.style.top), false);
    });
  });
}

/**
 * 打开 AI 助教抽屉（可选绑定题目上下文）
 */
export function openAiDrawer(contextObj = null) {
  if (!enabled) {
    uiHooks.onToast?.("当前账号未开通 AI 助教");
    return;
  }
  loadAiConfig();
  if (contextObj?.snapshot) {
    const prevId = boundContext?.snapshot?.dedupId;
    const nextId = contextObj.snapshot.dedupId;
    // 若切换到了一道全新题目且已有对话，重置会话避免上下文串题
    if (prevId && prevId !== nextId && chatMessages.length > 0 && !isStreaming) {
      chatMessages = [];
    }
    boundContext = contextObj;
  }
  unreadDotEl()?.classList.add("hidden");
  drawerEl()?.classList.remove("hidden");
  fabEl()?.classList.add("hidden");
  renderContextAndPrompts();
  renderMessages();
  clearTimeout(focusTimer);
  focusTimer = setTimeout(() => promptInputEl()?.focus(), 60);
}

export function closeAiDrawer() {
  cancelChatPaint();
  drawerEl()?.classList.add("hidden");
  fabEl()?.classList.remove("hidden");
}

/**
 * 从题目页直接带着问题呼出 AI 助教并立即提问
 */
export function askAiAboutQuestion(contextObj, presetPrompt = "") {
  if (!enabled) {
    uiHooks.onToast?.("当前账号未开通 AI 助教");
    return;
  }
  // 学情诊断等独立提问不应附带上一题的快照。
  if (!contextObj && presetPrompt) {
    if (isStreaming) {
      uiHooks.onToast?.("AI 正在回答中，请稍候或先停止生成");
      return;
    }
    if (boundContext) chatMessages = [];
    boundContext = null;
  }
  openAiDrawer(contextObj);
  if (presetPrompt) {
    sendUserPrompt(presetPrompt);
  }
}

export async function refreshAiSession(session) {
  enabled = Boolean(session?.aiAllowed);
  uiHooks.configEditable = Boolean(session?.aiConfigEditable);
  aiConfig.enabled = session?.aiServiceEnabled !== false;
  document.getElementById("aiToggleBtn")?.classList.toggle("hidden", !enabled);
  document.getElementById("aiSettingsToggleBtn")?.classList.toggle("hidden", !uiHooks.configEditable);
  if (!uiHooks.configEditable) document.getElementById("aiSettingsPanel")?.classList.add("hidden");
  if (!enabled) {
    cancelChatPaint();
    configPending = null;
    configRequest++;
    activeAbort?.abort();
    drawerEl()?.classList.add("hidden");
  }
  fabEl()?.classList.toggle("hidden", !enabled || !drawerEl()?.classList.contains("hidden"));
  if (enabled && chatVisible()) await loadAiConfig();
}

/**
 * 初始化绑定全局 AI 助教交互事件
 */
export function initAiAssistant(hooks = {}) {
  uiHooks = { ...uiHooks, ...hooks };
  refreshAiSession(hooks.session);
  initDraggableFab();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancelChatPaint();
    else if (chatVisible()) renderMessages();
  });

  document.getElementById("aiToggleBtn")?.addEventListener("click", () => {
    if (drawerEl()?.classList.contains("hidden")) openAiDrawer();
    else closeAiDrawer();
  });
  fabEl()?.addEventListener("click", () => {
    if (suppressNextFabClick) return;
    openAiDrawer();
  });
  document.getElementById("aiCloseBtn")?.addEventListener("click", closeAiDrawer);

  // 切换固定模式（固定后点击题目区域不会自动收起抽屉）
  const pinBtn = document.getElementById("aiPinBtn");
  pinBtn?.addEventListener("click", () => {
    isPinned = !isPinned;
    pinBtn.classList.toggle("active", isPinned);
    pinBtn.textContent = isPinned ? "📌 已固定" : "📌 固定";
    uiHooks.onToast?.(isPinned ? "已固定 AI 抽屉" : "已取消固定，点击题目区域可自动收起");
  });

  // 点击左侧题目、选项或页面其他区域时，直接收起 AI 抽屉为悬浮小球
  document.addEventListener("pointerdown", (e) => {
    const drawer = drawerEl();
    if (!drawer || drawer.classList.contains("hidden") || isPinned) return;
    if (e.target instanceof Element && e.target.closest(AI_TRIGGER_SELECTOR)) {
      return;
    }
    closeAiDrawer();
  });

  // Esc 键快捷收起 AI 抽屉
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const drawer = drawerEl();
    if (!drawer || drawer.classList.contains("hidden")) return;
    const lightboxOpen = !document.getElementById("lightboxModal")?.classList.contains("hidden");
    const exitModalOpen = !document.getElementById("exitExamModal")?.classList.contains("hidden");
    if (!lightboxOpen && !exitModalOpen) {
      closeAiDrawer();
    }
  });

  document.getElementById("aiMode")?.addEventListener("change", refreshConfigUi);
  document.getElementById("aiClearChatBtn")?.addEventListener("click", () => {
    if (isStreaming && activeAbort) activeAbort.abort();
    chatMessages = [];
    renderMessages();
  });

  document.getElementById("aiSettingsToggleBtn")?.addEventListener("click", () => {
    document.getElementById("aiSettingsPanel")?.classList.toggle("hidden");
  });

  document.getElementById("aiSaveConfigBtn")?.addEventListener("click", async () => {
    const baseUrl = document.getElementById("aiBaseUrlInput")?.value.trim();
    const model = document.getElementById("aiModelInput")?.value.trim();
    const apiKey = document.getElementById("aiApiKeyInput")?.value.trim();
    try {
      const res = await accountFetch("/api/ai/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl, model, apiKey }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存失败");
      aiConfig = data;
      document.getElementById("aiApiKeyInput").value = "";
      refreshConfigUi();
      document.getElementById("aiSettingsPanel")?.classList.add("hidden");
      uiHooks.onToast?.("AI 配置已保存");
    } catch (err) {
      uiHooks.onToast?.(`保存失败：${err.message}`);
    }
  });

  document.getElementById("aiTestConfigBtn")?.addEventListener("click", () => {
    document.getElementById("aiSettingsPanel")?.classList.add("hidden");
    boundContext = null;
    renderContextAndPrompts();
    sendUserPrompt("你好，请用一句话回复确认当前烟草备考助教连接正常。");
  });

  document.getElementById("aiSpoilToggle")?.addEventListener("change", (e) => {
    if (boundContext) {
      boundContext.spoilAnswer = Boolean(e.target.checked);
      renderContextAndPrompts();
    }
  });

  document.getElementById("aiUnbindContextBtn")?.addEventListener("click", () => {
    boundContext = null;
    renderContextAndPrompts();
    renderMessages();
  });

  document.getElementById("aiSendBtn")?.addEventListener("click", () => {
    sendUserPrompt(promptInputEl()?.value || "");
  });
  document.getElementById("aiStopBtn")?.addEventListener("click", () => {
    activeAbort?.abort();
  });

  promptInputEl()?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendUserPrompt(promptInputEl().value);
    }
  });

  if (chatVisible()) { renderContextAndPrompts(); renderMessages(); }
}
