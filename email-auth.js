const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } = require("node:crypto");

const MINUTE = 60_000;
const TTL = 10 * MINUTE;
const HOUR = 60 * MINUTE;
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const invalidCode = () => fail(422, "验证码错误或已失效，请检查或重新获取");

function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  const [local, domain, extra] = email.split("@");
  if (email.length > 254 || !local || local.length > 64 || !domain || extra !== undefined ||
      !/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/.test(local) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain)) {
    return null;
  }
  return email;
}

function mask(email) {
  if (!email) return null;
  const [name, domain] = email.split("@");
  return `${name.slice(0, 1)}***@${domain}`;
}

function createSmtpSender(env = process.env) {
  const host = env.SMTP_HOST;
  const port = Number(env.SMTP_PORT || 465);
  const from = normalizeEmail(env.SMTP_FROM);
  if (!host || ![465, 587].includes(port) || !env.SMTP_USER || !env.SMTP_PASS || !from) {
    throw new Error("邮箱验证需要配置 SMTP_HOST、SMTP_PORT (465/587)、SMTP_USER、SMTP_PASS 和 SMTP_FROM");
  }
  const transport = require("nodemailer").createTransport({
    host, port, secure: port === 465, requireTLS: port === 587,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    tls: { minVersion: "TLSv1.2" },
    connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 12_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  return async (email, code, purpose) => {
    const action = purpose === "bind" ? "绑定邮箱" : "登录";
    const info = await transport.sendMail({
      from: { name: "烟草招聘考试系统", address: from },
      to: email,
      subject: `烟草招聘考试系统 · ${action}验证码`,
      text: `您的${action}验证码为：${code}\n\n验证码 10 分钟内有效，仅可使用一次。请勿向任何人透露。若非本人操作，请忽略此邮件。`,
    });
    if (!info.accepted?.length) throw new Error("SMTP recipient not accepted");
  };
}

function createEmailAuth({ userDataDir, auth, sendCode }) {
  const dir = path.join(userDataDir, "email-bindings");
  const secret = randomBytes(32);
  const codes = new Map();
  const rates = new Map();
  const byEmail = new Map();
  const byId = new Map();
  const writing = new Set();
  let loaded;
  let pendingMails = 0;

  function loadBindings() {
    return loaded ||= (async () => {
      let files;
      try { files = await fsp.readdir(dir); } catch (err) { if (err.code === "ENOENT") return; throw err; }
      for (const name of files) {
        if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
        const record = JSON.parse(await fsp.readFile(path.join(dir, name), "utf8"));
        if (!record?.email || `${record.id}.json` !== name || normalizeEmail(record.email) !== record.email || byEmail.has(record.email)) {
          throw new Error("Invalid email binding records");
        }
        byEmail.set(record.email, record);
        byId.set(record.id, record);
      }
    })();
  }

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of rates) if (entry.until <= now) rates.delete(key);
    for (const [key, entry] of codes) if (entry.until <= now) codes.delete(key);
  }, MINUTE);
  timer.unref();

  function limit(key, max, duration) {
    const now = Date.now();
    let entry = rates.get(key);
    if (!entry || entry.until <= now) {
      if (!entry && rates.size >= 20_000) throw fail(429, "操作太频繁，请稍后再试");
      rates.set(key, entry = { count: 0, until: now + duration });
    }
    if (entry.count >= max) throw fail(429, "操作太频繁，请稍后再试");
    entry.count++;
  }

  function digest(id, code) {
    return createHmac("sha256", secret).update(`${id}:${code}`).digest();
  }

  async function view(user) {
    if (!user) return null;
    await loadBindings();
    return mask(byId.get(user.id)?.email);
  }

  async function start(req, body, purpose, user) {
    limit(`send-ip:${(req.clientAddress || req.socket.remoteAddress)}`, 12, 15 * MINUTE);
    const email = normalizeEmail(body?.email);
    if (!email) throw fail(400, "请输入有效的邮箱地址");
    await loadBindings();
    if (purpose === "bind") {
      if (byId.has(user.id)) throw fail(422, "当前账号已绑定邮箱");
      if (!(await auth.verifyCurrentPassword(req, user, body?.password))) throw fail(422, "当前账号密码不正确");
      if (auth.getUser(req) !== user) throw fail(401, "请重新登录");
    }
    // Identical throttling and response shape for known and unknown login addresses.
    const recipient = createHash("sha256").update(email).digest("hex");
    limit(`cool:${purpose}:${recipient}`, 1, MINUTE);
    limit(`hour:${purpose}:${recipient}`, 5, HOUR);
    if (codes.size >= 5_000 || pendingMails >= 8) throw fail(429, "邮件服务繁忙，请稍后再试");
    let account = purpose === "bind" ? (byEmail.has(email) ? null : user) : byEmail.get(email);
    const id = randomBytes(24).toString("base64url");
    const value = randomInt(100000, 1000000).toString();
    if (account) {
      try { limit("all-mail", 100, HOUR); } catch (err) {
        if (purpose === "bind") throw err;
        account = null; // Keep the unauthenticated login response indistinguishable.
      }
    }
    codes.set(id, { purpose, email, account, session: purpose === "bind" ? auth.sessionToken(req) : null,
      hash: digest(id, value), until: Date.now() + TTL, attempts: 0 });
    if (account) {
      pendingMails++;
      const delivery = sendCode(email, value, purpose).catch(() => {
        console.error("[Email auth] SMTP delivery failed");
        if (purpose === "bind") {
          codes.delete(id);
          throw fail(502, "暂时无法发送验证码，请稍后再试");
        }
      }).finally(() => { pendingMails--; });
      if (purpose === "bind") await delivery;
    }
    return { challenge: id, retryAfter: 60 };
  }

  async function finish(req, res, body, purpose, user) {
    limit(`check-ip:${(req.clientAddress || req.socket.remoteAddress)}`, 25, 15 * MINUTE);
    const id = body?.challenge;
    const value = body?.code;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{32}$/.test(id) || typeof value !== "string" || !/^\d{6}$/.test(value)) {
      throw invalidCode();
    }
    const entry = codes.get(id);
    if (!entry || entry.purpose !== purpose || entry.until <= Date.now() ||
        (purpose === "bind" && entry.session !== auth.sessionToken(req))) throw invalidCode();
    entry.attempts++;
    if (entry.attempts >= 5) codes.delete(id);
    if (!timingSafeEqual(entry.hash, digest(id, value)) || !entry.account) throw invalidCode();
    codes.delete(id);
    if (purpose === "login") return { user: await auth.emailSignIn(req, res, entry.account) };
    if (auth.getUser(req) !== user) throw fail(401, "请重新登录");
    if (byId.has(user.id) || byEmail.has(entry.email) || writing.has(user.id) || writing.has(entry.email)) {
      throw fail(422, "该账号或邮箱已绑定，请刷新页面");
    }
    writing.add(user.id);
    writing.add(entry.email);
    const record = { id: user.id, username: user.username, email: entry.email };
    const tmp = path.join(dir, `.${randomUUID()}.tmp`);
    try {
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      await fsp.writeFile(tmp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
      if (auth.getUser(req) !== user) throw fail(401, "请重新登录");
      await fsp.link(tmp, path.join(dir, `${user.id}.json`));
      byId.set(user.id, record);
      byEmail.set(entry.email, record);
    } finally {
      writing.delete(user.id);
      writing.delete(entry.email);
      await fsp.rm(tmp, { force: true });
    }
    return { email: mask(entry.email) };
  }

  return { finish, start, view };
}

module.exports = { createEmailAuth, createSmtpSender };
