# 自定义 NSIS 钩子（electron-builder nsis.include）。
#
# 卸载：可选地删除体积最大的下载内容（模型 / 推理环境，位于
# %LOCALAPPDATA%\CosyVoiceStudio，约 10–17 GB）以及应用设置。
# 升级时新安装器会先用 `--updated` 静默执行旧卸载器，此时绝不能删数据，
# 因此所有删除分支都以「参数里没有 --updated」为前提。

!macro customUnInstall
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${If} ${Errors}
    IfSilent cosyvoice_uninstall_keep
    MessageBox MB_YESNO|MB_ICONQUESTION \
      "是否同时删除已下载的语音模型与推理环境？$\r$\n$\r$\n它们保存在：$\r$\n$LOCALAPPDATA\CosyVoiceStudio$\r$\n约 10–17 GB，删除后再次安装需要重新下载。$\r$\n$\r$\n选择“否”将保留这些文件（以及应用设置与合成记录）。" \
      /SD IDNO IDYES cosyvoice_uninstall_purge IDNO cosyvoice_uninstall_keep

    cosyvoice_uninstall_purge:
      # 下载内容：models / env-gpu / env-cpu / env-download / app-update
      RMDir /r "$LOCALAPPDATA\CosyVoiceStudio"
      # 应用设置、日志、音色数据（electron userData 及历史包名目录）
      # 注意：这些 define 在卸载器里不一定存在，必须 !ifdef 保护，
      # 否则 NSIS 把 "unknown variable" 警告当错误处理。
      !ifdef APP_PRODUCT_FILENAME
        RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
      !endif
      RMDir /r "$APPDATA\${APP_FILENAME}"
      !ifdef APP_PACKAGE_NAME
        RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
      !endif
    cosyvoice_uninstall_keep:
  ${EndIf}
!macroend
