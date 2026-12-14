/**
 * 烟草招聘历年真题在线考试系统 - 本地服务入口
 * 基于 Node.js 原生模块构建，零第三方依赖。
 * 提供静态资源托管（public/ 与 data/）及用户学习进度持久化 API。
 */

const http = require("node:http");
const { isIP } = require("node:net");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");

// 识别是否运行在 Node.js Single Executable Application (.exe) 模式下
let IS_SEA = false;
try {
  const sea = require("node:sea");
  IS_SEA = typeof sea.isSea === "function" && sea.isSea();
} catch {
  IS_SEA = false;
}

const ROOT_DIR = IS_SEA ? path.dirname(process.execPath) : __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const DATA_DIR = path.join(ROOT_DIR, "data");
const USER_DATA_DIR = process.env.USER_DATA_DIR ? path.resolve(process.env.USER_DATA_DIR) : path.join(ROOT_DIR, "user_data");
const STATE_FILE = path.join(USER_DATA_DIR, "progress.json");
// SEA 的入口仅能直接加载内置模块，本地模块从便携目录加载。
const loadModule = IS_SEA ? require("node:module").createRequire(process.execPath) : require;
const { createAiAdmin, buildChatUrl } = loadModule("./ai-admin.js");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT) || 3888;
const TRUST_LOOPBACK_PROXY = process.env.TRUST_LOOPBACK_PROXY === "1" && ["127.0.0.1", "::1", "localhost"].includes(HOST);
const MAX_BODY_BYTES = 20 * 1024 * 1024; // 20MB 请求体上限
const AUTH_REQUIRED = process.env.AUTH_REQUIRED === "1";
function envMilliseconds(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 && value <= 2147483647 ? value : fallback;
}
const AI_QUICK_MODEL = process.env.AI_QUICK_MODEL?.trim() || "";
const AI_IDLE_MS = envMilliseconds("AI_STREAM_IDLE_MS", 90_000);
const AI_MAX_MS = envMilliseconds("AI_STREAM_MAX_MS", 360_000);
const AI_HEARTBEAT_MS = envMilliseconds("AI_STREAM_HEARTBEAT_MS", 15_000);
function envSet(name, normalize = (value) => value) {
  return new Set((process.env[name] || "").split(",").map((value) => normalize(value.trim())).filter(Boolean));
}
const aiAdmin = createAiAdmin({ userDataDir: USER_DATA_DIR, envAdminIds: envSet("ADMIN_ACCOUNT_IDS"),
  envAdminUsernames: envSet("ADMIN_USERNAMES", (value) => value.toLowerCase()), envAiAccountIds: envSet("AI_ACCOUNT_IDS") });
const PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : null;
const SECURE_COOKIE = process.env.AUTH_SECURE_COOKIE === "1";
const auth = AUTH_REQUIRED ? require("./auth.js").createAuth({
  userDataDir: USER_DATA_DIR,
  secureCookie: SECURE_COOKIE,
  publicOrigin: PUBLIC_ORIGIN,
}) : null;
const securePublicAuth = auth && SECURE_COOKIE && PUBLIC_ORIGIN?.startsWith("https://") &&
  ["127.0.0.1", "::1", "localhost"].includes(HOST);
let githubAuth = null;
if (process.env.GITHUB_AUTH_ENABLED === "1") {
  if (!securePublicAuth) throw new Error("GitHub 授权需要 HTTPS 外部地址、安全 Cookie 和回环监听");
  githubAuth = require("./github-auth.js").createGitHubAuth({ userDataDir: USER_DATA_DIR, auth, publicOrigin: PUBLIC_ORIGIN,
    clientId: process.env.GITHUB_CLIENT_ID, clientSecret: process.env.GITHUB_CLIENT_SECRET,
    tokenProxy: process.env.GITHUB_TOKEN_PROXY });
}
let emailAuth = null;
if (process.env.EMAIL_AUTH_ENABLED === "1") {
  if (!securePublicAuth) {
    throw new Error("邮箱验证需要开启登录并配置 HTTPS 外部地址、安全 Cookie 和回环监听");
  }
  const { createEmailAuth, createSmtpSender } = require("./email-auth.js");
  emailAuth = createEmailAuth({ userDataDir: USER_DATA_DIR, auth, sendCode: createSmtpSender() });
}
const EMAIL_PATHS = new Map([
  ["/api/auth/email/login/send", ["login", "start"]],
  ["/api/auth/email/login/verify", ["login", "finish"]],
  ["/api/auth/email/bind/send", ["bind", "start"]],
  ["/api/auth/email/bind/verify", ["bind", "finish"]],
]);
const SIGN_IN_ASSETS = new Set(["/styles.css", "/login.css", "/js/login.js", "/js/email-form.js", "/js/github-ui.js", "/github-callback.html", "/js/github-callback.js"]);
const SIGN_IN_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
// 现有考场通过样式属性绘制进度，主页面只执行本站脚本。
const APP_CSP = "default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const GITHUB_START = new Map([["/api/auth/github/start", "login"], ["/api/auth/github/link", "link"]]);
const SESSION_PATHS = new Set(["/api/auth/login", "/api/auth/register", "/api/auth/logout"]);

// 静态资源 MIME 类型映射表
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml; charset=utf-8",
  ".ico": "image/x-icon",
};

/**
 * 构建默认的用户学习进度与配置数据结构
 */
function createDefaultState() {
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

/** 为旧版或部分存档补齐偏好与档案，不覆盖已保存的字段。 */
function mergeStateDefaults(raw) {
  const defaults = createDefaultState();
  return { ...defaults, ...raw, settings: { ...defaults.settings, ...raw?.settings }, profile: { ...defaults.profile, ...raw?.profile } };
}

function stateFile(user) {
  return user ? path.join(USER_DATA_DIR, "progress", `${user.id}.json`) : STATE_FILE;
}

async function readUserState(user) {
  try {
    const raw = await fsp.readFile(stateFile(user), "utf8");
    return mergeStateDefaults(JSON.parse(raw));
  } catch (err) {
    if (err.code === "ENOENT") return { ...createDefaultState(), updatedAt: null };
    throw err;
  }
}

/** 通过临时文件与原子重命名，避免写入中断损坏存档。 */
async function writeUserStateAtomic(user, stateObj) {
  const target = stateFile(user);
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const payload = { ...mergeStateDefaults(stateObj), updatedAt: new Date().toISOString() };
  const tmpFile = `${target}.tmp.${randomUUID()}`;
  try {
    await fsp.writeFile(tmpFile, JSON.stringify(payload), { flag: "wx", mode: 0o600 });
    await fsp.rename(tmpFile, target);
  } finally {
    await fsp.rm(tmpFile, { force: true });
  }
  return payload;
}

/**
 * 统一发送 JSON 响应
 */
function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

/**
 * 读取完整请求体（带大小限制保护）
 */
function readRequestBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        chunks.length = 0;
        reject(Object.assign(new Error("请求体超过大小限制"), { statusCode: 413 }));
      } else {
        chunks.push(chunk);
      }
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
    req.on("aborted", () => reject(new Error("请求已中断")));
  });
}

/**
 * 安全解析本地静态文件路径，防止路径穿越攻击
 */
function resolveSafePath(baseDir, relUrlPath) {
  const cleanPath = decodeURIComponent(relUrlPath).replace(/^\/+/, "");
  const target = path.resolve(baseDir, cleanPath);
  const baseResolved = path.resolve(baseDir);
  if (target !== baseResolved && !target.startsWith(baseResolved + path.sep)) {
    return null;
  }
  return target;
}

/**
 * 发送静态文件流
 */
async function serveStaticFile(res, filePath, cacheControl = "no-cache") {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: "资源不存在" });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    const headers = {
      "Content-Type": mime,
      "Content-Length": stat.size,
      "Cache-Control": cacheControl,
    };
    if (ext === ".html" && !res.hasHeader("Content-Security-Policy")) {
      headers["Content-Security-Policy"] = path.basename(filePath) === "index.html" ? APP_CSP : SIGN_IN_CSP;
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    if (err.code === "ENOENT") {
      sendJson(res, 404, { error: "资源不存在" });
    } else {
      sendJson(res, 500, { error: "读取文件失败" });
    }
  }
}

async function readJsonObject(req, maxBytes) {
  const raw = await readRequestBody(req, maxBytes);
  let value;
  try { value = JSON.parse(raw || "{}"); } catch { /* 下方统一校验 */ }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw Object.assign(new Error("请提交有效的 JSON 对象"), { statusCode: 400 });
  }
  return value;
}

/**
 * 根据题目上下文构建面向烟草招聘备考的专业系统提示词
 */
function buildAiSystemMessages(questionContext, spoilAnswer) {
  const sysBase = [
    "你是【中国烟草招聘考试备考名师与 AI 助教】，精通全国各省市烟草专卖局及中烟工业招聘考试（含行政职业能力测验、公基、行测资料分析、烟草行业常识与法律法规、申论写作及结构化面试）。",
    "回答要求：",
    "1. 语言精炼、条理清晰（善用序号与小标题），直接针对考生困惑解答，不写空洞客套话。",
    "2. 涉及法律条文、时政、常识、数学计算时，务必给出准确依据或清晰推导步骤。",
  ].join("\n");

  const msgs = [{ role: "system", content: sysBase }];

  if (questionContext && typeof questionContext === "object") {
    const typeMap = {
      single: "单选题",
      multi: "多选题",
      judge: "判断题",
      material: "材料分析题",
      subjective: "主观论述/面试题",
    };
    const parts = [`【当前正在练习的题目】`, `题型：${typeMap[questionContext.type] || questionContext.type || "未知"}`];
    if (questionContext.sourceTitle) parts.push(`来源试卷：${questionContext.sourceTitle}`);
    if (questionContext.material?.text) {
      parts.push(`背景材料：\n${String(questionContext.material.text).slice(0, 2500)}`);
    }
    if (questionContext.stem) {
      parts.push(`题干：\n${questionContext.stem}`);
    }
    if (Array.isArray(questionContext.options) && questionContext.options.length) {
      parts.push(
        "选项：\n" +
          questionContext.options.map((o) => `${o.key}. ${o.text || ""}`).join("\n")
      );
    }
    if (Array.isArray(questionContext.userAnswer) && questionContext.userAnswer.length) {
      parts.push(`考生当前选择：${questionContext.userAnswer.join(", ")}`);
    } else if (questionContext.userText) {
      parts.push(`考生当前主观作答：\n${String(questionContext.userText).slice(0, 1500)}`);
    }

    if (spoilAnswer) {
      if (Array.isArray(questionContext.answer) && questionContext.answer.length) {
        parts.push(`参考标准答案：${questionContext.answer.join(", ")}`);
      }
      if (questionContext.analysis) {
        parts.push(`原卷参考解析：${String(questionContext.analysis).slice(0, 2000)}`);
      }
      parts.push("说明：考生已提交或正在复盘本题，请结合正确答案与考点进行深度精讲（若考生选错，请指出错因与干扰项陷阱）。");
    } else {
      parts.push(
        "重要约束：考生尚未提交本题查看答案！请只给出解题思路、方法引导或考点提示，【绝对不要直接说出或暗示最终正确选项字母】。"
      );
    }

    msgs.push({ role: "system", content: parts.join("\n\n") });
  }

  return msgs;
}

/**
 * 发送单条 SSE 事件数据
 */
function sendSseEvent(res, obj) {
  if (!res.destroyed && !res.writableEnded) {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
  }
}

/**
 * HTTP 请求总路由分发
 */
async function handleRequest(req, res) {
  const socketIp = req.socket.remoteAddress;
  const proxyIp = req.headers["x-real-ip"];
  req.clientAddress = TRUST_LOOPBACK_PROXY && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(socketIp) &&
    typeof proxyIp === "string" && isIP(proxyIp) ? proxyIp : socketIp;
  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = urlObj.pathname;
  const user = auth?.getUser(req) || null;
  const local = !auth;
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");

  if (req.method === "GET" && pathname === "/api/auth/session") {
    const emailEnabled = Boolean(emailAuth);
    const access = aiAdmin.resolveUserAiAccess(user, local);
    sendJson(res, 200, {
      required: AUTH_REQUIRED, user, aiAllowed: access.allowed, aiConfigEditable: access.isAdmin,
      isAdmin: access.isAdmin, isRootAdmin: access.isRootAdmin, aiServiceEnabled: access.serviceEnabled,
      aiDailyLimit: access.effectiveDailyLimit, aiUsedToday: access.usedToday, aiRemainingToday: access.remainingToday,
      emailEnabled, githubEnabled: Boolean(githubAuth),
    });
    return;
  }

  if (auth && req.method === "GET" && pathname === "/api/auth/github/callback") {
    if (!githubAuth) return sendJson(res, 503, { error: "GitHub 授权暂未启用" });
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Location", await githubAuth.callback(req, res, urlObj.searchParams));
    res.writeHead(303).end();
    return;
  }

  if (auth && req.method === "GET" && pathname === "/api/auth/github/status") {
    if (!githubAuth) return sendJson(res, 503, { error: "GitHub 授权暂未启用" });
    if (!user) return sendJson(res, 401, { error: "请先登录" });
    if (req.headers["x-study-account"] && req.headers["x-study-account"] !== user.id) {
      return sendJson(res, 409, { error: "登录账号已切换，请刷新页面" });
    }
    return sendJson(res, 200, await githubAuth.status(user));
  }

  if (auth && req.method === "GET" && pathname === "/api/auth/email/status") {
    if (!emailAuth) return sendJson(res, 503, { error: "邮箱验证暂未启用" });
    if (!user) return sendJson(res, 401, { error: "请先登录" });
    if (req.headers["x-study-account"] && req.headers["x-study-account"] !== user.id) {
      return sendJson(res, 409, { error: "登录账号已切换，请刷新页面" });
    }
    return sendJson(res, 200, { email: await emailAuth.view(user) });
  }

  const emailRoute = EMAIL_PATHS.get(pathname);
  const githubMode = GITHUB_START.get(pathname);
  if (auth && req.method === "POST" && (SESSION_PATHS.has(pathname) || emailRoute || githubMode)) {
    try {
      auth.checkOrigin(req);
      if (pathname === "/api/auth/logout") {
        if (user && req.headers["x-study-account"] && req.headers["x-study-account"] !== user.id) {
          sendJson(res, 409, { error: "登录账号已切换，请刷新页面" });
          return;
        }
        auth.logout(req, res);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
        sendJson(res, 415, { error: "请使用 JSON 请求" });
        return;
      }
      const body = JSON.parse(await readRequestBody(req, 4096));
      if (githubMode) {
        if (!githubAuth) return sendJson(res, 503, { error: "GitHub 授权暂未启用" });
        if (githubMode === "link") {
          if (!user) return sendJson(res, 401, { error: "请先登录" });
          if (req.headers["x-study-account"] && req.headers["x-study-account"] !== user.id) {
            return sendJson(res, 409, { error: "登录账号已切换，请刷新页面" });
          }
        }
        return sendJson(res, 200, await githubAuth.start(req, res, body, user, githubMode));
      }
      if (emailRoute) {
        if (!emailAuth) return sendJson(res, 503, { error: "邮箱验证暂未启用" });
        const [purpose, step] = emailRoute;
        if (purpose === "bind") {
          if (!user) return sendJson(res, 401, { error: "请先登录" });
          if (req.headers["x-study-account"] && req.headers["x-study-account"] !== user.id) {
            return sendJson(res, 409, { error: "登录账号已切换，请刷新页面" });
          }
        }
        const data = step === "start" ? await emailAuth.start(req, body, purpose, user) :
          await emailAuth.finish(req, res, body, purpose, user);
        sendJson(res, step === "start" ? 202 : 200, data);
        return;
      }
      const register = pathname === "/api/auth/register";
      const signedInUser = await (register ? auth.register(req, res, body) : auth.login(req, res, body));
      sendJson(res, register ? 201 : 200, { user: signedInUser });
    } catch (err) {
      if (err.statusCode || err instanceof SyntaxError) {
        sendJson(res, err.statusCode || 400, { error: err instanceof SyntaxError ? "无效的 JSON 请求体" : err.message });
      } else {
        throw err;
      }
    }
    return;
  }

  // 健康检查接口：返回运行状态与题库规模摘要
  if (req.method === "GET" && pathname === "/api/health") {
    try {
      const idxRaw = await fsp.readFile(path.join(DATA_DIR, "index.json"), "utf-8");
      const idx = JSON.parse(idxRaw);
      sendJson(res, 200, {
        status: "ok",
        paperCount: idx.stats?.paperCount || 0,
        dedupQuestionCount: idx.stats?.dedupQuestionCount || 0,
        rawQuestionCount: idx.stats?.rawQuestionCount || 0,
      });
    } catch {
      sendJson(res, 200, { status: "ok", paperCount: 0, dedupQuestionCount: 0 });
    }
    return;
  }

  const isRead = req.method === "GET" || req.method === "HEAD";
  // 跨站首跳可能没有会话 Cookie；结果页本身不含任何账号数据。
  if (isRead && (pathname === "/github-callback.html" || pathname === "/auth/github/callback")) {
    res.setHeader("Content-Security-Policy", SIGN_IN_CSP);
    res.setHeader("Referrer-Policy", "no-referrer");
    return serveStaticFile(res, path.join(PUBLIC_DIR, "github-callback.html"), "no-store");
  }
  if (auth) {
    if (isRead && (pathname === "/" || pathname === "/index.html" || pathname === "/login.html")) {
      if (!user) {
        res.setHeader("Content-Security-Policy", SIGN_IN_CSP);
      }
      await serveStaticFile(res, path.join(PUBLIC_DIR, user ? "index.html" : "login.html"), "no-store");
      return;
    }
    if (!user && !(isRead && SIGN_IN_ASSETS.has(pathname))) {
      sendJson(res, 401, { error: "请先登录" });
      return;
    }
    if (user && pathname.startsWith("/api/") && req.headers["x-study-account"] &&
        req.headers["x-study-account"] !== user.id) {
      sendJson(res, 409, { error: "登录账号已切换，请刷新页面" });
      return;
    }
    if (!isRead) {
      try {
        auth.checkOrigin(req);
      } catch (err) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
    }
  }

  const adminRoute = pathname.startsWith("/api/admin/");
  const aiRoute = pathname.startsWith("/api/ai/");
  if (local && !isRead && (adminRoute || aiRoute)) {
    const origin = req.headers.origin;
    if (req.headers["sec-fetch-site"] === "cross-site" || (origin !== undefined && origin !== `http://${req.headers.host}`)) {
      return sendJson(res, 403, { error: "请求来源无效" });
    }
    if (req.headers["x-study-account"]) return sendJson(res, 409, { error: "登录账号已切换，请刷新页面" });
  }
  if (adminRoute && !aiAdmin.isAdmin(user, local)) {
    return sendJson(res, 403, { error: "当前账号无权访问管理后台" });
  }
  if (adminRoute) {
    const summary = () => {
      const users = aiAdmin.listUsers(local);
      return { users, stats: aiAdmin.getStats(users) };
    };
    if (req.method === "GET" && pathname === "/api/admin/ai/overview") {
      return sendJson(res, 200, { session: { isAdmin: true, isRootAdmin: aiAdmin.isRootAdmin(user) },
        config: aiAdmin.getMaskedConfig(), ...summary(), logs: aiAdmin.getLogs() });
    }
    if (req.method === "POST") {
      const body = await readJsonObject(req, 128 * 1024);
      if (auth && auth.getUser(req) !== user) return sendJson(res, 401, { error: "请重新登录" });
      if (!aiAdmin.isAdmin(user, local)) return sendJson(res, 403, { error: "管理员权限已变更" });
      switch (pathname) {
        case "/api/admin/ai/config": {
          const config = aiAdmin.updateConfig(body);
          return sendJson(res, 200, { ok: true, config, stats: summary().stats });
        }
        case "/api/admin/ai/test":
          return sendJson(res, 200, await aiAdmin.testUpstream(body));
        case "/api/admin/ai/users":
          aiAdmin.updateUsers(body);
          return sendJson(res, 200, { ok: true, ...summary() });
        case "/api/admin/ai/logs/clear":
          aiAdmin.clearLogs();
          return sendJson(res, 200, { ok: true });
      }
    }
    return sendJson(res, 404, { error: "管理接口不存在" });
  }

  // 读取用户学习状态
  if (req.method === "GET" && pathname === "/api/state") {
    try {
      const state = await readUserState(user);
      sendJson(res, 200, state);
    } catch (err) {
      sendJson(res, 500, { error: "读取学习状态失败", detail: err.message });
    }
    return;
  }

  // 保存/同步用户学习状态
  if (req.method === "POST" && pathname === "/api/state") {
    try {
      const raw = await readRequestBody(req);
      const body = raw ? JSON.parse(raw) : {};
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        sendJson(res, 400, { error: "无效的 JSON 对象" });
        return;
      }
      if (auth && auth.getUser(req) !== user) {
        sendJson(res, 401, { error: "请重新登录" });
        return;
      }
      const saved = await writeUserStateAtomic(user, body);
      sendJson(res, 200, { ok: true, updatedAt: saved.updatedAt });
    } catch (err) {
      const code = err.statusCode || (err instanceof SyntaxError ? 400 : 500);
      sendJson(res, code, { error: err.message || "保存状态失败" });
    }
    return;
  }

  // 读取 AI 配置（脱敏，不泄露明文 API Key）
  if (req.method === "GET" && pathname === "/api/ai/config") {
    const access = aiAdmin.resolveUserAiAccess(user, local);
    if (!access.allowed && !access.isAdmin) return sendJson(res, 403, { error: "当前账号未开通 AI 助教" });
    const config = aiAdmin.getMaskedConfig();
    return sendJson(res, 200, { ...config, quickModel: AI_QUICK_MODEL, hasKey: config.hasApiKey, maskedKey: config.apiKeyMasked,
      dailyLimit: access.effectiveDailyLimit, usedToday: access.usedToday, remainingToday: access.remainingToday });
  }

  if (req.method === "POST" && pathname === "/api/ai/config") {
    if (!aiAdmin.isAdmin(user, local)) return sendJson(res, 403, { error: "AI 配置由管理员维护" });
    const body = await readJsonObject(req, 128 * 1024);
    if (auth && auth.getUser(req) !== user) return sendJson(res, 401, { error: "请重新登录" });
    if (!aiAdmin.isAdmin(user, local)) return sendJson(res, 403, { error: "管理员权限已变更" });
    const config = aiAdmin.updateConfig(body);
    return sendJson(res, 200, { ok: true, ...config, quickModel: AI_QUICK_MODEL, hasKey: config.hasApiKey, maskedKey: config.apiKeyMasked });
  }

  // 读取请求体后重新校验会话与权限，防止慢请求沿用已撤销的授权。
  if (req.method === "POST" && pathname === "/api/ai/chat") {
    if (!aiAdmin.resolveUserAiAccess(user, local).allowed) return sendJson(res, 403, { error: "当前账号未开通 AI 助教" });
    const body = await readJsonObject(req);
    if (auth && auth.getUser(req) !== user) return sendJson(res, 401, { error: "请重新登录" });
    const access = aiAdmin.resolveUserAiAccess(user, local);
    if (!access.allowed) return sendJson(res, 403, { error: "当前账号未开通 AI 助教" });
    const cfg = aiAdmin.getConfig();
    if (!access.serviceEnabled) return sendJson(res, 503, { error: cfg.maintenanceMessage || "AI 助教服务当前已暂停" });
    // 只允许在服务端指定的两个模型中切换，不接受客户端传入的模型名。
    const quick = Boolean(AI_QUICK_MODEL) && body.mode === "quick";
    const model = quick ? AI_QUICK_MODEL : cfg.model || "step-5-preview";
    const audit = { userId: user?.id || "local", username: user?.username || "本地管理员", model,
      scene: body.questionContext ? "题目讲解" : "自由问答" };
    if (!aiAdmin.checkQuota(user, local).ok) {
      aiAdmin.recordInvocation({ ...audit, ok: false, durationMs: 0, note: "超过每日配额", countUsage: false });
      return sendJson(res, 429, { error: "今日 AI 助教提问次数已达上限，请联系管理员或明日再试。" });
    }
    if (!cfg.apiKey) {
      sendJson(res, 400, { error: auth ? "AI 助教尚未配置服务端 API Key，请联系站点管理员。" : "尚未配置 AI API Key，请先在 AI 助教设置中填写。" });
      return;
    }
    let chatUrl;
    try { chatUrl = buildChatUrl(cfg.baseUrl); } catch {
      sendJson(res, 400, { error: "无效的 API Base URL" });
      return;
    }

    const userMessages = Array.isArray(body.messages) ? body.messages.slice(-16) : [];
    const sysMessages = buildAiSystemMessages(body.questionContext, Boolean(body.spoilAnswer));
    if (cfg.customSystemPrompt) sysMessages.push({ role: "system", content: cfg.customSystemPrompt });
    const last = userMessages.at(-1);
    if (quick && body.questionContext && last?.role === "user" && typeof last.content === "string") {
      last.content += "\n【快速答疑】先说关键思路，再用不超过3步说明。控制在200字左右，不重复题目，不展开无关推导。若要求逐项分析或批改，须覆盖所问内容。不要臆测考生的实际解题过程。";
      if (!body.spoilAnswer) last.content += "只给方法提示，不得给出或暗示答案。";
    }
    const upstreamMessages = [...sysMessages, ...userMessages];

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const abortController = new AbortController();
    const abort = (note) => abortController.abort(note);
    let idleTimer;
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => abort("模型响应超时"), AI_IDLE_MS);
    };
    resetIdle();
    const maxTimer = setTimeout(() => abort("生成时间超过上限"), quick ? Math.min(60_000, AI_MAX_MS) : AI_MAX_MS);
    res.once("close", () => {
      if (!res.writableFinished) abort("客户端已断开");
    });
    res.write(": connected\n\n");
    const heartbeat = setInterval(() => {
      // SSE 注释维持下游连接，但不算作模型输出。
      if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain) res.write(": heartbeat\n\n");
    }, AI_HEARTBEAT_MS);

    const started = Date.now();
    const finish = aiAdmin.reserveInvocation(audit.userId);
    let note = "上游请求失败";
    try {
      const upstreamRes = await fetch(chatUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
          "User-Agent": "TobaccoExamSystem/1.0",
        },
        body: JSON.stringify({
          model,
          messages: upstreamMessages,
          stream: true,
          temperature: quick ? 0.4 : cfg.temperature,
          ...(quick && ["deepseek-v4-flash", "deepseek-v4.1-flash-1017"].includes(model) ? { thinking: { type: "disabled" }, max_tokens: 2048 } : {}),
        }),
        redirect: "error",
        signal: abortController.signal,
      });

      if (!upstreamRes.ok) {
        note = `上游 HTTP ${upstreamRes.status}`;
        await upstreamRes.body?.cancel();
        sendSseEvent(res, {
          type: "error",
          message: note,
        });
        res.end();
        return;
      }

      const contentType = upstreamRes.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const data = await upstreamRes.json();
        const msg = data.choices?.[0]?.message || {};
        if (data.error || (!msg.reasoning_content && !msg.content)) throw new Error("上游未返回解答");
        if (msg.reasoning_content) sendSseEvent(res, { type: "reasoning", text: msg.reasoning_content });
        if (msg.content) sendSseEvent(res, { type: "content", text: msg.content });
        note = "完成解答";
        sendSseEvent(res, { type: "done" });
        res.end();
        return;
      }

      const reader = upstreamRes.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let receivedContent = false;
      let upstreamFinished = false;

      stream: while (true) {
        const { done, value } = await reader.read();
        buffer += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith("data:")) continue;
          const dataStr = trimmed.slice(5).trim();
          if (dataStr === "[DONE]") {
            upstreamFinished = true;
            break stream;
          }
          let parsed;
          try { parsed = JSON.parse(dataStr); } catch { continue; }
          if (parsed?.error) throw new Error("上游返回流式错误");
          const choice = parsed?.choices?.[0];
          if (typeof choice?.finish_reason === "string" && choice.finish_reason) upstreamFinished = true;
          const delta = choice?.delta || choice?.message;
          if (typeof delta?.reasoning_content === "string" && delta.reasoning_content) {
            resetIdle();
            sendSseEvent(res, { type: "reasoning", text: delta.reasoning_content });
          }
          if (typeof delta?.content === "string" && delta.content) {
            resetIdle();
            receivedContent = true;
            sendSseEvent(res, { type: "content", text: delta.content });
          }
        }
        if (done) break;
      }
      if (!upstreamFinished) {
        note = "模型连接提前结束";
        throw new Error(note);
      }
      if (!receivedContent) throw new Error("上游未返回解答");
      note = "完成解答";
      sendSseEvent(res, { type: "done" });
      res.end();
    } catch {
      if (abortController.signal.aborted) note = abortController.signal.reason;
      const message = note === "模型响应超时" ? "模型长时间没有返回新内容，请重试。" :
        note === "生成时间超过上限" ? "模型生成时间超过上限，可以试着缩短问题。" : note;
      sendSseEvent(res, { type: "error", message });
      if (!res.destroyed && !res.writableEnded) res.end();
    } finally {
      clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      clearInterval(heartbeat);
      abortController.abort();
      finish({ ...audit, durationMs: Date.now() - started, ok: note === "完成解答", note });
    }
    return;
  }

  // 托管 /data/* 静态题库与图片资源
  if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/data/")) {
    const rel = pathname.slice("/data/".length);
    const target = resolveSafePath(DATA_DIR, rel);
    if (!target) {
      sendJson(res, 403, { error: "禁止访问" });
      return;
    }
    const isMedia = pathname.startsWith("/data/images/");
    await serveStaticFile(res, target, auth ? "private, no-store" : isMedia ? "public, max-age=86400" : "no-cache");
    return;
  }

  // 托管 /public 静态前端页面（默认返回 index.html）
  if (req.method === "GET" || req.method === "HEAD") {
    const rel = pathname === "/" ? "index.html" : pathname.slice(1);
    const target = resolveSafePath(PUBLIC_DIR, rel);
    if (!target) {
      sendJson(res, 403, { error: "禁止访问" });
      return;
    }
    await serveStaticFile(res, target, auth && !SIGN_IN_ASSETS.has(pathname) ? "no-store" : "no-cache");
    return;
  }

  sendJson(res, 405, { error: "不支持的请求方法" });
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    if (!err.statusCode) console.error("[Server Error]", err);
    if (!res.headersSent) {
      sendJson(res, err.statusCode || 500, { error: err.statusCode ? err.message : "服务器内部错误" });
    }
  });
});

/**
 * 启动前校验核心资源目录是否完整，防止独立移动 .exe 后闪退
 */
function ensureAssetsPresent() {
  const missing = [];
  if (!fs.existsSync(path.join(PUBLIC_DIR, "index.html"))) {
    missing.push("public/index.html");
  }
  if (!fs.existsSync(path.join(DATA_DIR, "index.json"))) {
    missing.push("data/index.json");
  }
  if (missing.length > 0) {
    console.error("============================================================");
    console.error("[启动失败] 未在当前程序目录找到考试系统资源文件：");
    for (const m of missing) {
      console.error(`  - 缺少: ${path.join(ROOT_DIR, m)}`);
    }
    console.error("请勿将 .exe 单独移出便携文件夹，需与 public/ 和 data/ 放在同一目录下。");
    console.error("============================================================");
    process.exitCode = 1;
    return false;
  }
  return true;
}

/**
 * 调用系统默认浏览器打开指定地址
 */
function openBrowser(url) {
  try {
    if (process.platform === "win32") {
      const child = spawn("cmd", ["/c", "start", "", url], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
    }
  } catch {
    // 忽略浏览器唤起失败，用户可手动复制 URL 打开
  }
}

/**
 * 监听指定端口；若端口已被占用则自动递增重试
 */
function startServerWithRetry(initialPort, maxAttempts = 20) {
  let attempt = 0;

  const tryListen = (port) => {
    const onError = (err) => {
      if (err.code === "EADDRINUSE" && attempt < maxAttempts) {
        attempt += 1;
        console.log(`[提示] 端口 ${port} 已被占用，正在自动尝试端口 ${port + 1}...`);
        tryListen(port + 1);
        return;
      }
      console.error("[启动失败]", err.message);
      process.exitCode = 1;
    };

    server.once("error", onError);
    server.listen(port, HOST, () => {
      server.removeListener("error", onError);
      const localUrl = `http://localhost:${port}`;
      console.log("============================================================");
      console.log("  烟草招聘历年真题在线考试系统 已启动");
      console.log(`  访问地址: ${localUrl} (或 http://${HOST}:${port})`);
      console.log(`  运行目录: ${ROOT_DIR}`);
      console.log(`  学习存档: ${USER_DATA_DIR}`);
      console.log("  提示: 考试期间请勿关闭本窗口，关闭本窗口即可停止服务。");
      console.log("============================================================");

      const shouldAutoOpen =
        (IS_SEA || process.argv.includes("--open")) && process.env.NO_OPEN !== "1";
      if (shouldAutoOpen) {
        setTimeout(() => openBrowser(localUrl), 500);
      }
    });
  };

  tryListen(initialPort);
}

if (ensureAssetsPresent()) {
  startServerWithRetry(PORT);
}
