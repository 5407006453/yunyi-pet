@echo off
chcp 65001 >nul
title 云驿灵宠 · 开发版
cd /d "G:\梦幻商人计算器\梦幻云驿阁桌宠"

echo ==========================================
echo   云驿灵宠 · 开发版
echo ==========================================
echo.

tasklist /FI "IMAGENAME eq electron.exe" 2>nul | find /I "electron.exe" >nul
if not errorlevel 1 (
  echo [提示] 已经有一只小驿在运行了，所以这次双击不会再开第二只。
  echo.
  echo   如果桌面上看得到它  -^-^ 直接关掉本窗口就行，不用重启。
  echo   如果桌面上看不到它  -^-^ 到右下角托盘图标上右键，点「打开面板」。
  echo.
  setlocal enabledelayedexpansion
  set /p ans=要强制关掉旧的那只并重启吗？输入 Y 回车确认，直接回车 = 取消: 
  if /I "!ans!"=="Y" (
    taskkill /F /IM electron.exe >nul 2>&1
    timeout /t 2 >nul
    echo 已关掉旧的，正在重新启动...
    echo.
  ) else (
    echo 已取消，未做任何改动。
    timeout /t 3 >nul
    exit /b
  )
)

echo 正在启动，第一次可能要十几秒...
echo 这个黑窗口不要关，关掉桌宠就没了。
echo.

call npm run dev

echo.
echo ------------------------------------------
echo 桌宠已退出。如果是报错，把上面的红字截图发给我。
echo ------------------------------------------
pause
