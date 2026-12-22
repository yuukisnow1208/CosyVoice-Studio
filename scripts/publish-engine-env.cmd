@echo off
REM ---------------------------------------------------------------------------
REM Publish a prepackaged external-engine runtime archive to ModelScope.
REM
REM   scripts\publish-engine-env.cmd index25 gpu
REM   scripts\publish-engine-env.cmd index25 cpu
REM   scripts\publish-engine-env.cmd gsv5 gpu
REM   scripts\publish-engine-env.cmd gsv5 cpu
REM   scripts\publish-engine-env.cmd voxcpm gpu
REM   scripts\publish-engine-env.cmd voxcpm cpu
REM
REM Build first with scripts\build-engine-env.cjs (output lands in release\).
REM Remote file names are fixed because the app fetches them by exact name.
REM ---------------------------------------------------------------------------
setlocal
set REPO=yuukisnow/cosyvoice-studio-env
set ENGINE=%1
set KIND=%2
if "%ENGINE%"=="" (
  echo [publish-env] usage: publish-engine-env.cmd ^<index25^|gsv5^|voxcpm^> ^<gpu^|cpu^>
  exit /b 1
)
if "%KIND%"=="" (
  echo [publish-env] usage: publish-engine-env.cmd ^<index25^|gsv5^|voxcpm^> ^<gpu^|cpu^>
  exit /b 1
)

if /i "%ENGINE%"=="index25" (
  if /i "%KIND%"=="gpu" set ARCHIVE=IndexTTS25_Env_GPU.7z
  if /i "%KIND%"=="cpu" set ARCHIVE=IndexTTS25_Env_CPU.7z
) else if /i "%ENGINE%"=="gsv5" (
  if /i "%KIND%"=="gpu" set ARCHIVE=GPTSoVITS_V5_Env_GPU.7z
  if /i "%KIND%"=="cpu" set ARCHIVE=GPTSoVITS_V5_Env_CPU.7z
) else if /i "%ENGINE%"=="voxcpm" (
  if /i "%KIND%"=="gpu" set ARCHIVE=VoxCPM2_Env_GPU.7z
  if /i "%KIND%"=="cpu" set ARCHIVE=VoxCPM2_Env_CPU.7z
) else (
  echo [publish-env] unknown engine: %ENGINE%  -^>  use "index25", "gsv5" or "voxcpm"
  exit /b 1
)
if "%ARCHIVE%"=="" (
  echo [publish-env] unknown kind: %KIND%  -^>  use "gpu" or "cpu"
  exit /b 1
)

set SRC=%~dp0..\release\%ARCHIVE%
if not exist "%SRC%" (
  echo [publish-env] missing archive: %SRC%
  echo [publish-env] build it first:  node scripts\build-engine-env.cjs %ENGINE% %KIND%
  exit /b 1
)

echo [publish-env] %SRC%  -^>  %REPO%/%ARCHIVE%
modelscope upload %REPO% "%SRC%" "%ARCHIVE%" --commit-message "Add %ENGINE% %KIND% prepackaged runtime" --use-cache --max-workers 2
if errorlevel 1 (
  echo [publish-env] upload failed. Confirm modelscope login first.
  exit /b 1
)

echo [publish-env] done.
endlocal
