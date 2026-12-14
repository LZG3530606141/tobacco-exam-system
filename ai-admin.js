const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DEFAULTS = {
  enabled: true, accessMode: "allowlist", defaultDailyLimit: 0,
  baseUrl: "https://api.a6api.vip", model: "step-5-preview", apiKey: "", temperature: 0.3,
  customSystemPrompt: "", maintenanceMessage: "AI 助教服务当前正在维护中，请稍后再试。",
};
const ACCESS = ["default", "allow", "deny"];
// 北京时间零点为统一的配额与统计分界，不受服务器本地时区影响。
const dayKey = (time = Date.now()) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
const validLimit = (n) => Number.isInteger(n) && n >= 0 && n <= 100000;
const validId = (id) => typeof id === "string" && id.trim() === id && id.length > 0 &&
  id.length <= 128 && !Object.hasOwn(Object.prototype, id);
function requireValue(condition, message) {
  if (!condition) throw Object.assign(new Error(message), { statusCode: 400 });
}

function buildChatUrl(baseUrl) {
  const url = new URL(baseUrl);
  const prefix = url.pathname.replace(/\/+$/, "");
  url.pathname = prefix.endsWith("/chat/completions") ? prefix :
    prefix + (prefix.endsWith("/v1") ? "/chat/completions" : "/v1/chat/completions");
  return url.href;
}

function mergeConfig(current, patch) {
  requireValue(patch && typeof patch === "object" && !Array.isArray(patch), "请提交配置对象");
  const next = { ...current };
  for (const field of ["enabled", "clearApiKey"]) {
    if (field in patch) requireValue(typeof patch[field] === "boolean", "开关值必须为布尔值");
  }
  if ("accessMode" in patch) requireValue(["allowlist", "all_users"].includes(patch.accessMode), "访问策略无效");
  if ("defaultDailyLimit" in patch) requireValue(validLimit(patch.defaultDailyLimit), "默认每日限额须为 0 至 100000 的整数");
  if ("temperature" in patch) requireValue(Number.isFinite(patch.temperature) && patch.temperature >= 0 && patch.temperature <= 1.5, "模型温度须在 0 至 1.5 之间");
  if ("baseUrl" in patch) {
    let url;
    try { url = new URL(patch.baseUrl); } catch { /* 统一返回校验提示 */ }
    requireValue(typeof patch.baseUrl === "string" && /^https?:\/\//i.test(patch.baseUrl.trim()) &&
      url && !url.username && !url.password && !url.hash, "请输入有效且不含登录凭据的 HTTP 或 HTTPS 接口地址");
  }
  if ("model" in patch) requireValue(typeof patch.model === "string" && patch.model.trim(), "模型名称不能为空");
  for (const [field, max, label] of [["customSystemPrompt", 4000, "系统附加提示词"], ["maintenanceMessage", 300, "维护公告"]]) {
    if (field in patch) requireValue(typeof patch[field] === "string" && patch[field].length <= max, label + "过长或格式错误");
  }
  for (const field of Object.keys(DEFAULTS)) {
    if (field !== "apiKey" && Object.hasOwn(patch, field)) next[field] = typeof patch[field] === "string" ? patch[field].trim() : patch[field];
  }
  if (patch.clearApiKey === true) next.apiKey = "";
  else if (typeof patch.apiKey === "string" && patch.apiKey.trim()) next.apiKey = patch.apiKey.trim();
  return next;
}

function maskConfig({ apiKey, ...config }) {
  return { ...config, hasApiKey: Boolean(apiKey), apiKeyMasked: apiKey ? "****" : "" };
}

// 单进程服务中，同步提交小型 JSON 快照，使读改写之间无异步交错。
function jsonStore(dir, name, initial) {
  const target = path.join(dir, name);
  let snapshot;
  return {
    get() {
      if (!snapshot) {
        try { snapshot = { ...initial, ...JSON.parse(fs.readFileSync(target, "utf8")) }; }
        catch (err) { if (err.code !== "ENOENT") throw err; snapshot = structuredClone(initial); }
      }
      return snapshot;
    },
    save(value) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = target + ".tmp." + randomUUID();
      try {
        fs.writeFileSync(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
        fs.renameSync(tmp, target);
        snapshot = value;
      } finally { fs.rmSync(tmp, { force: true }); }
    },
  };
}

function createAiAdmin({ userDataDir, envAdminIds = new Set(), envAdminUsernames = new Set(), envAiAccountIds = new Set() }) {
  const config = jsonStore(userDataDir, "ai_config.json", DEFAULTS);
  const permissions = jsonStore(userDataDir, "ai_permissions.json", { coAdminIds: [], users: {} });
  const usage = jsonStore(userDataDir, "ai_usage.json", { totalCalls: 0, totalErrors: 0, daily: {}, logs: [] });
  const pending = new Map();
  const getConfig = () => ({ ...config.get() });
  const getMaskedConfig = () => maskConfig(getConfig());
  function updateConfig(patch) {
    config.save(mergeConfig(getConfig(), patch));
    return getMaskedConfig();
  }
  const isRootAdmin = (user) => Boolean(user && (envAdminIds.has(user.id) || envAdminUsernames.has(user.username?.trim().toLowerCase())));
  const isAdmin = (user, local) => local === true || Boolean(user && (isRootAdmin(user) || permissions.get().coAdminIds.includes(user.id)));

  function resolveUserAiAccess(user, local) {
    const cfg = config.get();
    const id = user?.id || "local";
    const perm = permissions.get().users[id];
    const admin = isAdmin(user, local);
    let source = "default_deny";
    if (local === true) source = "local";
    else if (user) {
      if (perm?.access === "deny") source = "user_deny";
      else if (perm?.access === "allow") source = "user_allow";
      else if (admin) source = "admin";
      else if (envAiAccountIds.has(id)) source = "env_allowlist";
      else if (cfg.accessMode === "all_users") source = "all_users";
    }
    const effectiveDailyLimit = validLimit(perm?.dailyLimit) ? perm.dailyLimit : cfg.defaultDailyLimit;
    const usedToday = (user || local) ? usage.get().daily[dayKey()]?.[id] || 0 : 0;
    return { allowed: !["default_deny", "user_deny"].includes(source), source, effectiveDailyLimit, usedToday,
      remainingToday: effectiveDailyLimit ? Math.max(0, effectiveDailyLimit - usedToday) : null,
      quotaExceeded: effectiveDailyLimit > 0 && usedToday >= effectiveDailyLimit,
      serviceEnabled: Boolean(cfg.enabled), isAdmin: admin, isRootAdmin: isRootAdmin(user) };
  }

  function checkQuota(user, local) {
    const { effectiveDailyLimit: limit, usedToday: used } = resolveUserAiAccess(user, local);
    const inFlight = pending.get(dayKey() + "/" + (user?.id || "local")) || 0;
    return { ok: !limit || used + inFlight < limit, limit, used };
  }
  // 检查配额后，调用方在同一事件循环内占位；跨午夜的请求计入发起日。
  function reserveInvocation(userId) {
    const date = dayKey();
    const key = date + "/" + userId;
    pending.set(key, (pending.get(key) || 0) + 1);
    return (details) => {
      const remaining = pending.get(key) - 1;
      if (remaining) pending.set(key, remaining);
      else pending.delete(key);
      recordInvocation({ ...details, userId, countUsage: true }, date);
    };
  }

  function saveUsage(next) {
    const cutoff = dayKey(Date.now() - 13 * 86400000);
    if (next.dailyCalls) next.dailyCalls = Object.fromEntries(Object.entries(next.dailyCalls).filter(([date]) => date >= cutoff));
    next.daily = Object.fromEntries(Object.entries(next.daily).filter(([date]) => date >= cutoff));
    usage.save(next);
  }
  function recordInvocation({ userId, username, model, scene, durationMs, ok, note, countUsage = true }, date = dayKey()) {
    const next = structuredClone(usage.get());
    if (countUsage) {
      // 用量可重置，概览的实际调用次数独立保留。
      next.dailyCalls ||= {};
      next.dailyCalls[date] = (next.dailyCalls[date] ?? callsOn(next, date)) + 1;
      next.totalCalls++;
      if (!ok) next.totalErrors++;
      const counts = next.daily[date] ||= {};
      if (validId(userId)) counts[userId] = (counts[userId] || 0) + 1;
    }
    const cfg = config.get();
    const clean = (value) => {
      const str = String(value || "");
      if ((str.includes("@") && !/^@[\w-]+$/.test(str)) || /authorization|bearer\s/i.test(str) ||
          [cfg.apiKey, cfg.customSystemPrompt].some((secret) => secret && str.includes(secret))) return "已隐藏";
      return str.slice(0, 120);
    };
    // 只接受固定状态与场景，不记录上游错误正文、对话内容或请求头。
    const safeNote = /^(完成解答|超过每日配额|请求中断|模型响应超时|生成时间超过上限|客户端已断开|模型连接提前结束|上游请求失败|上游 HTTP [1-5]\d\d)$/.test(note) ? note : (ok ? "完成解答" : "上游请求失败");
    next.logs.unshift({ id: randomUUID(), time: new Date().toISOString(), userId: clean(userId), username: clean(username),
      model: clean(model), scene: scene === "题目讲解" ? scene : "自由问答", durationMs: Math.max(0, Math.round(durationMs) || 0),
      ok: Boolean(ok), note: safeNote });
    next.logs.length = Math.min(next.logs.length, 50);
    saveUsage(next);
  }
  function callsOn(data, date) {
    return data.dailyCalls?.[date] ?? Object.values(data.daily[date] || {}).reduce((sum, count) => sum + count, 0);
  }
  function resetCounts(ids) {
    const next = structuredClone(usage.get());
    next.dailyCalls ||= {};
    next.dailyCalls[dayKey()] = callsOn(next, dayKey());
    const counts = next.daily[dayKey()] ||= {};
    for (const id of ids) counts[id] = 0;
    saveUsage(next);
  }

  function scan(folder, visit) {
    const dir = path.join(userDataDir, folder);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (err) { if (err.code === "ENOENT") return; throw err; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      let row;
      try { row = JSON.parse(fs.readFileSync(path.join(dir, entry.name), "utf8")); }
      catch (err) { if (err instanceof SyntaxError || err.code === "ENOENT") continue; throw err; }
      if (validId(row?.id)) visit(row);
    }
  }
  function listUsers(local = false) {
    const rows = new Map();
    function put(id, fields = {}) {
      if (!validId(id)) return;
      rows.set(id, { id, username: "", role: "user", email: "", emailVerified: false,
        githubLogin: "", createdAt: "", ...rows.get(id), ...fields });
    }
    scan("accounts", (r) => put(r.id, { username: String(r.username || ""), role: String(r.role || "user"),
      email: String(r.email || ""), emailVerified: r.emailVerified === true, createdAt: String(r.createdAt || "") }));
    scan("github-links", (r) => put(r.id, { username: rows.get(r.id)?.username || String(r.username || ""), githubLogin: String(r.login || "") }));
    scan("email-bindings", (r) => { if (r.email) put(r.id, { email: String(r.email), emailVerified: true }); });
    const perms = permissions.get();
    for (const id of [...envAdminIds, ...envAiAccountIds, ...perms.coAdminIds, ...Object.keys(perms.users)]) put(id);
    if (local) put("local", { username: "本地管理员" });
    return Array.from(rows.values(), (row) => ({ ...row, access: perms.users[row.id]?.access || "default",
      dailyLimit: perms.users[row.id]?.dailyLimit ?? null, ...resolveUserAiAccess(row, local && row.id === "local") }));
  }

  function updateUsers(payload) {
    requireValue(payload && typeof payload === "object" && !Array.isArray(payload), "请提交用户设置对象");
    const batch = Object.hasOwn(payload, "userIds");
    if (batch) requireValue(Array.isArray(payload.userIds) && [...ACCESS, "resetTodayUsage"].includes(payload.action), "批量操作无效");
    const ids = batch ? [...new Set(payload.userIds)] : [payload.userId];
    requireValue(ids.length && ids.every(validId), "账号 ID 无效");
    const changes = batch ? (payload.action === "resetTodayUsage" ? { resetTodayUsage: true } : { access: payload.action }) : payload;
    if ("access" in changes) requireValue(ACCESS.includes(changes.access), "AI 权限无效");
    if ("dailyLimit" in changes) requireValue(changes.dailyLimit === null || validLimit(changes.dailyLimit), "独立日限额须为空或 0 至 100000 的整数");
    for (const key of ["setCoAdmin", "resetTodayUsage"]) {
      if (key in changes) requireValue(typeof changes[key] === "boolean", "用户操作开关无效");
    }
    if (changes.setCoAdmin === false) {
      const root = listUsers().some((row) => row.id === ids[0] && row.isRootAdmin);
      requireValue(!root, "环境配置中的根管理员不可被取消管理员权限");
    }
    if ("access" in changes || "dailyLimit" in changes || "setCoAdmin" in changes) {
      const perms = structuredClone(permissions.get());
      const admins = new Set(perms.coAdminIds);
      for (const id of ids) {
        const rule = perms.users[id] ||= { access: "default", dailyLimit: null, note: "" };
        if ("access" in changes) rule.access = changes.access;
        if ("dailyLimit" in changes) rule.dailyLimit = changes.dailyLimit;
        rule.updatedAt = new Date().toISOString();
        if (changes.setCoAdmin === true) admins.add(id);
        if (changes.setCoAdmin === false) admins.delete(id);
      }
      perms.coAdminIds = [...admins];
      permissions.save(perms);
    }
    if (changes.resetTodayUsage) resetCounts(ids);
  }

  function getStats(users) {
    const { totalCalls, totalErrors } = usage.get();
    return { totalCalls, totalErrors, todayCalls: callsOn(usage.get(), dayKey()),
      totalUsers: users.length, authorizedUsers: users.filter((u) => u.allowed).length };
  }
  async function testUpstream(draft) {
    const saved = getConfig();
    const cfg = mergeConfig(saved, draft);
    if (!cfg.baseUrl || !cfg.model) return { ok: false, message: "请填写接口地址和模型名称" };
    const endpoint = buildChatUrl(cfg.baseUrl);
    const start = Date.now();
    const secrets = [...new Set([saved.apiKey, cfg.apiKey].filter(Boolean))].sort((a, b) => b.length - a.length);
    const hideKey = (str) => secrets.reduce((text, secret) => text.replaceAll(secret, "****"), str);
    const result = { ok: false, status: null, latencyMs: 0, endpoint: hideKey(endpoint), model: hideKey(cfg.model), message: "", preview: "" };
    if (!cfg.apiKey) return { ...result, message: "请先填写 API Key" };
    try {
      const response = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + cfg.apiKey },
        body: JSON.stringify({ model: cfg.model, temperature: 0, max_tokens: 32, stream: false,
          messages: [{ role: "user", content: "请回复 OK" }] }) });
      result.status = response.status;
      if (response.ok) {
        const content = (await response.json()).choices?.[0]?.message?.content;
        result.ok = typeof content === "string" && Boolean(content.trim());
        result.preview = result.ok ? hideKey(content).slice(0, 80) : "";
        result.message = result.ok ? "上游连接正常" : "上游未返回有效回复";
      } else {
        await response.body?.cancel();
        result.message = "上游 HTTP " + response.status;
      }
    } catch { result.message = "上游连接失败，请检查接口地址、响应格式或网络"; }
    result.latencyMs = Date.now() - start;
    return result;
  }
  return { getConfig, getMaskedConfig, updateConfig, isRootAdmin, isAdmin, resolveUserAiAccess,
    checkQuota, reserveInvocation, recordInvocation, resetUserTodayUsage: (id) => resetCounts([id]),
    clearLogs: () => saveUsage({ ...usage.get(), logs: [] }), getLogs: () => structuredClone(usage.get().logs),
    listUsers, updateUsers, getStats, testUpstream };
}
module.exports = { createAiAdmin, buildChatUrl };
