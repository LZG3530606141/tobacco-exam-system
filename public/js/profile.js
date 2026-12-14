/** 个人备考中心：由学习存档实时生成画像，不另建统计存档。 */
import { clearExamHistory, flushSync, getState, removeExamHistory, updateProfile, updateSettings } from "./store.js";
import { STUDY_MATERIALS } from "./study_materials.js";
import { STUDY_PLAN_DAYS } from "./study_plan.js";

const TYPES = { single: "单选题", multi: "多选题", judge: "判断题", material: "材料分析题", subjective: "主观论述题" };
const PREFS = {
  theme: ["界面主题", { light: "日间浅色", dark: "夜间护眼" }],
  fontSize: ["阅读字号", { sm: "小", md: "中", lg: "大" }],
  scheduleMode: ["日常时间规划", { full: "全天脱产冲刺", workday: "在职带班备考" }],
};

/** 安全转义 HTML 文本与带引号的属性值，保留数字零。 */
function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

/** 旧档缺失或无效的计数字段按零统计。 */
function count(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : 0;
}

/** 由原始分子和分母计算展示百分比；没有样本时不显示零分。 */
function rateText(correct, total) {
  return total ? `${Math.round(100 * correct / total)}%` : "暂无记录";
}

/** 按本地零点计算日历天差，兼容夏令时并排除非法日期。 */
function countdown(examDate, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(examDate)) return "点击设置目标考试日";
  const [year, month, day] = examDate.split("-").map(Number);
  const target = new Date(year, month - 1, day);
  if (target.getMonth() !== month - 1 || target.getDate() !== day) return "点击设置目标考试日";
  const days = Math.round((target - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  return days > 0 ? `距目标笔试还有 ${days} 天` : days < 0 ? `已过目标日 ${-days} 天` : "今日开考 · 沉着应战";
}

/** 汇总有效作答、交卷和冲刺数据；题型优劣按原始比率而非四舍五入值比较。 */
function collectMetrics(state, now) {
  const history = [...state.examHistory].sort((left, right) => (Date.parse(right.finishedAt) || 0) - (Date.parse(left.finishedAt) || 0));
  const types = Object.entries(TYPES).map(([key, label]) => ({ key, label, total: 0, correct: 0, answered: 0, wrong: 0 }));
  const drafts = Object.values(state.savedSessions);
  const today = now.toDateString();
  const lastSubmission = new Map();
  let todayCount = 0, total = 0, covered = 0, objTotal = 0, objCorrect = 0;
  let seconds = drafts.reduce((sum, draft) => sum + count(draft.elapsedSeconds), 0);
  let best = null, best20 = null;
  for (const record of history) {
    const objective = count(record.objTotal), correct = count(record.objCorrect);
    objTotal += objective;
    objCorrect += correct;
    seconds += count(record.elapsedSeconds);
    if (objective >= 10) best = Math.max(best ?? 0, correct / objective);
    if (objective >= 20) best20 = Math.max(best20 ?? 0, correct / objective);
    if (new Date(record.finishedAt).toDateString() === today) {
      todayCount += count(record.totalQuestions);
      if (record.paperId && !lastSubmission.has(record.paperId)) lastSubmission.set(record.paperId, Date.parse(record.finishedAt));
    }
    const breakdown = Object.values(record.byType || {});
    // 真题按卷内已答题去重；专项按交卷时的实际作答数，旧成绩无细项时按卷面题数估算。
    if (!record.paperId) total += breakdown.length && breakdown.every((item) => item.answered != null)
      ? breakdown.reduce((sum, item) => sum + count(item.answered), 0) : count(record.totalQuestions);
    for (const type of types) {
      const entry = record.byType?.[type.key];
      if (!entry) continue;
      type.total += count(entry.total);
      type.correct += count(entry.correct);
      type.answered += count(entry.answered);
    }
  }
  for (const [paperId, paper] of Object.entries(state.paperProgress)) {
    const answers = Object.values(paper.answers || {}).filter((answer) => answer?.selected?.length || answer?.text?.trim());
    total += answers.length;
    if (answers.length) covered++;
    if (new Date(paper.updatedAt).toDateString() !== today) continue;
    // 已交卷覆盖之前的单题进度；无单题日期的旧卷只保守估一题，不把历史整卷移入今天。
    const cutoff = lastSubmission.get(paperId) ?? -Infinity;
    todayCount += answers.filter((answer) => new Date(answer.answeredAt).toDateString() === today && Date.parse(answer.answeredAt) > cutoff).length;
    if (!lastSubmission.has(paperId) && answers.length && answers.every((answer) => !("answeredAt" in answer))) todayCount++;
  }
  const wrong = Object.values(state.wrongBook);
  for (const type of types) {
    type.wrong = wrong.filter((item) => !item.mastered && item.question?.type === type.key).length;
    type.subjective = type.key === "subjective";
    type.ratio = type.total ? (type.subjective ? type.answered : type.correct) / type.total : 0;
    type.tag = !type.total ? "暂无记录" : type.subjective ? (type.answered ? "已练习" : "暂无记录")
      : type.ratio >= 0.8 ? "优势" : type.ratio >= 0.6 ? "稳健" : "待突破";
  }
  const weakest = types.filter((type) => !type.subjective && type.total).sort((left, right) => left.ratio - right.ratio)[0];
  const doneDays = STUDY_PLAN_DAYS.filter((day) => day.tasks.every((task) => state.checkinProgress[day.id]?.completedIds?.includes(task.id))).length;
  const mastered = wrong.filter((item) => item.mastered).length;
  return { history, types, weakest, seconds, total, todayCount, covered, objTotal, objCorrect, best, best20,
    drafts: drafts.length, pending: wrong.length - mastered, mastered, doneDays,
    materials: STUDY_MATERIALS.filter((item) => state.materialProgress[item.id]?.mastered).length,
    notes: Object.keys(state.notes).length, reflections: Object.values(state.checkinProgress).filter((day) => day.note?.trim()).length,
    favorites: Object.keys(state.favorites).length };
}

/** 生成人物卡及内联编辑表单；点击倒计时直接定位日期输入框。 */
function hero(profile, metrics, remaining) {
  const nickname = String(profile.nickname || "").trim() || "烟草备考人";
  return `<section class="card profile-hero"><div><div class="profile-identity"><span class="profile-avatar" aria-hidden="true">${esc([...nickname][0])}</span><div>
    <small class="eyebrow">我的 · 个人备考中心</small><h1>${esc(nickname)}</h1></div></div>
    <div class="profile-actions"><span class="profile-pill">${esc(profile.targetUnit || "未设置目标单位")}</span><span class="profile-pill">${esc(profile.targetPost || "未设置目标岗位")}</span></div>
    <p>${esc(profile.motto)}</p><button class="btn btn-outline" data-action="edit" aria-expanded="false" aria-controls="profileEditor">✏️ 编辑备考档案</button></div>
    <div class="countdown-card"><small>目标笔试 · ${esc(profile.examDate || "日期待定")}</small><button class="profile-countdown" data-action="date">${esc(remaining)}</button>
    <label>今日刷题目标 <strong>${esc(metrics.todayCount)} / ${esc(profile.dailyGoalQuestions)} 题</strong>
    <progress value="${esc(Math.min(metrics.todayCount, profile.dailyGoalQuestions))}" max="${esc(profile.dailyGoalQuestions)}"></progress></label>
    <small>按本地今日交卷题数，加上尚未计入交卷的真题作答；无单题日期的旧卷保守估算 1 题。</small></div>
    <form class="profile-editor hidden" id="profileEditor">${[["nickname", "昵称"], ["targetUnit", "目标单位"], ["targetPost", "报考岗位"], ["examDate", "目标笔试日期"], ["dailyGoalQuestions", "每日目标题量"], ["motto", "备考座右铭"]].map(([key, label]) =>
      `<label>${esc(label)}<input class="input" name="${esc(key)}" type="${esc(key === "examDate" ? "date" : key === "dailyGoalQuestions" ? "number" : "text")}" ${key === "dailyGoalQuestions" ? 'min="5" max="500" step="1" required' : key === "nickname" ? 'required' : ''} value="${esc(profile[key])}"></label>`).join("")}
    <div><button type="submit" class="btn btn-primary">保存备考档案</button></div></form></section>`;
}

/** 展示四项核心指标与对应的学习入口。 */
function overview(metrics, paperCount) {
  const minutes = Math.floor(metrics.seconds / 60);
  const cards = [
    ["累计学习时长", `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`, `交卷 ${metrics.history.length} 场 · 暂存训练 ${metrics.drafts} 场`],
    ["真题覆盖与累计题量", `${metrics.covered} / ${paperCount} 套`, `累计作答 ${metrics.total} 题次：真题按题去重，另加专项交卷作答（旧档按卷面估算）。`],
    ["客观题综合正确率", rateText(metrics.objCorrect, metrics.objTotal), `答对 ${metrics.objCorrect} / ${metrics.objTotal} 题 · 单场最高（至少 10 道客观题）：${metrics.best === null ? "暂无记录" : rateText(metrics.best, 1)}`],
    ["备考沉淀与冲刺进度", `打卡 ${metrics.doneDays} / ${STUDY_PLAN_DAYS.length} 天`, `错题待攻克 ${metrics.pending} · 已掌握 ${metrics.mastered} · 收藏 ${metrics.favorites} · 题目笔记 ${metrics.notes} · 打卡心得 ${metrics.reflections} · 必背资料已掌握 ${metrics.materials} 篇`],
  ];
  return `<section><h2>学情总览</h2><div class="profile-metrics">${cards.map(([title, value, detail]) => `<article class="card"><small>${esc(title)}</small><h3>${esc(value)}</h3><p>${esc(detail)}</p></article>`).join("")}</div>
    <div class="profile-actions"><button class="btn btn-outline" data-action="wrong">错题本</button><button class="btn btn-outline" data-action="fav">收藏夹</button><button class="btn btn-outline" data-action="days">冲刺打卡</button></div></section>`;
}

/** 展示五类能力并提供弱项训练、错题和诊断入口。 */
function mastery(metrics, session) {
  return `<section class="card"><h2>五维题型能力画像</h2>${metrics.types.map((type) => `<div class="type-mastery-row"><strong>${esc(type.label)}</strong>
    <span class="profile-pill">${esc(type.tag)}</span><progress aria-label="${esc(type.label)}${esc(type.subjective ? "作答率" : "正确率")}" max="100" value="${esc(100 * type.ratio)}"></progress>
    <small>练习 ${esc(type.total)} 题 · ${esc(type.subjective ? "作答率" : "正确率")} ${esc(rateText(type.subjective ? type.answered : type.correct, type.total))} · 待攻克 ${esc(type.wrong)} 题</small></div>`).join("")}
    <p>专项推荐：${esc(metrics.weakest ? metrics.weakest.label : "尚无客观题记录，先用单选题摸底。")}</p><div class="profile-actions">
    <button class="btn btn-primary" data-action="weak">🎯 薄弱项专项突破 (20题)</button><button class="btn btn-outline" data-action="review">📕 错题本重刷</button>
    ${session && !session.aiAllowed ? '<small>当前账号未开通 AI 助教</small>' : '<button class="btn btn-outline" data-action="diagnose" data-profile-ai="1">✨ AI 助教学情诊断与提分建议</button>'}</div></section>`;
}

/** 只将目标和汇总指标交给助教，不发送原始笔记或作答快照。 */
function diagnosis(profile, metrics, remaining) {
  const rows = metrics.types.map((type) => `${type.label}：练习 ${type.total} 题，${type.subjective ? "作答率" : "正确率"} ${rateText(type.subjective ? type.answered : type.correct, type.total)}，待攻克 ${type.wrong} 题`);
  return [`【目标】${profile.targetUnit} / ${profile.targetPost}`, `【考期】${profile.examDate ? remaining : "未设置"}`,
    `【题量】累计作答 ${metrics.total} 题次，每日目标 ${profile.dailyGoalQuestions} 题`, "【分题型学情】", ...rows,
    "请区分样本不足与真实弱项，给出训练优先级和未来三天可执行的提分建议。"].join("\n");
}

/** 最近十二场含客观题的交卷按时间正序绘制，横线标识 70% 基准。 */
function trend(history) {
  const records = history.filter((item) => count(item.objTotal)).slice(0, 12).reverse();
  if (records.length < 2) return `<div class="profile-empty">已有 ${esc(records.length)} 场客观题成绩；积累两场即可查看正确率趋势。</div>`;
  const points = records.map((item, index) => {
    const percent = Math.round(100 * count(item.objCorrect) / count(item.objTotal));
    return { x: 30 + index * 500 / (records.length - 1), y: 146 - 1.2 * Math.min(100, percent), percent, item };
  });
  return `<div class="trend-svg-box"><svg viewBox="0 0 560 170" role="img" aria-label="最近 ${esc(records.length)} 场交卷客观题正确率，从左到右由早到晚">
    <path d="M30 146 H530" fill="none" stroke="var(--border-color)"/><path d="M30 62 H530" stroke="var(--accent)" stroke-dasharray="5 4"/>
    <polyline fill="none" stroke="var(--primary)" stroke-width="3" points="${esc(points.map((point) => `${point.x},${point.y}`).join(" "))}"/>
    ${points.map((point) => `<g><title>${esc(point.item.title)} · ${esc(point.item.finishedAt)} · ${esc(point.percent)}%</title>
      <circle cx="${esc(point.x)}" cy="${esc(point.y)}" r="4" fill="var(--primary)"/><text x="${esc(point.x)}" y="${esc(point.y - 9)}" text-anchor="middle" fill="var(--text-muted)" font-size="13">${esc(point.percent)}%</text></g>`).join("")}</svg></div>
    <small>从左至右：较早 → 最近　·　虚线：70% 参考线</small>`;
}

/** 按模式列出全部成绩；事件使用渲染快照的索引，不把旧档编号当作选择器。 */
function historyRows(history, filter) {
  return history.map((record, index) => {
    const mode = record.mode === "mock" ? "mock" : "practice";
    if (filter !== "all" && mode !== filter) return "";
    const time = new Date(record.finishedAt);
    return `<li><div><strong>${esc(record.title || "未命名训练")}</strong><small>${esc(Number.isNaN(time.valueOf()) ? "日期未知" : time.toLocaleString("zh-CN"))} · ${esc(mode === "mock" ? "模拟考试" : "刷题练习")} · ${esc(count(record.totalQuestions))} 题 · 客观正确率 ${esc(rateText(count(record.objCorrect), count(record.objTotal)))}</small></div>
      <div class="profile-actions">${record.paperId ? `<button class="btn btn-outline btn-sm" data-action="replay" data-row="${esc(index)}">重刷该卷</button>` : ""}<button class="btn btn-danger-outline btn-sm" data-action="delete" data-row="${esc(index)}">删除</button></div></li>`;
  }).join("") || '<li class="profile-empty">此分类下暂无成绩。完成一次训练后，交卷记录会出现在这里。</li>';
}

/** 生成八枚勋章，使用当前可验证的学习记录计算进度，不永久缓存解锁结果。 */
function badges(metrics) {
  const entries = [
    ["初露锋芒", "完成首次交卷", metrics.history.length, 1, "场"], ["百题斩", "累计作答百题", metrics.total, 100, "题"],
    ["千题王", "累计作答千题", metrics.total, 1000, "题"],
    ["精准狙击", "单场至少 20 道客观题", (metrics.best20 ?? 0) * 100, 85, "%"],
    ["错题清道夫", "掌握错题", metrics.mastered, 10, "题"], ["冲刺铁人", "完成整日打卡", metrics.doneDays, 7, "天"],
    ["资料通晓", "掌握全部必背资料", metrics.materials, STUDY_MATERIALS.length, "篇"],
    ["笔记达人", "题目笔记与打卡心得", metrics.notes + metrics.reflections, 10, "条"],
  ];
  return `<section><h2>备考里程碑</h2><div class="badge-grid">${entries.map(([name, goal, value, target, unit]) => {
    const unlocked = value >= target;
    const detail = unit === "%" ? (metrics.best20 === null ? "暂无合资格场次 · 目标 85%" : `最高 ${(value).toFixed(1)}% / 85%`) : `${value} / ${target} ${unit}`;
    return `<article class="badge-item ${esc(unlocked ? "unlocked" : "")}"><small>${esc(unlocked ? "◆ 已解锁" : "◇ 待解锁")}</small><h3>${esc(name)}</h3><span>${esc(goal)}</span><small>${esc(detail)}</small></article>`;
  }).join("")}</div></section>`;
}

/** 渲染可键盘操作的偏好控件，复用现有备份和 AI 配置入口。 */
function preferences(settings, session) {
  return `<section class="card"><h2>偏好设置与本地数据</h2><div class="profile-two-col"><div>${Object.entries(PREFS).map(([key, [label, options]]) =>
    `<label class="pref-row">${esc(label)}<select class="select" data-profile-pref="${esc(key)}">${Object.entries(options).map(([value, text]) => `<option value="${esc(value)}" ${value === settings[key] ? "selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`).join("")}</div>
    <div class="profile-tools">${!session || session.aiConfigEditable ? '<button class="btn btn-outline" data-action="ai-settings" data-profile-ai="1">⚙️ 打开 AI 助教接口设置</button>' : ''}
    <button class="btn btn-outline" data-action="sync">💾 立即同步存档到服务端</button><button class="btn btn-outline" data-action="backup">📦 打开备份 / 恢复 / 重置弹窗</button></div></div></section>`;
}

/** 仅展示当前账号可用的安全入口，外部账号不开放邮箱验证。 */
function accountSection(session, bindings) {
  const admin = session?.isAdmin ? `<div class="admin-actions"><span class="admin-badge">${!session.required ? "本地管理员" : session.isRootAdmin ? "根管理员" : "协管员"}</span><a class="btn btn-outline" href="#admin">进入 AI 管理后台</a></div>` : "";
  if (!session?.user) return admin && `<section class="card"><h2>账号管理</h2>${admin}</section>`;
  return `<section class="card"><h2>账号安全与登录绑定</h2><div class="profile-account-grid">
    <article><small>当前登录账号</small><strong>${esc(session.user.username)}</strong><span>${session.user.externalOnly ? "仅 GitHub 外部登录账号" : "普通账号"}</span></article>
    ${Object.entries(bindings).map(([provider, status]) => `<article><small>${provider === "github" ? "GitHub 授权" : "邮箱验证"}</small><strong data-binding="${esc(provider)}" aria-live="polite">${esc(status)}</strong>
    <button class="btn btn-outline" data-action="${esc(provider)}">${provider === "github" ? "管理 GitHub 绑定" : "管理邮箱验证"}</button></article>`).join("")}</div>
    ${admin}<button class="btn btn-danger-outline" data-action="logout">退出登录</button></section>`;
}

/** 挂载个人中心，使用视图根节点代理事件；离开路由后随节点一同释放。 */
export function renderProfileView(container, ctx) {
  const root = document.createElement("div");
  root.className = "profile-page";
  container.replaceChildren(root);
  let filter = "all", metrics, remaining;
  const session = ctx.session;
  const bindings = {};
  if (session?.user && session.githubEnabled) bindings.github = "正在查询…";
  if (session?.user && !session.user.externalOnly && session.emailEnabled) bindings.email = "正在查询…";

  /** 只更新本次挂载的状态标签，不重建表单或打断编辑。 */
  async function loadBinding(provider) {
    let status;
    try {
      const response = await ctx.fetchAccount(`/api/auth/${provider}/status`, { cache: "no-store", signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error();
      const data = await response.json();
      const bound = provider === "github" ? data.login && `@${data.login}` : data.email;
      status = bound ? `已绑定 ${bound}` : "未绑定";
    } catch { status = "暂时无法读取，请在管理窗口重试"; }
    bindings[provider] = status;
    const label = root.querySelector(`[data-binding="${provider}"]`);
    if (label) label.textContent = status;
  }

  /** 读取最新状态刷新六个板块，保留历史筛选条件。 */
  function refresh() {
    const state = getState(), now = new Date();
    metrics = collectMetrics(state, now);
    remaining = countdown(state.profile.examDate, now);
    root.innerHTML = `${hero(state.profile, metrics, remaining)}${accountSection(session, bindings)}${overview(metrics, ctx.globalIndex?.stats?.paperCount ?? 0)}${mastery(metrics, session)}
      <section class="card"><h2>模考正确率趋势与成绩档案</h2>${trend(metrics.history)}<div class="profile-history-head">
      <label>成绩筛选 <select class="select" data-history-filter><option value="all">全部</option><option value="mock">模拟考试</option><option value="practice">刷题练习</option></select></label>
      <button class="btn btn-danger-outline btn-sm" data-action="clear" ${metrics.history.length ? "" : "disabled"}>清空历史记录</button></div>
      <ul class="profile-history">${historyRows(metrics.history, filter)}</ul></section>${badges(metrics)}${preferences(state.settings, session)}`;
    root.querySelector("[data-history-filter]").value = filter;
  }
  refresh();
  Object.keys(bindings).forEach(loadBinding);

  // 局部切换和设置不重建编辑表单，保留尚未提交的输入。
  root.addEventListener("change", (event) => {
    const control = event.target;
    if (control.matches("[data-history-filter]")) {
      filter = control.value;
      root.querySelector(".profile-history").innerHTML = historyRows(metrics.history, filter);
    } else if (control.matches("[data-profile-pref]")) {
      updateSettings({ [control.dataset.profilePref]: control.value });
      ctx.onSettingsChanged?.();
    }
  });
  root.addEventListener("submit", (event) => {
    event.preventDefault();
    const patch = Object.fromEntries(new FormData(event.target));
    for (const key of Object.keys(patch)) patch[key] = patch[key].trim();
    if (!patch.nickname) { ctx.onToast?.("请填写昵称"); event.target.elements.nickname.focus(); return; }
    updateProfile(patch);
    refresh();
    ctx.onToast?.("备考档案已更新");
  });
  root.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const action = button.dataset.action, record = metrics.history[button.dataset.row];
    switch (action) {
      case "github": ctx.onOpenGitHubBind?.(); break;
      case "email":
        ctx.onOpenEmailBind?.();
        document.querySelector("#emailSettingsDialog[open]")?.addEventListener("close", () => loadBinding("email"), { once: true });
        break;
      case "logout": ctx.onLogout?.(); break;
      case "edit": case "date": {
        const form = root.querySelector(".profile-editor");
        const opening = action === "date" || form.classList.contains("hidden");
        form.classList.toggle("hidden", !opening);
        root.querySelector('[data-action="edit"]').setAttribute("aria-expanded", String(opening));
        if (opening) form.elements[action === "date" ? "examDate" : "nickname"].focus();
        break;
      }
      case "wrong": case "fav": ctx.onOpenNotebookTab(action); break;
      case "days": ctx.onOpenCheckinSubTab("days"); break;
      case "weak": await ctx.onLaunchWeakPractice(metrics.weakest?.key || "single"); break;
      case "review": ctx.onLaunchWrongReview(); break;
      case "diagnose": ctx.onAskAi(null, diagnosis(getState().profile, metrics, remaining)); break;
      case "replay": if (record?.paperId) ctx.onOpenPaper(record.paperId, "practice"); break;
      case "delete": if (record) { removeExamHistory(record.id, record.finishedAt); refresh(); } break;
      case "clear": if (window.confirm("确定清空全部成绩历史吗？此操作不会删除试卷进度或错题。")) { clearExamHistory(); refresh(); } break;
      case "ai-settings": ctx.onOpenAiSettings?.(); break;
      case "backup": ctx.onOpenBackup?.(); break;
      case "sync": {
        button.disabled = true;
        const synced = await flushSync();
        ctx.onToast?.(synced ? "存档已同步到服务端" : "服务端未同步，仅本地缓存");
        button.disabled = false;
        break;
      }
    }
  });
}
