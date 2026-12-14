/** 公开结果页：查询参数只表示流程结果，账号身份始终以同源会话为准。 */
import { openGitHub } from "./github-ui.js";

const routes = new Map(Object.entries({ home: "首页", checkin: "冲刺打卡", papers: "真题试卷", practice: "专项刷题", notebook: "错题收藏", search: "全库搜题", profile: "我的个人中心" }));
const errors = new Map(Object.entries({
  cancelled: ["已取消 GitHub 授权", "没有完成新的登录或绑定。"],
  expired: ["授权请求已过期", "请求可能已使用或已超时，请从原浏览器重新发起。"],
  conflict: ["GitHub 绑定发生冲突", "该 GitHub 账号已关联其他账号，或当前账号已有绑定。请核对登录身份。"],
  unavailable: ["暂时无法连接 GitHub", "请稍后重试，或改用账号密码登录。"],
  failed: ["GitHub 授权未完成", "请核对所用账号后重试。"],
}));
const status = new URLSearchParams(location.search).get("github");
const targetRoute = routes.has(location.hash.slice(1)) ? location.hash.slice(1) : "home";
history.replaceState(null, "", location.pathname + "#" + targetRoute);

/** 只读取访客键或已验证账号自己的缓存，不枚举其他账号。 */
function applyTheme(accountId) {
  try {
    const key = "tobacco_exam_state_v1" + (accountId ? `:${accountId}` : "");
    const cached = JSON.parse(localStorage.getItem(key));
    document.documentElement.dataset.theme = (cached?.state ?? cached)?.settings?.theme === "dark" ? "dark" : "light";
  } catch { document.documentElement.dataset.theme = "light"; }
}

/** 获取静态页面元素；动态内容仅写入文本节点，不解析为 HTML。 */
function element(id) { return document.getElementById(id); }

/** 更新结果文案与状态图标，兼顾不依赖颜色的辨识。 */
function feedback(kind, title, detail) {
  element("card").dataset.status = kind;
  element("title").textContent = title;
  element("detail").textContent = detail;
  element("symbol").setAttribute("d", kind === "success" ? "m5 12 4 4L19 6" : "M12 7v6m0 4h.01");
}

/** 会话核验后再开放操作；绑定状态读取失败不等于已解绑。 */
async function renderCallback() {
  applyTheme();
  const response = await fetch("/api/auth/session", { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error();
  const session = await response.json();
  const user = session.user;
  if (user) {
    applyTheme(user.id);
    element("meta").hidden = false;
    element("account").textContent = `当前账号：${user.username}`;
    try {
      const channel = new BroadcastChannel("study-account");
      channel.postMessage("changed");
      channel.close();
    } catch { /* 浏览器未开放跨标签通信时，当前页仍可继续。 */ }
    if (session.githubEnabled) {
      element("binding").hidden = false;
      element("binding").textContent = "正在查询 GitHub 绑定…";
      try {
        const result = await fetch("/api/auth/github/status", { cache: "no-store", headers: { "X-Study-Account": user.id }, signal: AbortSignal.timeout(5000) });
        if (result.status === 401 || result.status === 409) {
          element("meta").hidden = true;
          feedback("error", "当前登录账号已变化", "请返回系统，重新确认当前身份。");
          element("enter").hidden = false;
          return;
        }
        if (!result.ok) throw new Error();
        const { login } = await result.json();
        element("binding").textContent = login ? `已绑定 GitHub @${login}` : "尚未绑定 GitHub";
      } catch { element("binding").textContent = "暂时无法查询 GitHub 绑定"; }
    }
  }

  const localMode = session.required === false;
  const enter = element("enter");
  enter.hidden = element("profile").hidden = !(user || localMode);
  enter.href = status === null ? "/#home" : `/#${targetRoute}`;
  element("login").hidden = Boolean(user || localMode);
  if (status === null) {
    feedback("info", "当前授权状态", user ? "你已登录，可返回首页或在个人中心管理绑定。" : localMode ? "本地模式无需登录，可直接进入系统。" : "当前未登录，请前往登录页选择登录方式。");
    return;
  }
  const success = status === "signed-in" || status === "linked";
  if (success && user) {
    const message = status === "linked" ? "已绑定 GitHub" : "已使用 GitHub 登录";
    feedback("success", message, `会话已确认，即将前往「${routes.get(targetRoute)}」。`);
    try { sessionStorage.setItem("github_auth_toast", message); } catch { /* 存储不可用不影响跳转。 */ }
    element("countdown").hidden = false;
    const timer = setTimeout(() => location.replace(enter.href), 1800);
    for (const link of [enter, element("profile")]) link.addEventListener("click", (event) => {
      event.preventDefault(); clearTimeout(timer); location.replace(link.href);
    });
    window.addEventListener("pagehide", () => clearTimeout(timer), { once: true });
    return;
  }
  const [title, detail] = success ? ["未检测到有效登录会话", "请确认浏览器允许本站 Cookie 后重新登录。"] : errors.get(status) || errors.get("failed");
  feedback("error", title, detail + (user ? " 你仍处于登录状态，可返回个人中心管理绑定。" : ""));
  enter.textContent = `前往「${routes.get(targetRoute)}」`;
  const retry = element("retry");
  retry.hidden = Boolean(user || localMode);
  retry.addEventListener("click", async () => {
    retry.disabled = true;
    try { await openGitHub("start", { route: targetRoute }); }
    catch (error) { element("detail").textContent = error.message; retry.disabled = false; }
  });
}

renderCallback().catch(() => {
  feedback("error", "暂时无法核验会话", "请检查网络后返回系统重新确认。此错误不代表你已退出登录。");
  element("enter").hidden = false;
});
