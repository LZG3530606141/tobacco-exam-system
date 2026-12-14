@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 烟草招聘历年真题在线考试系统

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [错误] 未检测到 Node.js，请先安装 Node.js 后再启动本系统。
    pause
    exit /b 1
)

echo 正在启动烟草招聘历年真题在线考试系统...
echo 服务地址: http://localhost:3888
echo 关闭本窗口即可停止本地服务。
echo.

start "" cmd /c "timeout /t 1 /nobreak >nul & start http://localhost:3888"
node server.js
pause
