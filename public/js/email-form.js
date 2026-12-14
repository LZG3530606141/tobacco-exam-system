export function setupEmailForm(form, { purpose, request = fetch, onSuccess }) {
  const email = form.elements.email;
  const password = form.elements.password;
  const code = form.elements.code;
  const send = form.querySelector("[data-email-send]");
  const verify = form.querySelector("[data-email-verify]");
  const codeRow = form.querySelector("[data-email-code]");
  const message = form.querySelector("[role=status]");
  let challenge = null;
  let retryAt = 0;
  let timer;
  let busy = false;
  let version = 0;

  function display(text, error = false) {
    message.textContent = text;
    message.classList.toggle("email-error", error);
  }

  function refresh() {
    clearTimeout(timer);
    const seconds = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
    send.disabled = busy || Boolean(seconds);
    send.textContent = seconds ? `${seconds} 秒后可重发` : challenge ? "重新发送验证码" : "发送验证码";
    verify.disabled = busy;
    verify.classList.toggle("hidden", !challenge);
    codeRow.classList.toggle("hidden", !challenge);
    code.required = Boolean(challenge);
    email.readOnly = busy;
    if (password) password.readOnly = busy;
    code.readOnly = busy;
    if (seconds && !document.hidden) timer = setTimeout(refresh, 1000);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(timer);
    else if (retryAt) refresh();
  });

  function clearChallenge() {
    challenge = null;
    retryAt = 0;
    code.value = "";
    refresh();
  }

  function reset() {
    version++;
    busy = false;
    form.reset();
    clearChallenge();
    display("");
  }

  async function run(step, payload, onResult) {
    if (busy) return;
    const current = version;
    busy = true;
    display("");
    refresh();
    try {
      const res = await request(`/api/auth/email/${purpose}/${step}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(35_000),
      });
      const data = await res.json().catch(() => null);
      if (current !== version) return;
      if (!res.ok || !data) return display(data?.error || "暂时无法完成操作，请稍后重试。", true);
      onResult(data);
    } catch {
      if (current === version) display("连接失败，请检查网络后重试。", true);
    } finally {
      if (current === version) {
        busy = false;
        refresh();
        if (step === "send" && challenge) code.focus();
      }
    }
  }

  function sendCode() {
    if (busy || Date.now() < retryAt || !email.reportValidity() || (password && !password.reportValidity())) return;
    run("send", { email: email.value, ...(password ? { password: password.value } : {}) }, (data) => {
      challenge = data.challenge;
      retryAt = Date.now() + data.retryAfter * 1000;
      if (password) {
        password.value = "";
        password.required = false;
      }
      code.value = "";
      display(purpose === "bind" ? "验证码请求已受理，请查收邮件。" : "如果该邮箱已绑定账号，你将收到验证码。也可检查垃圾邮件箱。");
    });
  }

  email.addEventListener("input", () => { clearChallenge(); display(""); });
  send.addEventListener("click", () => {
    if (password) password.required = true;
    sendCode();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!challenge) {
      if (password) password.required = true;
      return sendCode();
    }
    if (password) password.required = false;
    run("verify", { challenge, code: code.value.trim() }, onSuccess);
  });
  reset();
  return { reset };
}
