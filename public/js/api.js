/**
 * 前端数据访问与缓存层 (api.js)
 * 负责按需加载题库索引、单份试卷 JSON、分片去重题库以及同步服务端学习进度。
 */

const memoryCache = {
  index: null,
  papers: new Map(),
  banks: new Map(),
};

let accountId = null;
let reloading = false;

export function reloadForAccountChange() {
  if (reloading) return;
  reloading = true;
  document.body.classList.add("hidden");
  location.reload();
}

export async function loadSession() {
  const res = await fetch("/api/auth/session", { cache: "no-store" });
  if (!res.ok) throw new Error("无法读取登录状态");
  const data = await res.json();
  if (data.required && !data.user) {
    reloadForAccountChange();
    return null;
  }
  accountId = data.user?.id ?? null;
  return data;
}

export async function accountFetch(url, options = {}) {
  const headers = new Headers(options.headers);
  if (accountId && url.startsWith("/api/")) headers.set("X-Study-Account", accountId);
  const res = await fetch(url, { ...options, headers });
  if (accountId && (res.status === 401 || res.status === 409)) reloadForAccountChange();
  return res;
}

/**
 * 通用 JSON 请求辅助函数
 */
async function fetchJson(url) {
  const res = await accountFetch(url);
  if (!res.ok) {
    throw new Error(`请求失败 (${res.status}): ${url}`);
  }
  return res.json();
}

/**
 * 加载全局试卷索引与统计信息
 */
export async function loadIndex() {
  if (memoryCache.index) return memoryCache.index;
  const data = await requestOnce("/data/index.json");
  memoryCache.index = data;
  return data;
}

// 仅合并静态题库请求，失败时移除 Promise，后续重试不受影响。
const pending = new Map();
function requestOnce(url) {
  if (!pending.has(url)) pending.set(url, fetchJson(url).finally(() => pending.delete(url)));
  return pending.get(url);
}

// 保留最近 8 套整卷；切换数百套试卷时不无限保留材料、图片地址和解析。
export async function loadPaper(paperId) {
  const cache = memoryCache.papers;
  const data = cache.get(paperId) ?? await requestOnce(`/data/papers/${encodeURIComponent(paperId)}.json`);
  cache.delete(paperId);
  cache.set(paperId, data);
  if (cache.size > 8) cache.delete(cache.keys().next().value);
  return data;
}

export async function loadBankByType(type) {
  if (memoryCache.banks.has(type)) return memoryCache.banks.get(type);
  const data = await requestOnce(`/data/bank_${encodeURIComponent(type)}.json`);
  memoryCache.banks.set(type, data);
  return data;
}

// 旧编号仍用于答案、收藏和笔记，只在选题时按等价组归并。
export function practiceId(q) {
  return memoryCache.index?.questionAliases?.[q.dedupId] || q.dedupId || q.id || q;
}

/** 先在全部原文中匹配关键词，再按组展示，避免漏掉某一版本独有的解析关键词。 */
export async function loadBanks(types = ["single", "multi", "judge", "material", "subjective"], matches = null) {
  const index = await loadIndex();
  const results = await Promise.all(types.map(t => loadBankByType(t)));
  const groups = new Map();
  for (const bank of results) {
    for (const q of bank) {
      const id = practiceId(q);
      const group = groups.get(id);
      if (group) group.push(q);
      else groups.set(id, [q]);
    }
  }
  const papers = new Map(index.papers.map(p => [p.id, p]));
  const pool = [];
  for (const group of groups.values()) {
    const hits = matches ? group.filter(matches) : group;
    if (!hits.length) continue;
    // 选项、答案与解析始终整题取自同一版本，不能跨版本拼接答案字母。
    const best = hits.reduce((a, b) => !a.analysis && b.analysis ? b : a);
    const sources = new Map();
    for (const q of group) {
      for (const source of q.sources || []) {
        const paper = papers.get(source.paperId);
        sources.set(source.paperId, { ...source, year: paper?.year ?? q.year, region: paper?.region || q.region });
      }
    }
    pool.push({ ...best, sources: [...sources.values()] });
  }
  return pool;
}

/**
 * 从本地 Node.js 服务读取持久化的用户学习状态
 */
export async function fetchServerState() {
  const res = await accountFetch("/api/state", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`读取学习进度失败 (${res.status})`);
  }
  return res.json();
}

/**
 * 将当前账号的学习状态同步到服务端
 */
export async function saveServerState(stateObj, leaving = false) {
  const body = JSON.stringify(stateObj);
  const res = await accountFetch("/api/state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    // 浏览器限制后台请求总量约 64 KiB。大存档仍走普通请求，离线由本机缓存恢复。
    keepalive: leaving === true && new Blob([body]).size < 60 * 1024,
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`保存学习进度失败 (${res.status})`);
  }
  return res.json();
}
