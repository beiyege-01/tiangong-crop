@echo off
setlocal
chcp 65001 >nul
title 天工裁图
pushd "%~dp0" || exit /b 1
set "PYTHONIOENCODING=utf-8"
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" crop_server.py %*
) else (
  where py >nul 2>nul
  if errorlevel 1 (
    python crop_server.py %*
  ) else (
    py -3 crop_server.py %*
  )
)
set "CROP_EXIT=%ERRORLEVEL%"
popd
if "%CROP_EXIT%"=="0" exit /b 0
echo 启动失败，请检查 Python 和 requirements.txt 中的依赖。
pause
exit /b %CROP_EXIT%
