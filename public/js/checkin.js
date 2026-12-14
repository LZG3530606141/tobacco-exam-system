import { DAILY_SCHEDULES, STUDY_MATERIALS } from "./study_materials.js";
import { getDayMaterialIds, STUDY_PHASES, STUDY_PLAN_DAYS } from "./study_plan.js";
import { flushSync, getDayCheckin, getMaterialProgress, getScheduleSlotDone, getState, markMaterialReviewed,
  saveCheckinNote, toggleCheckinDay, toggleCheckinTask, toggleScheduleSlot, updateSettings } from "./store.js";
import { askAiAboutQuestion } from "./ai.js";

export function mountCheckin({ appMain, checkinState, esc, getLocalTodayStr, getTodayPlanDay, runCheckinAction, showToast, scrollBehavior }) {
  if (!STUDY_MATERIALS.some(m => m.id === checkinState.activeMaterialId)) checkinState.activeMaterialId = STUDY_MATERIALS[0]?.id;
  /**
   * 统计 24 天冲刺打卡完成情况
   */
  function calcCheckinStats() {
    let doneDays = 0;
    let doneTasks = 0;
    let totalTasks = 0;
    STUDY_PLAN_DAYS.forEach((day) => {
      const rec = getDayCheckin(day.id);
      const completedSet = new Set(rec.completedIds || []);
      const dayDoneCnt = day.tasks.filter((t) => completedSet.has(t.id)).length;
      totalTasks += day.tasks.length;
      doneTasks += dayDoneCnt;
      if (dayDoneCnt === day.tasks.length) {
        doneDays += 1;
      }
    });
    return {
      doneDays,
      totalDays: STUDY_PLAN_DAYS.length,
      doneTasks,
      totalTasks,
      pct: totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0,
    };
  }

  /**
   * 获取当前本地 HH:MM 字符串，用于高亮当前复习时间段
   */
  function getLocalTimeHHMM() {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  }

  /**
   * 渲染带 {{重点词}} 挖空遮罩的安全 HTML
   */
  function renderClozeHtml(rawText, clozeMode) {
    const safe = esc(rawText || "");
    return safe.replace(/\{\{([^}]+)\}\}/g, (_, inner) => {
      const cls = clozeMode ? "cloze-token" : "cloze-token revealed";
      return `<span class="${cls}" title="${clozeMode ? "点击查看答案" : "点击可遮盖"}">${inner}</span>`;
    });
  }

  /**
   * 视图 1.5：一站式冲刺复习中心（今日时间规划 + 必背资料库 + 24 天打卡日历）
   */
  function renderCheckin() {
    const ckStats = calcCheckinStats();
    const todayStr = getLocalTodayStr();
    const todayPlan = getTodayPlanDay();
    const st = getState();
    const schMode = st.settings?.scheduleMode === "workday" ? "workday" : "full";
    const schedule = DAILY_SCHEDULES[schMode];
    const slotDoneSet = new Set(getScheduleSlotDone(todayStr));
    const nowHHMM = getLocalTimeHHMM();

    // 计算已掌握资料数
    const masteredMatCount = STUDY_MATERIALS.filter((m) => getMaterialProgress(m.id).mastered).length;

    const renderScheduleTab = () => {
      const schDoneCnt = schedule.slots.filter((s) => slotDoneSet.has(s.id)).length;
      return `
        <div class="card" style="margin-bottom:16px">
          <div class="section-header">
            <div>
              <h2 class="section-title">今日详细时间规划（${esc(todayPlan.dateLabel)} · ${esc(todayPlan.weekday)}）</h2>
              <p class="muted-text" style="margin:4px 0 0">${esc(schedule.desc)} · 当前时间 ${nowHHMM}</p>
            </div>
            <div class="chip-group">
              <button type="button" class="chip ${schMode === "full" ? "active" : ""}" data-sch-mode="full">全天 / 周末高效版</button>
              <button type="button" class="chip ${schMode === "workday" ? "active" : ""}" data-sch-mode="workday">工作日 / 在校精简版</button>
            </div>
          </div>
          <div class="progress-row">
            <strong style="color:var(--primary)">今日时段打卡 ${schDoneCnt} / ${schedule.slots.length}</strong>
            <div class="progress-track"><div class="progress-fill" style="width:${Math.round(
              (schDoneCnt / schedule.slots.length) * 100
            )}%"></div></div>
            <span class="muted-text">今日对应：Day ${todayPlan.dayNum} · ${esc(todayPlan.title)}</span>
          </div>
        </div>

        <div class="schedule-list">
          ${schedule.slots
            .map((slot, idx) => {
              const isDone = slotDoneSet.has(slot.id);
              const isNow = nowHHMM >= slot.start && nowHHMM <= slot.end;
              return `
                <article class="schedule-slot ${isNow ? "is-now" : ""} ${isDone ? "is-done" : ""}">
                  <div class="schedule-time-col">
                    <span class="schedule-clock">${slot.start} - ${slot.end}</span>
                    <div class="tags-row">
                      <span class="tag">${esc(slot.duration)}</span>
                      ${isNow ? `<span class="tag tag-accent">▶ 当前时段</span>` : ""}
                    </div>
                  </div>

                  <div>
                    <label class="checkin-task-label" style="font-weight:600;margin-bottom:4px">
                      <input type="checkbox" data-slot-ck="${esc(slot.id)}" ${isDone ? "checked" : ""} />
                      <span class="checkin-task-text">${esc(slot.title)}</span>
                    </label>
                    <p class="muted-text" style="margin:0 0 0 27px">${esc(slot.desc)}</p>
                  </div>

                  <div class="tags-row">
                    ${
                      slot.action
                        ? `<button type="button" class="btn ${isNow ? "btn-primary" : "btn-outline"} btn-sm" data-slot-action="${idx}">${esc(
                            slot.action.label
                          )} →</button>`
                        : `<span class="muted-text">调整状态</span>`
                    }
                  </div>
                </article>
              `;
            })
            .join("")}
        </div>
      `;
    };

    const renderMaterialsTab = () => {
      const todayMatIds = new Set(getDayMaterialIds(todayPlan.id));
      const activeMat =
        STUDY_MATERIALS.find((m) => m.id === checkinState.activeMaterialId) || STUDY_MATERIALS[0];
      const activeProg = getMaterialProgress(activeMat.id);

      return `
        <div class="materials-layout">
          <aside class="materials-sidebar">
            <div class="section-header" style="margin-bottom:4px;padding:0 4px">
              <strong>核心复习资料库</strong>
              <span class="muted-text">${masteredMatCount}/${STUDY_MATERIALS.length} 已掌握</span>
            </div>
            ${STUDY_MATERIALS.map((mat) => {
              const prog = getMaterialProgress(mat.id);
              const isTodayRec = todayMatIds.has(mat.id);
              const isActive = mat.id === activeMat.id;
              return `
                <button type="button" class="material-nav-item ${isActive ? "active" : ""}" data-select-mat="${esc(mat.id)}">
                  <strong style="font-size:13.5px">${esc(mat.title)}</strong>
                  <div class="tags-row">
                    <span class="tag tag-info">${esc(mat.tag)}</span>
                    ${isTodayRec ? `<span class="tag tag-accent">今日推荐</span>` : ""}
                    ${prog.mastered ? `<span class="tag tag-success">✓ 已掌握</span>` : ""}
                    ${prog.reviewCount > 0 ? `<span class="muted-text">复习 ${prog.reviewCount} 次</span>` : ""}
                  </div>
                </button>
              `;
            }).join("")}
          </aside>

          <section class="material-reader-card">
            <div class="section-header">
              <div>
                <div class="tags-row" style="margin-bottom:6px">
                  <span class="tag tag-primary">${esc(activeMat.tag)}</span>
                  ${todayMatIds.has(activeMat.id) ? `<span class="tag tag-accent">今日打卡配套资料</span>` : ""}
                  <span class="tag ${activeProg.mastered ? "tag-success" : ""}">
                    ${activeProg.mastered ? "✓ 已掌握" : `已复习 ${activeProg.reviewCount} 次`}
                  </span>
                </div>
                <h2 class="section-title">${esc(activeMat.title)}</h2>
                <p class="muted-text" style="margin:4px 0 0">${esc(activeMat.summary)}</p>
              </div>
            </div>

            <div class="tags-row" style="padding:10px 0;border-top:1px solid var(--border-color);border-bottom:1px solid var(--border-color)">
              <button type="button" class="btn ${checkinState.clozeMode ? "btn-accent" : "btn-outline"} btn-sm" id="toggleClozeBtn">
                ${checkinState.clozeMode ? "👁 显示全部考点词" : "🙈 开启挖空背诵自测"}
              </button>
              <button type="button" class="btn btn-primary btn-sm" id="markMatReviewedBtn">
                ✓ 读完本篇（复习 +1）
              </button>
              <button type="button" class="btn btn-outline btn-sm" id="toggleMatMasterBtn">
                ${activeProg.mastered ? "取消已掌握" : "标为已掌握"}
              </button>
              ${
                activeMat.relatedAction
                  ? `<button type="button" class="btn btn-outline btn-sm" id="matPracticeBtn">${esc(activeMat.relatedAction.label)} →</button>`
                  : ""
              }
              <button type="button" class="btn btn-ghost btn-sm" id="matAiQuizBtn">✨ 让 AI 抽背出题</button>
            </div>

            ${
              checkinState.clozeMode
                ? `<p class="muted-text" style="margin:10px 0 0">提示：已遮盖核心考点词，点击任意绿色遮罩块即可单独揭晓核对！</p>`
                : ""
            }

            ${activeMat.sections
              .map(
                (sec) => `
                <div class="material-section-block">
                  <h3>${esc(sec.heading)}</h3>
                  <ul class="material-item-list">
                    ${sec.items.map((item) => `<li>${renderClozeHtml(item, checkinState.clozeMode)}</li>`).join("")}
                  </ul>
                </div>
              `
              )
              .join("")}
          </section>
        </div>
      `;
    };

    const renderDaysTab = () => {
      const filteredDays = STUDY_PLAN_DAYS.filter((day) => {
        const rec = getDayCheckin(day.id);
        const doneSet = new Set(rec.completedIds || []);
        const isAllDone = day.tasks.every((t) => doneSet.has(t.id));
        if (checkinState.filter === "pending") return !isAllDone;
        if (["1", "2", "3", "4"].includes(checkinState.filter)) {
          return String(day.phase) === checkinState.filter;
        }
        return true;
      });

      return `
        <div class="card" style="margin-bottom:16px">
          <div class="section-header">
            <div class="chip-group">
              <button type="button" class="chip ${checkinState.filter === "all" ? "active" : ""}" data-ckfilter="all">全部 24 天</button>
              <button type="button" class="chip ${checkinState.filter === "pending" ? "active" : ""}" data-ckfilter="pending">仅看未完成</button>
              ${STUDY_PHASES.map(
                (ph) =>
                  `<button type="button" class="chip ${checkinState.filter === String(ph.id) ? "active" : ""}" data-ckfilter="${ph.id}">${esc(ph.name)} (${esc(ph.range)})</button>`
              ).join("")}
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="jumpTodayCardBtn">定位到今日（${esc(todayPlan.dateLabel)}）</button>
          </div>
        </div>

        ${
          filteredDays.length === 0
            ? `<div class="card"><p class="muted-text">当前筛选下暂无未完成任务，太棒了！</p></div>`
            : `<div class="checkin-list">
                ${filteredDays
                  .map((day) => {
                    const rec = getDayCheckin(day.id);
                    const doneSet = new Set(rec.completedIds || []);
                    const doneCnt = day.tasks.filter((t) => doneSet.has(t.id)).length;
                    const isCompleted = doneCnt === day.tasks.length;
                    const isToday = day.date === todayStr;
                    const phaseObj = STUDY_PHASES.find((p) => p.id === day.phase);
                    const matList = getDayMaterialIds(day.id)
                      .map((id) => STUDY_MATERIALS.find((m) => m.id === id))
                      .filter(Boolean);

                    return `
                      <article class="checkin-day-card ${isToday ? "is-today" : ""} ${
                      isCompleted ? "is-completed" : ""
                    }" id="checkin_${esc(day.id)}">
                        <div class="section-header" style="margin-bottom:6px">
                          <div class="tags-row">
                            <strong style="font-size:16px">Day ${String(day.dayNum).padStart(2, "0")} · ${esc(
                      day.dateLabel
                    )}（${esc(day.weekday)}）</strong>
                            <span class="tag tag-primary">${esc(day.title)}</span>
                            ${isToday ? `<span class="tag tag-accent">★ 今日任务</span>` : ""}
                            ${
                              isCompleted
                                ? `<span class="tag tag-success">✓ 已完成打卡</span>`
                                : `<span class="tag">${doneCnt}/${day.tasks.length} 项</span>`
                            }
                            <span class="muted-text">${esc(phaseObj?.name || "")} · ${esc(day.durationHint)}</span>
                          </div>
                          <button type="button" class="btn ${
                            isCompleted ? "btn-ghost" : "btn-outline"
                          } btn-sm" data-toggle-day="${esc(day.id)}">
                            ${isCompleted ? "撤销今日打卡" : "一键完成本日"}
                          </button>
                        </div>

                        <div class="tags-row" style="margin-bottom:8px">
                          <span class="muted-text">配套复习资料：</span>
                          ${matList
                            .map(
                              (m) =>
                                `<button type="button" class="btn btn-ghost btn-sm" data-goto-mat="${esc(
                                  m.id
                                )}">📖 ${esc(m.title.replace(/^\d+\.\s*/, ""))}</button>`
                            )
                            .join("")}
                        </div>

                        <div class="checkin-task-list">
                          ${day.tasks
                            .map((t, tIdx) => {
                              const checked = doneSet.has(t.id);
                              return `
                                <div class="checkin-task-row ${checked ? "done" : ""}">
                                  <label class="checkin-task-label">
                                    <input type="checkbox" data-ck-day="${esc(day.id)}" data-ck-task="${esc(t.id)}" ${
                                checked ? "checked" : ""
                              } />
                                    <span class="checkin-task-text">${esc(t.text)}</span>
                                  </label>
                                  ${
                                    t.action
                                      ? `<button type="button" class="btn btn-primary btn-sm" data-ck-action="${esc(
                                          day.id
                                        )}:${tIdx}">${esc(t.action.label)} →</button>`
                                      : ""
                                  }
                                </div>
                              `;
                            })
                            .join("")}
                        </div>

                        ${
                          day.notesDigest?.length
                            ? `
                              <details class="checkin-digest" ${isToday ? "open" : ""}>
                                <summary>📌 本日必背要点速览（${day.notesDigest.length} 条）</summary>
                                <ul>
                                  ${day.notesDigest.map((line) => `<li>${esc(line)}</li>`).join("")}
                                </ul>
                              </details>
                            `
                            : ""
                        }

                        <div class="note-editor" style="margin-top:10px;padding-top:10px">
                          <textarea class="note-textarea" style="min-height:54px" data-ck-note="${esc(
                            day.id
                          )}" placeholder="记录今日刷题心得、耗时感受或易错考点...">${esc(rec.note || "")}</textarea>
                        </div>
                      </article>
                    `;
                  })
                  .join("")}
              </div>`
        }
      `;
    };

    appMain.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="page-header">
          <div>
            <h1 class="section-title">一站式冲刺打卡与复习中心（12月2日 – 12月25日）</h1>
            <p class="muted-text" style="margin:4px 0 0">
              按每日作息时间表执行 · 必背资料库支持挖空自测 · 24 天日历直达刷题与 AI 抽背
            </p>
          </div>
          <div class="progress-row" style="min-width:260px">
            <strong style="color:var(--primary)">24天总进度 ${ckStats.doneDays}/${ckStats.totalDays}</strong>
            <div class="progress-track"><div class="progress-fill" style="width:${ckStats.pct}%"></div></div>
            <span class="muted-text">${ckStats.pct}%</span>
          </div>
        </div>

        <div class="segmented-tabs">
          <button type="button" class="tab-btn ${checkinState.subTab === "schedule" ? "active" : ""}" data-ck-subtab="schedule">
            ⏰ 今日时间规划 (${slotDoneSet.size}/${schedule.slots.length})
          </button>
          <button type="button" class="tab-btn ${checkinState.subTab === "materials" ? "active" : ""}" data-ck-subtab="materials">
            📚 必背复习资料库 (${masteredMatCount}/${STUDY_MATERIALS.length} 已掌握)
          </button>
          <button type="button" class="tab-btn ${checkinState.subTab === "days" ? "active" : ""}" data-ck-subtab="days">
            📅 24 天冲刺日历 (${ckStats.doneDays}/24 天)
          </button>
        </div>
      </div>

      ${
        checkinState.subTab === "schedule"
          ? renderScheduleTab()
          : checkinState.subTab === "materials"
          ? renderMaterialsTab()
          : renderDaysTab()
      }
    `;

    // 子 Tab 切换
    appMain.querySelectorAll("[data-ck-subtab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        checkinState.subTab = btn.dataset.ckSubtab;
        renderCheckin();
      });
    });

    // 时间规划Tab事件
    appMain.querySelectorAll("[data-sch-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        updateSettings({ scheduleMode: btn.dataset.schMode });
        renderCheckin();
      });
    });
    appMain.querySelectorAll("[data-slot-ck]").forEach((cb) => {
      cb.addEventListener("change", () => {
        toggleScheduleSlot(todayStr, cb.dataset.slotCk);
        renderCheckin();
      });
    });
    appMain.querySelectorAll("[data-slot-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const slot = schedule.slots[Number(btn.dataset.slotAction)];
        if (slot?.action) runCheckinAction(slot.action);
      });
    });

    // 必背资料库Tab事件
    appMain.querySelectorAll("[data-select-mat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        checkinState.activeMaterialId = btn.dataset.selectMat;
        renderCheckin();
      });
    });
    appMain.querySelector("#toggleClozeBtn")?.addEventListener("click", () => {
      checkinState.clozeMode = !checkinState.clozeMode;
      renderCheckin();
    });
    appMain.querySelectorAll(".cloze-token").forEach((el) => {
      el.addEventListener("click", () => el.classList.toggle("revealed"));
    });
    appMain.querySelector("#markMatReviewedBtn")?.addEventListener("click", () => {
      const res = markMaterialReviewed(checkinState.activeMaterialId, false);
      showToast(`已打卡！本专题累计复习 ${res.reviewCount} 次`);
      renderCheckin();
    });
    appMain.querySelector("#toggleMatMasterBtn")?.addEventListener("click", () => {
      const res = markMaterialReviewed(checkinState.activeMaterialId, true);
      showToast(res.mastered ? "已标为掌握" : "已取消掌握标记");
      renderCheckin();
    });
    appMain.querySelector("#matPracticeBtn")?.addEventListener("click", () => {
      const activeMat = STUDY_MATERIALS.find((m) => m.id === checkinState.activeMaterialId);
      if (activeMat?.relatedAction) runCheckinAction(activeMat.relatedAction);
    });
    appMain.querySelector("#matAiQuizBtn")?.addEventListener("click", () => {
      const activeMat = STUDY_MATERIALS.find((m) => m.id === checkinState.activeMaterialId);
      if (activeMat?.aiQuizPrompt) askAiAboutQuestion(null, activeMat.aiQuizPrompt);
    });

    // 24天日历Tab事件
    appMain.querySelectorAll("[data-ckfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        checkinState.filter = btn.dataset.ckfilter;
        renderCheckin();
      });
    });
    appMain.querySelector("#jumpTodayCardBtn")?.addEventListener("click", () => {
      const el = document.getElementById(`checkin_${todayPlan.id}`);
      if (el) {
        el.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
      } else {
        checkinState.filter = "all";
        renderCheckin();
        document.getElementById(`checkin_${todayPlan.id}`)?.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
      }
    });
    appMain.querySelectorAll("[data-goto-mat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        checkinState.subTab = "materials";
        checkinState.activeMaterialId = btn.dataset.gotoMat;
        renderCheckin();
        window.scrollTo({ top: 0, behavior: scrollBehavior() });
      });
    });
    appMain.querySelectorAll("[data-ck-day]").forEach((cb) => {
      cb.addEventListener("change", () => {
        toggleCheckinTask(cb.dataset.ckDay, cb.dataset.ckTask);
        renderCheckin();
      });
    });
    appMain.querySelectorAll("[data-toggle-day]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const day = STUDY_PLAN_DAYS.find((d) => d.id === btn.dataset.toggleDay);
        if (!day) return;
        const done = toggleCheckinDay(
          day.id,
          day.tasks.map((t) => t.id)
        );
        showToast(done ? `已完成 Day ${day.dayNum} 全部打卡！` : `已重置 Day ${day.dayNum} 打卡`);
        renderCheckin();
      });
    });
    appMain.querySelectorAll("[data-ck-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [dayId, idxStr] = btn.dataset.ckAction.split(":");
        const day = STUDY_PLAN_DAYS.find((d) => d.id === dayId);
        const task = day?.tasks[Number(idxStr)];
        if (task?.action) runCheckinAction(task.action);
      });
    });
    appMain.querySelectorAll("[data-ck-note]").forEach((ta) => {
      ta.addEventListener("change", async () => {
        saveCheckinNote(ta.dataset.ckNote, ta.value);
        showToast(await flushSync() ? "当日打卡心得已保存" : "同步失败，心得仅保留在本机");
      });
    });
  }
  renderCheckin();
}
