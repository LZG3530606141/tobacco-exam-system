/**
 * 烟草招聘历年真题在线考试系统 - Windows 绿色便携版 (.exe) 自动化打包脚本
 * 使用 Node.js 26 原生 --build-sea 生成免安装独立可执行文件，
 * 自动组装干净的分发目录（严禁带入个人 API Key 和本地进度）并打成 .zip 压缩包。
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(PROJECT_ROOT, "dist");
const PORTABLE_NAME = "烟草招聘考试系统-便携版";
const PORTABLE_DIR = path.join(DIST_DIR, PORTABLE_NAME);
const EXE_TMP = path.join(DIST_DIR, "tobacco-exam-tmp.exe");
const EXE_FINAL = path.join(PORTABLE_DIR, "烟草招聘考试系统.exe");
const ZIP_FINAL = path.join(DIST_DIR, "烟草招聘考试系统-Win-x64-便携版.zip");

function formatMB(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

async function main() {
  console.log("1. 清理并创建构建目录...");
  await fsp.rm(PORTABLE_DIR, { recursive: true, force: true });
  await fsp.rm(EXE_TMP, { force: true });
  await fsp.rm(ZIP_FINAL, { force: true });
  await fsp.mkdir(PORTABLE_DIR, { recursive: true });

  console.log("2. 正在使用 Node.js 原生 SEA 编译独立 .exe ...");
  execFileSync(process.execPath, ["--build-sea", path.join(PROJECT_ROOT, "sea-config.json")], {
    cwd: PROJECT_ROOT,
    stdio: "inherit",
  });

  if (!fs.existsSync(EXE_TMP)) {
    throw new Error("SEA 编译未生成预期输出文件: " + EXE_TMP);
  }
  await fsp.rename(EXE_TMP, EXE_FINAL);

  console.log("3. 复制前端页面与题库数据...");
  await fsp.cp(path.join(PROJECT_ROOT, "public"), path.join(PORTABLE_DIR, "public"), {
    recursive: true,
  });
  await fsp.cp(path.join(PROJECT_ROOT, "data"), path.join(PORTABLE_DIR, "data"), {
    recursive: true,
  });
  await fsp.copyFile(path.join(PROJECT_ROOT, "ai-admin.js"), path.join(PORTABLE_DIR, "ai-admin.js"));
  await fsp.copyFile(path.join(PROJECT_ROOT, "README.md"), path.join(PORTABLE_DIR, "README.md"));

  // 初始化干净的 user_data（严禁复制真实的 ai_config.json 与 progress.json）
  const portableUserData = path.join(PORTABLE_DIR, "user_data");
  await fsp.mkdir(portableUserData, { recursive: true });
  await fsp.copyFile(
    path.join(PROJECT_ROOT, "user_data", "ai_config.example.json"),
    path.join(portableUserData, "ai_config.example.json")
  );

  // 生成便携版使用说明
  const guideText = [
    "============================================================",
    "  烟草招聘历年真题在线考试系统（Windows 绿色便携版）",
    "============================================================",
    "",
    "【使用步骤】",
    "1. 请保持本文件夹完整（不要将 烟草招聘考试系统.exe 单独拖出，",
    "   它需要同目录下的 public/ 和 data/ 文件夹）。",
    "2. 直接双击运行「烟草招聘考试系统.exe」，程序会自动寻找空闲端口",
    "   并在默认浏览器中打开考试界面。",
    "3. 刷题期间请保留黑色控制台窗口不要关闭；关闭该窗口即停止服务。",
    "",
    "【数据与 AI 设置】",
    "- 您的做题进度、错题本、收藏、笔记、暂存训练记录自动保存在",
    "  当前目录的 user_data/progress.json 中，整个文件夹拷贝到其他",
    "  电脑即可无缝迁移。",
    "- 如需使用 AI 备考助教，点击界面右上角「AI 助教 -> 设置」，",
    "  填写您的 API 地址、模型与 API Key 并保存即可。",
    "",
  ].join("\r\n");
  await fsp.writeFile(path.join(PORTABLE_DIR, "使用说明.txt"), guideText, "utf-8");

  console.log("4. 正在压缩生成 GitHub Releases 发布包 (.zip)...");
  const pyZipScript = [
    "import os, zipfile, sys",
    "src_dir = sys.argv[1]",
    "zip_path = sys.argv[2]",
    "base_parent = os.path.dirname(src_dir)",
    "with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:",
    "    for dp, _, fn in os.walk(src_dir):",
    "        for f in fn:",
    "            full = os.path.join(dp, f)",
    "            rel = os.path.relpath(full, base_parent)",
    "            zf.write(full, rel)",
  ].join("\n");

  execFileSync("python", ["-c", pyZipScript, PORTABLE_DIR, ZIP_FINAL], {
    stdio: "inherit",
  });

  const exeSize = (await fsp.stat(EXE_FINAL)).size;
  const zipSize = (await fsp.stat(ZIP_FINAL)).size;
  console.log("============================================================");
  console.log("构建成功！");
  console.log(`便携目录: ${PORTABLE_DIR}`);
  console.log(`可执行文件: ${EXE_FINAL} (${formatMB(exeSize)})`);
  console.log(`发布压缩包: ${ZIP_FINAL} (${formatMB(zipSize)})`);
  console.log("============================================================");
}

main().catch((err) => {
  console.error("[打包失败]", err);
  process.exit(1);
});
