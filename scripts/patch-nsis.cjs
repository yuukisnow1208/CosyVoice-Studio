#!/usr/bin/env node
/**
 * 内置 CPU 运行时让安装包从 ~90 MB 涨到 350 MB、装完 2.5 GB / 4 万文件，
 * electron-builder 默认的 NSIS 模板在安装时做了两件很吃亏的事：
 *
 *   1. 先 Nsis7z::Extract 到 $PLUGINSDIR\7z-out，再 CopyFiles 到 $INSTDIR
 *      —— 同样的 2.5 GB 在磁盘上写两遍，4 万个小文件尤其慢；
 *   2. SetDetailsPrint none
 *      —— 安装界面全程没有任何文件级反馈，看起来像卡死。
 *
 * 这里直接改写 node_modules 里的模板文本（electron-builder 不提供 hook 覆盖这两个宏）：
 *   - 解压直接落到 $INSTDIR，只写一遍；
 *   - 用 Nsis7z::ExtractWithDetails 把当前文件名打到状态栏；
 *   - SetDetailsPrint lastline（不是 both）：4 万行追加到详情列表反而会拖慢 UI。
 *
 * 幂等：带 COSYVOICE_PATCHED 标记就跳过，npm ci 之后重新跑一次即可。
 */
const fs = require('fs')
const path = require('path')

const TPL = path.join(__dirname, '..', 'node_modules', 'app-builder-lib', 'templates', 'nsis')
const MARK = 'COSYVOICE_PATCHED'

let changed = 0

function read(rel) {
  return fs.readFileSync(path.join(TPL, rel), 'utf8')
}

function write(rel, text) {
  fs.writeFileSync(path.join(TPL, rel), text)
  changed++
}

/* ---------- 1. 安装时把状态栏点亮 ---------- */
{
  const rel = 'installSection.nsh'
  const src = read(rel)
  if (src.includes(MARK)) {
    console.log(`[patch-nsis] ${rel} 已打过补丁，跳过`)
  } else {
    const before = '${IfNot} ${Silent}\n  SetDetailsPrint none\n${endif}'
    const after = [
      '${IfNot} ${Silent}',
      `  ; ${MARK}: 让安装界面实时显示正在释放的文件，而不是一片空白`,
      '  SetDetailsPrint lastused',
      '${endif}',
    ].join('\n')
    if (!src.includes(before)) {
      throw new Error(`${rel}: 没找到预期的 SetDetailsPrint 片段，模板可能变了`)
    }
    write(rel, src.replace(before, after))
    console.log(`[patch-nsis] ${rel}: SetDetailsPrint none -> lastline`)
  }
}

/* ---------- 2. 解压直接落到安装目录 ---------- */
{
  const rel = 'include/extractAppPackage.nsh'
  const src = read(rel)
  if (src.includes(MARK)) {
    console.log(`[patch-nsis] ${rel} 已打过补丁，跳过`)
  } else {
    const start = src.indexOf('!macro extractUsing7za FILE')
    if (start < 0) throw new Error(`${rel}: 没找到 extractUsing7za 宏`)
    const end = src.indexOf('!macroend', start)
    if (end < 0) throw new Error(`${rel}: extractUsing7za 宏没有闭合`)

    const replacement = [
      '!macro extractUsing7za FILE',
      `  ; ${MARK}: 直接解压到 $INSTDIR。`,
      '  ; 原实现先解到 $PLUGINSDIR\\7z-out 再 CopyFiles，2.5 GB 要写两遍；',
      '  ; 安装前 CHECK_APP_RUNNING 已经杀掉占用进程，原子复制的必要性不高。',
      '  Push $OUTDIR',
      '  SetOutPath $INSTDIR',
      '  Nsis7z::ExtractWithDetails "${FILE}" "正在释放 %s"',
      '  Pop $R0',
      '  SetOutPath $R0',
      '!macroend',
    ].join('\n')

    write(rel, src.slice(0, start) + replacement + src.slice(end + '!macroend'.length))
    console.log(`[patch-nsis] ${rel}: 单遍解压 + ExtractWithDetails`)
  }
}

/* ---------- 3. 升级旧安装目录（CosyVoice Studio）时不要追加新目录名 ---------- */
{
  const rel = 'assistedInstaller.nsh'
  const src = read(rel)
  if (src.includes(MARK)) {
    console.log(`[patch-nsis] ${rel} 已打过补丁，跳过`)
  } else {
    const before = [
      '    Function instFilesPre',
      '      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR',
      '      ${If} $0 == ""',
      '        StrCpy $INSTDIR "$INSTDIR\\${APP_FILENAME}"',
      '      ${endIf}',
      '    FunctionEnd',
    ].join('\n')
    const after = [
      '    Function instFilesPre',
      '      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR',
      '      ${If} $0 == ""',
      `        ; ${MARK}: 已有安装目录保持原路径（旧版本默认目录名为 CosyVoice Studio）`,
      '        ${IfNot} ${FileExists} "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"',
      '          StrCpy $INSTDIR "$INSTDIR\\${APP_FILENAME}"',
      '        ${endIf}',
      '      ${endIf}',
      '    FunctionEnd',
    ].join('\n')
    if (!src.includes(before)) {
      throw new Error(`${rel}: 没找到预期的 instFilesPre 片段，模板可能变了`)
    }
    write(rel, src.replace(before, after))
    console.log(`[patch-nsis] ${rel}: 保留已有安装目录（兼容旧目录名）`)
  }
}

if (changed === 0) console.log('[patch-nsis] 无需改动')
