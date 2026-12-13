@echo off
setlocal EnableExtensions
title 定期购 - 本地服务

rem ============================================================
rem  定期购 · 一键启动
rem  作用：启动本地静态服务器，并在服务就绪后自动打开浏览器
rem  用法：双击本文件即可
rem  停止：在本窗口按 Ctrl + C，或直接关闭本窗口
rem ============================================================

rem 切换到本脚本所在目录，保证无论从哪里双击都能找到 server.mjs
cd /d "%~dp0"

echo ============================================================
echo   定期购 · 一键启动
echo ============================================================
echo.

if not exist "server.mjs" (
  echo [错误] 当前目录下没有找到 server.mjs
  echo        当前目录：%CD%
  echo        请把本 .bat 文件放到项目根目录（含 server.mjs 的目录）再运行。
  echo.
  pause
  exit /b 1
)

rem ---------- 定位 Node.js：优先 PATH，其次常见安装位置 ----------
set "NODE_EXE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "C:\Software\Node\node.exe" set "NODE_EXE=C:\Software\Node\node.exe"

if not defined NODE_EXE (
  echo [错误] 未找到 Node.js
  echo        请先安装 Node.js（https://nodejs.org/），安装完成后重新运行本文件。
  echo.
  pause
  exit /b 1
)

if "%PORT%"=="" set "PORT=5173"
set "URL=http://127.0.0.1:%PORT%/"

rem ---------- 端口已被占用：说明服务已在运行，直接打开浏览器 ----------
netstat -ano | findstr /c:":%PORT% " | findstr /i "LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo [提示] 端口 %PORT% 已经有服务在运行，直接为你打开页面。
  start "" "%URL%"
  timeout /t 2 >nul
  exit /b 0
)

echo   Node.js ：%NODE_EXE%
echo   服务地址：%URL%
echo   停止服务：在本窗口按 Ctrl + C
echo.
echo 正在启动服务器，服务就绪后会自动打开浏览器……
echo.

rem ---------- 后台等待端口就绪，然后打开默认浏览器 ----------
start "" /b powershell -NoProfile -ExecutionPolicy Bypass -Command "for($i=0;$i -lt 120;$i++){try{$c=New-Object Net.Sockets.TcpClient;$c.Connect('127.0.0.1',%PORT%);$c.Close();Start-Process '%URL%';exit}catch{Start-Sleep -Milliseconds 250}};Start-Process '%URL%'"

rem ---------- 前台运行服务器（本窗口即服务日志） ----------
"%NODE_EXE%" server.mjs

echo.
echo 服务已停止。
pause
