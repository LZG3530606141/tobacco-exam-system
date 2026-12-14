/**
 * 全局用户学习状态管理模块 (store.js)
 * 负责管理：做题进度、错题本、收藏夹、个人笔记、模考成绩历史、界面偏好。
 * 采用 localStorage 即时缓存 + 防抖自动同步到服务端 /api/state 的双保险机制。
 */

import { fetchServerState, saveServerState } from "./api.js";

const LOCAL_KEY = "tobacco_exam_state_v1";

function defaultState() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    paperProgress: {},
    savedSessions: {},
    checkinProgress: {},
    scheduleCheckins: {},
    materialProgress: {},
    wrongBook: {},
    favorites: {},
    notes: {},
    examHistory: [],
    lastSession: null,
    settings: {
      theme: "light",
      fontSize: "md",
      scheduleMode: "full",
    },
    profile: {
      nickname: "烟草备考人", targetUnit: "省级烟草专卖局 / 中烟工业", targetPost: "综合管理 / 专卖管理",
      examDate: "", dailyGoalQuestions: 50, motto: "厚积薄发，稳扎稳打，一举上岸！",
    },
  };
}

/** 每日目标统一为 5 至 500 之间的整数，空值沿用原目标。 */
function normalizeDailyGoal(value, fallback) {
  const number = Number(value);
  return (typeof value === "number" || typeof value === "string" && value.trim()) && Number.isFinite(number)
    ? Math.max(5, Math.min(500, Math.round(number))) : fallback;
}

/** 本地缓存、远端存档和导入备份使用相同的旧版迁移规则。 */
function normalizeLoadedState(raw) {
  const defaults = defaultState();
  const result = { ...defaults, ...raw, settings: { ...defaults.settings, ...raw?.settings }, profile: { ...defaults.profile, ...raw?.profile } };
  // 部分旧备份使用 null 表示空集合；统计页可以直接遍历迁移后的集合。
  for (const key of ["paperProgress", "savedSessions", "checkinProgress", "scheduleCheckins", "materialProgress", "wrongBook", "favorites", "notes"]) {
    if (!result[key] || typeof result[key] !== "object" || Array.isArray(result[key])) result[key] = {};
  }
  result.examHistory = Array.isArray(result.examHistory) ? result.examHistory.filter((item) => item && typeof item === "object") : [];
  result.profile.dailyGoalQuestions = normalizeDailyGoal(result.profile.dailyGoalQuestions, defaults.profile.dailyGoalQuestions);
  return result;
}

let state = defaultState();
let syncTimer = null;
let syncInFlight = null;
let localKey = LOCAL_KEY;
let revision = 0;
let savedRevision = 0;
const listeners = new Set();

/**
 * 触发状态同步指示器回调
 */
let syncSnapshot = { statusText: "已同步", isSyncing: false, level: "synced", hasPending: false };

export function getSyncSnapshot() {
  return { ...syncSnapshot, hasPending: revision !== savedRevision };
}

function notifySync(statusText, isSyncing = false, level = isSyncing ? "syncing" : statusText === "同步失败" ? "error" : statusText === "仅本地缓存" ? "warning" : "synced") {
  if (isSyncing && syncSnapshot.statusText === statusText && syncSnapshot.level === level &&
      syncSnapshot.isSyncing === isSyncing && syncSnapshot.hasPending === (revision !== savedRevision)) return;
  syncSnapshot = { statusText, isSyncing, level, hasPending: revision !== savedRevision };
  listeners.forEach((fn) => fn({ ...syncSnapshot }));
}

export function onSyncStatusChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 计算题目的跨试卷归一化指纹，使多省联考重复题在错题/收藏/笔记中自动合并
 */
export function getQuestionKey(q, materialObj = null) {
  if (q.dedupId) return q.dedupId;
  const stemPart = (q.stem || "").replace(/\s+/g, "").slice(0, 80);
  const optPart = (q.options || []).map((o) => (o.text || "").replace(/\s+/g, "").slice(0, 20)).join("|");
  const imgPart = (q.stemImages || []).join(",");
  const matPart = materialObj?.text ? materialObj.text.replace(/\s+/g, "").slice(0, 40) : "";
  const raw = `${q.type}::${matPart}::${stemPart}::${optPart}::${imgPart}`;
  // 轻量 FNV-1a 32位双哈希，保证零依赖且稳定
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `q_${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
}

/**
 * 构建用于错题本/收藏夹/笔记独立复盘的题目快照
 */
export function buildQuestionSnapshot(q, materialObj = null, sourceTitle = "", paperId = "") {
  const key = getQuestionKey(q, materialObj);
  return {
    dedupId: key,
    type: q.type,
    sectionName: q.sectionName || "",
    stem: q.stem || "",
    stemImages: q.stemImages || [],
    options: q.options || [],
    answer: q.answer || [],
    analysis: q.analysis || "",
    analysisImages: q.analysisImages || [],
    material: materialObj ? { text: materialObj.text || "", images: materialObj.images || [],
      ...(Array.isArray(materialObj.table) ? { title: materialObj.title, intro: materialObj.intro, table: materialObj.table } : {}),
    } : q.material || null,
    sourceTitle: sourceTitle || q.sources?.[0]?.title || "",
    sourcePaperId: paperId || q.sources?.[0]?.paperId || "",
  };
}

/** 只读取当前账号的缓存；已有的访客缓存留在原位置。 */
export async function initStore(accountId = null) {
  localKey = accountId ? `${LOCAL_KEY}:${accountId}` : LOCAL_KEY;
  let local = null;
  try {
    const raw = localStorage.getItem(localKey);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed) local = parsed.state ? parsed : { state: parsed, pending: true };
  } catch {
    // 损坏或不可用的缓存不影响从服务器启动。
  }

  let remote = null;
  try {
    remote = await fetchServerState();
  } catch (err) {
    if (!local) throw err;
  }

  const time = (value) => Date.parse(value || "") || 0;
  const recoverPending = local?.pending && (!remote || time(local.state.updatedAt) > time(remote.updatedAt));
  state = normalizeLoadedState(recoverPending ? local.state : remote || local?.state);
  applySettingsToDom();
  if (recoverPending) scheduleSync(false);
  else notifySync(remote ? "已同步" : "仅本地缓存", false);
  return state;
}

let cacheFailed = false;
export function needsUnloadWarning() {
  return cacheFailed && revision !== savedRevision;
}

function cacheState() {
  try {
    localStorage.setItem(localKey, JSON.stringify({ state, pending: revision !== savedRevision }));
    cacheFailed = false;
  } catch {
    cacheFailed = true;
  }
}

export function clearSyncedLocalState() {
  if (revision === savedRevision) {
    try { localStorage.removeItem(localKey); } catch { /* 本地存储不可用 */ }
  }
}

// 答题/交卷的同一同步调用栈内可能有数百次变更，合并为一个本地快照。
// 显式同步和离开页面时立即提交，不能依赖浏览器执行下一轮定时器。
let cacheQueued = false;
function commitCache() {
  if (!cacheQueued) return;
  cacheQueued = false;
  cacheState();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(flushSync, 500);
}

function scheduleSync(touch = true) {
  if (touch) state.updatedAt = new Date().toISOString();
  revision += 1;
  if (!cacheQueued) {
    cacheQueued = true;
    queueMicrotask(commitCache);
  }
  notifySync("保存中...", true);
}

async function persistRevision(targetRevision, leaving) {
  try {
    const saved = await saveServerState(state, leaving);
    savedRevision = targetRevision;
    if (savedRevision === revision) {
      state.updatedAt = saved.updatedAt;
      cacheState();
      notifySync("已同步", false);
    }
    return true;
  } catch {
    notifySync("同步失败", false);
    return false;
  } finally {
    syncInFlight = null;
  }
}

/** 等待已发出的同步，再补写其后的修改，防止同一标签页乱序覆盖。 */
export async function flushSync(leaving = false) {
  commitCache();
  clearTimeout(syncTimer);
  syncTimer = null;
  while (revision !== savedRevision) {
    syncInFlight ||= persistRevision(revision, leaving);
    if (!(await syncInFlight)) return false;
  }
  return true;
}

export function getState() {
  return state;
}

export function applySettingsToDom() {
  const theme = state.settings?.theme || "light";
  const fontSize = state.settings?.fontSize || "md";
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.setAttribute("data-font", fontSize);
}

export function updateSettings(patch) {
  if (Object.keys(patch).every(key => state.settings[key] === patch[key])) return;
  state.settings = { ...state.settings, ...patch };
  applySettingsToDom();
  scheduleSync();
}

/**
 * 更新某套试卷中的单题作答进度
 */
export function savePaperAnswer(paperId, qId, answerPayload) {
  if (!state.paperProgress[paperId]) {
    state.paperProgress[paperId] = { answers: {}, lastIndex: 0, updatedAt: "" };
  }
  const paper = state.paperProgress[paperId];
  const prev = paper.answers[qId];
  const selected = [...(answerPayload.selected || [])];
  // 交卷、判分或自评不算再次答题；复制选项避免考场后续修改污染快照。
  const changed = (prev?.text || "") !== (answerPayload.text || "") ||
    JSON.stringify([...(prev?.selected || [])].sort()) !== JSON.stringify([...selected].sort());
  const now = new Date().toISOString();
  const snapshot = { ...answerPayload, selected };
  if (changed || prev?.answeredAt) snapshot.answeredAt = changed ? now : prev.answeredAt;
  else delete snapshot.answeredAt;
  paper.answers[qId] = snapshot;
  paper.updatedAt = now;
  scheduleSync();
}

export function savePaperCursor(paperId, index) {
  if (state.paperProgress[paperId]?.lastIndex === index) return;
  if (!state.paperProgress[paperId]) {
    state.paperProgress[paperId] = { answers: {}, lastIndex: 0, updatedAt: "" };
  }
  state.paperProgress[paperId].lastIndex = index;
  scheduleSync();
}

export function clearPaperProgress(paperId) {
  delete state.paperProgress[paperId];
  scheduleSync();
}

export function setLastSession(sessionMeta) {
  state.lastSession = sessionMeta;
  scheduleSync();
}

/**
 * 记录错题或更新掌握状态
 */
export function recordWrongQuestion(snapshot, userAnswer) {
  const key = snapshot.dedupId;
  const existing = state.wrongBook[key];
  state.wrongBook[key] = {
    question: snapshot,
    wrongCount: (existing?.wrongCount || 0) + 1,
    lastUserAnswer: userAnswer,
    mastered: false,
    updatedAt: new Date().toISOString(),
  };
  scheduleSync();
}

export function markWrongMastered(key, mastered = true) {
  if (state.wrongBook[key]) {
    state.wrongBook[key].mastered = mastered;
    state.wrongBook[key].updatedAt = new Date().toISOString();
    scheduleSync();
  }
}

export function removeWrongQuestion(key) {
  delete state.wrongBook[key];
  scheduleSync();
}

/**
 * 收藏 / 取消收藏
 */
export function isFavorite(key) {
  return Boolean(state.favorites[key]);
}

export function toggleFavorite(snapshot) {
  const key = snapshot.dedupId;
  if (state.favorites[key]) {
    delete state.favorites[key];
    scheduleSync();
    return false;
  }
  state.favorites[key] = {
    question: snapshot,
    createdAt: new Date().toISOString(),
  };
  scheduleSync();
  return true;
}

/**
 * 个人笔记读取与保存
 */
export function getNote(key) {
  return state.notes[key]?.content || "";
}

export function saveNote(snapshot, content) {
  const key = snapshot.dedupId;
  const trimmed = content.trim();
  if (getNote(key) === trimmed) return;
  if (!trimmed) {
    delete state.notes[key];
  } else {
    state.notes[key] = {
      question: snapshot,
      content: trimmed,
      updatedAt: new Date().toISOString(),
    };
  }
  scheduleSync();
}

/**
 * 保存未完成的模拟/专项训练记录（断点续考草稿），最多保留最近 20 条
 */
export function saveTrainingSession(sessionObj) {
  if (!sessionObj || !sessionObj.sessionId) return;
  if (!state.savedSessions) state.savedSessions = {};
  state.savedSessions[sessionObj.sessionId] = {
    ...sessionObj,
    updatedAt: new Date().toISOString(),
  };

  // 最近学习与草稿同时写入缓存，避免退出时两次写入之间中断。
  const { sessionId, paperId, title, mode, updatedAt } = state.savedSessions[sessionObj.sessionId];
  state.lastSession = { savedSessionId: sessionId, paperId, title, mode, updatedAt };
  // 超出 20 条时按更新时间淘汰最旧记录，控制存储体积
  const entries = Object.entries(state.savedSessions).sort((a, b) =>
    (b[1].updatedAt || "").localeCompare(a[1].updatedAt || "")
  );
  if (entries.length > 20) {
    state.savedSessions = Object.fromEntries(entries.slice(0, 20));
  }
  scheduleSync();
}

/**
 * 读取指定 sessionId 的暂存训练记录
 */
export function getSavedSession(sessionId) {
  return state.savedSessions?.[sessionId] || null;
}

/**
 * 获取全部暂存训练记录（按更新时间倒序）
 */
export function getAllSavedSessions() {
  return Object.values(state.savedSessions || {}).sort((a, b) =>
    (b.updatedAt || "").localeCompare(a.updatedAt || "")
  );
}

/**
 * 删除指定暂存训练记录（正式交卷或用户手动删除时调用）
 */
export function removeSavedSession(sessionId) {
  if (state.savedSessions?.[sessionId]) {
    delete state.savedSessions[sessionId];
    if (state.lastSession?.savedSessionId === sessionId) {
      state.lastSession = null;
    }
    scheduleSync();
  }
}

/**
 * 获取某日打卡记录 { completedIds: string[], note: string, updatedAt: string }
 */
export function getDayCheckin(dayId) {
  return state.checkinProgress?.[dayId] || { completedIds: [], note: "", updatedAt: "" };
}

/**
 * 切换某日打卡中的单个子任务状态
 */
export function toggleCheckinTask(dayId, taskId) {
  if (!state.checkinProgress) state.checkinProgress = {};
  const cur = state.checkinProgress[dayId] || { completedIds: [], note: "", updatedAt: "" };
  const set = new Set(cur.completedIds || []);
  if (set.has(taskId)) set.delete(taskId);
  else set.add(taskId);
  state.checkinProgress[dayId] = {
    ...cur,
    completedIds: [...set],
    updatedAt: new Date().toISOString(),
  };
  scheduleSync();
  return state.checkinProgress[dayId];
}

/**
 * 一键完成或取消整日打卡任务
 */
export function toggleCheckinDay(dayId, allTaskIds) {
  if (!state.checkinProgress) state.checkinProgress = {};
  const cur = state.checkinProgress[dayId] || { completedIds: [], note: "", updatedAt: "" };
  const isAllDone = allTaskIds.every((id) => (cur.completedIds || []).includes(id));
  state.checkinProgress[dayId] = {
    ...cur,
    completedIds: isAllDone ? [] : [...allTaskIds],
    updatedAt: new Date().toISOString(),
  };
  scheduleSync();
  return !isAllDone;
}

/**
 * 保存某日打卡学习心得笔记
 */
export function saveCheckinNote(dayId, noteText) {
  if (!state.checkinProgress) state.checkinProgress = {};
  const cur = state.checkinProgress[dayId] || { completedIds: [], note: "", updatedAt: "" };
  if (cur.note === noteText.trim()) return;
  state.checkinProgress[dayId] = {
    ...cur,
    note: noteText.trim(),
    updatedAt: new Date().toISOString(),
  };
  scheduleSync();
}

/**
 * 读取指定日期的时间段打卡已完成列表
 */
export function getScheduleSlotDone(dateStr) {
  return state.scheduleCheckins?.[dateStr] || [];
}

/**
 * 切换指定日期的某个时间段打卡状态
 */
export function toggleScheduleSlot(dateStr, slotId) {
  if (!state.scheduleCheckins) state.scheduleCheckins = {};
  const set = new Set(state.scheduleCheckins[dateStr] || []);
  if (set.has(slotId)) set.delete(slotId);
  else set.add(slotId);
  state.scheduleCheckins[dateStr] = [...set];
  scheduleSync();
  return state.scheduleCheckins[dateStr];
}

/**
 * 获取复习资料专题学习进度 { reviewCount, mastered, updatedAt }
 */
export function getMaterialProgress(matId) {
  return state.materialProgress?.[matId] || { reviewCount: 0, mastered: false, updatedAt: "" };
}

/**
 * 记录一次复习资料学习（次数 +1）或切换已掌握状态
 */
export function markMaterialReviewed(matId, toggleMaster = false) {
  if (!state.materialProgress) state.materialProgress = {};
  const cur = state.materialProgress[matId] || { reviewCount: 0, mastered: false, updatedAt: "" };
  state.materialProgress[matId] = {
    reviewCount: toggleMaster ? cur.reviewCount : cur.reviewCount + 1,
    mastered: toggleMaster ? !cur.mastered : cur.mastered,
    updatedAt: new Date().toISOString(),
  };
  scheduleSync();
  return state.materialProgress[matId];
}

/**
 * 保存模拟考试或专项练习成绩记录
 */
export function addExamHistory(record) {
  state.examHistory.unshift(record);
  if (state.examHistory.length > 200) {
    state.examHistory = state.examHistory.slice(0, 200);
  }
  scheduleSync();
}

/**
 * 导出全部学习记录 JSON
 */
export function exportStateJson() {
  return JSON.stringify(state, null, 2);
}

/**
 * 导入并覆盖学习记录
 */
export async function importStateJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("备份文件格式不正确");
  }
  state = normalizeLoadedState(parsed);
  applySettingsToDom();
  scheduleSync();
  if (!(await flushSync())) throw new Error("服务器未能保存，请稍后重试");
  notifySync("已恢复", false);
}

/**
 * 重置清空所有学习记录
 */
export async function resetAllState() {
  const keepSettings = state.settings;
  const keepProfile = state.profile;
  state = defaultState();
  state.settings = keepSettings;
  state.profile = keepProfile;
  scheduleSync();
  if (!(await flushSync())) throw new Error("服务器未能保存，请稍后重试");
  notifySync("已清空", false);
}

/** 更新当前账号的备考档案，并通过现有版本队列同步。 */
export function updateProfile(patch) {
  state.profile = { ...state.profile, ...patch, dailyGoalQuestions: normalizeDailyGoal(patch.dailyGoalQuestions, state.profile.dailyGoalQuestions) };
  scheduleSync();
}

/** 删除一场成绩，无编号的旧档按交卷时间定位。 */
export function removeExamHistory(recordId, finishedAtFallback = "") {
  const index = state.examHistory.findIndex((item) => recordId ? item.id === recordId : !item.id && finishedAtFallback && item.finishedAt === finishedAtFallback);
  if (index < 0) return;
  state.examHistory.splice(index, 1);
  scheduleSync();
}

/** 清空当前账号的成绩历史，保留单题进度与错题本。 */
export function clearExamHistory() {
  state.examHistory = [];
  scheduleSync();
}
