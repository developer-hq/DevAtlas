@echo off
setlocal
cd /d "%~dp0"

echo.
echo   DevAtlas · 安装全局命令 devatlas
echo   项目目录：%CD%
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [devatlas] 没有找到 node，请先安装 Node.js 18+
  pause
  exit /b 1
)

call npm link
if errorlevel 1 (
  echo.
  echo [devatlas] npm link 失败。可以改用：
  echo   npm install -g "%CD%"
  pause
  exit /b 1
)

echo.
echo [devatlas] 安装完成。现在可以在任意目录执行：
echo.
echo   devatlas init
echo   devatlas start
echo.
echo 如果提示找不到 devatlas，请确认 %%APPDATA%%\npm 在 PATH 里，或重开终端。
echo.
pause
