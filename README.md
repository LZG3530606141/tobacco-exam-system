# 烟草招聘历年真题在线考试系统

基于全国各省市烟草专卖局及中烟工业历年招聘真题与模拟卷构建的本地离线刷题、模拟考试与 AI 备考助教系统。零第三方运行时依赖，支持打包为 Windows 绿色便携 `.exe`。

> 此源码仓库不含服务器用户数据或试题资源。运行前请将授权的 `data/`（含 `index.json`、`papers/`、`bank_*.json` 和 `images/`）放到项目根目录。构建便携版前请在本机提供不含密钥的 `user_data/ai_config.example.json`。

## 核心功能

- **216 套历年真题与模拟卷**：覆盖 2020–2024 年全国主要省份烟草局、中烟工业、烟草机械及非定向/面试/申论真题（原卷共 15,669 题，跨省联考去重后 5,436 题，含 1,131 张高清附图）。
- **三种练习模式**：
  - **模拟考试**：倒计时、交卷统一评分、评估报告、支持中途**暂存训练记录并断点续考**。
  - **刷题练习**：作答实时判正误与解析、自动归集错题本。
  - **背题模式**：直接展开标准答案与解析，适合考前快速复盘。
- **左右分栏材料对照**：资料分析与共享题干题自动开启左侧材料固定对照阅读。
- **专项组卷 / 错题收藏笔记 / 全库搜题**：支持多维筛选抽题、关键词高亮搜题溯源、JSON 备份导出与恢复、护眼夜间模式。
- **AI 备考助教（OpenAI 兼容接口）**：支持流式回答与思考过程折叠、结合当前题干/材料/选项精讲（可切换是否剧透答案）、批改主观作答并一键存入题目笔记。

---

## 使用方式

### 方式一：绿色便携版 `.exe`（推荐，免装 Node.js）

1. 从 GitHub Releases 下载并解压 `烟草招聘考试系统-Win-x64-便携版.zip` 到任意文件夹。
2. 双击运行 **`烟草招聘考试系统.exe`**，系统会自动寻找空闲端口启动并打开默认浏览器（请保持同目录下的 `public/` 和 `data/` 文件夹完整）。
3. 如需启用 AI 助教，点击右上角 **「✨ AI 助教」 → 「设置」**，填入您的 API Base URL、模型名称与 API Key 保存即可。

### 方式二：源码运行

需本机安装 Node.js 20+：

```bash
node server.js
# 浏览器打开 http://localhost:3888
```

Windows 用户也可直接双击 `启动考试系统.bat`。

### 重新从 Word 生成题库 / 自行打包 `.exe`

```bash
# 1. 解析 Word 文档生成题库数据（需要 python-docx）
python scripts/build_bank.py

# 2. 使用 Node.js 26+ 原生 SEA 编译绿色便携版 .exe 与发布压缩包
node scripts/build_portable.mjs
```

---

## 隐私与安全说明

- `.gitignore` 已默认屏蔽 `user_data/ai_config.json` 与 `user_data/progress.json`，切勿将您的个人 API Key 提交到公共仓库。
- 绿色便携打包脚本 `scripts/build_portable.mjs` 仅打包纯净前端与题库，不会带入任何个人做题记录或 API Key。

## 线上账号模式

- 仅本机使用或运行便携版时，保持默认设置，即可继续使用旧的单用户存档。
- 托管时设置 `AUTH_REQUIRED=1`。未登录用户只能访问登录/注册页面，注册成功后自动登录。会话有效期为 7 天，重启 Node 服务后需要重新登录。账号和服务器学习记录不会因重启丢失。
- 生产部署请使用 HTTPS：通过反向代理终止 TLS 时，在 Node 服务上设置 `PUBLIC_ORIGIN` 为外部 HTTPS 源，例如 `https://study.example.org`，并设置 `AUTH_SECURE_COOKIE=1`；Node 应仅监听回环地址或代理可访问的私有接口。限流使用实际连接地址，经过代理时还应在代理层对每个客户端做限流。
- 账号凭证（加盐的 scrypt 哈希）位于 `user_data/accounts/`，个人学习记录位于 `user_data/progress/<账号 ID>.json`。可通过 `USER_DATA_DIR` 指定独立存档目录。备份时应保护这些文件，不要将其放在静态站点目录内。
- 旧版全站共用的 `user_data/progress.json` 不会自动分给任何账号。确认记录归属后，管理员可将旧档案交给对应用户，通过该账号右上角「备份/恢复」导入。
- 线上 AI 服务默认不向自助注册账号开放，避免共享密钥和额度被滥用。管理员可在核对账号后设置 `AI_ACCOUNT_IDS`（已核实账号 ID 以逗号分隔），并在服务器的 `ai_config.json` 中配置受信任的 AI 供应商。线上页面不可修改共享配置。

运行账号集成测试：`node --test scripts/test_auth.cjs`。

### 启用邮箱验证码登录（可选）

现有用户名和密码可以继续使用。启用后，登录账号，在顶部「邮箱验证」中输入邮箱、当前密码和收到的验证码完成绑定；然后即可在登录页选择「用邮箱验证码登录」。验证码十分钟内有效、只能使用一次、输错五次后失效。一个账号只能绑定一个邮箱，同一邮箱不能绑定到多个账号；目前不能在页面换绑。

1. 先为站点配置 HTTPS 反向代理，后端只监听回环地址。代理应负责 HTTP 到 HTTPS 的跳转及客户端限流。
2. 在源码目录运行 `npm ci --omit=dev` 安装 SMTP 依赖。准备一个支持 SMTP 的专用发件邮箱（例如开启 SMTP 后取得授权码的 QQ 邮箱或企业邮箱）。
3. 将下列配置放在仅管理员可读的 systemd `EnvironmentFile` 中（文件权限 `0600`），修改示例值后重启服务。不要将 SMTP 授权码提交到仓库。

```ini
HOST=127.0.0.1
AUTH_REQUIRED=1
AUTH_SECURE_COOKIE=1
PUBLIC_ORIGIN=https://study.example.org
EMAIL_AUTH_ENABLED=1
SMTP_HOST=smtp.example.org
SMTP_PORT=465
SMTP_FROM=exam@example.org
SMTP_USER=exam@example.org
SMTP_PASS=替换为供应商授权码
```

支持 SMTPS `465` 或强制 STARTTLS `587`。邮箱绑定记录位于 `user_data/email-bindings/`，应与账号、学习存档一同私密备份。验证码不写入文件、响应或日志；服务重启会清除未用的验证码。`npm test` 使用模拟邮箱验证绑定和登录，不会发送外部邮件。

### 启用 GitHub 授权登录（可选）

1. 使用 HTTPS 的正式访问地址。可以用公网 IP 的受信任证书，不一定要有域名。后端绑定回环地址；如果反代会覆盖 `X-Real-IP`，可设置 `TRUST_LOOPBACK_PROXY=1`，按实际客户端地址限流。
2. 在 GitHub 的 **Settings → Developer settings → OAuth Apps → New OAuth App** 注册。Homepage URL 填站点 HTTPS 地址，Authorization callback URL 填 `<站点 HTTPS 地址>/api/auth/github/callback`（地址和端口需与部署配置一致）。
3. 把 `GITHUB_CLIENT_ID` 和 `GITHUB_CLIENT_SECRET` 放在权限为 `0600` 的服务 `EnvironmentFile` 中，再设置 `GITHUB_AUTH_ENABLED=1` 并重启。服务同时需要 `AUTH_REQUIRED=1`、`AUTH_SECURE_COOKIE=1` 及对应的 `PUBLIC_ORIGIN=https://…`。不要把 Client Secret 放到代码、命令历史或聊天中。
4. 已有用户先通过密码登录，然后点击顶部「GitHub 绑定」；此后可用 GitHub 登录并保留原记录。直接点击「使用 GitHub 登录」且没有绑定的 GitHub 用户会得到独立账号；不会按用户名或邮箱自动合并。站点仅查询 GitHub 用户标识，不保存访问令牌，也不请求私有仓库权限。

私密备份 `user_data/github-links/` 以保留 GitHub 账号和绑定。`npm test` 使用模拟授权测试，不访问真实 GitHub 账号。

若服务器无法直连 GitHub 的令牌端点，可选设 `GITHUB_TOKEN_PROXY=http://127.0.0.1:端口`，使用本机受信任的 HTTP 代理。仅令牌交换请求使用该代理，其余请求不变，HTTPS 证书仍会正常校验。
