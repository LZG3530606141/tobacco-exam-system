const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtempSync } = require("node:fs");
const { copyFile, mkdir, readFile, rm, writeFile } = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const { createServer } = require("node:net");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

async function boot(t, userDataDir, extra = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), NO_OPEN: "1", USER_DATA_DIR: userDataDir,
      AUTH_REQUIRED: "1", AUTH_SECURE_COOKIE: "", PUBLIC_ORIGIN: "", AI_ACCOUNT_IDS: "", ADMIN_ACCOUNT_IDS: "", ADMIN_USERNAMES: "", EMAIL_AUTH_ENABLED: "0", GITHUB_AUTH_ENABLED: "0", GITHUB_TOKEN_PROXY: "", ...extra },
    // 直接继承日志句柄，兼容禁止创建命名管道的 Windows 测试环境。
    stdio: ["ignore", "inherit", "inherit"], windowsHide: true,
  });
  async function stop() {
    if (child.exitCode !== null || child.signalCode) return;
    const exit = once(child, "exit");
    child.kill();
    await exit;
  }
  t.after(stop);
  let up = false;
  for (let i = 0; i < 80; i += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) { up = true; break; } } catch { /* not listening yet */ }
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(up, true, "临时测试服务未就绪，请查看服务日志");
  function get(route, cookie, headers = {}) {
    return fetch(base + route, { redirect: "manual", headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) } });
  }
  function post(route, body, cookie, headers = {}) {
    return fetch(base + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: extra.PUBLIC_ORIGIN || base, ...headers,
        ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  return { get, post, stop };
}

const sessionPath = "/api/auth/session";
const password = "test-only password 82!J";
const credentials = (username) => ({ username, password });
const cookieFrom = (res) => res.headers.get("set-cookie").split(";")[0];

/** 验证公开结果页及别名始终返回同一份不可缓存的严格 CSP 文档。 */
async function assertCallbackAssets(get, cookie) {
  const expectedCsp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
  for (const route of ["/github-callback.html", "/auth/github/callback"]) {
    const response = await get(route, cookie);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-security-policy"), expectedCsp);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const html = await response.text();
    assert.match(html, /GitHub 授权回调 · 烟草招聘考试系统/);
    assert.match(html, /<script type="module" src="\/js\/github-callback\.js"><\/script>/);
    assert.doesNotMatch(html, /<script\b(?![^>]*\bsrc=)|<style\b|\s(?:on\w+|style)\s*=|<img\b/i);
  }
  assert.equal((await get("/js/github-callback.js", cookie)).status, 200);
}

test("login, session restrictions, isolated records and restart persistence", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tobacco-auth-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const legacy = JSON.stringify({ notes: { onlyLegacy: true } });
  await writeFile(path.join(dir, "progress.json"), legacy);
  const { get, post, stop } = await boot(t, dir);
  assert.match(await (await get("/")).text(), /登录账号/);
  assert.equal((await get("/index.html")).headers.get("cache-control"), "no-store");
  assert.equal((await get("/js/login.js")).status, 200);
  assert.equal((await get("/js/app.js")).status, 401);
  assert.equal((await get("/data/index.json")).status, 401);
  assert.equal((await get("/api/state")).status, 401);
  assert.equal((await post("/api/state", {})).status, 401);
  assert.equal((await get("/api/ai/config")).status, 401);
  assert.equal((await (await get(sessionPath)).json()).user, null);
  assert.equal((await post("/api/auth/email/login/send", { email: "student@example.test" })).status, 503);
  assert.equal((await post("/api/auth/register", credentials("student_a"), null, { Origin: "https://example.org" })).status, 403);
  assert.equal((await post("/api/auth/register", { username: "student_a", password: "short" })).status, 400);

  const a = await post("/api/auth/register", credentials("Student_A"));
  assert.equal(a.status, 201);
  assert.match(a.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  const tokenA = cookieFrom(a);
  const userA = (await a.json()).user;
  await assertCallbackAssets(get);
  await assertCallbackAssets(get, tokenA);
  assert.equal(userA.username, "student_a");
  assert.equal((await post("/api/auth/register", credentials("student_a"))).status, 409);
  const stored = await readFile(path.join(dir, "accounts", "student_a.json"), "utf8");
  assert.ok(!stored.includes(password));
  assert.match(JSON.parse(stored).hash, /^[a-f0-9]{128}$/);
  assert.equal((await post("/api/auth/login", { username: "student_a", password: "wrong-password" })).status, 401);
  assert.match(await (await get("/", tokenA)).text(), /退出登录/);
  assert.equal((await get("/data/index.json", tokenA)).status, 200);
  assert.deepEqual((await (await get("/api/state", tokenA)).json()).notes, {});
  const original = await (await get("/api/state", tokenA)).json();
  assert.equal(original.profile.nickname, "烟草备考人");
  const profile = { nickname: "备考甲", examDate: "2027-01-15", dailyGoalQuestions: 80 };
  assert.equal((await post("/api/state", { notes: { one: "Account A" }, settings: { theme: "dark" }, profile }, tokenA)).status, 200);
  const saved = await (await get("/api/state", tokenA)).json();
  assert.deepEqual(saved.profile, { ...original.profile, ...profile });
  assert.deepEqual(saved.settings, { theme: "dark", fontSize: "md", scheduleMode: "full" });
  // 仅检查 mkdtemp 创建的模拟账号文件，确保默认字段也已落盘。
  const temporaryFile = path.join(dir, "progress", `${userA.id}.json`);
  assert.deepEqual(JSON.parse(await readFile(temporaryFile, "utf8")).profile, saved.profile);
  // 模拟旧版本只有部分嵌套字段的账号存档，验证独立的读取迁移路径。
  await writeFile(temporaryFile, JSON.stringify({ notes: saved.notes, profile: { nickname: profile.nickname }, settings: { theme: "dark" } }));
  const migrated = await (await get("/api/state", tokenA)).json();
  assert.deepEqual(migrated.profile, { ...original.profile, nickname: profile.nickname });
  assert.deepEqual(migrated.settings, saved.settings);

  const b = await post("/api/auth/register", credentials("学员乙"));
  assert.equal(b.status, 201);
  const tokenB = cookieFrom(b);
  assert.deepEqual((await (await get("/api/state", tokenB)).json()).profile, original.profile);
  assert.deepEqual((await (await get("/api/state", tokenB)).json()).notes, {});
  assert.equal((await post("/api/state", { notes: { bad: true } }, tokenB, { "X-Study-Account": userA.id })).status, 409);
  assert.equal((await post("/api/state", { notes: { bad: true } }, tokenB, { Origin: "http://example.org" })).status, 403);
  assert.equal((await post("/api/state", { notes: { two: "Account B" } }, tokenB)).status, 200);
  assert.deepEqual((await (await get("/api/state", tokenA)).json()).notes, { one: "Account A" });
  assert.deepEqual((await (await get("/api/state", tokenB)).json()).notes, { two: "Account B" });
  assert.equal((await get("/api/ai/config", tokenB)).status, 403);
  assert.equal((await post("/api/ai/chat", {}, tokenB)).status, 403);
  assert.equal((await post("/api/auth/logout", undefined, tokenB, { "X-Study-Account": userA.id })).status, 409);
  const logout = await post("/api/auth/logout", undefined, tokenA);
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await get("/api/state", tokenA)).status, 401);
  assert.equal(await readFile(path.join(dir, "progress.json"), "utf8"), legacy);
  await stop();

  const next = await boot(t, dir, { AUTH_SECURE_COOKIE: "1", PUBLIC_ORIGIN: "https://study.example.org", AI_ACCOUNT_IDS: userA.id });
  assert.equal((await next.get("/api/state", tokenB)).status, 401);
  const again = await next.post("/api/auth/login", credentials("student_a"));
  assert.equal(again.status, 200);
  assert.match(again.headers.get("set-cookie"), /; Secure$/);
  assert.equal((await again.json()).user.id, userA.id);
  const newToken = cookieFrom(again);
  assert.equal((await (await next.get(sessionPath, newToken)).json()).aiAllowed, true);
  assert.equal((await next.post("/api/ai/config", {}, newToken)).status, 403);
  assert.deepEqual((await (await next.get("/api/state", newToken)).json()).notes, { one: "Account A" });
  for (let i = 0; i < 19; i += 1) {
    assert.equal((await next.post("/api/auth/login", { username: "x", password: "x" })).status, 401);
  }
  assert.equal((await next.post("/api/auth/login", credentials("student_a"))).status, 429);
});

test("local portable mode keeps existing access and progress", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tobacco-local-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "progress.json"), JSON.stringify({ notes: { local: true } }));
  const { get, post } = await boot(t, dir, { AUTH_REQUIRED: "0" });
  await assertCallbackAssets(get);
  assert.match(await (await get("/")).text(), /主导航/);
  const local = await (await get(sessionPath)).json();
  assert.deepEqual([local.required, local.isAdmin, local.isRootAdmin, local.aiAllowed], [false, true, false, true]);
  assert.equal((await post("/api/admin/ai/config", {}, null, { Origin: "http://other.example.test" })).status, 403);
  assert.equal((await post("/api/admin/ai/config", {}, null, { "X-Study-Account": "previous" })).status, 409);
  assert.equal((await post("/api/ai/config", { model: "本地测试模型" })).status, 200);
  const overview = await (await get("/api/admin/ai/overview")).json();
  assert.equal(overview.config.model, "本地测试模型");
  assert.equal(overview.users[0].source, "local");
  assert.match((await get("/")).headers.get("content-security-policy"), /script-src-attr 'none'/);
  assert.deepEqual((await (await get("/api/state")).json()).notes, { local: true });
});

test("个人档案迁移、答题时间和历史管理复用当前账号的同步队列", async (t) => {
  // 在临时 ES 模块包运行真实前端存储代码，不依赖 Node 版本对 .js 的自动识别。
  const dir = mkdtempSync(path.join(tmpdir(), "tobacco-store-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "package.json"), '{"type":"module"}');
  for (const file of ["store.js", "api.js"]) await copyFile(path.join(__dirname, "../public/js", file), path.join(dir, file));
  const store = await import(pathToFileURL(path.join(dir, "store.js")).href);
  const cache = new Map();
  for (const [name, value] of Object.entries({ document: { documentElement: { setAttribute() {} } },
    localStorage: { getItem: cache.get.bind(cache), setItem: cache.set.bind(cache), removeItem: cache.delete.bind(cache) } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, name, previous); else delete globalThis[name]; });
  }
  let remote = { profile: { nickname: "临时考生" }, settings: { theme: "dark" } };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/state");
    if (options.method === "POST") remote = JSON.parse(options.body);
    return Response.json(remote);
  });
  await store.initStore("account-a");
  assert.equal(store.getState().profile.dailyGoalQuestions, 50);
  assert.equal(store.getState().settings.scheduleMode, "full");
  await store.importStateJson(JSON.stringify({ ...remote, examHistory: [{ finishedAt: "旧场次" }, { id: "new" }],
    paperProgress: { paper: { answers: { one: { selected: ["A"], answeredAt: "2026-01-01T00:00:00Z" } } } } }));
  const selected = ["A"];
  store.savePaperAnswer("paper", "one", { selected, submitted: true });
  const answers = store.getState().paperProgress.paper.answers;
  assert.equal(answers.one.answeredAt, "2026-01-01T00:00:00Z");
  selected.push("B");
  assert.deepEqual(answers.one.selected, ["A"]);
  store.savePaperAnswer("paper", "one", { selected });
  assert.ok(Date.parse(answers.one.answeredAt) > Date.parse("2026-01-01T00:00:00Z"));
  store.removeExamHistory(null, "旧场次");
  assert.deepEqual(store.getState().examHistory, [{ id: "new" }]);
  store.clearExamHistory();
  assert.deepEqual(store.getState().examHistory, []);
  store.updateProfile({ examDate: "2027-01-15", dailyGoalQuestions: "80" });
  await store.resetAllState();
  assert.equal(remote.profile.nickname, "临时考生");
  assert.equal(remote.profile.examDate, "2027-01-15");
  assert.equal(remote.profile.dailyGoalQuestions, 80);
  assert.equal(remote.settings.theme, "dark");
  assert.deepEqual(remote.paperProgress, {});
  assert.deepEqual([...cache.keys()], ["tobacco_exam_state_v1:account-a"]);
  store.clearSyncedLocalState();
  assert.equal(cache.size, 0);
});

test("verified email safely signs in to the original account", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tobacco-email-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outbox = path.join(dir, "outbox.jsonl");
  const env = {
    AUTH_SECURE_COOKIE: "1", PUBLIC_ORIGIN: "https://study.example.test", EMAIL_AUTH_ENABLED: "1",
    SMTP_HOST: "smtp.example.test", SMTP_PORT: "465", SMTP_USER: "site@example.test", SMTP_PASS: "mock-only",
    SMTP_FROM: "site@example.test", SMTP_TEST_OUTBOX: outbox,
    NODE_OPTIONS: `--require=${path.join(__dirname, "support/mock-smtp.cjs")}`,
  };
  async function messages() {
    try { return (await readFile(outbox, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse); }
    catch (err) { if (err.code === "ENOENT") return []; throw err; }
  }
  async function delivered(to, action) {
    for (let i = 0; i < 80; i++) {
      const received = (await messages()).findLast((m) => m.to === to && m.subject.includes(action));
      if (received) return received.text.match(/验证码为：(\d{6})/)[1];
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail("Expected mail was not sent");
  }
  const service = await boot(t, dir, env);
  const { get, post, stop } = service;
  const loginSend = "/api/auth/email/login/send";
  const loginVerify = "/api/auth/email/login/verify";
  const bindSend = "/api/auth/email/bind/send";
  const bindVerify = "/api/auth/email/bind/verify";
  const status = "/api/auth/email/status";
  const email = "a+study@example.test";
  assert.equal((await (await get(sessionPath)).json()).emailEnabled, true);
  assert.equal((await get(status)).status, 401);
  assert.equal((await get("/js/email-form.js")).status, 200);
  assert.equal((await post(bindSend, { email, password })).status, 401);

  const a = await post("/api/auth/register", credentials("student_email"));
  const cookieA = cookieFrom(a);
  const userA = (await a.json()).user;
  assert.equal((await post("/api/state", { notes: { test: "same account" } }, cookieA)).status, 200);
  const b = await post("/api/auth/register", credentials("student_other"));
  const cookieB = cookieFrom(b);
  const aAgain = await post("/api/auth/login", credentials("student_email"));
  const cookieOtherSession = cookieFrom(aAgain);
  assert.equal((await post(bindSend, { email, password: "wrong" }, cookieA)).status, 422);
  assert.deepEqual(await messages(), []);
  assert.equal((await post(bindSend, { email, password }, cookieA, { Origin: "https://other.example.test" })).status, 403);
  const sent = await post(bindSend, { email: email.toUpperCase(), password }, cookieA);
  assert.equal(sent.status, 202);
  const challenge = (await sent.json()).challenge;
  const code = await delivered(email, "绑定");
  assert.equal((await post(bindSend, { email, password }, cookieA)).status, 429);
  assert.equal((await post(bindVerify, { challenge, code }, cookieB)).status, 422);
  assert.equal((await post(bindVerify, { challenge, code }, cookieOtherSession)).status, 422);
  assert.equal((await post(loginVerify, { challenge, code })).status, 422);
  const verified = await post(bindVerify, { challenge, code }, cookieA);
  assert.equal(verified.status, 200);
  assert.deepEqual(await verified.json(), { email: "a***@example.test" });
  assert.equal((await post(bindVerify, { challenge, code }, cookieA)).status, 422);
  assert.deepEqual(await (await get(status, cookieA)).json(), { email: "a***@example.test" });
  assert.deepEqual(await (await get(status, cookieB)).json(), { email: null });
  assert.equal((await post(bindSend, { email: "different@example.test", password }, cookieA)).status, 422);
  await stop();

  const next = await boot(t, dir, env);
  const unknown = await next.post(loginSend, { email: "unbound@example.test" });
  assert.equal(unknown.status, 202);
  assert.deepEqual(Object.keys(await unknown.json()).sort(), ["challenge", "retryAfter"]);
  const response = await next.post(loginSend, { email });
  assert.equal(response.status, 202);
  const payload = await response.json();
  assert.deepEqual(Object.keys(payload).sort(), ["challenge", "retryAfter"]);
  const loginCode = await delivered(email, "登录");
  assert.equal((await messages()).length, 2);
  assert.equal((await next.post(loginSend, { email })).status, 429);
  const wrongCode = loginCode === "100000" ? "100001" : "100000";
  assert.equal((await next.post(loginVerify, { challenge: payload.challenge, code: wrongCode })).status, 422);
  const emailLogin = await next.post(loginVerify, { challenge: payload.challenge, code: loginCode });
  assert.equal(emailLogin.status, 200);
  assert.equal((await emailLogin.json()).user.id, userA.id);
  assert.match(emailLogin.headers.get("set-cookie"), /; Secure$/);
  assert.equal((await next.post(loginVerify, { challenge: payload.challenge, code: loginCode })).status, 422);
  assert.deepEqual((await (await next.get("/api/state", cookieFrom(emailLogin))).json()).notes, { test: "same account" });
});

test("GitHub OAuth uses validated callbacks and preserves linked progress", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tobacco-github-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = "https://study.example.test";
  const config = {
    AUTH_SECURE_COOKIE: "1", PUBLIC_ORIGIN: origin, GITHUB_AUTH_ENABLED: "1",
    GITHUB_CLIENT_ID: "mock-client", GITHUB_CLIENT_SECRET: "mock-test-only", GITHUB_TOKEN_PROXY: "http://127.0.0.1:7897",
    NODE_OPTIONS: `--require=${path.join(__dirname, "support/mock-github.cjs")}`,
  };
  const root = "/api/auth/github";
  const service = await boot(t, dir, config);
  const { get, post } = service;
  const callbackPath = `${root}/callback`;
  async function flow(serviceInstance, endpoint, subject, body, cookie) {
    const res = await serviceInstance.post(`${root}/${endpoint}`, body, cookie);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("set-cookie"), /HttpOnly; Secure; SameSite=Lax/);
    const authUrl = new URL((await res.json()).url);
    const qp = authUrl.searchParams;
    assert.equal(authUrl.origin, "https://github.com");
    assert.equal(qp.get("redirect_uri"), origin + callbackPath);
    assert.equal(qp.get("code_challenge_method"), "S256");
    assert.equal(qp.has("scope"), false);
    assert.equal(qp.has("client_secret"), false);
    const state = qp.get("state");
    const params = new URLSearchParams({ state, code: `profile-${subject}-${qp.get("code_challenge")}` });
    return { cookie: cookieFrom(res), uri: callbackPath + "?" + params, state };
  }
  assert.equal((await (await get(sessionPath)).json()).githubEnabled, true);
  assert.equal((await get(`${root}/status`)).status, 401);
  assert.equal((await post(`${root}/link`, { password })).status, 401);
  assert.equal((await post(`${root}/start`, {}, null, { Origin: "https://elsewhere.example.test" })).status, 403);

  const userRes = await post("/api/auth/register", credentials("legacy_user"));
  const session = cookieFrom(userRes);
  const user = (await userRes.json()).user;
  assert.equal((await post("/api/state", { notes: { existing: "preserve" } }, session)).status, 200);
  assert.equal((await post(`${root}/link`, { password: "wrong" }, session)).status, 422);
  const initial = await flow(service, "link", 123, { password, route: "notebook" }, session);
  assert.equal((await get(initial.uri)).headers.get("location"), "/github-callback.html?github=expired#home");
  assert.equal((await get(initial.uri.replace(initial.state, "different"), initial.cookie)).headers.get("location"), "/github-callback.html?github=expired#home");
  const linked = await get(initial.uri, initial.cookie, { "Sec-Fetch-Site": "cross-site" });
  assert.equal(linked.status, 303);
  assert.equal(linked.headers.get("location"), "/github-callback.html?github=linked#notebook");
  assert.equal(linked.headers.get("referrer-policy"), "no-referrer");
  assert.equal((await get(initial.uri, initial.cookie)).headers.get("location"), "/github-callback.html?github=expired#home");
  assert.deepEqual(await (await get(`${root}/status`, session)).json(), { login: "exam-user-123" });

  const second = await post("/api/auth/register", credentials("other_user"));
  const secondCookie = cookieFrom(second);
  const cancelled = await flow(service, "link", 124, { password }, secondCookie);
  assert.equal((await get(`${callbackPath}?error=access_denied&state=${cancelled.state}`, cancelled.cookie)).headers.get("location"), "/github-callback.html?github=cancelled#home");
  const conflict = await flow(service, "link", 123, { password }, secondCookie);
  assert.equal((await get(conflict.uri, conflict.cookie)).headers.get("location"), "/github-callback.html?github=conflict#home");
  const revoke = await flow(service, "link", 126, { password }, secondCookie);
  await post("/api/auth/logout", undefined, secondCookie);
  assert.equal((await get(revoke.uri, revoke.cookie)).headers.get("location"), "/github-callback.html?github=expired#home");

  const external = await flow(service, "start", 125, { route: "https://evil.example.test" });
  const extRes = await get(external.uri, external.cookie);
  assert.equal(extRes.headers.get("location"), "/github-callback.html?github=signed-in#home");
  const externalSession = extRes.headers.getSetCookie().find((c) => c.startsWith("tobacco_exam_session=")).split(";")[0];
  const extUser = (await (await get(sessionPath, externalSession)).json()).user;
  assert.equal(extUser.username, "@exam-user-125");
  assert.equal(extUser.externalOnly, true);
  assert.notEqual(extUser.id, user.id);
  assert.deepEqual((await (await get("/api/state", externalSession)).json()).notes, {});
  await service.stop();

  const next = await boot(t, dir, config);
  const again = await flow(next, "start", 123, { route: "profile" });
  const login = await next.get(again.uri, again.cookie);
  assert.equal(login.headers.get("location"), "/github-callback.html?github=signed-in#profile");
  const authCookie = login.headers.getSetCookie().find((c) => c.startsWith("tobacco_exam_session=")).split(";")[0];
  assert.equal((await (await next.get(sessionPath, authCookie)).json()).user.id, user.id);
  assert.deepEqual((await (await next.get("/api/state", authCookie)).json()).notes, { existing: "preserve" });
  const passwordLogin = await next.post("/api/auth/login", credentials("legacy_user"));
  assert.equal(passwordLogin.status, 200);
  assert.equal((await passwordLogin.json()).user.id, user.id);
  const passwordFiles = await require("node:fs/promises").readdir(path.join(dir, "accounts"));
  assert.deepEqual(passwordFiles.sort(), ["legacy_user.json", "other_user.json"]);
});

test("AI 管理后台隔离、模型测活、授权配额与脱敏审计", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tobacco-ai-admin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const setup = await boot(t, dir);
  async function register(name) {
    const response = await setup.post("/api/auth/register", credentials(name));
    assert.equal(response.status, 201);
    return (await response.json()).user;
  }
  const root = await register("admin_test");
  const student = await register("student_test");
  await setup.stop();

  const service = await boot(t, dir, { ADMIN_ACCOUNT_IDS: root.id, AI_ACCOUNT_IDS: student.id, AI_QUICK_MODEL: "deepseek-v4.1-flash-1017" });
  const rootCookie = cookieFrom(await service.post("/api/auth/login", credentials(root.username)));
  const studentCookie = cookieFrom(await service.post("/api/auth/login", credentials(student.username)));
  const prefix = "/api/admin/ai/";
  const session = async (cookie) => (await service.get(sessionPath, cookie)).json();
  const adminPost = (route, data) => service.post(prefix + route, data, rootCookie, { "X-Study-Account": root.id });
  const overview = async () => {
    const res = await service.get(prefix + "overview", rootCookie);
    assert.equal(res.status, 200);
    return res.json();
  };
  const key = "fixture-private-key-123456";
  const question = "仅供测试的私密问题内容";
  const prompt = "按测试约定逐步讲解";
  const email = "temporary@example.test";
  const requests = [];
  let upstreamStatus = 200;
  let streamReply = true;
  const upstream = require("node:http").createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    requests.push({ url: req.url, headers: req.headers, body });
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (streamReply && body.stream && upstreamStatus === 200) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"测试解答"}}]}\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(upstreamStatus, { "Content-Type": "application/json" });
    res.end(JSON.stringify(upstreamStatus === 200 ? { choices: [{ message: { content: body.stream ? "测试解答" : "OK " + key } }] } : { error: question }));
  }).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => new Promise((resolve) => { upstream.close(resolve); upstream.closeAllConnections(); }));
  const baseUrl = "http://127.0.0.1:" + upstream.address().port + "/v1/";
  const chat = () => service.post("/api/ai/chat", { messages: [{ role: "user", content: question }] }, studentCookie);
  async function assertSuccess(response) {
    assert.equal(response.status, 200);
    assert.match(await response.text(), /测试解答/);
  }

  await t.test("会话、账号标识、请求来源和根管理员边界", async () => {
    assert.equal((await service.get(prefix + "overview")).status, 401);
    const ordinary = await session(studentCookie);
    assert.deepEqual([ordinary.aiAllowed, ordinary.isAdmin, ordinary.aiConfigEditable], [true, false, false]);
    assert.equal((await service.post("/api/ai/config", {}, studentCookie)).status, 403);
    assert.equal((await service.get(prefix + "overview", studentCookie)).status, 403);
    assert.equal((await session(rootCookie)).isRootAdmin, true);
    assert.equal((await session(rootCookie)).isAdmin, true);
    assert.equal((await service.post(prefix + "config", {}, rootCookie, { "X-Study-Account": student.id })).status, 409);
    assert.equal((await service.post(prefix + "users", {}, rootCookie, { Origin: "https://other.example.test" })).status, 403);
    const data = await overview();
    assert.deepEqual(data.session, { isAdmin: true, isRootAdmin: true });
    assert.equal(data.users.length, 2);
    assert.doesNotMatch(JSON.stringify(data), /"(?:apiKey|salt|hash)"\s*:/);
    assert.equal(data.users.find((u) => u.id === student.id).source, "env_allowlist");
  });

  await t.test("配置校验、保留密钥、草稿测活和脱敏响应", async () => {
    for (const patch of [{ enabled: 0 }, { accessMode: "bad" }, { defaultDailyLimit: -1 },
      { temperature: 1.6 }, { baseUrl: "file:///invalid" }, { model: " " }, { maintenanceMessage: "测".repeat(301) },
      { customSystemPrompt: "测".repeat(4001) }]) assert.equal((await adminPost("config", patch)).status, 400);
    assert.equal((await adminPost("config", { baseUrl, apiKey: key, model: "mock-model", temperature: 0.8,
      customSystemPrompt: prompt, defaultDailyLimit: 4 })).status, 200);
    assert.equal((await adminPost("config", { apiKey: " " })).status, 200);
    const result = await (await adminPost("test", { apiKey: "", model: "draft-model" })).json();
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.match(result.preview, /^OK/);
    assert.ok(!JSON.stringify(result).includes(key));
    const sent = requests.at(-1);
    assert.equal(sent.headers.authorization, "Bearer " + key);
    assert.equal(sent.url, "/v1/chat/completions");
    assert.deepEqual(sent.body, { model: "draft-model", temperature: 0, max_tokens: 32, stream: false,
      messages: [{ role: "user", content: "请回复 OK" }] });
    const data = await overview();
    assert.ok(!JSON.stringify(data).includes(key));
    assert.equal(data.config.hasApiKey, true);
    assert.equal(data.config.model, "mock-model");
    assert.equal(data.stats.totalCalls, 0);
    const cfg = await (await service.get("/api/ai/config", studentCookie)).json();
    assert.equal(cfg.dailyLimit, 4);
    assert.equal(cfg.hasKey, true);
    assert.equal(cfg.hasApiKey, true);
    assert.equal(Object.hasOwn(cfg, "apiKey"), false);
  });

  await t.test("独立限额、并发提问、重置、上游错误与清空审计", async () => {
    assert.equal((await adminPost("users", { userId: student.id, access: "allow", dailyLimit: 1 })).status, 200);
    const pair = await Promise.all([chat(), chat()]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [200, 429]);
    await assertSuccess(pair.find((r) => r.ok));
    assert.match((await pair.find((r) => !r.ok).json()).error, /已达上限/);
    assert.equal(requests.at(-1).body.temperature, 0.8);
    assert.ok(requests.at(-1).body.messages.some((m) => m.role === "system" && m.content === prompt));
    assert.equal((await chat()).status, 429);
    let data = await overview();
    assert.equal(data.stats.totalCalls, 1);
    assert.equal(data.stats.todayCalls, 1);
    assert.equal(data.stats.totalErrors, 0);
    assert.ok(data.logs.some((log) => log.ok && log.note === "完成解答"));
    assert.ok(data.logs.some((log) => !log.ok && log.note === "超过每日配额"));
    for (const secret of [question, key, prompt, email, "Bearer"]) assert.ok(!JSON.stringify(data.logs).includes(secret));
    assert.equal((await session(studentCookie)).aiRemainingToday, 0);
    streamReply = false;
    assert.equal((await adminPost("users", { userId: student.id, resetTodayUsage: true })).status, 200);
    await assertSuccess(await chat());
    await adminPost("users", { userIds: [student.id], action: "resetTodayUsage" });
    upstreamStatus = 502;
    const failure = await (await chat()).text();
    upstreamStatus = 200;
    assert.match(failure, /上游 HTTP 502/);
    assert.ok(!failure.includes(question));
    data = await overview();
    assert.equal(data.stats.totalErrors, 1);
    assert.equal(data.stats.todayCalls, 3);
    assert.equal(data.logs[0].note, "上游 HTTP 502");
    assert.equal((await adminPost("logs/clear", {})).status, 200);
    assert.deepEqual((await overview()).logs, []);
    assert.equal((await overview()).stats.totalCalls, 3);
  });

  await t.test("快速回答走指定模型并保留提示约束，深度模式保留原配置", async () => {
    await adminPost("users", { userId: student.id, dailyLimit: 0, resetTodayUsage: true });
    const ask = mode => service.post("/api/ai/chat", { mode, model: "not-allowed", questionContext: { type: "single" },
      spoilAnswer: false, messages: [{ role: "user", content: "提示一下" }] }, studentCookie);
    await assertSuccess(await ask("quick"));
    const fast = requests.at(-1).body;
    assert.equal(fast.model, "deepseek-v4.1-flash-1017");
    assert.equal(fast.thinking.type, "disabled");
    assert.match(fast.messages.at(-1).content, /提示一下[\s\S]*不得给出或暗示答案/);
    assert.equal((await overview()).logs[0].model, fast.model);
    await assertSuccess(await ask("deep"));
    const deep = requests.at(-1).body;
    assert.equal(deep.model, "mock-model");
    assert.equal(deep.thinking, undefined);
    assert.equal(deep.temperature, 0.8);
    assert.equal(deep.messages.at(-1).content, "提示一下");
  });

  await t.test("维护公告、协管员撤销和根管理员保护", async () => {
    await adminPost("config", { enabled: false, maintenanceMessage: "测试维护公告" });
    const paused = await chat();
    assert.equal(paused.status, 503);
    assert.deepEqual(await paused.json(), { error: "测试维护公告" });
    assert.equal((await session(studentCookie)).aiServiceEnabled, false);
    await adminPost("config", { enabled: true, accessMode: "all_users" });
    await adminPost("users", { userId: student.id, dailyLimit: 0, setCoAdmin: true });
    await assertSuccess(await chat());
    assert.equal((await session(studentCookie)).isAdmin, true);
    assert.equal((await service.get(prefix + "overview", studentCookie)).status, 200);
    await adminPost("users", { userIds: [student.id], action: "deny" });
    assert.equal((await chat()).status, 403);
    assert.equal((await service.get("/api/ai/config", studentCookie)).status, 200);
    const locked = await adminPost("users", { userId: root.id, setCoAdmin: false });
    assert.equal(locked.status, 400);
    assert.equal((await locked.json()).error, "环境配置中的根管理员不可被取消管理员权限");
    await adminPost("users", { userId: student.id, setCoAdmin: false });
    assert.equal((await session(studentCookie)).isAdmin, false);
    assert.equal((await service.post(prefix + "logs/clear", {}, studentCookie)).status, 403);
    await adminPost("users", { userIds: [student.id], action: "default" });
    assert.equal((await session(studentCookie)).aiAllowed, true);
    const result = await (await adminPost("config", { clearApiKey: true, apiKey: "忽略该值" })).json();
    assert.equal(result.config.hasApiKey, false);
    assert.equal((await (await adminPost("test", {})).json()).ok, false);
  });
});

test("AI 管理存储兼容旧配置、聚合绑定账号并限制日志留存", async (t) => {
  const { createAiAdmin } = require("../ai-admin.js");
  const dir = mkdtempSync(path.join(tmpdir(), "tobacco-ai-storage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "ai_config.json"), JSON.stringify({ apiKey: "mock-only-key", model: "旧模型" }));
  await writeFile(path.join(dir, "ai_usage.json"), JSON.stringify({ totalCalls: 1, totalErrors: 0, daily: { "2000-01-01": { a: 1 } }, logs: [] }));
  for (const folder of ["accounts", "github-links", "email-bindings"]) await mkdir(path.join(dir, folder));
  for (const [file, row] of [
    ["accounts/a.json", { id: "a", username: "RootName", salt: "test-salt", hash: "test-hash" }],
    ["github-links/7.json", { id: "a", login: "github-a" }],
    ["email-bindings/a.json", { id: "a", email: "mock@example.test" }],
  ]) await writeFile(path.join(dir, file), JSON.stringify(row));
  await writeFile(path.join(dir, "accounts/invalid.json"), "{");
  const options = { userDataDir: dir, envAdminUsernames: new Set(["rootname"]), envAiAccountIds: new Set(["b"]) };
  const admin = createAiAdmin(options);
  assert.equal(admin.getConfig().temperature, 0.3);
  assert.equal(admin.getConfig().model, "旧模型");
  const [a, b] = admin.listUsers();
  assert.deepEqual([a.isRootAdmin, a.emailVerified, a.githubLogin, b.source], [true, true, "github-a", "env_allowlist"]);
  assert.throws(() => admin.updateUsers({ userId: a.id, setCoAdmin: false }), /根管理员不可被取消/);
  assert.equal(admin.isAdmin(null, true), true);
  admin.updateConfig({ accessMode: "all_users" });
  assert.equal(admin.resolveUserAiAccess({ id: "c" }, false).source, "all_users");
  assert.equal(admin.resolveUserAiAccess(null, false).allowed, false);
  for (let i = 0; i < 52; i++) admin.recordInvocation({ userId: "a", username: a.email, model: "旧模型", scene: "提问原文",
    durationMs: 10, ok: false, note: "Authorization: Bearer mock-only-key", countUsage: true });
  const logs = createAiAdmin(options).getLogs();
  assert.equal(logs.length, 50);
  assert.doesNotMatch(JSON.stringify(logs), /Authorization|mock-only-key|mock@example|提问原文/);
  assert.deepEqual(Object.keys(logs[0]).sort(), ["id", "time", "userId", "username", "model", "scene", "durationMs", "ok", "note"].sort());
  const stored = JSON.parse(await readFile(path.join(dir, "ai_usage.json"), "utf8"));
  assert.equal(Object.hasOwn(stored.daily, "2000-01-01"), false);
});


test("同步快照区分已保存、服务器失败和重试恢复", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tobacco-sync-snapshot-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "package.json"), '{"type":"module"}');
  for (const file of ["store.js", "api.js"]) await copyFile(path.join(__dirname, "../public/js", file), path.join(dir, file));
  const store = await import(pathToFileURL(path.join(dir, "store.js")).href);
  const cache = new Map();
  for (const [key,value] of Object.entries({document:{documentElement:{setAttribute() {}}}, localStorage:{getItem:name => cache.get(name),setItem:(name,data) => cache.set(name,data)}})) {
    const original = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(() => { if (original) Object.defineProperty(globalThis,key,original); else delete globalThis[key]; });
  }
  let fail = false;
  t.mock.method(globalThis,"fetch", async (url, options) => {
    assert.equal(url,"/api/state");
    return fail && options.method === "POST" ? new Response(null,{status:500}) : Response.json({updatedAt:new Date().toISOString()});
  });
  const events = [];
  const unsubscribe = store.onSyncStatusChange(event => events.push(event));
  await store.initStore("mock");
  const check = (statusText, isSyncing, level, hasPending) => {
    const expected = {statusText,isSyncing,level,hasPending};
    assert.deepEqual(store.getSyncSnapshot(),expected);
    assert.deepEqual(events.at(-1),expected);
  };
  check("已同步",false,"synced",false);
  store.updateProfile({nickname:"临时考生"});
  check("保存中...",true,"syncing",true);
  assert.equal(await store.flushSync(),true);
  check("已同步",false,"synced",false);
  fail = true;
  store.updateProfile({nickname:"重试考生"});
  assert.equal(await store.flushSync(),false);
  check("同步失败",false,"error",true);
  assert.equal(JSON.parse([...cache.values()][0]).pending,true);
  events.at(-1).level = "synced";
  assert.equal(store.getSyncSnapshot().level,"error");
  fail = false;
  assert.equal(await store.flushSync(),true);
  check("已同步",false,"synced",false);
  assert.equal(JSON.parse([...cache.values()][0]).pending,false);
  unsubscribe();
});

test("页面及前端模板遵守 CSP，不含内联脚本或事件属性", async () => {
  const root = path.join(__dirname,"../public");
  const scripts = await require("node:fs/promises").readdir(path.join(root,"js"));
  for (const file of ["index.html","login.html","github-callback.html",...scripts.filter(name => name.endsWith(".js")).map(name => `js/${name}`)]) {
    const source = await readFile(path.join(root,file),"utf8");
    assert.doesNotMatch(source,/\s+on[a-z]+\s*=/i,file);
    for (const script of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      assert.match(script[1],/\ssrc\s*=\s*["']\/(?!\/)[^"']+["']/i,file);
      assert.equal(script[2].trim(),"",file);
    }
    if (["login.html","github-callback.html"].includes(file)) assert.doesNotMatch(source,/\sstyle\s*=|<style\b/i,file);
  }
  const styles = await readFile(path.join(root, "styles.css"), "utf8");
  assert.match(styles, /backdrop-filter:\s*var\(--glass-blur/i);
  assert.match(styles, /@supports\s+not\s*\(\(backdrop-filter:/i);
  assert.match(styles, /@media\s*\(prefers-reduced-motion:\s*reduce\)/i);
});

test("AI 关联题目随每轮提问发送：不重复历史、不提前给答案、换题不串题", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tobacco-ai-question-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "package.json"), '{"type":"module"}');
  for (const file of ["ai.js", "store.js", "api.js"]) await copyFile(path.join(__dirname, "../public/js", file), path.join(dir, file));
  const ai = await import(pathToFileURL(path.join(dir, "ai.js")).href);
  const previous = globalThis.document;
  t.mock.method(globalThis, "setTimeout", (cb) => cb()); // 抽屉的延迟聚焦在测试内完成
  globalThis.document = { getElementById: () => null };
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  let body;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url === "/api/ai/config") return Response.json({ hasKey: true });
    body = JSON.parse(opts.body);
    return new Response('data: {"type":"content","text":"提示"}\n\ndata: {"type":"done"}\n\n');
  });
  await ai.refreshAiSession({ aiAllowed: true });
  await ai.sendUserPrompt("自由提问");
  assert.equal(body.mode, "quick");
  assert.equal(body.questionContext, null);
  assert.equal(body.messages.at(-1).content, "自由提问");
  const snapshot = { type: "single", dedupId: "q1", stem: "九节竹子", options: [{ key: "D", text: "37/33" }],
    answer: ["D"], analysis: "先求公差" };
  ai.openAiDrawer({ snapshot, userAnswer: ["C"], spoilAnswer: false });
  await ai.sendUserPrompt("提示一下");
  assert.match(body.messages.at(-1).content, /九节竹子[\s\S]*D\. 37\/33[\s\S]*提示一下/);
  assert.doesNotMatch(JSON.stringify(body), /先求公差|参考标准答案|"answer"/);
  ai.openAiDrawer({ snapshot, userAnswer: ["C"], spoilAnswer: true });
  await ai.sendUserPrompt("逐步讲解");
  assert.equal(body.questionContext.type, "single");
  assert.equal(body.spoilAnswer, true);
  assert.equal(body.messages.at(-3).content, "提示一下");
  assert.match(body.messages.at(-1).content, /九节竹子[\s\S]*选择：C[\s\S]*标准答案：D[\s\S]*先求公差[\s\S]*逐步讲解/);
  ai.openAiDrawer({ snapshot: { type: "subjective", dedupId: "q2", stem: "新题", material: { text: "作文材料" } }, userText: "我的作文" });
  await ai.sendUserPrompt("请点评");
  assert.doesNotMatch(JSON.stringify(body), /竹子|先求公差/);
  assert.match(body.messages.at(-1).content, /作文材料[\s\S]*新题[\s\S]*我的作文/);
});
