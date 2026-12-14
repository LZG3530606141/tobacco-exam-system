import { loadBanks } from "./api.js";
import { buildQuestionSnapshot, getQuestionKey, isFavorite, toggleFavorite } from "./store.js";
import { askAiAboutQuestion } from "./ai.js";

// 搜题页状态（支持结果多维分类与一键背题/测试）
const searchState = {
  query: "",
  type: "all",
  subType: "all",
  topic: "all",
  year: "all",
  region: "all",
  hideAnswers: false,
  testLimit: "all",
  page: 1,
  results: [],
  hasSearched: false,
};

let facets;
export function mountSearch({ appMain, TYPE_LABELS, esc, imgSrc, openCustomExam, openLightbox, openPaperExam,
  renderErrorStateCard, showToast, shuffle, scrollBehavior, isCurrent }, action) {
  /**
   * 在纯文本中高亮关键词（先转义 HTML 再包裹高亮标签）
   */
  function highlightText(text, keyword) {
    const safe = esc(text);
    const kw = (keyword || "").trim();
    if (!kw) return safe;
    const escapedKw = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return safe.replace(new RegExp(escapedKw, "gi"), (m) => `<mark class="highlight">${m}</mark>`);
  }

  /**
   * 对搜到的题目进行智能考点领域分类
   */
  function classifySearchTopic(q) {
    const hay = `${q.stem || ""} ${(q.analysis || "").slice(0, 180)} ${q.material?.text?.slice(0, 180) || ""}`;
    if (/烟草专卖|中国烟草|两个至上|卷烟|雪茄烟|烟叶|滤嘴棒|复烤烟叶|烟草公司|中烟/.test(hay)) {
      return "烟草行业与专卖法";
    }
    if (q.type === "material" && /增长|比重|百分点|同比|环比|顺差|逆差|亿元|万元|占比/.test(hay)) {
      return "资料分析";
    }
    if (/马克思|辩证法|唯物|哲学|矛盾|习近平|新时代|二十大|十九大|党章|党史|中国式现代化|新质生产力/.test(hay)) {
      return "政治与时政";
    }
    if (/宪法|民法典|刑法|行政处罚|行政许可|行政复议|行政诉讼|劳动合同|劳动法|物权|反不正当竞争/.test(hay)) {
      return "法律常识";
    }
    if (/公文|通知|通报|请示|报告|批复|函|纪要|发文字号|通货膨胀|财政政策|货币政策|CPI|GDP|恩格尔|基尼|管理学/.test(hay)) {
      return "经济管理与公文";
    }
    if (/填入|依次填入|最恰当|语病|歧义|标点|注音|错别字|这段话|文段|主旨|意在说明|排序/.test(hay)) {
      return "言语理解";
    }
    if (/图形|问号处|定义|类比|之于|加强论证|削弱论证|质疑|真假推理|翻译推理|前提|可以推出/.test(hay)) {
      return "判断推理";
    }
    if (/数列|概率|排列|组合|工程|行程|利润|折扣|容斥|多少元|多少人|多少岁|多少天/.test(hay)) {
      return "数量关系";
    }
    return "人文科技与综合";
  }

  /**
   * 视图 5：全库搜题（含结果智能分类 + 一键背题/刷题/模拟测试）
   */
  async function executeSearch(kw, typeFilter) {
    const startSearch = () => {
      searchState.query = kw;
      searchState.type = typeFilter;
      searchState.subType = "all";
      searchState.topic = "all";
      searchState.year = "all";
      searchState.region = "all";
      searchState.page = 1;
    };

    const trimmed = kw.trim().toLowerCase();
    if (!trimmed) {
      startSearch();
      searchState.results = [];
      searchState.hasSearched = false;
      renderSearch();
      return;
    }

    appMain.innerHTML = `<div class="loading-screen"><div class="spinner"></div><p>正在检索去重真题…</p></div>`;
    try {
      const typesToLoad =
        typeFilter === "all" ? ["single", "multi", "judge", "material", "subjective"] : [typeFilter];
      const pool = await loadBanks(typesToLoad, (q) => {
          const hay = [
            q.stem || "",
            (q.options || []).map((o) => `${o.key}.${o.text}`).join(" "),
            q.analysis || "",
            q.material?.text || "",
          ]
            .join("\n")
            .toLowerCase();
          return hay.includes(trimmed);
      });
      if (!isCurrent()) return;
      startSearch();
      searchState.results = pool.map((q) => ({ ...q, _topic: classifySearchTopic(q) }));
      searchState.hasSearched = true;
      renderSearch();
    } catch (err) {
      if (!isCurrent()) return;
      renderErrorStateCard({ title: "题库加载失败", detail: err.message, onRetry: () => executeSearch(kw, typeFilter), backLabel: "返回搜题", onBack: renderSearch });
    }
  }

  function renderSearch() {
    const allResults = searchState.results || [];

    // 统计当前搜题全集中的各维度分类数量
    if (facets?.results !== allResults) {
      const typeCounts = {};
      const topicCounts = {};
      const yearsSet = new Set();
      const regionsSet = new Set();

      allResults.forEach((q) => {
        typeCounts[q.type] = (typeCounts[q.type] || 0) + 1;
        const tp = q._topic || "人文科技与综合";
        topicCounts[tp] = (topicCounts[tp] || 0) + 1;
        for (const source of [q, ...(q.sources || [])]) {
          if (source.year) yearsSet.add(source.year);
          if (source.region) regionsSet.add(source.region);
        }
      });

      const sortedTopics = Object.entries(topicCounts).sort((a, b) => b[1] - a[1]);
      const sortedYears = [...yearsSet].sort((a, b) => b - a);
      const sortedRegions = [...regionsSet].sort((a, b) => a.localeCompare(b, "zh-CN"));
      facets = { results: allResults, typeCounts, sortedTopics, sortedYears, sortedRegions };
    }
    const { typeCounts, sortedTopics, sortedYears, sortedRegions } = facets;

    // 应用结果内二次分类筛选
    const filtered = allResults.filter((q) => {
      if (searchState.subType !== "all" && q.type !== searchState.subType) return false;
      if (searchState.topic !== "all" && (q._topic || "人文科技与综合") !== searchState.topic) return false;
      return [q, ...(q.sources || [])].some(source =>
        (searchState.year === "all" || String(source.year) === searchState.year) &&
        (searchState.region === "all" || source.region === searchState.region));
    });

    const pageSize = 20;
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    if (searchState.page > totalPages) searchState.page = totalPages;
    const start = (searchState.page - 1) * pageSize;
    const slice = filtered.slice(start, start + pageSize);

    const quickTags = [
      "烟草专卖",
      "语病",
      "图形",
      "削弱论证",
      "马克思主义",
      "民法典",
      "公文",
      "乡村振兴",
    ];

    appMain.innerHTML = `
      <div class="card" style="margin-bottom:16px">
        <div class="page-header">
          <h1 class="section-title">全库真题检索与分类背测</h1>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <input type="search" class="input" id="globalSearchInput" style="flex:1;min-width:240px"
            placeholder="输入题目关键字、考点词、法条或烟草常识（按 Enter 搜索）..." value="${esc(searchState.query)}" />
          <select class="select" id="searchTypeSelect" style="width:160px">
            <option value="all" ${searchState.type === "all" ? "selected" : ""}>全部题型</option>
            ${Object.entries(TYPE_LABELS)
              .map(
                ([t, lbl]) =>
                  `<option value="${t}" ${searchState.type === t ? "selected" : ""}>${lbl}</option>`
              )
              .join("")}
          </select>
          <button type="button" class="btn btn-primary" id="runSearchBtn">立即搜索</button>
        </div>
        <div class="tags-row" style="margin-top:10px;align-items:center">
          <span class="muted-text">高频快搜：</span>
          ${quickTags
            .map(
              (qt) =>
                `<button type="button" class="ai-quick-chip" data-quick-search="${esc(qt)}">${esc(qt)}</button>`
            )
            .join("")}
        </div>
      </div>

      ${
        !searchState.hasSearched
          ? `<div class="card"><p class="muted-text">支持检索题干、选项、背景材料与参考解析。搜到结果后可按<strong>题型 / 考点领域 / 年份 / 地区</strong>自动分类，并一键进入<strong>背题模式、刷题练习或模拟测试</strong>。</p></div>`
          : allResults.length === 0
          ? `<div class="state-card"><p class="muted-text">未找到包含“${esc(searchState.query)}”的真题。</p></div>`
          : `
            <div class="card search-classify-panel">
              <div class="search-filter-row">
                <span class="search-filter-label">按题型分类：</span>
                <div class="chip-group">
                  <button type="button" class="chip ${searchState.subType === "all" ? "active" : ""}" data-s-subtype="all">全部 (${allResults.length})</button>
                  ${Object.entries(TYPE_LABELS)
                    .filter(([t]) => typeCounts[t])
                    .map(
                      ([t, lbl]) =>
                        `<button type="button" class="chip ${searchState.subType === t ? "active" : ""}" data-s-subtype="${t}">${lbl} (${typeCounts[t]})</button>`
                    )
                    .join("")}
                </div>
              </div>

              <div class="search-filter-row">
                <span class="search-filter-label">按考点领域：</span>
                <div class="chip-group">
                  <button type="button" class="chip ${searchState.topic === "all" ? "active" : ""}" data-s-topic="all">全部领域</button>
                  ${sortedTopics
                    .map(
                      ([tp, cnt]) =>
                        `<button type="button" class="chip ${searchState.topic === tp ? "active" : ""}" data-s-topic="${esc(tp)}">${esc(tp)} (${cnt})</button>`
                    )
                    .join("")}
                </div>
              </div>

              <div class="search-action-bar">
                <div class="tags-row">
                  <select class="select" id="searchYearFilter" style="width:130px">
                    <option value="all">全部年份</option>
                    ${sortedYears
                      .map((y) => `<option value="${y}" ${searchState.year === String(y) ? "selected" : ""}>${y} 年</option>`)
                      .join("")}
                  </select>
                  <select class="select" id="searchRegionFilter" style="width:140px">
                    <option value="all">全部地区</option>
                    ${sortedRegions
                      .map((r) => `<option value="${esc(r)}" ${searchState.region === r ? "selected" : ""}>${esc(r)}</option>`)
                      .join("")}
                  </select>
                  <select class="select" id="searchLimitSelect" style="width:150px" title="进入背题或测试时抽取题数">
                    <option value="all" ${searchState.testLimit === "all" ? "selected" : ""}>全部当前 (${filtered.length}题)</option>
                    <option value="20" ${searchState.testLimit === "20" ? "selected" : ""}>随机抽 20 题</option>
                    <option value="50" ${searchState.testLimit === "50" ? "selected" : ""}>随机抽 50 题</option>
                    <option value="100" ${searchState.testLimit === "100" ? "selected" : ""}>随机抽 100 题</option>
                  </select>
                </div>

                <div class="tags-row">
                  <button type="button" class="btn btn-outline btn-sm" id="toggleSearchAnsBtn">
                    ${searchState.hideAnswers ? "👁 显示列表答案" : "🙈 隐藏答案自测"}
                  </button>
                  <button type="button" class="btn btn-primary btn-sm" id="searchReciteBtn" ${filtered.length === 0 ? "disabled" : ""}>
                    📖 一键背题 (${filtered.length})
                  </button>
                  <button type="button" class="btn btn-accent btn-sm" id="searchPracticeBtn" ${filtered.length === 0 ? "disabled" : ""}>
                    ✏️ 刷题练习
                  </button>
                  <button type="button" class="btn btn-outline btn-sm" id="searchMockBtn" ${filtered.length === 0 ? "disabled" : ""}>
                    ⏱ 模拟测试
                  </button>
                </div>
              </div>
            </div>

            <p class="muted-text" style="margin:12px 0">
              当前分类共命中 <strong>${filtered.length}</strong> 道真题（总匹配 ${allResults.length} 道）：
            </p>

            ${
              filtered.length === 0
                ? `<div class="state-card"><p class="muted-text">当前分类筛选下暂无题目，请放宽上方年份、地区或领域条件。</p></div>`
                : slice
                    .map((q, idx) => {
                      const realIdx = start + idx;
                      const key = getQuestionKey(q, q.material);
                      const fav = isFavorite(key);
                      return `
                        <article class="list-item-card">
                          <div class="q-top-bar">
                            <div class="tags-row">
                              <strong>#${realIdx + 1}</strong>
                              <span class="tag tag-info">${TYPE_LABELS[q.type] || q.type}</span>
                              <span class="tag tag-accent">${esc(q._topic || "综合")}</span>
                              ${(q.sources || [])
                                .slice(0, 2)
                                .map(
                                  (s) =>
                                    `<button type="button" class="tag tag-primary" style="border:none;cursor:pointer" data-goto-paper="${esc(s.paperId)}">${esc(s.title)}</button>`
                                )
                                .join("")}
                            </div>
                            <div class="tags-row">
                              <button type="button" class="btn btn-outline btn-sm" data-search-ai="${realIdx}">✨ 问 AI</button>
                              <button type="button" class="btn btn-ghost btn-sm" data-search-fav="${realIdx}">
                                ${fav ? "♥ 已收藏" : "♡ 收藏"}
                              </button>
                            </div>
                          </div>
                          ${
                            q.material
                              ? `<details style="margin-bottom:8px"><summary class="muted-text" style="cursor:pointer">查看背景材料</summary><div class="analysis-box"><div class="analysis-text">${highlightText(q.material.text, searchState.query)}</div>${
                                  q.material.images?.length
                                    ? `<div class="q-images">${q.material.images
                                        .map((s) => `<img loading="lazy" decoding="async" class="q-img" src="${esc(imgSrc(s))}" />`)
                                        .join("")}</div>`
                                    : ""
                                }</div></details>`
                              : ""
                          }
                          <div class="q-stem" style="margin-bottom:10px">${highlightText(q.stem || "（附图题）", searchState.query)}</div>
                          ${
                            q.stemImages?.length
                              ? `<div class="q-images">${q.stemImages
                                  .map((s) => `<img loading="lazy" decoding="async" class="q-img" src="${esc(imgSrc(s))}" />`)
                                  .join("")}</div>`
                              : ""
                          }
                          ${
                            q.options?.length
                              ? `<div style="margin-bottom:10px">${q.options
                                  .map(
                                    (o) =>
                                      `<div style="margin:4px 0"><strong>${esc(o.key)}.</strong> ${highlightText(o.text, searchState.query)}${
                                        o.images?.length
                                          ? `<div class="q-images">${o.images
                                              .map((s) => `<img loading="lazy" decoding="async" class="q-img" src="${esc(imgSrc(s))}" />`)
                                              .join("")}</div>`
                                          : ""
                                      }</div>`
                                  )
                                  .join("")}</div>`
                              : ""
                          }
                          ${
                            searchState.hideAnswers
                              ? `
                                <details style="margin-top:8px">
                                  <summary class="btn btn-ghost btn-sm" style="display:inline-flex">查看本题答案与解析</summary>
                                  <div class="analysis-box" style="margin-top:8px">
                                    <div class="analysis-ans-row">
                                      <span>参考答案：<strong>${esc((q.answer || []).join(", ") || "见解析")}</strong></span>
                                    </div>
                                    ${
                                      q.analysis
                                        ? `<div class="analysis-text">${highlightText(q.analysis, searchState.query)}</div>`
                                        : q.analysisImages?.length
                                        ? ""
                                        : `<div class="analysis-text">暂无解析</div>`
                                    }
                                    ${
                                      q.analysisImages?.length
                                        ? `<div class="q-images">${q.analysisImages
                                            .map((s) => `<img loading="lazy" decoding="async" class="q-img" src="${esc(imgSrc(s))}" />`)
                                            .join("")}</div>`
                                        : ""
                                    }
                                  </div>
                                </details>
                              `
                              : `
                                <div class="analysis-box">
                                  <div class="analysis-ans-row">
                                    <span>参考答案：<strong>${esc((q.answer || []).join(", ") || "见解析")}</strong></span>
                                  </div>
                                  ${
                                    q.analysis
                                      ? `<div class="analysis-text">${highlightText(q.analysis, searchState.query)}</div>`
                                      : q.analysisImages?.length
                                      ? ""
                                      : `<div class="analysis-text">暂无解析</div>`
                                  }
                                  ${
                                    q.analysisImages?.length
                                      ? `<div class="q-images">${q.analysisImages
                                          .map((s) => `<img loading="lazy" decoding="async" class="q-img" src="${esc(imgSrc(s))}" />`)
                                          .join("")}</div>`
                                      : ""
                                  }
                                </div>
                              `
                          }
                        </article>
                      `;
                    })
                    .join("")
            }
            ${
              totalPages > 1
                ? `
                  <div class="pagination">
                    <button type="button" class="btn btn-outline btn-sm" id="sPrevBtn" ${searchState.page <= 1 ? "disabled" : ""}>上一页</button>
                    <span class="muted-text">第 ${searchState.page} / ${totalPages} 页</span>
                    <button type="button" class="btn btn-outline btn-sm" id="sNextBtn" ${searchState.page >= totalPages ? "disabled" : ""}>下一页</button>
                  </div>
                `
                : ""
            }
          `
      }
    `;

    const trigger = () => {
      const kw = appMain.querySelector("#globalSearchInput").value;
      const tp = appMain.querySelector("#searchTypeSelect").value;
      executeSearch(kw, tp);
    };
    appMain.querySelector("#runSearchBtn")?.addEventListener("click", trigger);
    appMain.querySelector("#globalSearchInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") trigger();
    });
    appMain.querySelectorAll("[data-quick-search]").forEach((btn) => {
      btn.addEventListener("click", () => {
        executeSearch(btn.dataset.quickSearch, searchState.type);
      });
    });

    // 结果二次分类筛选事件
    appMain.querySelectorAll("[data-s-subtype]").forEach((btn) => {
      btn.addEventListener("click", () => {
        searchState.subType = btn.dataset.sSubtype;
        searchState.page = 1;
        renderSearch();
      });
    });
    appMain.querySelectorAll("[data-s-topic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        searchState.topic = btn.dataset.sTopic;
        searchState.page = 1;
        renderSearch();
      });
    });
    appMain.querySelector("#searchYearFilter")?.addEventListener("change", (e) => {
      searchState.year = e.target.value;
      searchState.page = 1;
      renderSearch();
    });
    appMain.querySelector("#searchRegionFilter")?.addEventListener("change", (e) => {
      searchState.region = e.target.value;
      searchState.page = 1;
      renderSearch();
    });
    appMain.querySelector("#searchLimitSelect")?.addEventListener("change", (e) => {
      searchState.testLimit = e.target.value;
    });
    appMain.querySelector("#toggleSearchAnsBtn")?.addEventListener("click", () => {
      searchState.hideAnswers = !searchState.hideAnswers;
      renderSearch();
    });

    // 一键将当前分类后的搜题结果送入 背题 / 刷题 / 模拟测试
    const launchFromSearch = (mode) => {
      if (!filtered.length) {
        showToast("当前分类下没有题目");
        return;
      }
      const limitVal = searchState.testLimit;
      let picked = filtered;
      if (limitVal !== "all") {
        const lim = Number(limitVal) || 20;
        picked = shuffle(filtered).slice(0, lim);
      } else if (mode === "mock") {
        picked = shuffle(filtered);
      }

      const topicLabel = searchState.topic !== "all" ? `-${searchState.topic}` : "";
      const modeLabel = mode === "recite" ? "背题" : mode === "mock" ? "测试" : "练习";
      openCustomExam({
        sessionId: `search_${mode}_${Date.now()}`,
        title: `搜题「${searchState.query}」${topicLabel} ${modeLabel} (${picked.length}题)`,
        mode,
        timeLimitMinutes: Math.max(10, Math.round(picked.length * 1.2)),
        questions: picked,
      });
    };

    appMain.querySelector("#searchReciteBtn")?.addEventListener("click", () => launchFromSearch("recite"));
    appMain.querySelector("#searchPracticeBtn")?.addEventListener("click", () => launchFromSearch("practice"));
    appMain.querySelector("#searchMockBtn")?.addEventListener("click", () => launchFromSearch("mock"));

    appMain.querySelectorAll("[data-goto-paper]").forEach((btn) => {
      btn.addEventListener("click", () => openPaperExam(btn.dataset.gotoPaper, "practice"));
    });
    appMain.querySelectorAll("[data-search-fav]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const q = filtered[Number(btn.dataset.searchFav)];
        if (!q) return;
        const snap = buildQuestionSnapshot(q, q.material, q.sources?.[0]?.title || "", q.sources?.[0]?.paperId || "");
        const added = toggleFavorite(snap);
        showToast(added ? "已加入收藏夹" : "已取消收藏");
        btn.textContent = added ? "♥ 已收藏" : "♡ 收藏";
      });
    });
    appMain.querySelectorAll("[data-search-ai]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const q = filtered[Number(btn.dataset.searchAi)];
        if (!q) return;
        const snap = buildQuestionSnapshot(q, q.material, q.sources?.[0]?.title || "", q.sources?.[0]?.paperId || "");
        askAiAboutQuestion(
          { snapshot: snap, userAnswer: [], userText: "", spoilAnswer: !searchState.hideAnswers },
          searchState.hideAnswers
            ? "我正在做自测，请先给我解题思路，不要直接说出正确答案字母。"
            : "请详细讲解这道题的解题思路与各个选项的辨析。"
        );
      });
    });
    appMain.querySelector("#sPrevBtn")?.addEventListener("click", () => {
      searchState.page -= 1;
      renderSearch();
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
    });
    appMain.querySelector("#sNextBtn")?.addEventListener("click", () => {
      searchState.page += 1;
      renderSearch();
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
    });
    appMain.querySelectorAll(".q-img").forEach((img) => {
      img.addEventListener("click", () => openLightbox(img.getAttribute("src")));
    });
  }
  if (action) executeSearch(action.query || "", action.qType || "all");
  else renderSearch();
}
