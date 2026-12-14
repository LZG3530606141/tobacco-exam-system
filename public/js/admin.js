const sources = {
  local: "本地免登录", user_allow: "单独授权", user_deny: "单独拒绝", admin: "管理员",
  env_allowlist: "环境白名单", all_users: "全员开放", default_deny: "默认未授权",
};

const layout = `
  <header class="admin-header page-header"><div><h1>AI 助教管理后台</h1><span class="admin-badge tag" data-identity></span></div>
    <button class="btn btn-outline" data-action="refresh">刷新后台</button></header>
  <p class="admin-status" role="status" data-status>正在读取后台数据…</p>
  <div class="admin-metrics" data-metrics></div>
  <div data-panels hidden>
    <section class="card admin-card"><h2>全局策略与模型配置</h2>
      <form class="admin-form">
        <label class="admin-check"><input type="checkbox" name="enabled">开启 AI 助教</label>
        <label>维护公告<input class="input" name="maintenanceMessage" maxlength="300"></label>
        <label>访问策略<select class="select" name="accessMode"><option value="allowlist">仅白名单授权</option><option value="all_users">所有已登录用户可用</option></select></label>
        <label>默认每日限额（0 为不限，北京时间零点重置）<input class="input" type="number" min="0" max="100000" step="1" required name="defaultDailyLimit"></label>
        <label>接口地址（Base URL）<input class="input" type="url" required name="baseUrl"></label>
        <label>默认模型（Model）<input class="input" required name="model"></label>
        <label>API Key <small data-masked></small><input class="input" type="password" autocomplete="new-password" name="apiKey" placeholder="留空则保持当前密钥不变"></label>
        <label class="admin-check"><input type="checkbox" name="clearApiKey">清空已存密钥</label>
        <label>模型温度（Temperature）<input class="input" type="number" min="0" max="1.5" step="any" required name="temperature"></label>
        <label class="admin-wide">全局系统附加提示词<textarea class="input" rows="3" maxlength="4000" name="customSystemPrompt" placeholder="补充教学风格或安全约束"></textarea></label>
        <div class="admin-actions admin-wide"><button class="btn btn-primary" type="submit">保存配置</button><button class="btn btn-outline" type="button" data-action="test">测试上游连通性</button></div>
        <output class="admin-status admin-wide" data-test></output>
      </form>
    </section>
    <section class="card admin-card"><h2>用户权限与配额</h2>
      <div class="admin-toolbar"><label>搜索用户<input class="input" type="search" data-search placeholder="用户名、账号 ID、邮箱或 GitHub"></label>
        <label>筛选<select class="select" data-filter><option value="all">全部用户</option><option value="allow">已授权</option><option value="deny">已拒绝</option><option value="admin">管理员</option></select></label></div>
      <div class="admin-actions"><label class="admin-check"><input type="checkbox" data-select-all>全选当前列表</label>
        <button class="btn btn-outline btn-sm" data-batch="allow">批量允许</button><button class="btn btn-ghost btn-sm" data-batch="default">批量恢复默认</button>
        <button class="btn btn-danger-outline btn-sm" data-batch="deny">批量拒绝</button><span class="muted-text" data-selected></span></div>
      <div class="admin-scroll" tabindex="0" aria-label="用户权限表"><table><thead><tr><th>选择</th><th>用户信息</th><th>生效状态</th><th>AI 权限</th><th>独立日限额</th><th>今日已用 / 限额</th><th>操作</th></tr></thead><tbody data-users></tbody></table></div>
    </section>
    <section class="card admin-card"><div class="admin-header page-header"><h2>最近 AI 调用审计日志</h2><div class="admin-actions">
      <button class="btn btn-outline btn-sm" data-action="logs">刷新日志</button><button class="btn btn-danger-outline btn-sm" data-action="clear">清空日志</button></div></div>
      <div class="admin-scroll" tabindex="0" aria-label="最近 50 条审计日志"><table><thead><tr><th>时间</th><th>用户</th><th>场景</th><th>模型</th><th>耗时</th><th>结果</th><th>脱敏备注</th></tr></thead><tbody data-logs></tbody></table></div>
    </section>
  </div>`;

export function renderAdminView(container, { esc, session, apiFetch, onSessionChanged }) {
  const root = document.createElement("div");
  root.className = "admin-page";
  root.innerHTML = layout;
  container.replaceChildren(root);
  const el = (selector) => root.querySelector(selector);
  const form = el("form");
  const fields = form.elements;
  const status = el("[data-status]");
  const selected = new Set();
  let users = [];
  let visible = [];
  let config;
  let busy = false;
  const identity = !session.required ? "本地管理员" : session.isRootAdmin ? "根管理员" : "协管员";
  el("[data-identity]").textContent = identity;

  async function request(route, body) {
    const response = await apiFetch("/api/admin/ai/" + route, body === undefined ? { cache: "no-store" } :
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json();
    if (response.status === 403) await onSessionChanged();
    if (!response.ok) throw new Error(data.error || "管理请求失败");
    return data;
  }
  function showConfig(cfg) {
    config = cfg;
    for (const key of ["maintenanceMessage", "accessMode", "defaultDailyLimit", "baseUrl", "model", "temperature", "customSystemPrompt"]) {
      fields[key].value = cfg[key];
    }
    fields.enabled.checked = cfg.enabled;
    fields.apiKey.value = "";
    fields.clearApiKey.checked = false;
    el("[data-masked]").textContent = cfg.hasApiKey ? "已设置 " + cfg.apiKeyMasked : "尚未设置";
  }
  function draft() {
    return { ...Object.fromEntries(new FormData(form)), enabled: fields.enabled.checked, clearApiKey: fields.clearApiKey.checked,
      defaultDailyLimit: fields.defaultDailyLimit.valueAsNumber, temperature: fields.temperature.valueAsNumber };
  }
  function metrics(stats) {
    const cards = [
      ["服务状态", config.enabled ? "运行中" : "已暂停", config.accessMode === "allowlist" ? "仅白名单授权" : "全员开放"],
      ["授权情况", stats.authorizedUsers + " / " + stats.totalUsers, "已授权用户 / 总用户数"],
      ["调用统计", stats.todayCalls, "今日调用 · 累计 " + stats.totalCalls + " 次"],
      ["健康状态", stats.totalErrors, "累计异常 · " + config.model],
    ];
    el("[data-metrics]").innerHTML = cards.map(([label, value, hint]) =>
      `<article class="admin-metric"><span>${esc(label)}</span><strong>${esc(String(value))}</strong><small>${esc(hint)}</small></article>`).join("");
  }
  function syncSelection() {
    const count = visible.filter((u) => selected.has(u.id)).length;
    const all = el("[data-select-all]");
    all.checked = visible.length > 0 && count === visible.length;
    all.indeterminate = count > 0 && count < visible.length;
    all.disabled = !visible.length;
    el("[data-selected]").textContent = "已选 " + count + " 人";
    root.querySelectorAll("[data-batch]").forEach((btn) => { btn.disabled = !count; });
  }
  function showUsers() {
    if (!root.isConnected) return;
    const q = el("[data-search]").value.trim().toLowerCase();
    const filter = el("[data-filter]").value;
    visible = users.filter((u) => (!q || [u.username, u.id, u.email, u.githubLogin].some((v) => String(v || "").toLowerCase().includes(q))) &&
      (filter === "all" || (filter === "allow" && u.allowed) || (filter === "deny" && !u.allowed) || (filter === "admin" && u.isAdmin)));
    const visibleIds = new Set(visible.map((u) => u.id));
    for (const id of selected) if (!visibleIds.has(id)) selected.delete(id);
    el("[data-users]").innerHTML = visible.map((u) => {
      const role = u.source === "local" ? "本地管理员" : u.isRootAdmin ? "根管理员" : u.isAdmin ? "协管员" : "";
      const badges = [role, u.email && (u.emailVerified ? "已验证邮箱 " : "邮箱 ") + u.email, u.githubLogin && "GitHub · " + u.githubLogin].filter(Boolean);
      return `<tr data-user="${esc(u.id)}"><td><input type="checkbox" data-pick aria-label="选择 ${esc(u.username || u.id)}" ${selected.has(u.id) ? "checked" : ""}></td>
        <td><strong>${esc(u.username || "未登记用户名")}</strong><small title="${esc(u.id)}">${esc(u.id.length > 16 ? u.id.slice(0, 8) + "…" + u.id.slice(-4) : u.id)}</small>
        ${badges.map((b) => `<span class="admin-badge tag">${esc(b)}</span>`).join(" ")}</td>
        <td><b class="${u.allowed ? "admin-ok" : "admin-no"}">${u.allowed ? "允许" : "拒绝"}</b><small>${esc(sources[u.source])}</small></td>
        <td><select class="select" data-access aria-label="AI 权限">${[["default","跟随默认"],["allow","允许"],["deny","拒绝"]].map(([v,t]) => `<option value="${esc(v)}" ${u.access === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></td>
        <td><input class="input admin-limit" type="number" min="0" max="100000" step="1" data-limit aria-label="独立日限额，0 为不限" placeholder="跟随全局" value="${esc(String(u.dailyLimit ?? ""))}"></td>
        <td>${esc(String(u.usedToday))} / ${esc(String(u.effectiveDailyLimit || "不限"))}</td>
        <td><div class="admin-actions"><button class="btn btn-outline btn-sm" data-action="user">保存</button>
        <button class="btn btn-ghost btn-sm" data-action="reset" ${u.usedToday ? "" : "disabled"}>重置今日</button>
        ${u.isRootAdmin || u.source === "local" ? "" : `<button class="btn btn-ghost btn-sm" data-action="coadmin">${u.isAdmin ? "取消协管员" : "设为协管员"}</button>`}</div></td></tr>`;
    }).join("") || '<tr><td colspan="7">没有符合条件的用户</td></tr>';
    syncSelection();
  }
  function showLogs(logs) {
    el("[data-logs]").innerHTML = logs.map((log) => {
      const cells = [new Date(log.time).toLocaleString("zh-CN"), log.username || log.userId, log.scene, log.model,
        log.durationMs + " 毫秒", log.ok ? "成功" : "失败", log.note];
      return "<tr>" + cells.map((v) => `<td>${esc(v)}</td>`).join("") + "</tr>";
    }).join("") || '<tr><td colspan="7">暂无调用记录</td></tr>';
    el('[data-action="clear"]').disabled = !logs.length;
  }
  async function refresh(logsOnly = false) {
    const data = await request("overview");
    if (!root.isConnected) return;
    if (!logsOnly) {
      users = data.users;
      showConfig(data.config);
      showUsers();
      el("[data-panels]").hidden = false;
    }
    metrics(data.stats);
    showLogs(data.logs);
  }
  async function run(action, success) {
    if (busy) return;
    busy = true;
    root.setAttribute("aria-busy", "true");
    el("[data-panels]").inert = true;
    status.textContent = "正在处理…";
    try { await action(); status.textContent = success; }
    catch (err) { status.textContent = err.message || "请求失败，请重试"; }
    finally { busy = false; root.removeAttribute("aria-busy"); el("[data-panels]").inert = false; }
  }
  async function changeUsers(payload) {
    const data = await request("users", payload);
    users = data.users;
    selected.clear();
    showUsers();
    metrics(data.stats);
    await onSessionChanged();
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const data = await request("config", draft());
      showConfig(data.config);
      await onSessionChanged();
      await refresh();
    }, "配置已保存");
  });
  el("[data-search]").addEventListener("input", event => {
    if (!event.isComposing) showUsers();
  });
  el("[data-search]").addEventListener("compositionend", showUsers);
  el("[data-filter]").addEventListener("change", showUsers);
  root.addEventListener("change", ({ target }) => {
    if (target.matches("[data-select-all]")) {
      for (const u of visible) { if (target.checked) selected.add(u.id); else selected.delete(u.id); }
      root.querySelectorAll("[data-pick]").forEach((box) => { box.checked = target.checked; });
    } else if (target.matches("[data-pick]")) {
      const id = target.closest("tr").dataset.user;
      if (target.checked) selected.add(id); else selected.delete(id);
    } else return;
    syncSelection();
  });
  root.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || busy) return;
    if (button.dataset.batch) return run(() => changeUsers({ userIds: [...selected], action: button.dataset.batch }), "批量设置已保存");
    const action = button.dataset.action;
    if (action === "refresh" || action === "logs") return run(() => refresh(action === "logs"), "已刷新");
    if (action === "clear" && window.confirm("确定清空全部审计日志？调用统计将保留。")) {
      return run(async () => { await request("logs/clear", {}); showLogs([]); }, "审计日志已清空");
    }
    if (action === "test" && form.reportValidity()) {
      return run(async () => {
        const output = el("[data-test]");
        output.textContent = "正在连接上游…";
        try {
          const data = await request("test", draft());
          output.textContent = [data.message, data.status && "HTTP " + data.status, data.latencyMs + " 毫秒", data.preview].filter(Boolean).join(" · ");
        } catch (err) { output.textContent = err.message; throw err; }
      }, "连通性测试结束");
    }
    const row = button.closest("[data-user]");
    if (!row) return;
    const userId = row.dataset.user;
    if (action === "user") {
      const limit = row.querySelector("[data-limit]");
      if (!limit.reportValidity()) return;
      return run(() => changeUsers({ userId, access: row.querySelector("[data-access]").value, dailyLimit: limit.value === "" ? null : limit.valueAsNumber }), "用户设置已保存");
    }
    if (action === "reset") return run(() => changeUsers({ userId, resetTodayUsage: true }), "今日用量已重置");
    if (action === "coadmin") return run(() => changeUsers({ userId, setCoAdmin: !users.find((u) => u.id === userId).isAdmin }), "管理员权限已更新");
  });
  run(() => refresh(), "后台数据已加载");
}
