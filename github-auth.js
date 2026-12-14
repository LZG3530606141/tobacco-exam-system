const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomBytes, randomUUID } = require("node:crypto");

const COOKIE = "__Host-tobacco_github_flow";
const TTL = 10 * 60_000;
const ROUTES = new Set(["home", "checkin", "papers", "practice", "notebook", "search", "profile"]);
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const GITHUB_LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const randomToken = () => randomBytes(32).toString("base64url");

class GitHubRequestError extends Error {
  constructor(stage, reason, retryable = false) {
    super(`${stage}: ${reason}`);
    this.retryable = retryable;
  }
}

const GITHUB_OAUTH_ERRORS = new Set([
  "incorrect_client_credentials", "redirect_uri_mismatch", "bad_verification_code",
  "unverified_user_email", "invalid_grant", "incorrect_code_verifier", "code_verifier_mismatch",
]);

async function githubRequest(stage, url, options) {
  try {
    const response = await fetch(url, options);
    if (!response.ok) throw new GitHubRequestError(stage, `HTTP ${response.status}`, response.status === 429 || response.status >= 500);
    return await response.json().catch(() => null);
  } catch (err) {
    if (err instanceof GitHubRequestError) throw err;
    const reason = err.name === "TimeoutError" ? "timeout" : "network error";
    throw new GitHubRequestError(stage, reason, true);
  }
}

function createGitHubAuth({ userDataDir, auth, publicOrigin, clientId, clientSecret, tokenProxy = "" }) {
  if (!clientId || !clientSecret) throw new Error("GitHub 授权需要配置 GITHUB_CLIENT_ID 和 GITHUB_CLIENT_SECRET");
  let tokenDispatcher;
  if (tokenProxy) {
    const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(tokenProxy);
    if (!match || Number(match[1]) > 65535) throw new Error("GITHUB_TOKEN_PROXY 必须是监听于 127.0.0.1 的 HTTP 代理");
    const { ProxyAgent } = require("undici");
    tokenDispatcher = new ProxyAgent(tokenProxy);
  }
  const redirectUri = `${publicOrigin}/api/auth/github/callback`;
  const dir = path.join(userDataDir, "github-links");
  const flows = new Map();
  const ipLimits = new Map();
  const records = new Map();
  const byId = new Map();
  let loaded;
  let chain = Promise.resolve();
  let activeExchanges = 0;

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of flows) if (entry.until <= now) flows.delete(key);
    for (const [key, entry] of ipLimits) if (entry.until <= now) ipLimits.delete(key);
  }, 60_000);
  timer.unref();

  function load() {
    return loaded ||= (async () => {
      let filenames;
      try { filenames = await fsp.readdir(dir); } catch (err) { if (err.code === "ENOENT") return; throw err; }
      for (const filename of filenames) {
        if (!/^\d{1,16}\.json$/.test(filename)) continue;
        const row = JSON.parse(await fsp.readFile(path.join(dir, filename), "utf8"));
        if (!row || !Number.isSafeInteger(row.subject) || row.subject < 1 || `${row.subject}.json` !== filename ||
            !UUID.test(row.id) || !GITHUB_LOGIN.test(row.login) || typeof row.username !== "string" ||
            typeof row.externalOnly !== "boolean" || byId.has(row.id)) {
          throw new Error("Invalid GitHub account binding records");
        }
        records.set(row.subject, row);
        byId.set(row.id, row);
      }
    })();
  }

  function serialized(action) {
    const result = chain.then(action);
    chain = result.catch(() => {});
    return result;
  }

  async function write(row) {
    const tmp = path.join(dir, `.${randomUUID()}.tmp`);
    try {
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      await fsp.writeFile(tmp, JSON.stringify(row), { flag: "wx", mode: 0o600 });
      await fsp.link(tmp, path.join(dir, `${row.subject}.json`));
      records.set(row.subject, row);
      byId.set(row.id, row);
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  }

  function readCookie(req) {
    return req.headers.cookie?.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  }

  function setCookie(res, value, maxAge) {
    res.appendHeader("Set-Cookie", `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);
  }

  async function status(user) {
    await load();
    return { login: byId.get(user.id)?.login ?? null };
  }

  async function start(req, res, body, user, mode) {
    const now = Date.now();
    const key = (req.clientAddress || req.socket.remoteAddress);
    let quota = ipLimits.get(key);
    if (!quota || quota.until < now) {
      if (!quota && ipLimits.size >= 20_000) throw fail(429, "请求太频繁，请稍后重试");
      ipLimits.set(key, quota = { until: now + TTL, count: 0 });
    }
    if (++quota.count > 20 || flows.size >= 5_000) throw fail(429, "请求太频繁，请稍后重试");
    let session = auth.sessionToken(req);
    if (mode === "link") {
      await load();
      if (byId.has(user.id)) throw fail(422, "当前账号已绑定 GitHub");
      if (!(await auth.verifyCurrentPassword(req, user, body?.password))) throw fail(422, "当前账号密码不正确");
      if (auth.getUserByToken(session) !== user) throw fail(401, "请重新登录");
    } else if (user) {
      throw fail(422, "请先退出登录，或在账号内绑定 GitHub");
    }
    const state = randomToken();
    const cookie = randomToken();
    const verifier = randomToken();
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    flows.set(state, { cookie, verifier, mode, user, session, until: Date.now() + TTL,
      route: ROUTES.has(body?.route) ? body.route : "home" });
    setCookie(res, cookie, TTL / 1000);
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri,
      state, code_challenge: challenge, code_challenge_method: "S256", allow_signup: "false" });
    return { url: `https://github.com/login/oauth/authorize?${query}` };
  }

  async function getProfile(code, verifier) {
    const tokenResult = await githubRequest("token exchange", "https://github.com/login/oauth/access_token", {
      ...(tokenDispatcher ? { dispatcher: tokenDispatcher } : {}),
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code,
        redirect_uri: redirectUri, code_verifier: verifier }),
    });
    const { access_token: token, token_type: type, error } = tokenResult || {};
    if (error || typeof token !== "string" || !token || String(type).toLowerCase() !== "bearer") {
      throw new GitHubRequestError("token exchange", GITHUB_OAUTH_ERRORS.has(error) ? error : "unexpected response");
    }
    const profile = await githubRequest("user lookup", "https://api.github.com/user", {
      redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "TobaccoExamSystem/1.0" },
    });
    if (!Number.isSafeInteger(profile?.id) || profile.id < 1 || typeof profile.login !== "string" || !GITHUB_LOGIN.test(profile.login)) {
      throw new GitHubRequestError("user lookup", "invalid profile");
    }
    return { subject: profile.id, login: profile.login };
  }

  async function callback(req, res, params) {
    const state = params.get("state");
    const flow = state && TOKEN.test(state) && flows.get(state);
    // 先落到公开的同源结果页，再由该页核验严格同站会话。
    const result = (code) => `/github-callback.html?github=${code}#${flow?.route || "home"}`;
    if (!flow || flow.until <= Date.now() || flow.cookie !== readCookie(req)) return "/github-callback.html?github=expired#home";
    flows.delete(state);
    const code = params.get("code");
    if (params.get("error") === "access_denied") {
      setCookie(res, "", 0);
      return result("cancelled");
    }
    if (!code || !/^[a-zA-Z0-9_-]{8,256}$/.test(code) || activeExchanges >= 8) {
      setCookie(res, "", 0);
      return result("failed");
    }
    const sessionStillValid = () => flow.mode !== "link" || auth.getUserByToken(flow.session) === flow.user;
    if (!sessionStillValid()) {
      setCookie(res, "", 0);
      return result("expired");
    }
    activeExchanges++;
    try {
      const profile = await getProfile(code, flow.verifier);
      await load();
      const action = await serialized(async () => {
        if (!sessionStillValid()) return "expired";
        const record = records.get(profile.subject);
        if (flow.mode === "link") {
          if (record?.id === flow.user.id) return "linked";
          if (record || byId.has(flow.user.id)) return "conflict";
          await write({ ...profile, id: flow.user.id, username: flow.user.username, externalOnly: false });
          return "linked";
        }
        if (record && !record.externalOnly) {
          const existing = await auth.findLocalAccount(record);
          if (!existing) return "failed";
          auth.signInExternal(req, res, existing);
        } else {
          const account = record || { ...profile, id: randomUUID(), username: `@${profile.login}`, externalOnly: true };
          if (!record) await write(account);
          auth.signInExternal(req, res, { id: account.id, username: `@${profile.login}`, externalOnly: true });
        }
        return "signed-in";
      });
      return result(action);
    } catch (err) {
      if (err instanceof GitHubRequestError) {
        console.error("[GitHub auth]", err.message);
        return result(err.retryable ? "unavailable" : "failed");
      }
      console.error("[GitHub auth] Authorization could not be completed");
      return result("failed");
    } finally {
      activeExchanges--;
      setCookie(res, "", 0);
    }
  }

  return { start, callback, status };
}

module.exports = { createGitHubAuth };
