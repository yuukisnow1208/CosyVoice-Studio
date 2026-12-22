@echo off
REM ---------------------------------------------------------------------------
REM Publish the GPU inference env archive to ModelScope so the app can fetch it
REM from inside the first-run wizard (2.3 GB, too big for a GitHub release file).
REM
REM One-time setup:
REM   1. Create the repo on modelscope.cn:  "创建模型" -> owner 填你的用户名,
REM      名称填 cosyvoice-studio-env, 可见性选 公开. 里面不需要任何权重文件.
REM   2. 拿到 access token: https://modelscope.cn/my/myaccesstoken
REM   3. modelscope login --token ^<你的 token^>   (或设环境变量 MODELSCOPE_API_TOKEN)
REM
REM Then, from the studio folder:
REM   scripts\publish-env.cmd gpu                    # GPU 包，用默认版本号
REM   scripts\publish-env.cmd gpu 0.3.62             # GPU 包，指定版本号
REM   scripts\publish-env.cmd cpu 0.3.62             # CPU 包
REM
REM The app looks for the archive by exact name (COSYVOICE_ENV_ARCHIVE /
REM COSYVOICE_ENV_ARCHIVE_CPU), so the names in the repo must stay
REM CosyVoice_Env_GPU.7z / CosyVoice_Env_CPU.7z.
REM ---------------------------------------------------------------------------
setlocal
set REPO=yuukisnow/cosyvoice-studio-env
REM The app fetches the archive by this exact name, so the remote name is fixed
REM no matter which local build we upload.
set KIND=%1
if "%KIND%"=="" set KIND=gpu
set VER=%~2
if "%VER%"=="" set VER=0.3.62
REM First arg picks the kind: "gpu" (default) or "cpu". The remote file name is
REM fixed per kind (the app fetches by exact name), only the local archive name
REM carries the version.
set KIND=%1
if "%KIND%"=="" set KIND=gpu
if /i "%KIND%"=="gpu" (
  set ARCHIVE=CosyVoice_Env_GPU.7z
  set SRC=%~dp0..\release\CosyVoice_Env_GPU_%VER%_Beta.7z
) else if /i "%KIND%"=="cpu" (
  set ARCHIVE=CosyVoice_Env_CPU.7z
  set SRC=%~dp0..\release\CosyVoice_Env_CPU_%VER%_Beta.7z
) else (
  echo [publish] unknown kind: %KIND%  -^>  use "gpu" or "cpu"
  exit /b 1
)

if not exist "%SRC%" (
  echo [publish] missing archive: %SRC%
  echo [publish] build it first:  powershell -File build-env.ps1 -Kind %KIND%
  exit /b 1
)

echo [publish] %SRC%  -^>  %REPO%/%ARCHIVE%
REM modelscope-hub 0.4.6+: upload takes positional args (repo_id local path_in_repo)
modelscope upload %REPO% "%SRC%" "%ARCHIVE%" --commit-message "Voice Desktop %KIND% env %VER%"
if errorlevel 1 (
  echo [publish] upload failed. 先确认已 modelscope login --token ^<token^>
  exit /b 1
)

echo [publish] done. 验证:
echo   curl "https://modelscope.cn/api/v1/models/%REPO%/repo/files?Revision=master^&Root="
endlocal
