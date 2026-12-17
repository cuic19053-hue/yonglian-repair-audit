@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
echo 保留窗口，按 Ctrl+C 停止。
node server.mjs --desktop
if errorlevel 1 goto fail
exit /b 0
:fail
echo 启动失败，请检查 Node.js 环境和端口。详见本项目的「启动说明.md」。
if not defined YL_NO_BROWSER pause
exit /b 1
