const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomBytes, randomUUID, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");

const hashPassword = promisify(scrypt);
const COOKIE = "tobacco_exam_session";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW = 15 * 60 * 1000;
const REGISTER_WINDOW = 60 * 60 * 1000;
const USERNAME = /^[a-z0-9_\-\p{Script=Han}]{3,24}$/u;
const dummySalt = randomBytes(16);
const dummyHash = randomBytes(64);
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

function normalizeUsername(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function createAuth({ userDataDir, secureCookie, publicOrigin }) {
  const accountDir = path.join(userDataDir, "accounts");
  const sessions = new Map();
  const rates = new Map();
  let activeHashes = 0;

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of rates) if (entry.until <= now) rates.delete(key);
    for (const [key, entry] of sessions) if (entry.until <= now) sessions.delete(key);
  }, 60_000);
  timer.unref();

  function limit(req, prefix, max, duration) {
    // The server accepts a proxy address only from its configured loopback proxy.
    const key = `${prefix}:${(req.clientAddress || req.socket.remoteAddress)}`;
    const now = Date.now();
    let entry = rates.get(key);
    if (!entry || entry.until <= now) {
      if (!entry && rates.size >= 20_000) throw fail(429, "操作太频繁，请稍后再试");
      rates.set(key, entry = { count: 0, until: now + duration });
    }
    if (entry.count >= max) throw fail(429, "操作太频繁，请稍后再试");
    entry.count += 1;
  }

  function checkOrigin(req) {
    const expected = publicOrigin || `http://${req.headers.host}`;
    if (req.headers["sec-fetch-site"] === "cross-site" ||
        (req.headers.origin !== undefined && req.headers.origin !== expected)) {
      throw fail(403, "请求来源无效");
    }
  }

  function sessionToken(req) {
    const value = req.headers.cookie?.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
  }

  function getUser(req) { return getUserByToken(sessionToken(req)); }

  function getUserByToken(token) {
    const entry = sessions.get(token);
    if (!entry) return null;
    if (entry.until <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    return entry.user;
  }

  function cookieHeader(token, seconds) {
    return `${COOKIE}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${secureCookie ? "; Secure" : ""}`;
  }

  function logout(req, res) {
    sessions.delete(sessionToken(req));
    res.setHeader("Set-Cookie", cookieHeader("", 0));
  }

  function loginSession(req, res, account) {
    sessions.delete(sessionToken(req));
    if (sessions.size >= 10_000) sessions.delete(sessions.keys().next().value);
    const user = { id: account.id, username: account.username, ...(account.externalOnly ? { externalOnly: true } : {}) };
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, { user, until: Date.now() + SESSION_MS });
    res.setHeader("Set-Cookie", cookieHeader(token, SESSION_MS / 1000));
    return user;
  }

  function accountPath(username) {
    return path.join(accountDir, `${username}.json`);
  }

  async function readAccount(username) {
    try {
      return JSON.parse(await fsp.readFile(accountPath(username), "utf8"));
    } catch (err) {
      if (err.code === "ENOENT") return null;
      throw err;
    }
  }

  async function derive(password, salt) {
    if (activeHashes >= 4) throw fail(429, "登录服务繁忙，请稍后再试");
    activeHashes += 1;
    try {
      return await hashPassword(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
    } finally {
      activeHashes -= 1;
    }
  }

  async function register(req, res, body) {
    limit(req, "register", 10, REGISTER_WINDOW);
    const username = normalizeUsername(body?.username);
    const password = body?.password;
    if (!USERNAME.test(username)) throw fail(400, "用户名须为 3–24 位中文、字母、数字、下划线或连字符");
    if (typeof password !== "string" || password.length < 12 || password.length > 128) {
      throw fail(400, "密码长度须为 12–128 位");
    }
    if (await readAccount(username)) throw fail(409, "该用户名已被使用");
    const salt = randomBytes(16);
    const hash = await derive(password, salt);
    const account = { id: randomUUID(), username, salt: salt.toString("hex"), hash: hash.toString("hex") };
    await fsp.mkdir(accountDir, { recursive: true, mode: 0o700 });
    const tmp = path.join(accountDir, `.${account.id}.tmp`);
    try {
      await fsp.writeFile(tmp, JSON.stringify(account), { flag: "wx", mode: 0o600 });
      // Atomically publish the complete record without overwriting an existing account.
      await fsp.link(tmp, accountPath(username));
    } catch (err) {
      if (err.code === "EEXIST") throw fail(409, "该用户名已被使用");
      throw err;
    } finally {
      await fsp.rm(tmp, { force: true });
    }
    return loginSession(req, res, account);
  }

  async function login(req, res, body) {
    limit(req, "login", 20, LOGIN_WINDOW);
    const username = normalizeUsername(body?.username);
    const password = body?.password;
    if (!USERNAME.test(username) || typeof password !== "string" || !password || password.length > 128) {
      throw fail(401, "用户名或密码不正确");
    }
    const account = await readAccount(username);
    const hash = await derive(password, account ? Buffer.from(account.salt, "hex") : dummySalt);
    const matches = timingSafeEqual(hash, account ? Buffer.from(account.hash, "hex") : dummyHash);
    if (!matches || !account) throw fail(401, "用户名或密码不正确");
    return loginSession(req, res, account);
  }

  async function verifyCurrentPassword(req, user, password) {
    limit(req, "bind-password", 12, LOGIN_WINDOW);
    if (typeof password !== "string" || !password || password.length > 128) return false;
    const account = await findLocalAccount(user);
    if (!account) return false;
    const hash = await derive(password, Buffer.from(account.salt, "hex"));
    return timingSafeEqual(hash, Buffer.from(account.hash, "hex"));
  }

  async function findLocalAccount(binding) {
    const username = normalizeUsername(binding.username);
    const account = USERNAME.test(username) ? await readAccount(username) : null;
    return account?.id === binding.id ? account : null;
  }

  async function emailSignIn(req, res, binding) {
    const account = await findLocalAccount(binding);
    if (!account) throw fail(422, "验证码错误或已失效，请检查或重新获取");
    return loginSession(req, res, account);
  }

  return { checkOrigin, emailSignIn, findLocalAccount, getUser, getUserByToken, login, register,
    logout, sessionToken, signInExternal: loginSession, verifyCurrentPassword };
}

module.exports = { createAuth };
