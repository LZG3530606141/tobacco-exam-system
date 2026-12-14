/**
 * 烟草招聘历年真题在线考试系统 - 主应用入口与路由视图 (app.js)
 */

import { askAiAboutQuestion, initAiAssistant, openAiDrawer, refreshAiSession } from "./ai.js";
import { accountFetch, loadBanks, practiceId, loadIndex, loadPaper, loadSession, reloadForAccountChange } from "./api.js";
import { openGitHub, readGitHubResult } from "./github-ui.js";
import { setupEmailForm } from "./email-form.js";
import { getDayMaterialIds, STUDY_PLAN_DAYS } from "./study_plan.js";
import {
  clearSyncedLocalState,
  exportStateJson,
  flushSync,
  getAllSavedSessions,
  getDayCheckin,
  getSavedSession,
  getState,
  importStateJson,
  initStore,
  markWrongMastered,
  onSyncStatusChange,
  removeSavedSession,
  removeWrongQuestion,
  resetAllState,
  toggleCheckinTask,
  toggleFavorite,
  updateSettings,
} from "./store.js";

const TYPE_LABELS = {
  single: "单选题",
  multi: "多选题",
  judge: "判断题",
  material: "材料分析题",
  subjective: "主观论述题",
};

const appMain = document.getElementById("appMain");
const syncPill = document.getElementById("syncStatus");
const themeToggleBtn = document.getElementById("themeToggleBtn");
const lightboxModal = document.getElementById("lightboxModal");
const lightboxImg = document.getElementById("lightboxImg");
const backupModal = document.getElementById("backupModal");

let globalIndex = null;
let currentSession = null;
let destroyCurrentView = null;
let currentRoute = "home";
// 只允许最新导航挂载视图，慢速请求返回时不能覆盖另一个考场。
let viewVersion = 0;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const scrollBehavior = () => reducedMotion.matches ? "auto" : "smooth";
let secondaryStyles;
function loadSecondaryStyles() {
  if (!secondaryStyles) secondaryStyles = new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/secondary.css";
    link.onload = resolve;
    link.onerror = () => { link.remove(); secondaryStyles = null; reject(new Error("页面样式未能加载")); };
    document.querySelector('link[href="/styles.css"]').before(link);
  });
  return secondaryStyles;
}

// 试卷列表筛选状态（跨导航保留，提升体验）
const paperFilters = {
  keyword: "",
  year: "all",
  region: "all",
  orgType: "all",
  kind: "all", // all | objective | subjective_only
  progress: "all",
  sort: "year_desc",
  page: 1,
};

// 错题收藏页状态
const notebookState = {
  tab: "wrong", // wrong | fav | note
  wrongFilter: "unmastered", // unmastered | all
  type: "all",
};

// 24 天冲刺打卡与复习中心状态
const checkinState = {
  subTab: "schedule", // schedule | materials | days
  filter: "all", // all | pending | 1 | 2 | 3 | 4
  activeMaterialId: null,
  clozeMode: false,
};

/**
 * HTML 安全转义
 */
function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function imgSrc(p) {
  if (!p) return "";
  return p.startsWith("/") ? p : `/${p}`;
}

function showToast(msg) {
  const box = document.getElementById("toastContainer");
  if (!box) return;
  const item = document.createElement("div");
  item.className = "toast";
  item.textContent = msg;
  box.appendChild(item);
  setTimeout(() => item.remove(), 2600);
}

function openLightbox(src) {
  if (!src) return;
  lightboxImg.src = imgSrc(src);
  lightboxModal.classList.remove("hidden");
}

function closeLightbox() {
  lightboxModal.classList.add("hidden");
  lightboxImg.src = "";
}

/**
 * 洗牌算法（Fisher-Yates）
 */
function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * 格式化时间展示
 */
function formatDateShort(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

/**
 * 获取本地当天 YYYY-MM-DD 日期字符串
 */
function getLocalTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * 获取当前日期对应的打卡日（若不在 12/02-12/25 范围内则自动定位首日或末日）
 */
function getTodayPlanDay() {
  const today = getLocalTodayStr();
  const exact = STUDY_PLAN_DAYS.find((d) => d.date === today);
  if (exact) return exact;
  if (today < STUDY_PLAN_DAYS[0].date) return STUDY_PLAN_DAYS[0];
  return STUDY_PLAN_DAYS[STUDY_PLAN_DAYS.length - 1];
}

/**
 * 执行打卡任务关联的系统直达动作
 */
async function runCheckinAction(action) {
  if (!action || !action.type) return;
  if (action.type === "material") {
    const todayPlan = getTodayPlanDay();
    const targetId =
      action.materialId === "today" ? getDayMaterialIds(todayPlan.id)[0] : action.materialId;
    checkinState.subTab = "materials";
    if (targetId) {
      checkinState.activeMaterialId = targetId;
    }
    navigate("checkin");
  } else if (action.type === "checkin_days") {
    checkinState.subTab = "days";
    navigate("checkin");
  } else if (action.type === "papers") {
    paperFilters.year = action.year || "all";
    paperFilters.page = 1;
    navigate("papers");
  } else if (action.type === "notebook") {
    notebookState.tab = action.tab || "wrong";
    navigate("notebook");
  } else if (action.type === "quick") {
    await launchQuickSession(action.kind || "daily20");
  } else if (action.type === "search") {
    await navigate("search", action);
  } else if (action.type === "practice") {
    const version = ++viewVersion;
    appMain.innerHTML = `<div class="loading-screen"><div class="spinner"></div><p>正在为您抽取当日打卡专项题目...</p></div>`;
    try {
      const pool = await loadBanks(action.types || ["single"]);
      if (version !== viewVersion) return;
      const picked = shuffle(pool).slice(0, action.count || 20);
      openCustomExam({
        sessionId: `plan_${Date.now()}`,
        title: action.title || "每日打卡专项训练",
        mode: action.mode || "practice",
        timeLimitMinutes: Math.max(20, Math.round((action.count || 20) * 1.3)),
        questions: picked,
      });
    } catch (err) {
      if (version !== viewVersion) return;
      showToast(`抽取题目失败：${err.message}`);
      navigate("checkin");
    }
  } else if (action.type === "ai") {
    askAiAboutQuestion(null, action.prompt || "");
  } else if (action.type === "backup") {
    backupModal?.classList.remove("hidden");
  }
}

/**
 * 打开指定整套试卷进入考场
 */
async function openPaperExam(paperId, mode = "practice", initialIndex = 0, restoredSession = null) {
  const version = ++viewVersion;
  if (destroyCurrentView) {
    destroyCurrentView();
    destroyCurrentView = null;
  }
  appMain.innerHTML = `<div class="loading-screen"><div class="spinner"></div><p>正在加载试卷数据...</p></div>`;
  try {
    const [paper, { mountExamSession }] = await Promise.all([loadPaper(paperId), import("./exam.js")]);
    if (version !== viewVersion) return;
    appMain.inert = false;
    const prevRoute = currentRoute === "exam" ? "papers" : currentRoute;
    currentRoute = "exam";
    updateNavActive();

    const sessionId = mode === "practice" ? `paper_${paperId}` : `paper_${paperId}_${mode}`;
    const activeRestore = restoredSession || getSavedSession(sessionId);
    if (activeRestore) showToast(`已恢复上次进度，继续第 ${(activeRestore.curIndex || 0) + 1} 题`);

    const configuredMinutes = paper.meta.timeLimitMinutes;
    const defaultMinutes = Number.isInteger(configuredMinutes) && configuredMinutes > 0
      ? configuredMinutes
      : paper.meta.objectiveCount > 0 ? 120 : 90;
    destroyCurrentView = mountExamSession(appMain, {
      sessionId,
      paperId,
      title: paper.meta.title,
      mode,
      timeLimitMinutes: defaultMinutes,
      showScores: Number.isFinite(paper.meta.totalScore) && paper.meta.totalScore > 0,
      questions: paper.questions,
      materials: paper.materials || {},
      initialIndex,
      restoredSession: activeRestore,
      onExit: () => navigate(prevRoute),
      onOpenLightbox: openLightbox,
      onToast: showToast,
      onAskAi: askAiAboutQuestion,
      onRetryWrong: openCustomExam,
    });
  } catch (err) {
    if (version !== viewVersion) return;
    renderErrorStateCard({ title: "试卷加载失败", detail: err.message, onRetry: () => openPaperExam(paperId, mode, initialIndex, restoredSession), backLabel: "返回真题库", onBack: () => navigate("papers") });
  }
}

function uniquePractice(questions) {
  const seen = new Set();
  return questions.filter(q => {
    const key = practiceId(q);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// 老搜题暂存仅跳过未作答的重复项。已经作答的版本原样保留，不转换选项字母。
function compactSearchDraft(saved) {
  if (!saved.sessionId?.startsWith("search_") || !saved.questions?.length) return saved;
  const rows = saved.questions;
  const answered = q => {
    const r = saved.userResponses?.[q.id || q.dedupId];
    return Boolean(r?.selected?.length || r?.text?.trim() || r?.submitted || r?.selfEval);
  };
  const chosen = new Map();
  for (const q of rows) {
    const key = practiceId(q);
    if (!chosen.has(key) || answered(q)) chosen.set(key, q);
  }
  const questions = rows.filter(q => answered(q) || chosen.get(practiceId(q)) === q);
  if (questions.length === rows.length) return saved;
  const flags = new Set(saved.flaggedIds || []);
  const flaggedIds = new Set();
  const kept = new Set(questions);
  for (const q of rows) {
    if (!flags.has(q.id || q.dedupId)) continue;
    const target = kept.has(q) ? q : chosen.get(practiceId(q));
    flaggedIds.add(target.id || target.dedupId);
  }
  const next = rows.slice(saved.curIndex || 0).find(q => kept.has(q));
  const curIndex = next ? questions.indexOf(next) : questions.length - 1;
  return { ...saved, questions, curIndex, flaggedIds: [...flaggedIds], totalQuestions: questions.length,
    title: saved.title.replace(/\(\d+题\)$/, `(${questions.length}题)`) };
}

/**
 * 使用自定义题集进入考场（用于智能组卷、每日一练、标准模考、错题重刷）
 */
async function openCustomExam({
  sessionId,
  title,
  mode,
  timeLimitMinutes,
  questions,
  materials = {},
  restoredSession = null,
}) {
  if (!restoredSession) questions = uniquePractice(questions);
  if (!questions.length) {
    showToast("没有符合条件的题目，请调整筛选条件");
    return;
  }
  if (destroyCurrentView) {
    destroyCurrentView();
    destroyCurrentView = null;
  }
  const version = ++viewVersion;
  let mountExamSession;
  try {
    ({ mountExamSession } = await import("./exam.js"));
  } catch {
    if (version === viewVersion) renderErrorStateCard({ title: "考场加载失败", detail: "请检查网络后重试", onRetry: () => location.reload() });
    return;
  }
  if (version !== viewVersion) return;
  appMain.inert = false;
  const prevRoute = currentRoute === "exam" ? "home" : currentRoute;
  currentRoute = "exam";
  updateNavActive();

  destroyCurrentView = mountExamSession(appMain, {
    sessionId,
    paperId: null,
    title,
    mode,
    timeLimitMinutes,
    questions,
    materials,
    restoredSession,
    onExit: () => navigate(prevRoute),
    onOpenLightbox: openLightbox,
    onToast: showToast,
    onAskAi: askAiAboutQuestion,
    onRetryWrong: openCustomExam,
  });
}

/**
 * 恢复指定 sessionId 的暂存训练记录（支持真题套卷模考及随机/自定义模考）
 */
async function resumeSavedSession(sessionId) {
  let saved = getSavedSession(sessionId);
  if (!saved) {
    showToast("未找到对应的训练记录");
    return;
  }
  if (saved.paperId) {
    await openPaperExam(saved.paperId, saved.mode || "mock", saved.curIndex || 0, saved);
    return;
  }
  if (!Array.isArray(saved.questions) || !saved.questions.length) {
    showToast("该训练记录题目数据已损坏，无法恢复");
    return;
  }
  saved = compactSearchDraft(saved);
  showToast("已恢复上次保存的训练进度");
  openCustomExam({
    sessionId: saved.sessionId,
    title: saved.title,
    mode: saved.mode || "mock",
    timeLimitMinutes: saved.timeLimitMinutes || 120,
    questions: saved.questions,
    materials: saved.materials || {},
    restoredSession: saved,
  });
}

/**
 * 一键启动标准模拟考试（100题客观题：75单选+10多选+5判断+10材料，120分钟）或每日一练（20题）
 */
async function launchQuickSession(kind) {
  const version = ++viewVersion;
  appMain.innerHTML = `<div class="loading-screen"><div class="spinner"></div><p>正在为您抽取真题组建试卷...</p></div>`;
  try {
    if (kind === "daily20") {
      const [singles, multis, judges] = await Promise.all([
        loadBanks(["single"]),
        loadBanks(["multi"]),
        loadBanks(["judge"]),
      ]);
      if (version !== viewVersion) return;
      const picked = [
        ...shuffle(singles).slice(0, 14),
        ...shuffle(multis).slice(0, 4),
        ...shuffle(judges).slice(0, 2),
      ];
      openCustomExam({
        sessionId: `daily20_${Date.now()}`,
        title: "每日一练（20题精选组合）",
        mode: "practice",
        timeLimitMinutes: 30,
        questions: picked,
      });
    } else if (kind === "std100") {
      const [singles, multis, judges, materials] = await Promise.all([
        loadBanks(["single"]),
        loadBanks(["multi"]),
        loadBanks(["judge"]),
        loadBanks(["material"]),
      ]);
      if (version !== viewVersion) return;
      const picked = [
        ...shuffle(singles).slice(0, 75),
        ...shuffle(multis).slice(0, 10),
        ...shuffle(judges).slice(0, 5),
        ...shuffle(materials).slice(0, 10),
      ];
      openCustomExam({
        sessionId: `std100_${Date.now()}`,
        title: "中国烟草标准全真模拟卷（100题）",
        mode: "mock",
        timeLimitMinutes: 120,
        questions: picked,
      });
    }
  } catch (err) {
    if (version !== viewVersion) return;
    showToast(`组卷失败：${err.message}`);
    navigate("home");
  }
}

/**
 * 视图 1：首页仪表盘
 */
function answeredCount(paperId) {
  return Object.values(getState().paperProgress[paperId]?.answers || {}).filter(answer => answer?.selected?.length || answer?.text?.trim()).length;
}

function renderHome() {
  const st = getState();
  const history = st.examHistory;
  const saved = getAllSavedSessions();
  const latestSaved = saved[0];
  const otherSaved = saved.slice(1);
  const last = globalIndex.papers.find(paper => paper.id === st.lastSession?.paperId);
  const wrong = Object.values(st.wrongBook).filter(entry => !entry.mastered && entry.question);
  const today = new Date().toDateString();
  const todayAnswers = responses => Object.values(responses || {}).filter(answer => (answer.selected?.length || answer.text?.trim()) && new Date(answer.answeredAt).toDateString() === today).length;
  const daily = Object.values(st.paperProgress).reduce((sum, paper) => sum + todayAnswers(paper.answers), 0)
    + saved.filter(draft => !draft.paperId || draft.mode === "mock").reduce((sum, draft) => sum + todayAnswers(draft.userResponses), 0)
    + history.filter(record => !record.paperId && new Date(record.finishedAt).toDateString() === today).reduce((sum, record) => sum + Object.values(record.byType || {}).reduce((total, type) => total + (Number(type.answered) || 0), 0), 0);
  const goal = st.profile.dailyGoalQuestions || 50;
  const goalPct = Math.min(100, Math.round((daily / goal) * 100));
  const day = getTodayPlanDay();
  const checked = new Set(getDayCheckin(day.id).completedIds);
  const todo = day.tasks.filter(task => !checked.has(task.id));
  const orderedTasks = [...todo, ...day.tasks.filter(task => checked.has(task.id))].slice(0, 4);
  const modeName = mode => ({mock:"模拟考试",practice:"刷题练习",recite:"背题模式"})[mode] || "训练";
  const latestDone = latestSaved ? (latestSaved.doneCount || 0) : 0;
  const latestTotal = latestSaved ? (latestSaved.totalQuestions || 0) : 0;
  const latestPct = latestTotal ? Math.min(100, Math.round((latestDone / latestTotal) * 100)) : 0;
  const lastRecord = history[0];

  appMain.innerHTML = `
    <header class="home-top-row">
      <h1>今日备考</h1>
      <div class="home-daily-goal">
        <span>今日已答 <strong>${daily}</strong> / ${esc(goal)} 题</span>
        <span class="home-goal-bar" role="progressbar" aria-label="今日答题进度" aria-valuenow="${esc(Math.min(daily, goal))}" aria-valuemin="0" aria-valuemax="${esc(goal)}"><i style="width:${goalPct}%"></i></span>
      </div>
    </header>

    <section class="home-hero-grid" aria-label="今日核心备考区">
      <article class="home-continue-panel">
        <div class="home-panel-head">
          <span class="home-panel-label">继续学习</span>
          <span class="home-state-pill ${latestSaved ? "is-active" : ""}">${latestSaved ? `${esc(modeName(latestSaved.mode))}暂存` : "每日热身"}</span>
        </div>
        ${
          latestSaved
            ? `
              <h2>${esc(latestSaved.title)}</h2>
              <p class="home-continue-meta">
                已答 ${esc(latestDone)} / ${esc(latestTotal)} 题${
                latestSaved.mode === "mock"
                  ? ` · 剩余约 ${Math.max(0, Math.ceil((latestSaved.timerSeconds || 0) / 60))} 分钟`
                  : ""
              } · 上次停在第 ${esc((latestSaved.curIndex || 0) + 1)} 题 · 暂存于 ${esc(formatDateShort(latestSaved.updatedAt))}
              </p>
              <div class="home-progress-line"><i style="width:${latestPct}%"></i></div>
              <div class="home-primary-cta">
                <button type="button" class="btn btn-primary" id="continueSavedBtn">继续作答</button>
              </div>
              <details class="home-other-drafts">
                <summary>${otherSaved.length ? `其他暂存（${otherSaved.length}）与暂存管理` : "暂存管理"}</summary>
                ${
                  otherSaved.length
                    ? `<ul class="home-draft-list">
                        ${otherSaved.map(item => `<li>
                          <span class="home-draft-title">${esc(item.title)} <small>（${esc(item.doneCount || 0)}/${esc(item.totalQuestions || 0)}题）</small></span>
                          <span class="home-draft-ops">
                            <button type="button" class="btn btn-ghost btn-sm" data-resume-session="${esc(item.sessionId)}">继续</button>
                            <button type="button" class="btn btn-ghost btn-sm home-danger-text" data-del-session="${esc(item.sessionId)}">删除</button>
                          </span>
                        </li>`).join("")}
                      </ul>`
                    : ""
                }
                <div class="home-draft-current-op">
                  <button type="button" class="home-text-action" data-del-session="${esc(latestSaved.sessionId)}">放弃并移除当前主区暂存</button>
                </div>
              </details>
            `
            : `
              <h2>每日一练（20 题精选组合）</h2>
              <p class="home-continue-meta">抽取 14 道单选、4 道多选、2 道判断，约 20 分钟完成今日巩固。</p>
              <div class="home-primary-cta">
                <button type="button" class="btn btn-primary" id="quickDailyBtn">开始每日一练</button>
              </div>
              ${
                last
                  ? `<p class="home-last-paper-hint">上次真题：${esc(last.title)}（已答 ${answeredCount(last.id)}/${esc(last.questionCount)} 题）<button type="button" class="home-inline-link" id="continueLastBtn">接着练习 →</button></p>`
                  : ""
              }
            `
        }
      </article>

      <aside class="home-tasks-panel">
        <div class="home-panel-head">
          <div class="home-task-heading">
            <span class="home-panel-label">今日冲刺任务</span>
            <strong>Day ${esc(day.dayNum)} · ${esc(day.title)}</strong>
          </div>
          <span class="home-task-count ${todo.length === 0 ? "is-done" : ""}">${todo.length === 0 ? "今日已完成" : `还剩 ${todo.length} 项`}</span>
        </div>
        <div class="home-task-list">
          ${orderedTasks.map(task => {
            const isDone = checked.has(task.id);
            const taskIndex = day.tasks.indexOf(task);
            return `
              <div class="home-task-row ${isDone ? "is-done" : ""}">
                <label class="home-task-label">
                  <input type="checkbox" data-home-ck="${esc(day.id)}" data-task-id="${esc(task.id)}" ${isDone ? "checked" : ""}>
                  <span>${esc(task.text)}</span>
                </label>
                ${task.action ? `<button type="button" class="btn btn-ghost btn-sm" data-home-action="${taskIndex}">去完成</button>` : ""}
              </div>
            `;
          }).join("")}
        </div>
        <div class="home-panel-foot">
          <a href="#checkin">查看完整冲刺计划与资料 →</a>
        </div>
      </aside>
    </section>

    <nav class="home-shortcuts-row" aria-label="快捷入口">
      <a class="home-shortcut" href="#papers">
        <strong>历年真题</strong>
        <span>${esc(globalIndex.papers.length)} 套试卷 →</span>
      </a>
      <a class="home-shortcut" href="#practice">
        <strong>专项组卷</strong>
        <span>按题型地区抽题 →</span>
      </a>
      <button type="button" class="home-shortcut" id="quickStdMockBtn">
        <strong>全真模考</strong>
        <span>100 题 · 120 分钟 →</span>
      </button>
      ${
        wrong.length > 0
          ? `<div class="home-shortcut home-shortcut-wrong">
              <a class="home-shortcut-main" href="#notebook">
                <strong>错题复盘</strong>
                <span class="is-key">待攻克 ${wrong.length} 题 →</span>
              </a>
              <button type="button" class="btn btn-outline btn-sm" id="homeWrongBtn">重刷</button>
            </div>`
          : `<a class="home-shortcut" href="#notebook">
              <strong>错题复盘</strong>
              <span>收藏 ${Object.keys(st.favorites).length} · 笔记 ${Object.keys(st.notes).length} →</span>
            </a>`
      }
    </nav>

    <section class="home-papers-panel" aria-label="推荐试卷清单">
      <div class="home-section-bar">
        <h2>${globalIndex.papers[0]?.paperKind === "original_mock_180" ? "180 分钟原创模拟卷" : "推荐试卷"}</h2>
        <a href="#papers">全部 ${esc(globalIndex.papers.length)} 套试卷 →</a>
      </div>
      <div class="home-paper-checklist">
        ${globalIndex.papers.slice(0, 5).map(paper => {
          const done = answeredCount(paper.id);
          return `
            <div class="home-paper-row">
              <div class="home-paper-info">
                <strong>${esc(paper.title)}</strong>
                <span>${paper.paperKind === "original_mock_180" ? "原创模拟" : paper.year ? `${esc(paper.year)} 年` : "模拟卷"} · ${esc(paper.region)} · ${esc(paper.questionCount)} 题${done > 0 ? ` · 已答 ${done}/${esc(paper.questionCount)}` : ""}</span>
              </div>
              <div class="home-paper-ops">
                <button type="button" class="btn btn-outline btn-sm" data-open-paper="${esc(paper.id)}" data-mode="practice">刷题</button>
                <button type="button" class="btn btn-outline btn-sm" data-open-paper="${esc(paper.id)}" data-mode="mock">模考</button>
              </div>
            </div>
          `;
        }).join("")}
      </div>
      ${
        lastRecord
          ? `<div class="home-history-foot"><span>最近交卷：${esc(lastRecord.title)}（${lastRecord.objTotal ? `正确率 ${esc(lastRecord.accuracy)}%` : "主观题"} · ${esc(formatDateShort(lastRecord.finishedAt))}）</span><a href="#profile">学情与全部成绩 →</a></div>`
          : ""
      }
    </section>
  `;

  appMain.querySelector("#homeWrongBtn")?.addEventListener("click", () => openCustomExam({sessionId:`wrong_${Date.now()}`, title:"待攻克错题重刷", mode:"practice", questions:wrong.map(entry => entry.question)}));
  appMain.querySelector("#continueSavedBtn")?.addEventListener("click", () => {
    resumeSavedSession(latestSaved.sessionId);
  });
  appMain.querySelector("#continueLastBtn")?.addEventListener("click", () => {
    openPaperExam(st.lastSession.paperId, st.lastSession.mode || "practice");
  });
  appMain.querySelectorAll("[data-resume-session]").forEach((btn) => {
    btn.addEventListener("click", () => resumeSavedSession(btn.dataset.resumeSession));
  });
  appMain.querySelectorAll("[data-del-session]").forEach((btn) => {
    btn.addEventListener("click", () => {
      removeSavedSession(btn.dataset.delSession);
      showToast("已删除未完成训练记录");
      renderHome();
    });
  });
  appMain.querySelector("#quickDailyBtn")?.addEventListener("click", () => launchQuickSession("daily20"));
  appMain.querySelector("#quickStdMockBtn")?.addEventListener("click", () => launchQuickSession("std100"));
  appMain.querySelectorAll("[data-open-paper]").forEach((btn) => {
    btn.addEventListener("click", () => openPaperExam(btn.dataset.openPaper, btn.dataset.mode));
  });
  appMain.querySelectorAll("[data-home-ck]").forEach((cb) => {
    cb.addEventListener("change", () => {
      toggleCheckinTask(cb.dataset.homeCk, cb.dataset.taskId);
      renderHome();
    });
  });
  appMain.querySelectorAll("[data-home-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const todayPlan = getTodayPlanDay();
      const task = todayPlan.tasks[Number(btn.dataset.homeAction)];
      if (task?.action) runCheckinAction(task.action);
    });
  });
}

/**
 * 视图 2：历年真题库（216套）
 */
function renderPapers() {
  const { years, regions, orgTypes } = globalIndex.filters;

  const selects = [
    ["filterYear", "year", "年份", [...years.map(year => [String(year), `${year} 年`]), ["none", "无年份"]]],
    ["filterRegion", "region", "地区", regions.map(region => [region, region])],
    ["filterOrg", "orgType", "单位类型", orgTypes.map(org => [org, org])],
    ["filterKind", "kind", "试卷类型", [["original_mock_180","180 分钟原创模拟卷"],["objective","含客观题"],["subjective_only","纯主观题"]]],
    ["filterProgress", "progress", "作答进度", [["todo","未开始"],["doing","进行中"],["done","已做完"]]],
    ["filterSort", "sort", "排序", [["year_desc","年份最新"],["q_desc","题量最多"],["title_asc","按名称"]]],
  ];
  appMain.innerHTML = `<header class="page-header"><h1>历年真题库</h1><span id="paperResultsCount" aria-live="polite"></span></header>
  <div class="filter-panel"><label for="paperSearchInput">搜索试卷<input type="search" class="input" id="paperSearchInput" value="${esc(paperFilters.keyword)}" placeholder="输入省份、岗位或卷名"></label>
  ${selects.map(([id,key,label,options]) => `<label for="${id}">${label}<select class="select" id="${id}">${(key === "sort" ? options : [["all","全部"], ...options]).map(([value,text]) => `<option value="${esc(value)}" ${paperFilters[key] === value ? "selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`).join("")}
  <button class="btn btn-ghost" id="resetPaperFiltersBtn">重置筛选</button></div><section id="papersListRegion"></section>`;
  const input = appMain.querySelector("#paperSearchInput");
  let refreshId = 0;
  const reset = () => {
    cancelAnimationFrame(refreshId);
    Object.assign(paperFilters, { keyword:"", year:"all", region:"all", orgType:"all", kind:"all", progress:"all", sort:"year_desc", page:1 });
    renderPapers();
  };
  appMain.querySelector("#resetPaperFiltersBtn").addEventListener("click", reset);
  for (const [id,key] of [["paperSearchInput","keyword"], ...selects]) {
    appMain.querySelector(`#${id}`).addEventListener(key === "keyword" ? "input" : "change", event => {
      paperFilters[key] = event.target.value; paperFilters.page = 1;
      cancelAnimationFrame(refreshId);
      if (key !== "keyword") return refreshList();
      refreshId = requestAnimationFrame(() => { if (input.isConnected) refreshList(); });
    });
  }
  // 计算每份试卷的历史最高分
  const bestScoreMap = {};
  (getState().examHistory || []).forEach((h) => {
    if (h.paperId && h.objTotal > 0) {
      bestScoreMap[h.paperId] = Math.max(bestScoreMap[h.paperId] || 0, h.accuracy);
    }
  });

  function refreshList() {
    const kw = paperFilters.keyword.trim().toLowerCase();
    let filtered = globalIndex.papers.filter((p) => {
      if (kw && !p.title.toLowerCase().includes(kw) && !p.region.toLowerCase().includes(kw)) return false;
      if (paperFilters.year !== "all" && String(p.year || "none") !== paperFilters.year) return false;
      if (paperFilters.region !== "all" && p.region !== paperFilters.region) return false;
      if (paperFilters.orgType !== "all" && p.orgType !== paperFilters.orgType) return false;
      if (paperFilters.kind === "original_mock_180" && p.paperKind !== "original_mock_180") return false;
      if (paperFilters.kind === "objective" && p.objectiveCount === 0) return false;
      if (paperFilters.kind === "subjective_only" && p.objectiveCount > 0) return false;
      if (paperFilters.progress === "all") return true;
      const done = Math.max(answeredCount(p.id), Number(getSavedSession(`paper_${p.id}_mock`)?.doneCount) || 0);
      const status = done >= p.questionCount && done > 0 ? "done" : done || getSavedSession(`paper_${p.id}_mock`) ? "doing" : "todo";
      return paperFilters.progress === "all" || status === paperFilters.progress;
    });

    if (paperFilters.sort === "year_desc") {
      filtered.sort((a, b) => Number(b.paperKind === "original_mock_180") - Number(a.paperKind === "original_mock_180")
        || (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title, "zh-CN"));
    } else if (paperFilters.sort === "q_desc") {
      filtered.sort((a, b) => b.questionCount - a.questionCount);
    } else if (paperFilters.sort === "title_asc") {
      filtered.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    }

    const pageSize = 24;
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (paperFilters.page > totalPages) paperFilters.page = totalPages;
    const start = (paperFilters.page - 1) * pageSize;
    const pageItems = filtered.slice(start, start + pageSize);

    appMain.querySelector("#paperResultsCount").textContent = `${filtered.length} / ${globalIndex.papers.length} 套`;
    appMain.querySelector("#resetPaperFiltersBtn").hidden = !paperFilters.keyword && selects.every(([, key]) => paperFilters[key] === (key === "sort" ? "year_desc" : "all"));
    appMain.querySelector("#papersListRegion").innerHTML = `
      ${
        pageItems.length === 0
          ? `<div class="state-card"><h2>没有匹配的试卷</h2><p>试试其他关键词，或放宽筛选条件。</p><button class="btn btn-outline" data-reset>重置筛选条件</button></div>`
          : `<div class="papers-grid">
              ${pageItems
                .map((p) => {
                  const done = answeredCount(p.id);
                  const pct = p.questionCount ? Math.round((done / p.questionCount) * 100) : 0;
                  const best = bestScoreMap[p.id];
                  const mockDraft = getSavedSession(`paper_${esc(p.id)}_mock`);
                  return `
                    <article class="paper-card">
                      <div>
                        <h3 class="paper-title">${esc(p.title)}</h3>
                        <div class="tags-row">
                          <span class="tag">${p.paperKind === "original_mock_180" ? "原创模拟" : p.year ? `${esc(p.year)}年` : "模拟卷"}</span>
                          ${p.timeLimitMinutes ? `<span class="tag tag-primary">${esc(p.timeLimitMinutes)} 分钟</span>` : ""}
                          <span class="tag">${esc(p.region)}</span>
                          <span class="tag">${esc(p.orgType)}</span>
                          <span class="tag">${esc(p.questionCount)} 题</span>
                          ${p.hasImages ? `<span class="tag">含图</span>` : ""}
                          ${best !== undefined ? `<span class="tag tag-success">最高 ${best}%</span>` : ""}
                          ${
                            mockDraft
                              ? `<span class="tag tag-warning">模考暂存中</span>`
                              : ""
                          }
                        </div>
                        <div class="tags-row" style="margin-top:8px">
                          ${Object.entries(p.typeCounts || {})
                            .map(([t, c]) => `<span class="muted-text">${esc(TYPE_LABELS[t] || t)}:${esc(c)}</span>`)
                            .join(" · ")}
                        </div>
                      </div>
                      <div>
                        <div class="progress-row" style="margin-bottom:10px">
                          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                          <span>${done}/${esc(p.questionCount)}</span>
                        </div>
                        <div class="paper-actions">
                          <button type="button" class="btn btn-primary btn-sm" data-open-paper="${esc(p.id)}" data-mode="practice">${done ? `继续刷题 (${done}/${esc(p.questionCount)})` : "刷题练习"}</button>
                          <button type="button" class="btn btn-outline btn-sm" data-open-paper="${esc(p.id)}" data-mode="mock">${
                    mockDraft ? `继续模考 (${esc(mockDraft.doneCount)}/${esc(p.questionCount)})` : "限时模考"
                  }</button>
                          <button type="button" class="btn btn-ghost btn-sm" data-open-paper="${esc(p.id)}" data-mode="recite">背题</button>
                        </div>
                      </div>
                    </article>
                  `;
                })
                .join("")}
            </div>`
      }

      ${
        totalPages > 1
          ? `
            <div class="pagination">
              <button type="button" class="btn btn-outline btn-sm" id="prevPageBtn" ${paperFilters.page <= 1 ? "disabled" : ""}>上一页</button>
              <span class="muted-text">第 ${paperFilters.page} / ${totalPages} 页</span>
              <button type="button" class="btn btn-outline btn-sm" id="nextPageBtn" ${paperFilters.page >= totalPages ? "disabled" : ""}>下一页</button>
            </div>
          `
          : ""
      }
    `;

    appMain.querySelector("[data-reset]")?.addEventListener("click", reset);
    appMain.querySelector("#prevPageBtn")?.addEventListener("click", () => {
      paperFilters.page -= 1;
      refreshList();
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
    });
    appMain.querySelector("#nextPageBtn")?.addEventListener("click", () => {
      paperFilters.page += 1;
      refreshList();
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
    });
    appMain.querySelectorAll("[data-open-paper]").forEach((btn) => {
      btn.addEventListener("click", () => openPaperExam(btn.dataset.openPaper, btn.dataset.mode));
    });
  }
  refreshList();
}

function renderPracticeBuilder() {
  const options = values => values.map(value => `<option value="${esc(value)}">${esc(value)}</option>`).join("");
  const modes = [["practice","刷题练习","提交单题后查看判分与解析"],["mock","模拟考试","限时作答，交卷后统一判分"],["recite","背题模式","直接阅读答案和解析，不交卷"]];
  appMain.innerHTML = `<header class="page-header"><div><h1>专项组卷</h1><p>按薄弱题型和备考范围，生成一组适合自己的练习。</p></div></header>
  <form class="practice-steps" id="builderForm"><fieldset class="card"><legend>01　题库来源与题型</legend>
  <label>题库来源<select class="select" id="builderScope"><option value="all">全部去重真题</option><option value="wrong">仅我的错题本</option><option value="fav">仅我的收藏夹</option></select></label><div class="chip-group" id="builderTypes"></div></fieldset>
  <fieldset class="card"><legend>02　年份与地区</legend><div class="builder-grid"><label>年份<select class="select" id="builderYear"><option value="all">全部年份</option>${options(globalIndex.filters.years)}</select></label><label>地区<select class="select" id="builderRegion"><option value="all">全部地区</option>${options(globalIndex.filters.regions)}</select></label></div></fieldset>
  <fieldset class="card"><legend>03　模式与题量</legend><div class="mode-grid" id="builderMode">${modes.map(([value,label,hint]) => `<label class="mode-radio-card"><input type="radio" name="mode" value="${value}" ${value === "practice" ? "checked" : ""}><strong>${label}</strong><small>${hint}</small></label>`).join("")}</div>
  <div class="builder-grid"><label>抽题数量<select class="select" id="builderCount">${[10,20,50,100].map(count => `<option ${count === 20 ? "selected" : ""}>${count}</option>`).join("")}</select></label><label hidden id="minutesGroup">限时（分钟）<input class="input" type="number" id="builderMinutes" value="30" min="5" max="180" disabled required></label></div></fieldset>
  <div id="builderFeedback" role="status"></div><button class="btn btn-primary" id="startBuilderBtn">生成并开始作答</button></form>`;
  const form = appMain.querySelector("form"), field = id => form.querySelector("#" + id);
  const selected = new Set(["single", "multi"]);
  const scopePool = () => uniquePractice(Object.values(field("builderScope").value === "wrong" ? getState().wrongBook : getState().favorites).map(item => item.question).filter(Boolean));
  const papersById = new Map(globalIndex.papers.map(paper => [paper.id, paper]));
  const year = field("builderYear"), region = field("builderRegion");
  const matches = question => {
    if (year.value === "all" && region.value === "all") return true;
    const sources = [question, ...(question.sources || []), papersById.get(question.sourcePaperId)].filter(Boolean);
    return sources.some(source => (year.value === "all" || String(source.year) === year.value) && (region.value === "all" || source.region === region.value));
  };
  const refreshTypes = () => {
    const pool = field("builderScope").value === "all" ? null : scopePool().filter(matches);
    field("builderTypes").innerHTML = Object.entries(TYPE_LABELS).map(([type,label]) => `<button type="button" class="chip ${selected.has(type) ? "active" : ""}" aria-pressed="${selected.has(type)}" data-btype="${type}">${label} (${pool ? pool.filter(item => item.type === type).length : esc(globalIndex.stats.dedupTypeCounts[type] || 0)})</button>`).join("");
  };
  refreshTypes();
  field("builderTypes").addEventListener("click", event => { const type = event.target.closest("[data-btype]")?.dataset.btype; if (!type) return; selected.has(type) ? selected.delete(type) : selected.add(type); refreshTypes(); });
  form.addEventListener("change", () => { const mock = form.elements.mode.value === "mock"; field("minutesGroup").hidden = !mock; field("builderMinutes").disabled = !mock; refreshTypes(); field("builderFeedback").replaceChildren(); });
  const feedback = (level,message) => {
    field("builderFeedback").innerHTML = `<div class="state-banner is-${level}">${esc(message)} <button type="submit" class="btn btn-outline btn-sm">重试组卷</button></div>`;
  };
  form.addEventListener("submit", async event => {
    event.preventDefault(); if (form.inert) return;
    if (!selected.size) return feedback("warning", "请至少选择一种题型。");
    const version = viewVersion;
    form.inert = true; field("builderFeedback").textContent = "正在抽题…";
    try {
      const pool = field("builderScope").value === "all" ? await loadBanks([...selected]) : scopePool();
      if (version !== viewVersion || !form.isConnected) return;
      const questions = shuffle(pool.filter(item => selected.has(item.type) && matches(item))).slice(0, Number(field("builderCount").value));
      if (!questions.length) return feedback("warning", "当前条件下没有可用题目，请调整范围后重试。");
      openCustomExam({ sessionId:`custom_${Date.now()}`, title:`专项组卷（${questions.length}题）`, mode:form.elements.mode.value, timeLimitMinutes:Number(field("builderMinutes").value), questions });
    } catch (error) {
      if (version === viewVersion && form.isConnected) feedback("error", `加载题库失败：${error.message}`);
    } finally { form.inert = false; }
  });
}

function renderNotebook() {
  const st = getState();
  const wrongAll = Object.values(st.wrongBook || {});
  const favAll = Object.values(st.favorites || {});
  const noteAll = Object.values(st.notes || {});

  let items = [];
  if (notebookState.tab === "wrong") {
    items = wrongAll.filter((w) => {
      if (notebookState.wrongFilter === "unmastered" && w.mastered) return false;
      if (notebookState.type !== "all" && w.question.type !== notebookState.type) return false;
      return true;
    });
  } else if (notebookState.tab === "fav") {
    items = favAll.filter(
      (f) => notebookState.type === "all" || f.question.type === notebookState.type
    );
  } else {
    items = noteAll.filter(
      (n) => notebookState.type === "all" || n.question.type === notebookState.type
    );
  }

  const sortKey = notebookState.tab === "fav" ? "createdAt" : "updatedAt";
  items.sort((a, b) => (b[sortKey] || "").localeCompare(a[sortKey] || ""));

  appMain.innerHTML = `
    <div class="page-header">
      <h1 class="section-title">错题本 · 收藏夹 · 个人笔记</h1>
      <div class="tags-row">
        ${
          notebookState.tab === "wrong" && items.length > 0
            ? `<button type="button" class="btn btn-primary btn-sm" id="retryWrongBtn">一键重刷当前错题 (${items.length})</button>`
            : ""
        }
        ${
          notebookState.tab === "fav" && items.length > 0
            ? `<button type="button" class="btn btn-primary btn-sm" id="retryFavBtn">专练收藏题目 (${items.length})</button>`
            : ""
        }
      </div>
    </div>

    <div class="segmented-tabs">
      <button type="button" class="tab-btn ${notebookState.tab === "wrong" ? "active" : ""}" data-ntab="wrong">
        错题本 (${wrongAll.filter((w) => !w.mastered).length} 待复习 / ${wrongAll.length})
      </button>
      <button type="button" class="tab-btn ${notebookState.tab === "fav" ? "active" : ""}" data-ntab="fav">
        收藏夹 (${favAll.length})
      </button>
      <button type="button" class="tab-btn ${notebookState.tab === "note" ? "active" : ""}" data-ntab="note">
        个人笔记 (${noteAll.length})
      </button>
    </div>

    <div class="section-header" style="margin-bottom:14px">
      <div class="chip-group">
        ${
          notebookState.tab === "wrong"
            ? `
              <button type="button" class="chip ${notebookState.wrongFilter === "unmastered" ? "active" : ""}" data-wfilter="unmastered">仅看未掌握</button>
              <button type="button" class="chip ${notebookState.wrongFilter === "all" ? "active" : ""}" data-wfilter="all">全部错题</button>
            `
            : ""
        }
      </div>
      <select class="select" style="max-width:180px" id="nbTypeSelect">
        <option value="all" ${notebookState.type === "all" ? "selected" : ""}>全部题型</option>
        ${Object.entries(TYPE_LABELS)
          .map(
            ([t, lbl]) =>
              `<option value="${t}" ${notebookState.type === t ? "selected" : ""}>${lbl}</option>`
          )
          .join("")}
      </select>
    </div>

    <div data-notebook-items style="display:contents">
    ${
      items.length === 0
        ? `<div class="state-card"><p class="muted-text">当前分类下暂无记录。</p></div>`
        : items
            .map((entry) => {
              const q = entry.question;
              const key = q.dedupId;
              return `
                <article class="list-item-card">
                  <div class="q-top-bar">
                    <div class="tags-row">
                      <span class="tag tag-info">${TYPE_LABELS[q.type] || q.type}</span>
                      ${q.sourceTitle ? `<span class="tag">${esc(q.sourceTitle)}</span>` : ""}
                      ${
                        notebookState.tab === "wrong"
                          ? `<span class="tag ${entry.mastered ? "tag-success" : "tag-danger"}">错 ${entry.wrongCount} 次 · ${entry.mastered ? "已掌握" : "待复习"}</span>`
                          : ""
                      }
                    </div>
                    <div class="tags-row">
                      <button type="button" class="btn btn-outline btn-sm" data-nb-ai="${esc(key)}">✨ 问 AI</button>
                      ${
                        q.sourcePaperId
                          ? `<button type="button" class="btn btn-ghost btn-sm" data-goto-paper="${esc(q.sourcePaperId)}">查看原卷</button>`
                          : ""
                      }
                      ${
                        notebookState.tab === "wrong"
                          ? `<button type="button" class="btn btn-outline btn-sm" data-toggle-master="${esc(key)}">${
                              entry.mastered ? "标为未掌握" : "标为已掌握"
                            }</button>
                             <button type="button" class="btn btn-ghost btn-sm" data-del-wrong="${esc(key)}">移出</button>`
                          : ""
                      }
                      ${
                        notebookState.tab === "fav"
                          ? `<button type="button" class="btn btn-ghost btn-sm" data-unfav="${esc(key)}">取消收藏</button>`
                          : ""
                      }
                    </div>
                  </div>
                  ${
                    q.material
                      ? `<details style="margin-bottom:8px"><summary class="muted-text" style="cursor:pointer">查看背景材料</summary><div class="analysis-box"><div class="analysis-text">${esc(q.material.text)}</div>${
                          q.material.images?.length
                            ? `<div class="q-images">${q.material.images
                                .map((s) => `<img loading="lazy" decoding="async" class="q-img" src="${esc(imgSrc(s))}" />`)
                                .join("")}</div>`
                            : ""
                        }</div></details>`
                      : ""
                  }
                  <div class="q-stem" style="margin-bottom:8px">${esc(q.stem || "（附图题）")}</div>
                  ${
                    q.stemImages?.length
                      ? `<div class="q-images">${q.stemImages
                          .map((s) => `<img loading="lazy" decoding="async" class="q-img" src="${esc(imgSrc(s))}" />`)
                          .join("")}</div>`
                      : ""
                  }
                  ${
                    notebookState.tab === "note"
                      ? `<div class="analysis-box" style="margin-top:8px"><strong>我的笔记：</strong><div class="analysis-text">${esc(entry.content)}</div></div>`
                      : ""
                  }
                  <details style="margin-top:10px">
                    <summary class="btn btn-ghost btn-sm" style="display:inline-flex">查看标准答案与解析</summary>
                    <div class="analysis-box" style="margin-top:8px">
                      ${
                        q.options?.length
                          ? `<div style="margin-bottom:8px">${q.options
                              .map(
                                (o) =>
                                  `<div><strong>${esc(o.key)}.</strong> ${esc(o.text)}${
                                    o.images?.length
                                      ? `<div class="q-images">${o.images
                                          .map((s) => `<img loading="lazy" decoding="async" class="q-img" src="${esc(imgSrc(s))}" />`)
                                          .join("")}</div>`
                                      : ""
                                  }</div>`
                              )
                              .join("")}</div>`
                          : ""
                      }
                      <div class="analysis-ans-row">
                        <span>参考答案：${esc((q.answer || []).join(", ") || "见解析")}</span>
                        ${
                          entry.lastUserAnswer?.length
                            ? `<span class="muted-text">上次错选：${esc(entry.lastUserAnswer.join(", "))}</span>`
                            : ""
                        }
                      </div>
                      ${
                        q.analysis
                          ? `<div class="analysis-text">${esc(q.analysis)}</div>`
                          : q.analysisImages?.length
                          ? ""
                          : `<div class="analysis-text">暂无解析</div>`
                      }
                      ${
                        q.analysisImages?.length
                          ? `<div class="q-images">${q.analysisImages
                              .map((s) => `<img loading="lazy" decoding="async" class="q-img" src="${esc(imgSrc(s))}" />`)
                              .join("")}</div>`
                          : ""
                      }
                    </div>
                  </details>
                </article>
              `;
            })
            .join("")
    }
    </div>
  `;

  appMain.querySelectorAll("[data-ntab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      notebookState.tab = btn.dataset.ntab;
      renderNotebook();
    });
  });
  appMain.querySelectorAll("[data-wfilter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      notebookState.wrongFilter = btn.dataset.wfilter;
      renderNotebook();
    });
  });
  appMain.querySelector("#nbTypeSelect")?.addEventListener("change", (e) => {
    notebookState.type = e.target.value;
    renderNotebook();
  });

  appMain.querySelector("#retryWrongBtn")?.addEventListener("click", () => {
    openCustomExam({
      sessionId: `wrong_${Date.now()}`,
      title: "错题本专项重刷",
      mode: "practice",
      timeLimitMinutes: 45,
      questions: items.map((w) => w.question),
    });
  });
  appMain.querySelector("#retryFavBtn")?.addEventListener("click", () => {
    openCustomExam({
      sessionId: `fav_${Date.now()}`,
      title: "收藏夹专项训练",
      mode: "practice",
      timeLimitMinutes: 45,
      questions: items.map((f) => f.question),
    });
  });

  appMain.querySelector("[data-notebook-items]").addEventListener("click", event => {
    const btn = event.target.closest("button, .q-img");
    if (!btn) return;
    const { toggleMaster, delWrong, unfav, gotoPaper, nbAi } = btn.dataset;
    if (btn.matches(".q-img")) return openLightbox(btn.getAttribute("src"));
    if (gotoPaper) return openPaperExam(gotoPaper, "practice");
    if (nbAi) {
      const entry = items.find(it => it.question.dedupId === nbAi);
      if (entry) askAiAboutQuestion({ snapshot: entry.question, userAnswer: entry.lastUserAnswer || [], userText: "", spoilAnswer: true },
        "请精讲这道题，并结合我的错题/收藏情况总结高频考点。");
      return;
    }
    if (toggleMaster) markWrongMastered(toggleMaster, !getState().wrongBook[toggleMaster]?.mastered);
    else if (delWrong) { removeWrongQuestion(delWrong); showToast("已移出错题本"); }
    else if (unfav) {
      const entry = getState().favorites[unfav];
      if (entry) toggleFavorite(entry.question);
    } else return;
    renderNotebook();
  });
}

function setPrefsOpen(open) {
  const button = document.getElementById("quickPrefsBtn");
  if (button.getAttribute("aria-expanded") === String(open)) return;
  button.setAttribute("aria-expanded", String(open));
  document.getElementById("quickPrefsPanel").classList.toggle("hidden", !open);
}

function renderErrorStateCard({ title, detail, retryLabel = "重试加载", onRetry, backLabel, onBack }) {
  appMain.innerHTML = `<section class="state-card" role="alert"><h2>${esc(title)}</h2><p>${esc(detail)}</p><button class="btn btn-primary" data-retry>${esc(retryLabel)}</button> ${onBack ? `<button class="btn btn-outline" data-back>${esc(backLabel)}</button>` : ""}</section>`;
  appMain.querySelector("[data-retry]").addEventListener("click", onRetry);
  appMain.querySelector("[data-back]")?.addEventListener("click", onBack);
}

function updateNavActive() {
  document.body.dataset.view = currentRoute;
  setPrefsOpen(false);
  document.querySelectorAll(".nav-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.route === currentRoute);
  });
}

async function navigate(route, action = null) {
  const version = ++viewVersion;
  const isCurrent = () => version === viewVersion;
  if (destroyCurrentView) {
    destroyCurrentView();
    destroyCurrentView = null;
  }
  if (route === "admin" && !currentSession?.isAdmin) {
    showToast("当前账号无权访问 AI 管理后台");
    route = "home";
  }
  const clean = ["home", "checkin", "papers", "practice", "notebook", "search", "profile", "admin"].includes(route)
    ? route
    : "home";
  currentRoute = clean;
  if (location.hash !== `#${clean}`) {
    history.replaceState(null, "", `#${clean}`);
  }
  updateNavActive();

  let view;
  const loaders = {
    checkin: () => import("./checkin.js"), search: () => import("./search.js"),
    admin: () => import("./admin.js"), profile: () => import("./profile.js"),
  };
  if (Object.hasOwn(loaders, clean)) {
    appMain.inert = true;
    try {
      [view] = await Promise.all([loaders[clean](), clean === "search" ? null : loadSecondaryStyles()]);
    } catch (error) {
      if (isCurrent()) renderErrorStateCard({ title: "页面加载失败", detail: error.message, onRetry: () => navigate(clean, action) });
      return;
    } finally {
      if (isCurrent()) appMain.inert = false;
    }
    if (!isCurrent()) return;
  } else appMain.inert = false;
  if (clean === "home") renderHome();
  else if (clean === "checkin") view.mountCheckin({ appMain, checkinState, esc, getLocalTodayStr, getTodayPlanDay, runCheckinAction, showToast, scrollBehavior });
  else if (clean === "papers") renderPapers();
  else if (clean === "practice") renderPracticeBuilder();
  else if (clean === "notebook") renderNotebook();
  else if (clean === "search") view.mountSearch({ appMain, TYPE_LABELS, esc, imgSrc, openCustomExam, openLightbox, openPaperExam,
    renderErrorStateCard, showToast, shuffle, scrollBehavior, isCurrent }, action);
  else if (clean === "admin") view.renderAdminView(appMain, {
    esc, session: currentSession, apiFetch: accountFetch, onSessionChanged: refreshAdminSession,
  });
  else if (clean === "profile") view.renderProfileView(appMain, {
    globalIndex, session: currentSession, fetchAccount: accountFetch,
    onNavigate: navigate, onToast: showToast, onAskAi: askAiAboutQuestion, onOpenPaper: openPaperExam,
    onSettingsChanged: syncTopbarSettingsUi,
    onOpenCheckinSubTab: (tab) => { checkinState.subTab = tab; navigate("checkin"); },
    onOpenNotebookTab: (tab) => { notebookState.tab = tab; navigate("notebook"); },
    // 个人中心复用考场入口，返回时仍定位到个人中心。
    onLaunchWeakPractice: async (type) => {
      try {
        const questions = shuffle(await loadBanks([type])).slice(0, 20);
        if (isCurrent()) openCustomExam({ sessionId: `weak_${Date.now()}`, title: `${TYPE_LABELS[type]}弱项突破`, mode: "practice", timeLimitMinutes: 30, questions });
      } catch { showToast("题库暂时无法读取，请稍后重试"); }
    },
    onLaunchWrongReview: () => {
      const questions = Object.values(getState().wrongBook).filter((item) => !item.mastered).map((item) => item.question);
      if (!questions.length) return showToast("暂无待攻克的错题");
      openCustomExam({ sessionId: `wrong_${Date.now()}`, title: "错题本专项重刷", mode: "practice", timeLimitMinutes: 45, questions });
    },
    onOpenAiSettings: () => {
      if (!currentSession?.aiAllowed || !currentSession.aiConfigEditable) return;
      openAiDrawer();
      document.getElementById("aiSettingsPanel")?.classList.remove("hidden");
    },
    onOpenBackup: () => backupModal.classList.remove("hidden"),
    onOpenGitHubBind: () => document.getElementById("githubSettingsBtn")?.click(),
    onOpenEmailBind: () => document.getElementById("emailSettingsBtn")?.click(),
    onLogout: () => document.getElementById("logoutBtn")?.click(),
  });
}

async function refreshAdminSession() {
  const next = await loadSession();
  if (!next || next.user?.id !== currentSession.user?.id) return reloadForAccountChange();
  currentSession = next;
  syncTopbarSettingsUi();
  if (currentRoute === "admin" && !next.isAdmin) navigate("admin");
  await refreshAiSession(next);
}

/** 顶栏和个人中心共享偏好，局部更新避免打断尚未保存的编辑。 */
function syncTopbarSettingsUi() {
  document.getElementById("adminNavLink").classList.toggle("hidden", !currentSession?.isAdmin);
  const settings = getState().settings;
  themeToggleBtn.textContent = settings.theme === "dark" ? "日间模式" : "夜间模式";
  document.querySelectorAll("[data-font-size]").forEach((button) => button.classList.toggle("active", button.dataset.fontSize === settings.fontSize));
  appMain.querySelectorAll("[data-profile-pref]").forEach((control) => { control.value = settings[control.dataset.profilePref]; });
}

/**
 * 初始化动态玻璃交互：滚动景深加深与桌面指针追光折射
 */
function initDynamicGlassEffects() {
  let scrolled = false;
  const syncScrollClass = () => {
    const next = window.scrollY > 10;
    if (next === scrolled) return;
    scrolled = next;
    document.body.classList.toggle("is-scrolled", next);
  };
  syncScrollClass();
  window.addEventListener("scroll", syncScrollClass, { passive: true });

  const finePointer = window.matchMedia?.("(pointer: fine)")?.matches;
  if (!finePointer) return;

  const selector = ".topbar-inner, .home-continue-panel, .home-tasks-panel, .home-shortcut, .home-papers-panel, .paper-card, .filter-panel, .mode-radio-card, .admin-metric";
  let pendingPoint, rafId = 0, delay = 0, lastUpdate = 0;
  // 合并高刷指针事件；仅有新坐标时才调度一次，静止时不轮询。
  const paint = () => {
    rafId = 0;
    const point = pendingPoint;
    pendingPoint = null;
    if (!point?.target.isConnected || reducedMotion.matches || document.hidden) return;
    lastUpdate = performance.now();
    const rect = point.target.getBoundingClientRect();
    const style = point.target.style;
    style.setProperty("--gx", `${Math.round(point.x - rect.left)}px`);
    style.setProperty("--gy", `${Math.round(point.y - rect.top)}px`);
  };
  const schedule = () => { delay = 0; rafId = requestAnimationFrame(paint); };
  document.addEventListener("pointermove", event => {
    if (reducedMotion.matches || document.hidden) return;
    const target = event.target.closest?.(selector);
    pendingPoint = target ? { target, x: event.clientX, y: event.clientY } : null;
    if (!target || rafId || delay) return;
    const wait = 16 - (performance.now() - lastUpdate);
    if (wait > 0) delay = setTimeout(schedule, wait);
    else schedule();
  }, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      cancelAnimationFrame(rafId); clearTimeout(delay);
      rafId = delay = 0; pendingPoint = null;
    } else syncScrollClass();
  });
}

/**
 * 绑定全局顶部栏与 Modal 交互
 */
function bindGlobalUi() {
  initDynamicGlassEffects();
  const trigger = document.getElementById("quickPrefsBtn");
  trigger.addEventListener("click", () => setPrefsOpen(trigger.getAttribute("aria-expanded") !== "true"));
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#quickPrefsBtn, #quickPrefsPanel") || event.target.closest("#backupBtn, #githubSettingsBtn, #emailSettingsBtn")) setPrefsOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && trigger.getAttribute("aria-expanded") === "true") { setPrefsOpen(false); trigger.focus(); }
  });
  syncPill.addEventListener("click", async () => {
    if (syncPill.classList.contains("is-warning")) { location.reload(); return; }
    showToast(await flushSync() ? "已重新同步到服务器" : "服务器仍不可用，已保留在本机缓存");
  });
  // 主题切换
  syncTopbarSettingsUi();
  themeToggleBtn.addEventListener("click", () => {
    const nextTheme = getState().settings?.theme === "dark" ? "light" : "dark";
    updateSettings({ theme: nextTheme });
    syncTopbarSettingsUi();
  });

  // 字号切换
  document.querySelectorAll("[data-font-size]").forEach((btn) => {
    btn.addEventListener("click", () => {
      updateSettings({ fontSize: btn.dataset.fontSize });
      syncTopbarSettingsUi();
    });
  });

  // 灯箱关闭
  document.getElementById("lightboxCloseBtn")?.addEventListener("click", closeLightbox);
  lightboxModal?.addEventListener("click", (e) => {
    if (e.target === lightboxModal) closeLightbox();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !lightboxModal.classList.contains("hidden")) {
      closeLightbox();
    }
  });

  // 备份与恢复 Modal
  document.getElementById("backupBtn")?.addEventListener("click", () => {
    backupModal.classList.remove("hidden");
  });
  document.getElementById("backupCloseBtn")?.addEventListener("click", () => {
    backupModal.classList.add("hidden");
  });
  backupModal?.addEventListener("click", (e) => {
    if (e.target === backupModal) backupModal.classList.add("hidden");
  });

  document.getElementById("exportBackupBtn")?.addEventListener("click", () => {
    const blob = new Blob([exportStateJson()], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `烟草考试系统学习记录_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("备份文件已导出");
  });

  document.getElementById("importBackupInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await importStateJson(text);
      syncTopbarSettingsUi();
      backupModal.classList.add("hidden");
      showToast("学习记录已恢复");
      navigate(currentRoute === "exam" ? "home" : currentRoute);
    } catch (err) {
      showToast(`导入失败：${err.message}`);
    } finally {
      e.target.value = "";
    }
  });

  document.getElementById("resetDataBtn")?.addEventListener("click", async () => {
    if (!window.confirm("确定要清空所有做题进度、错题本、收藏、笔记和成绩历史吗？")) return;
    try {
      await resetAllState();
      backupModal.classList.add("hidden");
      showToast("所有学习记录已清空");
      navigate("home");
    } catch (err) {
      showToast(err.message);
    }
  });

  // 导航与 Hash 路由监听
  window.addEventListener("hashchange", () => {
    const h = location.hash.replace(/^#/, "");
    if (h) navigate(h);
  });
  document.querySelectorAll(".nav-item, #brandLink").forEach((a) => {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      const target = a.getAttribute("href").replace(/^#/, "");
      navigate(target);
    });
  });
}

function bindGitHubUi() {
  const button = document.getElementById("githubSettingsBtn");
  const dialog = document.getElementById("githubSettingsDialog");
  const status = document.getElementById("githubLinkStatus");
  const form = document.getElementById("githubLinkForm");
  const submit = document.getElementById("githubLinkSubmit");
  let sequence = 0;
  button.classList.remove("hidden");
  document.getElementById("githubSettingsClose").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { sequence++; form.reset(); });
  button.addEventListener("click", async () => {
    if (dialog.open || submit.disabled) return;
    const current = ++sequence;
    status.textContent = "正在读取绑定状态…";
    form.classList.add("hidden");
    dialog.showModal();
    try {
      const res = await accountFetch("/api/auth/github/status", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (current !== sequence || !dialog.open) return;
      status.textContent = data.login ? `已绑定 GitHub @${data.login}。` : "绑定后，可使用 GitHub 登录当前账号，原有进度不变。";
      form.classList.toggle("hidden", Boolean(data.login));
    } catch {
      if (current === sequence && dialog.open) status.textContent = "暂时无法读取绑定状态，请稍后重试。";
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    const password = form.elements.password.value;
    form.reset();
    try {
      await flushSync();
      await openGitHub("link", { password }, accountFetch);
    } catch (err) {
      status.textContent = err.message;
      submit.disabled = false;
    }
  });
}

function bindEmailUi() {
  const open = document.getElementById("emailSettingsBtn");
  const dialog = document.getElementById("emailSettingsDialog");
  const status = document.getElementById("emailBindingStatus");
  const form = document.getElementById("emailBindingForm");
  const binding = setupEmailForm(form, {
    purpose: "bind", request: accountFetch,
    onSuccess: ({ email }) => {
      status.textContent = `已绑定 ${email}，下次可用邮箱验证码登录。`;
      form.classList.add("hidden");
      binding.reset();
    },
  });
  let opened = 0;
  open.classList.remove("hidden");
  document.getElementById("emailSettingsClose").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { binding.reset(); opened++; });
  open.addEventListener("click", async () => {
    if (dialog.open) return;
    const seq = ++opened;
    status.textContent = "正在读取绑定状态…";
    form.classList.add("hidden");
    dialog.showModal();
    try {
      const res = await accountFetch("/api/auth/email/status", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (seq !== opened || !dialog.open) return;
      status.textContent = data.email ? `已绑定 ${data.email}，可用邮箱验证码登录。` : "绑定后，可使用邮箱验证码登录当前账号。";
      form.classList.toggle("hidden", Boolean(data.email));
    } catch {
      if (seq === opened && dialog.open) status.textContent = "暂时无法读取绑定状态，请关闭后重试。";
    }
  });
}

function bindAccountUi(user) {
  if (!user) return;
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("study-account") : null;
  channel?.addEventListener("message", reloadForAccountChange);
  window.addEventListener("pageshow", (event) => { if (event.persisted) reloadForAccountChange(); });
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden) return;
    try {
      const res = await accountFetch("/api/auth/session", { cache: "no-store" });
      if (res.ok && (await res.json()).user?.id !== user.id) reloadForAccountChange();
    } catch { /* 离线时不刷新 */ }
  });
  const accountName = document.getElementById("accountName");
  accountName.textContent = user.username;
  accountName.title = user.username;
  document.getElementById("quickPrefsLabel").textContent = `${user.username} · 设置`;
  document.getElementById("accountTools").classList.remove("hidden");
  const logout = document.getElementById("logoutBtn");
  logout.addEventListener("click", async () => {
    logout.disabled = true;
    document.body.inert = true;
    try {
      // 先保存仍在考场中的答卷，再注销会话。
      destroyCurrentView?.checkpoint?.();
      const synced = await flushSync();
      if (!synced && !window.confirm("最新进度尚未同步到服务器，将保留在当前浏览器。仍要退出吗？")) return;
      const res = await accountFetch("/api/auth/logout", { method: "POST", signal: AbortSignal.timeout(12_000) });
      if (!res.ok) throw new Error("退出失败，请稍后重试。");
      destroyCurrentView?.({ save: false });
      destroyCurrentView = null;
      if (synced) clearSyncedLocalState();
      channel?.postMessage("changed");
      reloadForAccountChange();
    } catch (err) {
      showToast(err.message || "退出失败，请稍后重试。");
    } finally {
      logout.disabled = false;
      document.body.inert = false;
    }
  });
}

/**
 * 启动应用
 */
async function bootstrap() {
  try {
    const session = await loadSession();
    if (!session) return;
    currentSession = session;
    bindAccountUi(session.user);
    if (session.user && !session.user.externalOnly && session.emailEnabled && location.protocol === "https:") bindEmailUi();
    if (session.user && session.githubEnabled && location.protocol === "https:") bindGitHubUi();
    const githubResult = readGitHubResult();
    // 消费同一标签页的成功提示，同时兼容旧版直接回首页的链接。
    let callbackToast;
    try {
      callbackToast = sessionStorage.getItem("github_auth_toast");
      sessionStorage.removeItem("github_auth_toast");
    } catch { /* 禁用存储时仍可显示旧版回调提示。 */ }
    if (callbackToast || githubResult) showToast(callbackToast || githubResult);
    onSyncStatusChange(({ statusText, level }) => {
      syncPill.textContent = level === "error" ? "未同步 · 点击重试" : statusText;
      syncPill.className = "sync-pill is-" + level;
    });
    [globalIndex] = await Promise.all([loadIndex(), initStore(session.user?.id)]);
    bindGlobalUi();
    initAiAssistant({
      session,
      onToast: showToast,
      onNoteSaved: (dedupId, newContent) => {
        const noteEl = document.getElementById("noteInput");
        if (noteEl && noteEl.dataset.noteKey === dedupId) {
          noteEl.value = newContent;
        }
      },
    });
    const initialRoute = location.hash.replace(/^#/, "") || "home";
    await navigate(initialRoute);
  } catch (err) {
    renderErrorStateCard({ title: "系统初始化失败", detail: err.message, onRetry: () => location.reload() });
  }
}

bootstrap();
