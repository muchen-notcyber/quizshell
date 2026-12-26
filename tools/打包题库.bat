@echo off
chcp 65001 >nul
if "%~1"=="" (
  echo 用法: 把装有 bank.json 的文件夹拖到本文件上，或运行:
  echo    打包题库.bat "C:\路径\题库文件夹" [输出文件名.bank]
  pause
  exit /b 1
)
set OUT=%~2
if "%OUT%"=="" set OUT=%~n1.bank
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0pack_bank.ps1" -SourceDir "%~1" -Output "%OUT%"
pause
