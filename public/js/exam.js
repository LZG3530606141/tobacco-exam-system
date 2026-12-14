/**
 * 考场与刷题核心引擎 (exam.js)
 * 支持：模拟考试 (mock)、刷题练习 (practice)、背题模式 (recite)
 * 支持题型：单选题、多选题、判断题、材料分析题（左右分栏对照）、主观论述/写作/面试题
 */

import {
  addExamHistory,
  buildQuestionSnapshot,
  clearPaperProgress,
  flushSync,
  getNote,
  getQuestionKey,
  getState,
  getSyncSnapshot,
  needsUnloadWarning,
  onSyncStatusChange,
  isFavorite,
  markWrongMastered,
  recordWrongQuestion,
  removeSavedSession,
  saveNote,
  savePaperAnswer,
  savePaperCursor,
  saveTrainingSession,
  toggleFavorite,
} from "./store.js";

const TYPE_LABELS = {
  single: "单选题",
  multi: "多选题",
  judge: "判断题",
  material: "材料分析题",
  subjective: "主观论述题",
};

const MODE_LABELS = {
  mock: "模拟考试",
  practice: "刷题练习",
  recite: "背题模式",
};

/**
 * HTML 安全转义
 */
function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * 规范化静态资源路径，确保以 / 开头
 */
function imgSrc(p) {
  if (!p) return "";
  return p.startsWith("/") ? p : `/${p}`;
}

/**
 * 渲染图片列表 HTML
 */
function renderImages(images) {
  if (!images || !images.length) return "";
  return `<div class="q-images">${images
    .map((src) => `<img class="q-img" src="${esc(imgSrc(src))}" alt="试题附图" loading="lazy" decoding="async" />`)
    .join("")}</div>`;
}

/** Render an optional shared-material table, with a text fallback for legacy papers. */
function renderMaterialContent(mat, className) {
  const rows = mat.table;
  if (!Array.isArray(rows) || !Array.isArray(rows[0]) || !rows[0].length ||
      !rows.every(row => Array.isArray(row) && row.length === rows[0].length)) {
    return `<div class="${className}">${esc(mat.text)}</div>`;
  }
  const [headers, ...body] = rows;
  return `<div class="${className}">${esc(mat.intro || "")}</div><div class="exam-material-table-wrap">
    <table class="exam-material-table" aria-label="${esc(mat.title || "材料数据表")}">
      <thead><tr>${headers.map(cell => `<th scope="col">${esc(cell)}</th>`).join("")}</tr></thead>
      <tbody>${body.map(row => `<tr>${row.map((cell, index) => index ? `<td>${esc(cell)}</td>` : `<th scope="row">${esc(cell)}</th>`).join("")}</tr>`).join("")}</tbody>
    </table></div>`;
}

/**
 * 判断客观题是否答对
 */
function isObjectiveCorrect(q, userAnsArr) {
  const std = (q.answer || []).slice().sort().join("");
  const usr = (userAnsArr || []).slice().sort().join("");
  return Boolean(std) && std === usr;
}

/**
 * 格式化秒数为 MM:SS 或 HH:MM:SS
 */
function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

/**
 * 启动考场工作区
 * @param {HTMLElement} container 渲染目标容器
 * @param {Object} config 会话配置 { sessionId, paperId?, title, mode, timeLimitMinutes, questions, materials, initialIndex?, restoredSession?, onExit, onOpenLightbox, onToast }
 * @returns {Function} destroy 清理函数（离开考场时调用）
 */
export function mountExamSession(container, config) {
  const {
    sessionId,
    paperId = null,
    title,
    mode = "practice",
    timeLimitMinutes = 120,
    showScores = false,
    questions = [],
    materials = {},
    initialIndex = 0,
    restoredSession = null,
    onExit,
    onOpenLightbox,
    onToast,
    onAskAi,
  } = config;

  if (!questions.length) {
    container.innerHTML = `<div class="card"><p>当前没有可作答的题目。</p><button class="btn btn-primary" id="emptyBackBtn">返回</button></div>`;
    container.querySelector("#emptyBackBtn")?.addEventListener("click", () => onExit?.());
    return () => {};
  }

  // 解析每道题对应的材料对象（兼容试卷字典引用和题库内嵌材料）
  const getMaterial = (q) => {
    if (q.materialId && materials[q.materialId]) return materials[q.materialId];
    if (q.material) return q.material;
    return null;
  };

  // 构建每道题目的规范化键，用于收藏、错题、笔记联动
  const questionKeys = questions.map((q) => getQuestionKey(q, getMaterial(q)));

  // 初始化当前会话答案状态（优先从暂存训练记录恢复）
  const globalState = getState();
  const savedPaperAns = restoredSession?.userResponses
    ? restoredSession.userResponses
    : paperId && mode !== "mock"
    ? globalState.paperProgress[paperId]?.answers || {}
    : {};

  // userResponses[qId] = { selected: ['A'], text: '', submitted: true/false, selfEval: '' }
  const userResponses = {};
  questions.forEach((q, idx) => {
    const qId = q.id || q.dedupId || `q_${idx}`;
    const prev = savedPaperAns[qId];
    if (prev) {
      userResponses[qId] = {
        selected: Array.isArray(prev.selected) ? [...prev.selected] : [],
        text: prev.text || "",
        submitted: Boolean(prev.submitted),
        selfEval: prev.selfEval || "",
        answeredAt: prev.answeredAt,
      };
    } else {
      userResponses[qId] = { selected: [], text: "", submitted: false, selfEval: "" };
    }
  });

  // 初始定位游标、疑难标记与计时器状态
  let curIndex = Math.min(
    Math.max(
      0,
      restoredSession
        ? restoredSession.curIndex || 0
        : paperId && mode !== "mock"
        ? globalState.paperProgress[paperId]?.lastIndex || initialIndex
        : initialIndex
    ),
    questions.length - 1
  );
  const flaggedSet = new Set(Array.isArray(restoredSession?.flaggedIds) ? restoredSession.flaggedIds : []);

  let isFinished = false;
  let skipAutoSaveOnDestroy = false;
  let reviewFilter = "all"; // 'all' | 'wrong'
  let timerSeconds =
    restoredSession && typeof restoredSession.timerSeconds === "number"
      ? restoredSession.timerSeconds
      : mode === "mock"
      ? timeLimitMinutes * 60
      : 0;
  let elapsedSeconds =
    restoredSession && typeof restoredSession.elapsedSeconds === "number"
      ? restoredSession.elapsedSeconds
      : 0;
  let timerHandle = null, timerEl = null;
  let startedAt, initialElapsed, initialRemaining;
  // 每次进入/恢复考场重新锚定，主动暂存退出期间仍按原规则暂停。
  const readClock = () => {
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    elapsedSeconds = initialElapsed + (mode === "mock" ? Math.min(seconds, initialRemaining) : seconds);
    if (mode === "mock") timerSeconds = Math.max(0, initialRemaining - seconds);
    return mode === "mock" && timerSeconds === 0;
  };
  let mobileSheetOpen = false, materialCollapsed = false, lastMaterialKey = null;
  let destroyed = false, reportGeneration = 0, reportStatus = "syncing", modalTrigger;
  const lifetime = new AbortController();
  const listen = (id, fn) => document.getElementById(id)?.addEventListener("click", fn, { signal: lifetime.signal });
  const submitModal = document.getElementById("submitExamModal");
  const isAnswered = idx => { const response = userResponses[getQId(idx)]; return questions[idx].type === "subjective" ? Boolean(response.text.trim()) : response.selected.length > 0; };
  const firstUnanswered = () => questions.findIndex((_, idx) => !isAnswered(idx));
  const jump = idx => {
    if (idx < 0 || idx >= questions.length) return;
    mobileSheetOpen = false;
    if (idx === curIndex) syncSheet();
    else { curIndex = idx; render(); }
    container.querySelector(".question-panel")?.scrollIntoView({ block: "start" });
  };
  const updateBadge = ({level, statusText}) => {
    const badge = container.querySelector("#examSyncBadge");
    if (badge) { badge.className = "sync-pill is-" + level; badge.textContent = level === "error" ? "未同步 · 点击重试" : statusText; }
  };
  const unsubscribe = onSyncStatusChange(updateBadge);
  const closeSubmit = () => { submitModal.classList.add("hidden"); if (modalTrigger?.isConnected) modalTrigger.focus(); };
  const openSubmit = () => {
    if (isFinished) return;
    modalTrigger = document.activeElement;
    const done = countDoneQuestions(), remaining = questions.length - done, first = firstUnanswered();
    const flagged = questions.findIndex((_, idx) => flaggedSet.has(getQId(idx)));
    document.getElementById("submitModalStats").innerHTML = [["总题数",questions.length],["已作答",done],["未作答",remaining],["疑难标记",flaggedSet.size]].map(([label,value]) => `<div><small>${label}</small><strong>${esc(value)}</strong></div>`).join("");
    const alert = document.getElementById("submitModalAlert"), sync = getSyncSnapshot();
    alert.className = "state-banner" + (remaining ? " is-warning" : "");
    alert.textContent = (remaining ? `还有 ${remaining} 题未答。${mode === "mock" ? "未答客观题按错误计分，并计入错题本。" : "未答客观题不得分，但不会因未答而加入错题本。"}` : "已全部作答。交卷后将生成本次报告。") + (sync.level !== "synced" ? ` 当前进度：${sync.statusText}，交卷时将同步成绩。` : "");
    const unansweredBtn = document.getElementById("submitJumpUnansweredBtn"), flaggedBtn = document.getElementById("submitJumpFlaggedBtn");
    unansweredBtn.hidden = first < 0; unansweredBtn.textContent = `去答第 ${first + 1} 题`;
    flaggedBtn.hidden = flagged < 0; flaggedBtn.textContent = `检查第 ${flagged + 1} 题（共 ${flaggedSet.size} 题疑难）`;
    document.getElementById("submitConfirmBtn").textContent = remaining ? "仍要交卷" : "确认交卷";
    submitModal.classList.remove("hidden"); document.getElementById("submitCancelBtn").focus();
  };

  const getQId = (idx) => {
    const q = questions[idx];
    return q.id || q.dedupId || `q_${idx}`;
  };

  // 题型分组和答题卡只在挂载时构建；每次作答只累计状态差值。
  const groups = new Map();
  const answered = new Set();
  let sheetCells = [], previousIndex = -1;
  questions.forEach((q, idx) => {
    if (!groups.has(q.type)) groups.set(q.type, { indices: [], done: 0 });
    const group = groups.get(q.type);
    group.indices.push(idx);
    if (isAnswered(idx)) { answered.add(idx); group.done++; }
  });
  const countDoneQuestions = () => answered.size;
  const groupLabel = (type, group) => `${TYPE_LABELS[type] || type}（已答 ${group.done}/${group.indices.length}）`;
  function cellClass(idx) {
    const id = getQId(idx), response = userResponses[id], question = questions[idx];
    let cls = "sheet-cell";
    if (idx === curIndex) cls += " current";
    if (flaggedSet.has(id)) cls += " flagged";
    if (question.type !== "subjective" && mode === "practice" && response.submitted) {
      cls += isObjectiveCorrect(question, response.selected) ? " correct" : " wrong";
    } else if (answered.has(idx)) cls += " answered";
    return cls;
  }
  const setText = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  function updateProgress() {
    const done = answered.size, remaining = questions.length - done;
    setText(container.querySelector("#examProgress"), `第 ${curIndex + 1} / ${questions.length} 题 · 已答 ${done}`);
    setText(container.querySelector("#sheetCounts"), `已答 ${done} · 未答 ${remaining} · 疑难 ${flaggedSet.size}`);
    const mobile = container.querySelector("#mToggleSheetBtn");
    setText(mobile.firstChild, `答题卡 ${done}/${questions.length}`);
    setText(mobile.lastElementChild, `未答 ${remaining} · 疑难 ${flaggedSet.size}`);
    for (const index of previousIndex === curIndex ? [curIndex] : [previousIndex, curIndex]) {
      const node = sheetCells[index];
      if (!node) continue;
      const cls = cellClass(index);
      if (node.className !== cls) node.className = cls;
    }
    previousIndex = curIndex;
  }

  // 保存时仅复制有变更的答案，不能将可变的 selected 数组交给存档。
  let responseSnapshot = null;
  const changedIds = new Set();
  function snapshotResponses() {
    if (paperId && mode !== "mock") return null;
    if (!responseSnapshot) responseSnapshot = structuredClone(userResponses);
    else if (changedIds.size) {
      responseSnapshot = { ...responseSnapshot };
      for (const id of changedIds) responseSnapshot[id] = structuredClone(userResponses[id]);
    }
    changedIds.clear();
    return responseSnapshot;
  }

  /**
   * 构建当前训练进度快照，用于退出暂存与断点续考
   */
  const buildSessionSnapshot = () => ({
    sessionId,
    paperId,
    title,
    mode,
    timeLimitMinutes,
    curIndex,
    timerSeconds,
    elapsedSeconds,
    doneCount: countDoneQuestions(),
    totalQuestions: questions.length,
    flaggedIds: [...flaggedSet],
    // 整卷练习、背题共用 paperProgress，其余训练必须保留整份答卷。
    userResponses: snapshotResponses(),
    questions: paperId ? null : questions,
    materials: paperId ? null : materials,
    updatedAt: new Date().toISOString(),
  });

  // 作答、标记和切题时先落本机，服务器仍走 store 的串行防抖队列。
  let dirty = false, draftTimer = null, lastIndex = curIndex, savedAtSecond = -1;
  const checkpoint = () => {
    clearTimeout(draftTimer);
    if (destroyed || isFinished || skipAutoSaveOnDestroy || getState() !== globalState) return false;
    readClock();
    if (!dirty && curIndex === lastIndex && savedAtSecond === elapsedSeconds) return true;
    saveTrainingSession(buildSessionSnapshot());
    lastIndex = curIndex;
    savedAtSecond = elapsedSeconds;
    dirty = false;
    return true;
  };
  const saveOnLeave = () => {
    if (!isFinished && !destroyed && readClock()) submitExam(true);
    if (checkpoint() || getSyncSnapshot().hasPending) void flushSync(true);
  };
  const events = { signal: lifetime.signal };
  window.addEventListener("beforeunload", event => {
    saveOnLeave();
    if (needsUnloadWarning()) { event.preventDefault(); event.returnValue = ""; }
  }, events);
  window.addEventListener("pagehide", saveOnLeave, events);
  document.addEventListener("visibilitychange", () => {
    if (destroyed || isFinished) return;
    tick();
    if (document.hidden && !isFinished) saveOnLeave();
  }, events);

  /**
   * 持久化单题作答到 store（刷题模式实时保存，模考模式交卷统一保存）
   */
  const persistAnswer = (idx) => {
    dirty = true;
    const done = isAnswered(idx);
    if (done !== answered.has(idx)) {
      const type = questions[idx].type, group = groups.get(type);
      if (done) { answered.add(idx); group.done++; }
      else { answered.delete(idx); group.done--; }
      setText(group.heading, groupLabel(type, group));
      updateProgress();
    }
    if (!paperId || mode === "mock") { changedIds.add(getQId(idx)); return; }
    const qId = getQId(idx);
    savePaperAnswer(paperId, qId, userResponses[qId]);
  };

  /**
   * 提交单道客观题判分（刷题模式）
   */
  const commitObjectiveAnswer = (idx) => {
    const q = questions[idx];
    const qId = getQId(idx);
    const resp = userResponses[qId];
    if (!resp.selected.length) {
      onToast?.("请先选择至少一个选项");
      return;
    }
    resp.submitted = true;
    persistAnswer(idx);

    if (q.answer && q.answer.length) {
      const ok = isObjectiveCorrect(q, resp.selected);
      const snap = buildQuestionSnapshot(q, getMaterial(q), title, paperId || "");
      if (!ok) {
        recordWrongQuestion(snap, resp.selected);
      } else if (getState().wrongBook[snap.dedupId]) {
        // 如果是在错题重刷中做对，提示用户可移出或自动标为已掌握
        markWrongMastered(snap.dedupId, true);
      }
    }
    render();
  };

  /**
   * 交卷结算（模拟考试或主动查看总评）
   */
  const submitExam = (autoTimeout = false) => {
    if (isFinished) return;
    if (readClock()) autoTimeout = true;
    closeSubmit(); closeExitModal();
    isFinished = true;
    timerEl = null;
    sheetCells = [];
    for (const group of groups.values()) group.heading = null;
    clearTimeout(draftTimer);
    if (timerHandle) {
      clearTimeout(timerHandle);
      timerHandle = null;
    }

    // 遍历所有题目结算客观题成绩与错题本
    let objTotal = 0;
    let objCorrect = 0;
    let objectiveScore = 0;
    let objectiveMaxScore = 0;
    let subjectiveMaxScore = 0;
    let subjTotal = 0;
    let subjDone = 0;
    const byType = {};

    questions.forEach((q, idx) => {
      const qId = getQId(idx);
      const resp = userResponses[qId];
      const t = q.type || "single";
      if (!byType[t]) byType[t] = { total: 0, correct: 0, answered: 0 };
      byType[t].total += 1;

      const points = Number.isFinite(q.points) && q.points > 0 ? q.points : 0;
      if (t === "subjective") {
        subjectiveMaxScore += points;
        subjTotal += 1;
        if (resp.text.trim()) {
          subjDone += 1;
          byType[t].answered += 1;
        }
      } else {
        objTotal += 1;
        objectiveMaxScore += points;
        resp.submitted = true;
        if (resp.selected.length > 0) {
          byType[t].answered += 1;
          const ok = isObjectiveCorrect(q, resp.selected);
          if (ok) {
            objCorrect += 1;
            objectiveScore += points;
            byType[t].correct += 1;
          } else {
            const snap = buildQuestionSnapshot(q, getMaterial(q), title, paperId || "");
            recordWrongQuestion(snap, resp.selected);
          }
        } else {
          // 模考未作答的客观题也计入错题本便于复习
          if (mode === "mock") {
            const snap = buildQuestionSnapshot(q, getMaterial(q), title, paperId || "");
            recordWrongQuestion(snap, []);
          }
        }
      }

      if (paperId) {
        savePaperAnswer(paperId, qId, resp);
      }
    });

    const accuracy = objTotal > 0 ? Math.round((objCorrect / objTotal) * 100) : 0;

    // 正式交卷后清理对应的未完成暂存草稿
    removeSavedSession(sessionId);

    // 记入模考成绩历史
    if (objTotal > 0 || subjDone > 0) {
      addExamHistory({
        id: `${sessionId}_${Date.now()}`,
        paperId,
        title,
        mode,
        totalQuestions: questions.length,
        objTotal,
        objCorrect,
        subjTotal,
        subjDone,
        accuracy,
        elapsedSeconds,
        byType,
        finishedAt: new Date().toISOString(),
      });
    }

    if (autoTimeout) {
      onToast?.("考试时间已到，系统已自动交卷");
    }
    reportStatus = "syncing";
    renderReport({ objTotal, objCorrect, subjTotal, subjDone, accuracy, byType, objectiveScore, objectiveMaxScore, subjectiveMaxScore });
    syncReport();
  };

  /**
   * 渲染交卷后的成绩分析报告页
   */
  const paintReportSync = () => {
    const banner = container.querySelector("#reportSyncBanner"); if (!banner) return;
    banner.className = "state-banner" + (reportStatus === "syncing" ? "" : reportStatus === "error" ? " is-error" : " is-success");
    banner.textContent = reportStatus === "syncing" ? "正在同步成绩与错题到服务器…" : reportStatus === "error" ? "成绩与错题尚未保存到服务器，已保留在本机缓存。" : "成绩与错题已同步到服务器。";
    if (reportStatus === "error") {
      const retry = document.createElement("button"); retry.id = "retryReportSyncBtn"; retry.className = "btn btn-outline btn-sm"; retry.textContent = "立即重试同步"; retry.addEventListener("click", syncReport); banner.append(" ",retry);
    }
  };
  const syncReport = async () => {
    const generation = ++reportGeneration;
    if (reportStatus !== "syncing") { reportStatus = "syncing"; paintReportSync(); }
    const ok = await flushSync(); if (destroyed || !isFinished || generation !== reportGeneration) return;
    reportStatus = ok ? "synced" : "error"; paintReportSync();
  };
  const renderReport = (summary) => {
    const { objTotal, objCorrect, subjTotal, subjDone, accuracy, byType, objectiveScore, objectiveMaxScore, subjectiveMaxScore } = summary;
    const reviewItems = questions
      .map((q, idx) => ({ q, idx, qId: getQId(idx), resp: userResponses[getQId(idx)] }))
      .filter(({ q, resp, qId }) => {
        if (reviewFilter === "flagged") return flaggedSet.has(qId);
        if (reviewFilter === "wrong") {
          if (q.type === "subjective") return !resp.text.trim();
          return !isObjectiveCorrect(q, resp.selected);
        }
        return true;
      });

    container.innerHTML = `
      <div class="exam-header-bar">
        <div class="exam-meta-left">
          <button type="button" class="btn btn-outline btn-sm" id="reportBackBtn">← 返回</button>
          <h2 class="exam-title">考试评估报告：${esc(title)}</h2>
        </div>
        <div class="topbar-actions">
          ${objCorrect < objTotal ? `<button class="btn btn-primary btn-sm" id="retryWrongReportBtn">错题专项重刷</button>` : ""}
          <button type="button" class="btn btn-outline btn-sm" id="retryExamBtn">重新作答</button>
        </div>
      </div>

      <div id="reportSyncBanner" role="status"></div>
      <div class="card report-hero">
        <div>
          <div class="score-circle" style="--pct:${objTotal > 0 ? accuracy : 100}">
            <div class="score-circle-inner">
              <div class="score-num">${objTotal > 0 ? `${accuracy}%` : `${subjDone}/${subjTotal}`}</div>
              <div class="muted-text">${objTotal > 0 ? "客观题正确率" : "主观题已作答"}</div>
            </div>
          </div>
        </div>
        <div>
          <h3 style="margin-top:0">作答概况</h3>
          <div class="tags-row" style="margin-bottom:14px">
            <span class="tag tag-primary">模式：${MODE_LABELS[mode]}</span>
            <span class="tag tag-info">用时：${formatDuration(elapsedSeconds)}</span>
            ${
              objTotal > 0
                ? `<span class="tag tag-success">客观题答对：${objCorrect} / ${objTotal}</span>`
                : ""
            }
            ${
              subjTotal > 0
                ? `<span class="tag tag-accent">主观题作答：${subjDone} / ${subjTotal}</span>`
                : ""
            }
          </div>
          ${showScores ? `<p class="state-banner" id="paperScoreSummary">客观题得分：<strong>${esc(objectiveScore)} / ${esc(objectiveMaxScore)} 分</strong>${subjectiveMaxScore ? ` · 主观题满分 ${esc(subjectiveMaxScore)} 分，请对照评分点自评（未计入上面的得分）。` : ""}</p>` : ""}
          <div class="type-breakdown-list">
            ${Object.entries(byType)
              .map(([t, info]) => {
                const pct =
                  t === "subjective"
                    ? Math.round((info.answered / info.total) * 100)
                    : Math.round((info.correct / info.total) * 100);
                const labelText =
                  t === "subjective"
                    ? `已写 ${info.answered}/${info.total}`
                    : `对 ${info.correct}/${info.total} (${pct}%)`;
                return `
                  <div class="breakdown-row">
                    <span>${TYPE_LABELS[t] || t}</span>
                    <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                    <span class="muted-text" style="text-align:right">${labelText}</span>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="section-header">
          <h3 class="section-title">逐题解析复盘（${reviewItems.length} 题）</h3>
          <div class="chip-group">
            <button type="button" class="chip ${reviewFilter === "all" ? "active" : ""}" data-rfilter="all">全部题目 (${questions.length})</button>
            <button type="button" class="chip ${reviewFilter === "wrong" ? "active" : ""}" data-rfilter="wrong">错题与未答</button>
            ${flaggedSet.size ? `<button class="chip ${reviewFilter === "flagged" ? "active" : ""}" data-rfilter="flagged">疑难标记</button>` : ""}
          </div>
        </div>
        ${
          reviewItems.length === 0
            ? `<p class="muted-text">恭喜！本次作答暂无错题。</p>`
            : reviewItems
                .map(({ q, idx, resp }) => {
                  const mat = getMaterial(q);
                  const isSubj = q.type === "subjective";
                  const ok = !isSubj && isObjectiveCorrect(q, resp.selected);
                  const userStr = isSubj
                    ? resp.text.trim() || "（未作答）"
                    : resp.selected.length
                    ? resp.selected.join("")
                    : "未选";
                  const stdStr = (q.answer || []).join("") || "见解析";
                  return `
                    <div class="list-item-card">
                      <div class="q-top-bar">
                        <div class="tags-row">
                          <strong>第 ${idx + 1} 题</strong>
                          <span class="tag">${esc(TYPE_LABELS[q.type] || q.type)}</span>
                          ${
                            isSubj
                              ? `<span class="tag tag-accent">主观题自评</span>`
                              : ok
                              ? `<span class="tag tag-success">回答正确</span>`
                              : `<span class="tag tag-danger">回答错误</span>`
                          }
                        </div>
                        <button type="button" class="btn btn-outline btn-sm" data-report-ai="${idx}">✨ 问 AI 精讲</button>
                      </div>
                      ${
                        mat
                          ? `<details style="margin-bottom:10px"><summary class="muted-text" style="cursor:pointer">查看关联材料</summary><div class="analysis-box" style="margin-top:8px">${renderMaterialContent(mat, "analysis-text")}${renderImages(mat.images)}</div></details>`
                          : ""
                      }
                      <div class="q-stem" style="margin-bottom:10px">${esc(q.stem || "（请结合附图作答）")}</div>
                      ${renderImages(q.stemImages)}
                      ${
                        q.options?.length
                          ? `<div class="options-list" style="margin-bottom:10px">${q.options
                              .map((o) => {
                                const isStd = (q.answer || []).includes(o.key);
                                const isUsr = resp.selected.includes(o.key);
                                let cls = "option-item locked";
                                if (isStd) cls += q.type === "multi" && !isUsr ? " missed" : " correct";
                                else if (isUsr && !isStd) cls += " wrong";
                                return `<div class="${cls}"><span class="option-key">${esc(o.key)}</span><div class="option-body">${esc(o.text)}${renderImages(o.images)}</div></div>`;
                              })
                              .join("")}</div>`
                          : ""
                      }
                      <div class="analysis-box ${isSubj ? "" : ok ? "correct-box" : "wrong-box"}">
                        <div class="analysis-ans-row">
                          ${
                            isSubj
                              ? `<span>您的作答：</span>`
                              : `<span>正确答案：${esc(stdStr)}</span><span class="muted-text">您的选择：${esc(userStr)}</span>`
                          }
                        </div>
                        ${isSubj ? `<p class="analysis-text" style="margin-top:0">${esc(userStr)}</p><hr class="divider"/>` : ""}
                        ${
                          q.analysis
                            ? `<div class="analysis-text"><strong>参考解析：</strong>${esc(q.analysis)}</div>`
                            : q.analysisImages?.length
                            ? `<div class="analysis-text"><strong>参考解析：</strong>详见下方解析图</div>`
                            : `<div class="analysis-text"><strong>参考解析：</strong>暂无解析</div>`
                        }
                        ${renderImages(q.analysisImages)}
                      </div>
                    </div>
                  `;
                })
                .join("")
        }
      </div>
    `;

    paintReportSync();
    container.querySelector("#retryWrongReportBtn")?.addEventListener("click", () => config.onRetryWrong?.({ sessionId:`review_${Date.now()}`, title:`错题专项重刷 · ${title}`, mode:"practice", materials, questions:questions.filter((item,idx) => item.type !== "subjective" && !isObjectiveCorrect(item,userResponses[getQId(idx)].selected)) }));
    container.querySelector("#reportBackBtn")?.addEventListener("click", () => onExit?.());
    container.querySelector("#retryExamBtn")?.addEventListener("click", () => {
      if (paperId && mode !== "mock") clearPaperProgress(paperId);
      removeSavedSession(sessionId);
      questions.forEach((_, idx) => {
        userResponses[getQId(idx)] = { selected: [], text: "", submitted: false, selfEval: "" };
      });
      answered.clear(); previousIndex = -1; responseSnapshot = null; changedIds.clear();
      for (const group of groups.values()) group.done = 0;
      reviewFilter = "all"; mobileSheetOpen = false; flaggedSet.clear();
      isFinished = false;
      curIndex = 0;
      timerSeconds = mode === "mock" ? timeLimitMinutes * 60 : 0;
      elapsedSeconds = 0;
      lastIndex = 0; savedAtSecond = -1; dirty = false;
      startTimer();
      render();
      tick();
    });
    container.querySelectorAll("[data-rfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (reviewFilter === btn.dataset.rfilter) return;
        reviewFilter = btn.dataset.rfilter;
        renderReport(summary);
      });
    });
  };

  // 报告可含数百题，与题图共用一个监听器，销毁考场时统一解除。
  container.addEventListener("click", event => {
    const img = event.target.closest(".q-img");
    if (img) return onOpenLightbox?.(img.getAttribute("src"));
    const btn = event.target.closest("[data-report-ai]");
    if (!btn || !isFinished) return;
    const idx = Number(btn.dataset.reportAi), item = questions[idx];
    if (!item) return;
    const response = userResponses[getQId(idx)];
    onAskAi?.({
      snapshot: buildQuestionSnapshot(item, getMaterial(item), title, paperId || ""),
      userAnswer: response?.selected || [], userText: response?.text || "", spoilAnswer: true,
    }, "请结合标准答案与我的作答情况，精讲这道题的解题步骤与易错点。");
  }, events);

  /**
   * 渲染主考场界面
   */
  function syncSheet() {
    container.querySelector("#examSheet").classList.toggle("is-open", mobileSheetOpen);
    container.querySelector("#sheetBackdrop").classList.toggle("is-open", mobileSheetOpen);
    const button = container.querySelector("#mToggleSheetBtn");
    if (button.getAttribute("aria-expanded") !== String(mobileSheetOpen)) button.setAttribute("aria-expanded", String(mobileSheetOpen));
  }
  function toggleSheet() {
    mobileSheetOpen = !mobileSheetOpen;
    syncSheet();
    container.querySelector(mobileSheetOpen ? "#closeSheetBtn" : "#mToggleSheetBtn")?.focus();
  }
  const render = () => {
    if (isFinished) return;
    const q = questions[curIndex];
    const qId = getQId(curIndex);
    const key = questionKeys[curIndex];
    const resp = userResponses[qId];
    const mat = getMaterial(q);
    const materialKey = q.materialId || (mat ? JSON.stringify([mat.text, mat.images]) : null);
    if (materialKey !== lastMaterialKey) { lastMaterialKey = materialKey; materialCollapsed = false; }
    const fav = isFavorite(key);
    const flagged = flaggedSet.has(qId);
    const noteText = getNote(key);

    const isSubj = q.type === "subjective";
    const showResult =
      mode === "recite" || (mode === "practice" && resp.submitted);
    const isMulti = q.type === "multi" || (q.answer && q.answer.length > 1);
    const objOk = !isSubj && showResult && isObjectiveCorrect(q, resp.selected);

    if (paperId && mode !== "mock") {
      savePaperCursor(paperId, curIndex);
    }

    if (dirty || curIndex !== lastIndex) checkpoint();

    // 统计已作答数量
    const doneCount = countDoneQuestions();
    const canSaveDraft = mode !== "recite" && (mode === "mock" || !paperId);

    const bind = (id, fn) => container.querySelector("#" + id)?.addEventListener("click", fn);
    if (!timerEl) {
      container.innerHTML = `
        <div class="exam-header-bar">
          <div class="exam-meta-left">
            <button type="button" class="btn btn-outline btn-sm" id="examExitBtn">← 暂存并退出</button>
            <div>
              <h2 class="exam-title">${esc(title)}</h2>
              <span class="tag">${esc(MODE_LABELS[mode])}</span>
            </div>
          </div>
          <div class="topbar-actions">
            <span id="examProgress">第 ${curIndex + 1} / ${questions.length} 题 · 已答 ${doneCount}</span>
            <button class="sync-pill" id="examSyncBadge"></button>
            ${canSaveDraft ? '<button class="btn btn-outline btn-sm" id="saveDraftNowBtn">暂存进度</button><button class="btn btn-ghost btn-sm" id="exitOptionsBtn">退出选项</button>' : ""}
            <span class="exam-timer ${mode === "mock" && timerSeconds <= 300 ? "urgent" : ""}" id="examTimerEl">
              ${mode === "mock" ? `剩余 ${formatDuration(timerSeconds)}` : `用时 ${formatDuration(elapsedSeconds)}`}
            </span>
            ${
              mode !== "recite"
                ? `<button type="button" class="btn btn-primary btn-sm" id="finishExamBtn">${mode === "mock" ? "交卷" : "结束并看报告"}</button>`
                : ""
            }
          </div>
        </div>

        <div class="exam-layout">
          <div class="exam-split-body"></div>
          <button class="sheet-backdrop ${mobileSheetOpen ? "is-open" : ""}" id="sheetBackdrop" aria-label="关闭答题卡"></button>
          <aside class="answer-sheet ${mobileSheetOpen ? "is-open" : ""}" id="examSheet">
            <div class="section-header" style="margin-bottom:0">
              <strong>答题卡</strong>
              <small id="sheetCounts">已答 ${doneCount} · 未答 ${questions.length - doneCount} · 疑难 ${flaggedSet.size}</small><button class="btn-close" id="closeSheetBtn" aria-label="关闭答题卡">×</button>
            </div>
            <div class="sheet-legend">
              <span><i class="legend-dot" style="background:var(--primary-soft);border:1px solid var(--primary)"></i>已答</span>
              ${
                mode === "practice"
                  ? `<span><i class="legend-dot" style="background:var(--success)"></i>对</span>
                     <span><i class="legend-dot" style="background:var(--danger)"></i>错</span>`
                  : ""
              }
              <span><i class="legend-dot" style="background:var(--accent)"></i>疑难</span>
            </div>
            <div class="sheet-groups">${Array.from(groups, ([type, group]) => `
              ${groups.size > 1 ? `<h3 class="sheet-group-title" data-group="${esc(type)}">${esc(groupLabel(type, group))}</h3>` : ""}
              <div class="sheet-grid">${group.indices.map(idx => `<button type="button" class="${cellClass(idx)}" data-jump="${idx}">${idx + 1}</button>`).join("")}</div>
            `).join("")}</div>
            <div class="sheet-footer"><button class="btn btn-outline btn-sm" id="jumpFirstUnansweredBtn">跳至首道未答</button>${mode !== "recite" ? '<button class="btn btn-primary btn-sm" id="sheetSubmitBtn">交卷</button>' : ""}</div>
          </aside>
        </div>
      `;

      timerEl = container.querySelector("#examTimerEl");
      for (const cell of container.querySelectorAll("[data-jump]")) sheetCells[Number(cell.dataset.jump)] = cell;
      for (const heading of container.querySelectorAll("[data-group]")) groups.get(heading.dataset.group).heading = heading;
      container.querySelector("#examSheet").addEventListener("click", event => {
        const cell = event.target.closest("[data-jump]");
        if (cell) jump(Number(cell.dataset.jump));
      });
      updateBadge(getSyncSnapshot());
      bind("examSyncBadge", async () => { if (getSyncSnapshot().level === "error") onToast?.(await flushSync() ? "已重新同步到服务器" : "服务器仍不可用，已保留在本机缓存"); });
      bind("saveDraftNowBtn", async event => { const btn = event.currentTarget; btn.disabled = true; await saveDraft(); btn.disabled = false; });
      bind("sheetSubmitBtn", openSubmit);
      for (const id of ["closeSheetBtn", "sheetBackdrop"]) bind(id, toggleSheet);
      bind("jumpFirstUnansweredBtn", () => { const idx = firstUnanswered(); if (idx < 0) onToast?.("已全部作答"); else jump(idx); });
      // 导航销毁前同步落盘，首页可立即看到最新草稿。
      bind("examExitBtn", () => onExit?.());
      bind("exitOptionsBtn", () => openExitModal(countDoneQuestions()));

      container.querySelector("#finishExamBtn")?.addEventListener("click", openSubmit);
    }
    const split = container.querySelector(".exam-split-body");
    split.outerHTML = `
        <div class="exam-split-body ${mat ? "has-material" : ""}">
          ${
            mat
              ? `
                <aside class="material-panel">
                  <button type="button" class="material-header" id="toggleMaterialBtn" aria-expanded="${!materialCollapsed}">
                    <span>${esc(mat.title || "背景资料")}</span>
                    <span>${materialCollapsed ? "展开材料 ▾" : "收起材料 ▴"}</span>
                  </button><div id="materialBody" ${materialCollapsed ? "hidden" : ""}>
                  ${renderMaterialContent(mat, "material-content")}
                  ${renderImages(mat.images)}</div>
                </aside>
              `
              : ""
          }

          <section class="question-panel">
            <div class="q-top-bar">
              <div class="tags-row">
                <span class="tag tag-primary">第 ${curIndex + 1} 题</span>
                <span class="tag tag-info">${esc(TYPE_LABELS[q.type] || q.type)}</span>
                ${q.sectionName ? `<span class="tag">${esc(q.sectionName)}</span>` : ""}
                ${showScores && Number.isFinite(q.points) ? `<span class="tag">${esc(q.points)} 分</span>` : ""}
              </div>
              <div class="tags-row">
                <button type="button" class="btn btn-ghost btn-sm" id="flagBtn" title="快捷键 M">
                  ${flagged ? "★ 已标记疑难" : "☆ 标记疑难"}
                </button>
                <button type="button" class="btn btn-ghost btn-sm" id="favBtn" title="快捷键 F">
                  ${fav ? "♥ 已收藏" : "♡ 收藏本题"}
                </button>
                <button type="button" class="btn btn-outline btn-sm" id="askAiBtn" title="向 AI 助教提问本题">
                  ✨ 问 AI
                </button>
              </div>
            </div>

            ${isMulti && !isSubj ? `<p class="state-banner">多选题 · 少选错选不得分${mode === "practice" && !resp.submitted ? "。选完后请点击下方“确认多选答案”。" : ""}</p>` : ""}
            <div class="q-stem">${esc(q.stem || "（请观察下列附图作答）")}</div>
            ${renderImages(q.stemImages)}

            ${
              isSubj
                ? `
                  <div class="subjective-box">
                    <textarea class="subjective-textarea" id="subjInput" placeholder="在此输入您的作答要点、申论提纲或面试思路...">${esc(resp.text)}</textarea>
                    <div class="subjective-meta">
                      <span class="muted-text" id="subjCharCount">已输入 ${resp.text.length} 字</span>
                      <div class="tags-row">
                        ${
                          mode === "practice" && !resp.submitted
                            ? `<button type="button" class="btn btn-primary btn-sm" id="revealSubjBtn">提交并查看参考答案</button>`
                            : ""
                        }
                      </div>
                    </div>
                  </div>
                `
                : `
                  <div class="options-list">
                    ${(q.options || [])
                      .map((opt) => {
                        const isSelected = resp.selected.includes(opt.key);
                        const isStd = (q.answer || []).includes(opt.key);
                        let cls = "option-item";
                        if (showResult) cls += " locked";
                        if (showResult) {
                          if (isStd) cls += mode !== "recite" && isMulti && !isSelected ? " missed" : " correct";
                          else if (isSelected && !isStd) cls += " wrong";
                        } else if (isSelected) {
                          cls += " selected";
                        }
                        return `
                          <button type="button" class="${cls}" data-opt-key="${esc(opt.key)}">
                            <span class="option-key">${esc(opt.key)}</span>
                            <div class="option-body">
                              <span>${esc(opt.text)}</span>
                              ${renderImages(opt.images)}
                            </div>
                          </button>
                        `;
                      })
                      .join("")}
                  </div>
                  ${
                    mode === "practice" && isMulti && !resp.submitted
                      ? `<div style="margin-bottom:14px"><button type="button" class="btn btn-primary" id="confirmMultiBtn">确认多选答案</button></div>`
                      : ""
                  }
                `
            }

            ${
              showResult
                ? `
                  <div class="analysis-box ${isSubj ? "" : objOk ? "correct-box" : "wrong-box"}">
                    ${
                      isSubj
                        ? `
                          <div class="analysis-ans-row">
                            <span>参考思路与范文</span>
                            ${
                              mode === "practice"
                                ? `
                                  <div class="chip-group">
                                    <button type="button" class="chip ${resp.selfEval === "miss" ? "active" : ""}" data-self-eval="miss">未掌握（加入错题）</button>
                                    <button type="button" class="chip ${resp.selfEval === "ok" ? "active" : ""}" data-self-eval="ok">基本掌握</button>
                                    <button type="button" class="chip ${resp.selfEval === "good" ? "active" : ""}" data-self-eval="good">已掌握</button>
                                  </div>
                                `
                                : ""
                            }
                          </div>
                        `
                        : `
                          <div class="analysis-ans-row">
                            <span>${objOk ? "✓ 回答正确" : resp.selected.length ? "✗ 回答错误" : "参考答案"}</span>
                            <span>标准答案：<strong>${esc((q.answer || []).join(", ") || "见解析")}</strong></span>
                            ${
                              resp.selected.length
                                ? `<span class="muted-text">您的选择：${esc(resp.selected.join(", "))}</span>`
                                : ""
                            }
                          </div>
                        `
                    }
                    ${
                      q.analysis
                        ? `<div class="analysis-text">${esc(q.analysis)}</div>`
                        : q.analysisImages?.length
                        ? ""
                        : `<div class="analysis-text">暂无详细解析</div>`
                    }
                    ${renderImages(q.analysisImages)}
                    <div style="margin-top:10px">
                      <button type="button" class="btn btn-outline btn-sm" id="askAiDeepBtn">✨ 没看懂？让 AI 助教深度讲解</button>
                    </div>
                  </div>
                `
                : ""
            }

            <details class="note-editor" ${noteText ? "open" : ""}><summary>个人笔记</summary>
              <div class="section-header" style="margin-bottom:6px">
                <span class="muted-text"><strong>个人笔记</strong>（自动随题保存）</span>
              </div>
              <textarea class="note-textarea" id="noteInput" data-note-key="${esc(key)}" placeholder="记录易错点、口诀或关联法规...">${esc(noteText)}</textarea>
            </details>

            <div class="q-nav-footer">
              <button type="button" class="btn btn-outline" id="prevQBtn" ${curIndex === 0 ? "disabled" : ""}>← 上一题</button>
              <span class="muted-text">快捷键：A-D 选答案 · ← / → 切题 · F 收藏 · M 标记</span>
              <button type="button" class="btn btn-primary" id="nextQBtn" ${curIndex === questions.length - 1 ? "disabled" : ""}>下一题 →</button>
            </div>
          </section>
        </div>
    `.trim();
    container.querySelector(".exam-mobile-bar")?.remove();
    container.insertAdjacentHTML("beforeend", `<div class="exam-mobile-bar"><button class="btn btn-outline" id="mPrevQBtn" ${curIndex ? "" : "disabled"}>上一题</button><button class="btn btn-outline" id="mToggleSheetBtn" aria-controls="examSheet" aria-expanded="${mobileSheetOpen}">答题卡 ${doneCount}/${questions.length}<small>未答 ${questions.length - doneCount} · 疑难 ${flaggedSet.size}</small></button>${mode === "practice" && isMulti && !resp.submitted ? '<button class="btn btn-primary" id="mConfirmMultiBtn">确认答案</button>' : `<button class="btn btn-outline" id="mNextQBtn" ${curIndex === questions.length - 1 ? "disabled" : ""}>下一题</button>`}${mode !== "recite" ? '<button class="btn btn-primary" id="mFinishExamBtn">交卷</button>' : ""}</div>`);
    bind("toggleMaterialBtn", event => {
      materialCollapsed = !materialCollapsed;
      container.querySelector("#materialBody").hidden = materialCollapsed;
      event.currentTarget.setAttribute("aria-expanded", String(!materialCollapsed));
      event.currentTarget.lastElementChild.textContent = materialCollapsed ? "展开材料 ▾" : "收起材料 ▴";
    });
    bind("mFinishExamBtn", openSubmit);
    bind("mToggleSheetBtn", toggleSheet);
    bind("mPrevQBtn", () => jump(curIndex - 1)); bind("mNextQBtn", () => jump(curIndex + 1));
    bind("mConfirmMultiBtn", () => commitObjectiveAnswer(curIndex));
    syncSheet();
    updateProgress();

    container.querySelector("#flagBtn")?.addEventListener("click", () => {
      if (flaggedSet.has(qId)) flaggedSet.delete(qId);
      else flaggedSet.add(qId);
      dirty = true;
      checkpoint();
      setText(container.querySelector("#flagBtn"), flaggedSet.has(qId) ? "★ 已标记疑难" : "☆ 标记疑难");
      updateProgress();
    });

    container.querySelector("#favBtn")?.addEventListener("click", () => {
      const snap = buildQuestionSnapshot(q, mat, title, paperId || "");
      const added = toggleFavorite(snap);
      onToast?.(added ? "已加入收藏夹" : "已取消收藏");
      setText(container.querySelector("#favBtn"), added ? "♥ 已收藏" : "♡ 收藏本题");
    });

    const triggerAskAi = (presetPrompt = "") => {
      const snap = buildQuestionSnapshot(q, mat, title, paperId || "");
      onAskAi?.(
        {
          snapshot: snap,
          userAnswer: resp.selected || [],
          userText: resp.text || "",
          spoilAnswer: Boolean(showResult),
        },
        presetPrompt
      );
    };

    container.querySelector("#askAiBtn")?.addEventListener("click", () => triggerAskAi(""));
    container.querySelector("#askAiDeepBtn")?.addEventListener("click", () =>
      triggerAskAi("这道题的解析我还不太明白，请用更通俗的语言逐步拆解讲透。")
    );

    // 选项点击逻辑
    container.querySelectorAll("[data-opt-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (showResult) return;
        const optKey = btn.dataset.optKey;
        if (!isMulti && resp.selected.length === 1 && resp.selected[0] === optKey) return;
        resp.answeredAt = new Date().toISOString();
        if (isMulti) {
          const pos = resp.selected.indexOf(optKey);
          if (pos >= 0) resp.selected.splice(pos, 1);
          else resp.selected.push(optKey);
        } else {
          resp.selected = [optKey];
          if (mode === "practice") return commitObjectiveAnswer(curIndex);
        }
        persistAnswer(curIndex);
        checkpoint();
        for (const option of container.querySelectorAll("[data-opt-key]")) {
          option.classList.toggle("selected", resp.selected.includes(option.dataset.optKey));
        }
      });
    });

    container.querySelector("#confirmMultiBtn")?.addEventListener("click", () => {
      commitObjectiveAnswer(curIndex);
    });

    // 主观题输入与提交
    const subjInput = container.querySelector("#subjInput");
    if (subjInput) {
      subjInput.addEventListener("input", () => {
        resp.text = subjInput.value;
        resp.answeredAt = new Date().toISOString();
        const cntEl = container.querySelector("#subjCharCount");
        if (cntEl) cntEl.textContent = `已输入 ${resp.text.length} 字`;
        persistAnswer(curIndex);
        clearTimeout(draftTimer);
        draftTimer = setTimeout(checkpoint, 300);
      });
    }

    container.querySelector("#revealSubjBtn")?.addEventListener("click", () => {
      resp.submitted = true;
      persistAnswer(curIndex);
      render();
    });

    container.querySelectorAll("[data-self-eval]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = btn.dataset.selfEval;
        resp.selfEval = val;
        persistAnswer(curIndex);
        const snap = buildQuestionSnapshot(q, mat, title, paperId || "");
        if (val === "miss") {
          recordWrongQuestion(snap, []);
          onToast?.("已将本题加入错题本");
        } else if (getState().wrongBook[snap.dedupId]) {
          markWrongMastered(snap.dedupId, true);
        }
        render();
      });
    });

    // 个人笔记实时保存
    const noteInput = container.querySelector("#noteInput");
    if (noteInput) {
      noteInput.addEventListener("change", async () => {
        const snap = buildQuestionSnapshot(q, mat, title, paperId || "");
        saveNote(snap, noteInput.value);
        onToast?.(await flushSync() ? "笔记已保存" : "同步失败，笔记仅保留在本机");
      });
    }

    container.querySelector("#prevQBtn")?.addEventListener("click", () => {
      if (curIndex > 0) {
        curIndex -= 1;
        render();
      }
    });
    container.querySelector("#nextQBtn")?.addEventListener("click", () => {
      if (curIndex < questions.length - 1) {
        curIndex += 1;
        render();
      }
    });

  };

  // 前台对齐整秒；后台只保留模考截止唤醒，恢复可见时按绝对时间纠偏。
  function tick() {
    clearTimeout(timerHandle);
    if (destroyed || isFinished) return;
    if (readClock()) return submitExam(true);
    if (document.hidden) {
      if (mode === "mock") timerHandle = setTimeout(tick, Math.min(2147483647, Math.max(1, startedAt + initialRemaining * 1000 - Date.now())));
      return;
    }
    setText(timerEl, mode === "mock" ? `剩余 ${formatDuration(timerSeconds)}` : `用时 ${formatDuration(elapsedSeconds)}`);
    if (mode === "mock" && timerSeconds <= 300 && !timerEl.classList.contains("urgent")) timerEl.classList.add("urgent");
    const next = startedAt + (elapsedSeconds - initialElapsed + 1) * 1000;
    timerHandle = setTimeout(tick, Math.max(1, Math.min(1000, next - Date.now())));
  }
  function startTimer() {
    startedAt = Date.now();
    initialElapsed = elapsedSeconds;
    initialRemaining = timerSeconds;
  }

  // 退出保存选择弹窗控制
  const exitModal = document.getElementById("exitExamModal");
  const closeExitModal = () => {
    exitModal?.classList.add("hidden");
  };

  const openExitModal = (done) => {
    if (!exitModal) {
      onExit?.();
      return;
    }
    const summaryEl = document.getElementById("exitModalSummary");
    if (summaryEl) {
      summaryEl.textContent = `当前已作答 ${done} / ${questions.length} 题，${
        mode === "mock" ? `剩余时间 ${formatDuration(timerSeconds)}` : `已用时 ${formatDuration(elapsedSeconds)}`
      }。退出会自动暂存。选择不保存会删除本次暂存记录。`;
    }
    exitModal.classList.remove("hidden"); document.getElementById("exitContinueBtn").focus();
  };
  const saveDraft = async () => {
    if (!checkpoint()) return false;
    const ok = await flushSync();
    if (!destroyed && !isFinished) onToast?.(ok ? "已保存并同步" : needsUnloadWarning() ? "暂存失败，请勿退出，稍后重试" : "同步失败，暂存于本机");
    return ok;
  };
  listen("exitSaveAndLeaveBtn", async event => {
    const btn = event.currentTarget; btn.disabled = true; exitModal.inert = true;
    try { await saveDraft(); if (!destroyed && !isFinished && !needsUnloadWarning()) { skipAutoSaveOnDestroy = true; closeExitModal(); onExit?.(); } }
    finally { btn.disabled = false; exitModal.inert = false; }
  });
  listen("exitSubmitNowBtn", () => { closeExitModal(); openSubmit(); });
  listen("exitDiscardBtn", async () => { skipAutoSaveOnDestroy = true; removeSavedSession(sessionId); const ok = await flushSync(); if (destroyed || isFinished) return; if (!ok) onToast?.("删除操作尚未同步到服务器"); closeExitModal(); onExit?.(); });
  for (const id of ["exitContinueBtn","exitModalCloseBtn"]) listen(id, closeExitModal);
  listen("exitExamModal", event => { if (event.target === exitModal) closeExitModal(); });
  for (const id of ["submitCancelBtn","submitModalCloseBtn"]) listen(id, closeSubmit);
  listen("submitExamModal", event => { if (event.target === submitModal) closeSubmit(); });
  listen("submitConfirmBtn", () => submitExam(false));
  listen("submitJumpUnansweredBtn", () => { closeSubmit(); jump(firstUnanswered()); });
  listen("submitJumpFlaggedBtn", () => { closeSubmit(); jump(questions.findIndex((_,idx) => flaggedSet.has(getQId(idx)))); });

  // 全局键盘快捷键监听
  const handleKeydown = (e) => {
    if (isFinished) return;
    if (readClock()) return submitExam(true);
    const dialog = [submitModal,exitModal].find(modal => !modal.classList.contains("hidden"));
    if (dialog && e.key === "Tab") {
      const buttons = [...dialog.querySelectorAll("button:not([hidden]):not(:disabled)")];
      if (e.shiftKey && document.activeElement === buttons[0]) { e.preventDefault(); buttons.at(-1).focus(); }
      else if (!e.shiftKey && document.activeElement === buttons.at(-1)) { e.preventDefault(); buttons[0].focus(); }
      return;
    }
    if (dialog === submitModal) { if (e.key === "Escape") closeSubmit(); return; }
    if (mobileSheetOpen && e.key === "Escape") { toggleSheet(); return; }
    if (dialog === exitModal) {
      if (e.key === "Escape") closeExitModal();
      return;
    }
    const tag = (document.activeElement?.tagName || "").toUpperCase();
    if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;
    // 灯箱打开时不响应切题
    if (!document.getElementById("lightboxModal")?.classList.contains("hidden")) return;

    const k = e.key.toUpperCase();
    if (e.key === "ArrowLeft" && curIndex > 0) {
      curIndex -= 1;
      render();
    } else if (e.key === "ArrowRight" && curIndex < questions.length - 1) {
      curIndex += 1;
      render();
    } else if (k === "F") {
      container.querySelector("#favBtn")?.click();
    } else if (k === "M") {
      container.querySelector("#flagBtn")?.click();
    } else if (["A", "B", "C", "D", "1", "2", "3", "4"].includes(k)) {
      const mapKey = { "1": "A", "2": "B", "3": "C", "4": "D" }[k] || k;
      container.querySelector(`[data-opt-key="${mapKey}"]`)?.click();
    } else if (e.key === "Enter") {
      container.querySelector("#confirmMultiBtn")?.click();
    }
  };

  container.addEventListener("click", event => {
    if (!isFinished && mode === "mock" && readClock()) {
      event.stopImmediatePropagation();
      submitExam(true);
    }
  }, { capture: true, signal: lifetime.signal });
  window.addEventListener("keydown", handleKeydown);
  startTimer();
  render();
  tick();

  // 站内离开先写本机再跳转，交卷、明确放弃、重置或导入后不重建旧草稿。
  const destroy = ({ save = true } = {}) => {
    if (save && !isFinished && !skipAutoSaveOnDestroy && getState() === globalState && readClock()) submitExam(true);
    const saved = save && checkpoint();
    destroyed = true;
    clearTimeout(draftTimer);
    lifetime.abort(); unsubscribe();
    closeSubmit(); closeExitModal();
    if (timerHandle) clearTimeout(timerHandle);
    window.removeEventListener("keydown", handleKeydown);
    if (saved) flushSync().then(ok => onToast?.(ok ? "进度已自动暂存，可从首页继续" :
      needsUnloadWarning() ? "同步和本机暂存失败，请重试同步" : "进度已暂存于本机，等待同步"));
  };
  destroy.checkpoint = checkpoint;
  return destroy;
}
