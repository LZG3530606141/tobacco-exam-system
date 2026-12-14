import { openGitHub, readGitHubResult } from "./github-ui.js";
import { setupEmailForm } from "./email-form.js";

const form = document.getElementById("authForm");
const username = document.getElementById("authUsername");
const password = document.getElementById("authPassword");
const submit = document.getElementById("authSubmit");
const toggle = document.getElementById("authSwitch");
const message = document.getElementById("authMessage");
const authChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("study-account") : null;
let registering = false;
const emailSwitch = document.getElementById("emailLoginSwitch");
const emailSwitchSection = document.getElementById("emailSwitchSection");
const emailLoginForm = document.getElementById("emailLoginForm");
const registerSection = document.getElementById("registerSection");
let emailAvailable = false;
let emailMode = false;
let githubAvailable = false;
const githubSection = document.getElementById("githubSignInSection");
const githubButton = document.getElementById("githubSignIn");
const githubStatus = document.getElementById("githubLoginStatus");
githubButton.addEventListener("click", async () => {
  if (submit.disabled) return;
  githubButton.disabled = true;
  githubStatus.textContent = "";
  try { await openGitHub("start", {}); }
  catch (err) { githubStatus.textContent = err.message; githubButton.disabled = false; }
});

function signedIn() {
  password.value = "";
  authChannel?.postMessage("changed");
  location.reload();
}

const emailLogin = setupEmailForm(emailLoginForm, { purpose: "login", onSuccess: signedIn });
emailSwitch.addEventListener("click", () => {
  if (!emailAvailable || submit.disabled) return;
  emailMode = !emailMode;
  emailLogin.reset();
  password.value = "";
  message.textContent = "";
  form.classList.toggle("hidden", emailMode);
  registerSection.classList.toggle("hidden", emailMode);
  emailLoginForm.classList.toggle("hidden", !emailMode);
  document.getElementById("authTitle").textContent = emailMode ? "邮箱验证码登录" : "登录账号";
  document.getElementById("authDescription").textContent = emailMode ? "请使用已绑定到账号的邮箱。" : "登录后进入你的备考空间。";
  emailSwitch.textContent = emailMode ? "返回用户名登录" : "用邮箱验证码登录";
  (emailMode ? emailLoginForm.elements.email : username).focus();
});

// A navigation from another site may omit the Strict cookie on its first request.
fetch("/api/auth/session", { cache: "no-store" }).then((res) => res.json()).then((data) => {
  if (data?.user) { location.reload(); return; }
  githubStatus.textContent = readGitHubResult() || "";
  if (location.protocol === "https:") {
    emailAvailable = data?.emailEnabled === true;
    githubAvailable = data?.githubEnabled === true;
    emailSwitchSection.classList.toggle("hidden", registering || !emailAvailable);
    githubSection.classList.toggle("hidden", registering || !githubAvailable);
  }
}).catch(() => {});

authChannel?.addEventListener("message", () => location.reload());
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
if (location.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
  document.getElementById("httpWarning").classList.remove("hidden");
}

toggle.addEventListener("click", () => {
  registering = !registering;
  githubSection.classList.toggle("hidden", registering || !githubAvailable);
  emailSwitchSection.classList.toggle("hidden", registering || !emailAvailable);
  message.textContent = "";
  document.getElementById("authTitle").textContent = registering ? "注册账号" : "登录账号";
  document.getElementById("authDescription").textContent = registering ? "创建账号，开始保存你的个人学习记录。" : "登录后进入你的备考空间。";
  document.getElementById("authSwitchHint").textContent = registering ? "已有账号？" : "没有账号？";
  document.getElementById("authUsernameHint").classList.toggle("hidden", !registering);
  document.getElementById("authPasswordHint").classList.toggle("hidden", !registering);
  toggle.textContent = registering ? "返回登录" : "注册新账号";
  submit.textContent = registering ? "注册并登录" : "登录";
  password.value = "";
  password.autocomplete = registering ? "new-password" : "current-password";
  password.minLength = registering ? 12 : 1;
  if (registering) {
    username.setAttribute("aria-describedby", "authUsernameHint");
    password.setAttribute("aria-describedby", "authPasswordHint");
  } else {
    username.removeAttribute("aria-describedby");
    password.removeAttribute("aria-describedby");
  }
  username.focus();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = toggle.disabled = true;
  message.textContent = "";
  try {
    const res = await fetch(`/api/auth/${registering ? "register" : "login"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username.value, password: password.value }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.user) {
      message.textContent = data?.error || "暂时无法登录，请稍后重试。";
      return;
    }
    signedIn();
  } catch {
    message.textContent = "连接失败，请检查网络后重试。";
  } finally {
    submit.disabled = toggle.disabled = false;
  }
});
