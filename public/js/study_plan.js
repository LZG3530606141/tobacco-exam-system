/**
 * 24 天烟草招聘考试冲刺打卡任务与每日核心速记内容 (2026-12-02 至 2026-12-25)
 * 每条任务支持直接联动系统内置真题库、专项组卷、全库搜题、错题重刷与 AI 助教。
 */

export const STUDY_PHASES = [
  { id: 1, name: "第一阶段：摸底定基与行测通刷", range: "12/02 - 12/09" },
  { id: 2, name: "第二阶段：公基法规与主观专业突破", range: "12/10 - 12/17" },
  { id: 3, name: "第三阶段：高频扫盲与套卷提速", range: "12/18 - 12/22" },
  { id: 4, name: "第四阶段：考前最后3天保稳冲刺", range: "12/23 - 12/25" },
];

export const STUDY_PLAN_DAYS = [
  {
    id: "day01",
    dayNum: 1,
    date: "2026-12-02",
    dateLabel: "12月02日",
    weekday: "周三",
    phase: 1,
    title: "摸底建档与薄弱点定位",
    durationHint: "约 2 小时",
    tasks: [
      {
        id: "d01_t1",
        text: "在「历年真题库」选 1 套 2024 目标省份或中烟工业真题，用模拟考试模式限时作答",
        action: { type: "papers", label: "前往选卷 (2024)", year: "2024" },
      },
      {
        id: "d01_t2",
        text: "交卷查看评估报告各题型正确率，定位最失分的 2 个模块",
      },
      {
        id: "d01_t3",
        text: "挑选最困惑的 5~10 道错题点击「✨ 问 AI 精讲」，并将关键思路存入本题笔记",
      },
    ],
    notesDigest: [
      "考情基准：真题库去重 5,436 题中，单选题（77.3%）+ 材料分析题（13.0%）合计占比超 90%，是笔试过线核心。",
      "使用技巧：模考中途有事离开可点击左上角「暂存 / 退出」，作答进度与剩余倒计时会自动保存。",
    ],
  },
  {
    id: "day02",
    dayNum: 2,
    date: "2026-12-03",
    dateLabel: "12月03日",
    weekday: "周四",
    phase: 1,
    title: "资料分析核心公式与速算",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d02_t1",
        text: "专刷 20 道「材料分析题」（利用考场左侧固定材料面板对照找数）",
        action: {
          type: "practice",
          label: "刷材料分析 20 题",
          types: ["material"],
          count: 20,
          mode: "practice",
          title: "Day02 资料分析专项 (20题)",
        },
      },
      {
        id: "d02_t2",
        text: "默写并掌握现期比重、基期量、基期比重与增长率 4 个必考公式",
      },
      {
        id: "d02_t3",
        text: "整理今日 20 题中的所有计算粗心点与单位陷阱",
        action: { type: "notebook", label: "查看错题本", tab: "wrong" },
      },
    ],
    notesDigest: [
      "高频统计：资料分析占材料题库 68%（480/706 题），最高频依次为现期比重、现期倍数、基期计算、基期比重、增长率。",
      "核心公式：基期量 = 现期量 / (1 + r)；基期比重 = (A / B) × [(1 + b) / (1 + a)]；若部分增速 a > 整体增速 b，现期比重上升。",
      "避坑提醒：注意题目年份（现期 vs 基期）、单位（亿元 vs 万元 / % vs 百分点）及最后一问综合判断优先倒查 C、D 项。",
    ],
  },
  {
    id: "day03",
    dayNum: 3,
    date: "2026-12-04",
    dateLabel: "12月04日",
    weekday: "周五",
    phase: 1,
    title: "言语理解：选词填空与片段主旨",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d03_t1",
        text: "专项抽取 40 道单选题，重点训练逻辑填空语境对应与片段阅读主旨归纳",
        action: {
          type: "practice",
          label: "刷单选题 40 题",
          types: ["single"],
          count: 40,
          mode: "practice",
          title: "Day03 单选强化训练 (40题)",
        },
      },
      {
        id: "d03_t2",
        text: "遇到“最恰当 / 意在说明 / 不正确”题干养成画圈习惯，统计选非题失误率",
      },
      {
        id: "d03_t3",
        text: "把辨析不清的近义成语用 AI 助教对比记忆",
        action: {
          type: "ai",
          label: "让 AI 总结高频易混成语",
          prompt: "请总结烟草招聘考试言语理解中最常考的10组高频近义易混成语（如原形/原型、停滞/停止、启事/启示等）及区分口诀。",
        },
      },
    ],
    notesDigest: [
      "片段阅读抓重点词：转折词（但是、然而、其实）、因果词（因此、故而、可见）、对策词（应当、亟需、必须）后面往往是主旨。",
      "选非题红线：全库解析显式标记「选非题」达 290+ 次！遇到“不正确的是 / 错误的是 / 没有”务必先把“不/错”标红心理提示。",
    ],
  },
  {
    id: "day04",
    dayNum: 4,
    date: "2026-12-05",
    dateLabel: "12月05日",
    weekday: "周六",
    phase: 1,
    title: "语病歧义专项 + 《烟草专卖法》精背",
    durationHint: "约 2.5 小时",
    tasks: [
      {
        id: "d04_t1",
        text: "全库搜索「语病」与「歧义」各刷 15 题（重点覆盖广东/辽宁/广西联考高频题型）",
        action: { type: "search", label: "搜题：语病", query: "语病", qType: "single" },
      },
      {
        id: "d04_t2",
        text: "全库搜索「标点」与「注音」刷 10 题，掌握书名号/引号并列与常见多音字",
        action: { type: "search", label: "搜题：标点", query: "标点", qType: "single" },
      },
      {
        id: "d04_t3",
        text: "背诵下方《中华人民共和国烟草专卖法》及行业核心价值观必考点",
      },
    ],
    notesDigest: [
      "《烟草专卖法》核心时间：1991年6月29日通过，1992年1月1日起施行。",
      "9 种烟草专卖品：卷烟、雪茄烟、烟丝、复烤烟叶、烟叶、卷烟纸、滤嘴棒、烟用丝束、烟草专用机械（前5种中的前4种为烟草制品）。",
      "三类专卖许可证：生产企业许可证、批发企业许可证、零售许可证。行业共同价值观：「国家利益至上、消费者利益至上」（两个至上）。",
    ],
  },
  {
    id: "day05",
    dayNum: 5,
    date: "2026-12-06",
    dateLabel: "12月06日",
    weekday: "周日",
    phase: 1,
    title: "周末全真标准模考 #1 + 错题沉淀",
    durationHint: "约 3 小时",
    tasks: [
      {
        id: "d05_t1",
        text: "完成 1 次「全真标准模考（100 题 / 120 分钟）」，全真闭卷提交出分",
        action: { type: "quick", label: "开始标准模考 (100题)", kind: "std100" },
      },
      {
        id: "d05_t2",
        text: "对照评估报告逐题复盘全部错题，重点看耗时最长与犹豫选错的题目",
      },
      {
        id: "d05_t3",
        text: "利用 AI 助教拆解 5 道典型难题并存入个人笔记",
      },
    ],
    notesDigest: [
      "100题标准节奏参考：常识/行业 10 分钟 → 言语 30 分钟 → 判断 30 分钟 → 资料分析 25 分钟 → 数量与检查 25 分钟。",
      "模考原则：单题思考超过 90 秒无头绪先「标记疑难（快捷键 M）」并任选一合理项保底，绝不因 1 题拖垮整份卷。",
    ],
  },
  {
    id: "day06",
    dayNum: 6,
    date: "2026-12-07",
    dateLabel: "12月07日",
    weekday: "周一",
    phase: 1,
    title: "判断推理（图形推理专题）",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d06_t1",
        text: "全库搜索「图形」，集中刷 25~30 道图形推理真题（点击图片放大看细节）",
        action: { type: "search", label: "搜题：图形规律", query: "图形", qType: "single" },
      },
      {
        id: "d06_t2",
        text: "总结位置平移、旋转翻转、叠加去同存异、黑白块数量比例四大高频规律",
      },
      {
        id: "d06_t3",
        text: "把做错的立体拼合 / 空间重构题加入「收藏夹」方便考前二刷",
      },
    ],
    notesDigest: [
      "图形推理口诀：元素组成相同看「位置」（平移/旋转/翻转）；元素相似看「样式」（遍历/相加/去异存同）；元素凌乱看「属性与数量」（对称/曲直/封闭面/交点/笔画）。",
      "真题高频：中烟与省局试卷常考黑白区域面积比例（如 1:1、2:1、3:1）与九宫格去同存异叠加。",
    ],
  },
  {
    id: "day07",
    dayNum: 7,
    date: "2026-12-08",
    dateLabel: "12月08日",
    weekday: "周二",
    phase: 1,
    title: "判断推理（逻辑论证与真假推理）",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d07_t1",
        text: "全库搜索「加强论证」与「削弱论证」，各精刷 15 题并总结论点论据对应关系",
        action: { type: "search", label: "搜题：削弱论证", query: "削弱论证", qType: "single" },
      },
      {
        id: "d07_t2",
        text: "全库搜索「真假推理」刷 10 题，熟记三组矛盾关系（所有/有的、A→B/A且¬B）",
        action: { type: "search", label: "搜题：真假推理", query: "真假推理", qType: "single" },
      },
      {
        id: "d07_t3",
        text: "复习本周定义判断与类比推理（种属/组成/功能/因果对应）易错点",
      },
    ],
    notesDigest: [
      "削弱论证力度排序：否定论点（直接拆结论） > 拆桥（切断论据与论点联系） > 否定论据 > 另有他因。",
      "翻译推理底线：「如果P那么Q / 只要P就Q」翻译为 P→Q；「只有Q才P / 除非Q否则不P」同样翻译为 P→Q（肯前必肯后，否后必否前）。",
    ],
  },
  {
    id: "day08",
    dayNum: 8,
    date: "2026-12-09",
    dateLabel: "12月09日",
    weekday: "周三",
    phase: 1,
    title: "数量关系高频母题 + 阶段错题清零",
    durationHint: "约 2 小时",
    tasks: [
      {
        id: "d08_t1",
        text: "全库搜索「数列」与「概率」，刷 20 道数量关系与数字推理高频母题",
        action: { type: "search", label: "搜题：概率问题", query: "概率", qType: "single" },
      },
      {
        id: "d08_t2",
        text: "攻克工程合作（设工作总量为公倍数）、年龄差不变、最不利原则（保证数=最坏+1）",
      },
      {
        id: "d08_t3",
        text: "进入「错题与收藏」，重刷第一阶段积累的全部未掌握错题",
        action: { type: "notebook", label: "一键去重刷错题", tab: "wrong" },
      },
    ],
    notesDigest: [
      "数量关系提效四宝：工程问题（赋值特值法）、经济利润（售价=成本×(1+利润率)）、容斥两集合（A+B-A∩B=总数-都不）、最不利构造（先每种取极限不满足数，最后 +1）。",
      "数列先做差：一级等差/二级等差/质数/幂次数列占烟草数字推理 80% 以上。",
    ],
  },
  {
    id: "day09",
    dayNum: 9,
    date: "2026-12-10",
    dateLabel: "12月10日",
    weekday: "周四",
    phase: 2,
    title: "马克思主义哲学与政治时政",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d09_t1",
        text: "全库搜索「马克思主义」刷 15 题，重点吃透物质与意识、对立统一、量变质变",
        action: { type: "search", label: "搜题：马克思主义", query: "马克思主义", qType: "all" },
      },
      {
        id: "d09_t2",
        text: "全库搜索「二十大」或「新时代」刷 20 题，熟记中国式现代化与新质生产力要点",
        action: { type: "search", label: "搜题：中国式现代化", query: "中国式现代化", qType: "all" },
      },
      {
        id: "d09_t3",
        text: "背诵下方政治核心考点并自查党史关键会议时间线",
      },
    ],
    notesDigest: [
      "马哲三大规律：对立统一规律（唯物辩证法的实质与核心）、质量互变规律（度、量变积累引起质变）、否定之否定规律（波浪式前进、螺旋式上升）。",
      "时政高频词：中国特色社会主义最本质的特征是「中国共产党的领导」；社会主要矛盾是「人民日益增长的美好生活需要和不平衡不充分的发展之间的矛盾」；高质量发展是全面建设社会主义现代化国家的首要任务。",
    ],
  },
  {
    id: "day10",
    dayNum: 10,
    date: "2026-12-11",
    dateLabel: "12月11日",
    weekday: "周五",
    phase: 2,
    title: "公共法律高频考点专攻",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d10_t1",
        text: "全库搜索「宪法」刷 15 题，熟记基本经济制度、公民权利义务与国家机构职权",
        action: { type: "search", label: "搜题：宪法", query: "宪法", qType: "all" },
      },
      {
        id: "d10_t2",
        text: "全库搜索「民法典」与「行政处罚」各刷 15 题，区分行政复议/诉讼/处罚种类",
        action: { type: "search", label: "搜题：民法典", query: "民法典", qType: "all" },
      },
      {
        id: "d10_t3",
        text: "整理《劳动合同法》试用期上限与违法解除赔偿口诀到个人笔记",
      },
    ],
    notesDigest: [
      "《民法典》年龄线：不满 8 周岁为无民事行为能力人；8 周岁以上为限制民事行为能力人；18 周岁（或 16 周岁以上以自己劳动收入为主要生活来源）为完全民事行为能力人。",
      "《劳动合同法》试用期红线：3个月≤合同<1年（试用≤1个月）；1年≤合同<3年（试用≤2个月）；≥3年或无固定期限（试用≤6个月）。同一用人单位与同一劳动者只能约定一次试用期。",
    ],
  },
  {
    id: "day11",
    dayNum: 11,
    date: "2026-12-12",
    dateLabel: "12月12日",
    weekday: "周六",
    phase: 2,
    title: "多选/判断集中拉练 + 经济管理与公文",
    durationHint: "约 3 小时",
    tasks: [
      {
        id: "d11_t1",
        text: "「专项组卷」勾选「多选题 + 判断题」抽取 50 题集中训练（多选题少选/错选易丢分）",
        action: {
          type: "practice",
          label: "多选+判断 50 题拉练",
          types: ["multi", "judge"],
          count: 50,
          mode: "practice",
          title: "Day11 多选与判断专练 (50题)",
        },
      },
      {
        id: "d11_t2",
        text: "全库搜索「公文」与「通货膨胀」各刷 15 题，对比 15 种法定公文适用范围",
        action: { type: "search", label: "搜题：公文", query: "公文", qType: "all" },
      },
      {
        id: "d11_t3",
        text: "熟记财政政策与货币政策工具的逆周期操作方向",
      },
    ],
    notesDigest: [
      "公文高频对比：上行文「请示」（一文一事、事前、要批复）vs「报告」（可一文数事、事中事后、不需批复）；平行文「函」（不相隶属机关商洽工作）；「通报」（表彰/批评/传达情况）vs「通知」（发布规章/转发公文/周知执行）。",
      "经济调控：经济过热（通胀）→ 紧缩政策（加税、减支、提高存款准备金率/利率）；经济萧条（通缩）→ 扩张政策（减税、增支、发国债、降准降息）。",
    ],
  },
  {
    id: "day12",
    dayNum: 12,
    date: "2026-12-13",
    dateLabel: "12月13日",
    weekday: "周日",
    phase: 2,
    title: "真题套卷模拟考 #2（近年目标省/中烟卷）",
    durationHint: "约 3 小时",
    tasks: [
      {
        id: "d12_t1",
        text: "在「历年真题库」选 1 套 2023 年目标省份或中烟工业真题，开启模拟考试",
        action: { type: "papers", label: "挑选 2023 真题卷", year: "2023" },
      },
      {
        id: "d12_t2",
        text: "对比 Day 01 摸底与 Day 05 模考成绩，检查客观题正确率是否稳步提升",
      },
      {
        id: "d12_t3",
        text: "清理本周错题本，将复盘掌握的题目标记为「已掌握」",
        action: { type: "notebook", label: "整理错题本", tab: "wrong" },
      },
    ],
    notesDigest: [
      "对比目标：二周目模考客观题正确率应较摸底提升 8%~15%，多选题与材料分析题耗时应明显下降。",
    ],
  },
  {
    id: "day13",
    dayNum: 13,
    date: "2026-12-14",
    dateLabel: "12月14日",
    weekday: "周一",
    phase: 2,
    title: "人文历史与科技地理生活常识",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d13_t1",
        text: "做 1 次「每日一练（20 题）」热身保持各科手感",
        action: { type: "quick", label: "开始每日一练 (20题)", kind: "daily20" },
      },
      {
        id: "d13_t2",
        text: "全库搜索「诗句」与「节气」刷 15 题，整理传统节日诗句与农谚常识",
        action: { type: "search", label: "搜题：诗句", query: "诗句", qType: "all" },
      },
      {
        id: "d13_t3",
        text: "复习物理化学生活常识及近两年重大科技成果（航天/AI/能源）",
      },
    ],
    notesDigest: [
      "传统节日诗句高频：春节（桃符/爆竹）、寒食节（春城无处不飞花/马上逢寒食）、清明（路上行人欲断魂）、端午（粽包分两髻/艾束著危冠）、七夕（鹊桥/乞巧）、中秋（但愿人长久）、重阳（九日黄花酒/遥知兄弟登高处）。",
    ],
  },
  {
    id: "day14",
    dayNum: 14,
    date: "2026-12-15",
    dateLabel: "12月15日",
    weekday: "周二",
    phase: 2,
    title: "主观题突破：名词解释与专业简答",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d14_t1",
        text: "「专项组卷」勾选「主观论述题」+「背题模式」，过 25 道名词解释与简答题",
        action: {
          type: "practice",
          label: "主观题背题模式 (25题)",
          types: ["subjective"],
          count: 25,
          mode: "recite",
          title: "Day14 主观简答背诵 (25题)",
        },
      },
      {
        id: "d14_t2",
        text: "若报考机械/机电/计算机/会计/法律/营销等岗，在真题库搜对应岗位真题专练 1 套",
        action: { type: "papers", label: "搜索专业岗位真题", year: "all" },
      },
      {
        id: "d14_t3",
        text: "利用 AI 助教把枯燥的名词解释提炼成 3 句背诵核心关键词",
      },
    ],
    notesDigest: [
      "高频名词解释（真题库实录）：法治、物权关系、非正式组织、通货膨胀、网络营销、品牌、政治改良、领导与管理区别、法律与道德关系。",
      "理工岗高频简答：计算机死锁 4 个必要条件与解决措施、常见排序算法原理与适用场景、HTTP/TCP 作用、机械冷却系统/变压器瓦斯保护。",
    ],
  },
  {
    id: "day15",
    dayNum: 15,
    date: "2026-12-16",
    dateLabel: "12月16日",
    weekday: "周三",
    phase: 2,
    title: "申论与大作文五大母题结构演练",
    durationHint: "约 2 小时",
    tasks: [
      {
        id: "d15_t1",
        text: "围绕「AI与数字经济」「工匠与劳模精神」「文化软实力」各构思 1 份五段三分论点提纲",
      },
      {
        id: "d15_t2",
        text: "抽取 10 道主观题（练习模式），亲自动手在输入框写 1 篇完整文章或提纲",
        action: {
          type: "practice",
          label: "主观写作实操 (10题)",
          types: ["subjective"],
          count: 10,
          mode: "practice",
          title: "Day15 申论写作训练 (10题)",
        },
      },
      {
        id: "d15_t3",
        text: "写完后点击「✨ 问 AI」→「✍️ 批改我的作答」，根据润色建议优化开头与分论点",
      },
    ],
    notesDigest: [
      "烟草高分议论文五段式模板：①亮明中心论点（时代背景+切入行业/青年视角）；②分论点一（思想/理论/价值维度）；③分论点二（创新/制度/技术维度）；④分论点三（实践/人才/落实维度）；⑤回扣主题升华结尾。",
      "2023-2024 高频真题母题：人工智能新引擎、数字经济赋能国企、弘扬劳模/工匠精神、传统文化创造性转化、优化营商环境（淄博烧烤）。",
    ],
  },
  {
    id: "day16",
    dayNum: 16,
    date: "2026-12-17",
    dateLabel: "12月17日",
    weekday: "周四",
    phase: 2,
    title: "烟草实务/面试问答 + 二阶段错题清零",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d16_t1",
        text: "全库搜索「烟草」或「乡村振兴」，精读烟草实务及结构化面试真题解析",
        action: { type: "search", label: "搜题：烟草", query: "烟草", qType: "subjective" },
      },
      {
        id: "d16_t2",
        text: "准备 1 份个人版「STAR 法则（情境-任务-行动-结果）」团队协作/攻坚实例",
      },
      {
        id: "d16_t3",
        text: "打开「错题与收藏」，重刷第二阶段所有尚未掌握的错题",
        action: { type: "notebook", label: "清零二阶段错题", tab: "wrong" },
      },
    ],
    notesDigest: [
      "面试必准备三问：①为什么报考烟草行业/本岗位？（答：行业稳定性与社会责任感 + 个人专业技能匹配 + 基层踏实成长意愿）；②你如何快速上手基层/操作岗？③团队出现意见分歧或遇到项目挫折如何处理（STAR 法则作答）。",
    ],
  },
  {
    id: "day17",
    dayNum: 17,
    date: "2026-12-18",
    dateLabel: "12月18日",
    weekday: "周五",
    phase: 3,
    title: "资料分析极限卡表提速",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d17_t1",
        text: "「专项组卷」抽取 30 道材料分析题（模拟考试模式，限时 40 分钟交卷）",
        action: {
          type: "practice",
          label: "资料分析限时 40 分钟",
          types: ["material"],
          count: 30,
          mode: "mock",
          title: "Day17 资料分析限时冲刺 (30题)",
        },
      },
      {
        id: "d17_t2",
        text: "核查交卷用时与准确率，标记耗时超过 2 分钟的题目并学习最优估算法",
      },
    ],
    notesDigest: [
      "提速铁律：计算选项差距大于 10% 时，分子分母大胆保留前两位有效数字估算；选项首位各不相同只需算第一位；增长率比较直接看「增量 / 基期量」近似值。",
    ],
  },
  {
    id: "day18",
    dayNum: 18,
    date: "2026-12-19",
    dateLabel: "12月19日",
    weekday: "周六",
    phase: 3,
    title: "周末双卷高强度实战日",
    durationHint: "约 3.5 小时",
    tasks: [
      {
        id: "d18_t1",
        text: "上午：从「历年真题库」选 1 套 2023/2024 综合能力真题严格闭卷模考",
        action: { type: "papers", label: "选卷闭卷模考", year: "2024" },
      },
      {
        id: "d18_t2",
        text: "下午：全卷错题逐题复盘，并把薄弱考点补充进个人笔记",
      },
      {
        id: "d18_t3",
        text: "晚间：完整浏览一遍「错题与收藏」里的个人笔记卡片",
        action: { type: "notebook", label: "浏览个人笔记", tab: "note" },
      },
    ],
    notesDigest: [
      "实战检验重点：观察连续作答 2 小时的专注度曲线，找到自己最容易疲劳粗心的题段（通常在第 60~85 题），考场到此节点主动深呼吸 5 秒。",
    ],
  },
  {
    id: "day19",
    dayNum: 19,
    date: "2026-12-20",
    dateLabel: "12月20日",
    weekday: "周日",
    phase: 3,
    title: "全真标准模考 #3（考前状态检阅）",
    durationHint: "约 3 小时",
    tasks: [
      {
        id: "d19_t1",
        text: "按正式考试开考时间段，完成「全真标准模考（100 题 / 120 分钟）」",
        action: { type: "quick", label: "开始标准模考 #3", kind: "std100" },
      },
      {
        id: "d19_t2",
        text: "评估总分与客观正确率是否稳定达到目标线，检查各模块答题顺序是否顺畅",
      },
      {
        id: "d19_t3",
        text: "清理本次模考新增错题，不留隔夜疑难",
      },
    ],
    notesDigest: [
      "考场最佳做题顺序（供微调）：先做最稳的模块建立自信（如常识+言语或资料），最后集中处理耗时的数学运算与疑难标记题。",
    ],
  },
  {
    id: "day20",
    dayNum: 20,
    date: "2026-12-21",
    dateLabel: "12月21日",
    weekday: "周一",
    phase: 3,
    title: "多选 / 判断 / 收藏难题二轮巩固",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d20_t1",
        text: "「专项组卷」抽取 50 道「多选题 + 判断题」进行二轮防错验证",
        action: {
          type: "practice",
          label: "多选+判断二轮 50 题",
          types: ["multi", "judge"],
          count: 50,
          mode: "practice",
          title: "Day20 多选判断二轮查漏 (50题)",
        },
      },
      {
        id: "d20_t2",
        text: "打开「收藏夹」专练所有此前收藏的重点与难题",
        action: { type: "notebook", label: "专练收藏夹", tab: "fav" },
      },
    ],
    notesDigest: [
      "多选题抢分策略：遇到极其确定的 2~3 个选项而对第 4 个选项模棱两可时，切记宁缺毋滥（视考区规则：部分考区少选可得部分分，错选零分；全对才给分考区则需反复用排除法核实）。",
    ],
  },
  {
    id: "day21",
    dayNum: 21,
    date: "2026-12-22",
    dateLabel: "12月22日",
    weekday: "周二",
    phase: 3,
    title: "错题本全面清零攻坚日",
    durationHint: "约 2 小时",
    tasks: [
      {
        id: "d21_t1",
        text: "打开「错题与收藏」筛选「仅看未掌握」，一轮接一轮重刷直至清零或 ≤ 10 题",
        action: { type: "notebook", label: "错题清零攻坚", tab: "wrong" },
      },
      {
        id: "d21_t2",
        text: "点击顶部「备份/恢复」导出 1 份最新学习记录 `.json` 留档",
        action: { type: "backup", label: "导出学习备份" },
      },
    ],
    notesDigest: [
      "清零意义：最后几天做对 1 道曾经反复做错的母题，比盲目刷 20 道偏题提分效果高 5 倍。",
    ],
  },
  {
    id: "day22",
    dayNum: 22,
    date: "2026-12-23",
    dateLabel: "12月23日",
    weekday: "周三",
    phase: 4,
    title: "收官真题实战 + 写作金句定稿",
    durationHint: "约 2 小时",
    tasks: [
      {
        id: "d22_t1",
        text: "做最后 1 套近年真题保持完整考场节奏，不再纠结超纲偏题",
        action: { type: "papers", label: "挑选收官真题", year: "2024" },
      },
      {
        id: "d22_t2",
        text: "熟背大作文通用开头、过渡段与结尾升华金句",
        action: {
          type: "ai",
          label: "让 AI 生成烟草申论万能金句",
          prompt: "请结合烟草行业特点和国企责任，为我整理10句可直接套用的高分议论文开头/结尾金句，涵盖科技创新、工匠精神、乡村振兴与高质量发展主题。",
        },
      },
    ],
    notesDigest: [
      "作文保稳提醒：卷面标题紧扣主题（如《以创新之笔，绘数字国企新画卷》），每段首句即分论点，字数写足要求下限以上（800-1000字写满 850+ 最佳）。",
    ],
  },
  {
    id: "day23",
    dayNum: 23,
    date: "2026-12-24",
    dateLabel: "12月24日",
    weekday: "周四",
    phase: 4,
    title: "回归笔记与必背清单（停刷偏难题）",
    durationHint: "约 1.5 小时",
    tasks: [
      {
        id: "d23_t1",
        text: "通读个人笔记与收藏夹全部内容（只巩固熟题与高频必背点）",
        action: { type: "notebook", label: "复盘笔记与收藏", tab: "note" },
      },
      {
        id: "d23_t2",
        text: "最后过一遍《烟草专卖法》9种专卖品/三证、马哲二十大、公文易混点与资料公式",
      },
    ],
    notesDigest: [
      "考前一天核心原则：绝不做陌生偏题打击信心！把已经会的、曾经错过又搞懂的知识点牢牢锁死在满分线上。",
    ],
  },
  {
    id: "day24",
    dayNum: 24,
    date: "2026-12-25",
    dateLabel: "12月25日",
    weekday: "周五",
    phase: 4,
    title: "轻练保手感 · 冲刺收官",
    durationHint: "约 40 分钟",
    tasks: [
      {
        id: "d24_t1",
        text: "做 1 次「每日一练（20 题）」唤醒做题状态与语感",
        action: { type: "quick", label: "每日一练保手感 (20题)", kind: "daily20" },
      },
      {
        id: "d24_t2",
        text: "检查准考证、身份证及文具（或线上机考设备网络环境），复核考场时间分配",
      },
      {
        id: "d24_t3",
        text: "完成 24 天全部备考打卡，保持轻松自信，祝您成功上岸中国烟草！",
      },
    ],
    notesDigest: [
      "临场锦囊：审题看清“选是还是选非”、资料分析核对年份与单位、作文切忌跑题且结构完整。24 天坚持下来，您已经超越绝大多数裸考与半途而废的对手！",
    ],
  },
];

/**
 * 每天（Day 01 ~ Day 24）关联的核心必背复习资料 ID 映射
 */
export const DAY_MATERIAL_MAP = {
  day01: ["mat_ziliao", "mat_yanyu_panduan"],
  day02: ["mat_ziliao"],
  day03: ["mat_yanyu_panduan"],
  day04: ["mat_yanyu_panduan", "mat_tobacco_law"],
  day05: ["mat_ziliao", "mat_yanyu_panduan", "mat_tobacco_law"],
  day06: ["mat_yanyu_panduan"],
  day07: ["mat_yanyu_panduan"],
  day08: ["mat_shuliang"],
  day09: ["mat_politics"],
  day10: ["mat_law"],
  day11: ["mat_econ_doc", "mat_tobacco_law"],
  day12: ["mat_politics", "mat_law", "mat_econ_doc"],
  day13: ["mat_politics", "mat_econ_doc"],
  day14: ["mat_essay_interview", "mat_law"],
  day15: ["mat_essay_interview"],
  day16: ["mat_essay_interview", "mat_tobacco_law"],
  day17: ["mat_ziliao"],
  day18: ["mat_ziliao", "mat_yanyu_panduan", "mat_politics"],
  day19: ["mat_ziliao", "mat_law", "mat_econ_doc"],
  day20: ["mat_yanyu_panduan", "mat_law", "mat_econ_doc"],
  day21: ["mat_tobacco_law", "mat_politics"],
  day22: ["mat_essay_interview"],
  day23: ["mat_tobacco_law", "mat_politics", "mat_law", "mat_econ_doc"],
  day24: ["mat_ziliao", "mat_tobacco_law", "mat_essay_interview"],
};

export function getDayMaterialIds(dayId) {
  return DAY_MATERIAL_MAP[dayId] || ["mat_tobacco_law"];
}
