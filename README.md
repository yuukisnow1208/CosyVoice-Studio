<div align="center">

<img src="build/icon.png" width="96" alt="CosyVoice Studio" />

# CosyVoice Studio

**让文字栩栩如「声」—— 开箱即用的 CosyVoice 桌面端**

基于 Fun-CosyVoice3 的 Windows 桌面应用 · Material 3 设计 · 无需命令行

</div>

<div align="center">

| 音色广场 | 合成工作台 |
| --- | --- |
| <img src="docs/s-square.png" width="420" /> | <img src="docs/s-synth.png" width="420" /> |

| 克隆工作台 | 对外服务 |
| --- | --- |
| <img src="docs/s-clone.png" width="420" /> | <img src="docs/s-stream.png" width="420" /> |

| 云端合成 | AI 润色 |
| --- | --- |
| <img src="docs/s-cloud-volc.png" width="420" /> | <img src="docs/s-polish.png" width="420" /> |

| 语气调音浮窗 | 服务配置浮窗 |
| --- | --- |
| <img src="docs/s-tone.png" height="260" /> | <img src="docs/s-stream-panel.png" height="260" /> |

</div>

---

## 📢 0.4.7 更新说明

本次直接发布 0.4.7，合并了原定 0.4.6 的内容。合成工作台新增「语音转语音」：上传或录制一段语音，保留原来的内容、语气和停顿，只把音色换成目标音色，超过 30 秒自动按静音切段，最长支持 10 分钟。克隆工作台新增云端语音识别：点「自动识别文字」即可用阿里云百炼 Qwen3-ASR-Flash 填好样本文本稿，结果可改，也不会覆盖你正在输入的内容。同时重新排布了「下载管理」页，推理环境不再被拉伸出大片空白，本页字号整体放大 2px。完整内容见 [NOTICE.md](NOTICE.md)。

## ✨ 功能一览

- **🎙️ 零样本声音克隆** — 上传音频或直接录音，3 秒样本即可克隆专属音色；支持 WMA 等格式自动转码，可选调用云端语音识别自动填写样本文本稿
- **🗣️ 语音合成** — 19 个预置音色（普通话、方言、外语、情绪风格），支持语速/情感/音量/风格等细粒度控制，插入呼吸、笑声等副语言标签；音色卡只显示当前音色，点击展开大号选择器
- **🔁 语音转语音** — 上传或录制一段 2 秒–10 分钟的语音，保留原始内容、语气和停顿，只把音色换成目标音色；超过 30 秒自动在静音处切段，逐段转换后以 10 ms 淡入淡出拼接
- **⏯️ 流式输出** — 逐句边生成边播放，长文本无需等待；本地合成可在合成页随时切换「逐句流式 / 整段播放」，语音转语音也可逐段转换、逐段播放，选择会被记住
- **🪟 独立小窗与置顶** — 语气调音与对外服务可分节弹出独立窗口，支持「显示在最上方」图钉；主窗口与小窗双向实时同步，切换浅色 / 深色时小窗同步换色
- **🖥️ 1280×800 紧凑布局** — 合成、对外服务、克隆工作台、下载管理四页不出现页面滚动条；服务表单空间足够时直接内联展开，放不下才另开窗口
- **🕑 合成历史** — 完整保留每次合成，支持回放、筛选与导出
- **🪄 AI 润色** — 一键让 DeepSeek 标出该强调、笑、叹气、换气、停顿的位置，并使用当前引擎能识别的标记；预览满意后「采用」，采用后还能「撤销」，只需一个 DeepSeek API Key
- **☁️ 云端合成（可选）** — 接入火山引擎豆包 Seed-TTS 3.0（500+ 音色）与阿里云百炼 Qwen-Audio-TTS（160+ 音色、4 个模型）；语速、音量、音调、采样率、语气指令、SSML、发音规则等参数齐全，支持边生成边播放、合成历史与 WAV 下载。只需填写 API Key，未配置时本地引擎照常使用
- **🔤 克隆文本稿识别（可选）** — 在克隆工作台点击「自动识别文字」，用阿里云百炼 Qwen3-ASR-Flash 读取样本前 30 秒并填写文本稿；结果可改，检测到你已手动编辑时会先询问是否替换
- **🌐 局域网 API 服务** — 一键对外开放 OpenAI 风格接口，其他设备/应用可远程调用，支持 API Key 鉴权
- **🎨 Material 3 界面** — 浅色 / 深色主题，全键盘可达，中文原生体验；深色模式选中态反色高对比，内部列表滚到底后滚轮自然带动页面继续滚动
- **⚙️ 双推理引擎** — NVIDIA 显卡走 CUDA 加速，无显卡走 OpenVINO，均可在线下载

## 📥 安装

前往 [**Releases**](https://github.com/yuukisnow1208/CosyVoice-Studio/releases) 下载最新版 `CosyVoice_Studio_x.x.x_Beta_Setup.exe`，双击安装即可（也可从 [ModelScope](https://modelscope.cn/models/yuukisnow/cosyvoice-studio-env/files) 下载）。

**系统要求**

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 10 / 11（x64） |
| 显卡 | 可选。NVIDIA 显卡可启用 CUDA 加速；无显卡自动使用 OpenVINO（CPU） |
| 磁盘 | 安装约 100 MB；首次启动按需下载推理环境与模型 |

## 🚀 首次启动

安装包**不内置**推理环境与模型（纯下载体积只有约 90 MB），首次启动会弹出向导，按需从 ModelScope 国内直连下载（全部支持断点续传）：

1. **推理环境**（必选其一）
   - `CPU 环境` 约 210 MB —— 无显卡也能跑，速度约为实时的 1/3
   - `GPU 加速包` 约 2.3 GB —— 含 CUDA 与 OpenVINO 完整运行时，N 卡推荐
2. **语音模型**（必选其一）
   - `精简版` 约 5.4 GB —— 日常使用推荐
   - `完整版` 约 9.1 GB —— 音质与稳定性更佳

下载完成后即可直接使用；以上内容都可在应用内的 **下载管理** 页随时补装或卸载。

## 🎧 快速上手

1. **音色广场**：挑一个喜欢的音色，点击试听，点「开始合成」直接让它说话
2. **合成工作台**：左上角可切换「文字转语音」与「语音转语音」。文字模式写好文本、点音色卡更换音色、用「调整语气」打开语气小窗（可置顶），插入 `[breath]` `[laughter]` 等标签，`Ctrl+Enter` 立即合成；语音模式拖入或录制源语音，选好目标音色后点「开始转换」，右侧快捷卡可切换流式转换并调整语速、步数与种子
3. **克隆工作台**：三步入库 —— 提供 3~30 秒清晰人声 → 核对样本文本（可点「自动识别文字」用云语音识别填写）→ 命名入库
4. **对外服务**：打开「对外合成接口」，局域网内的其他设备即可通过 HTTP API 调用你的音色；接口、鉴权、服务配置与示例会按空间大小在页内或独立小窗中展开
5. **AI 润色**：在 **合成工作台** 写好文本，点「AI 润色」；AI 会按当前引擎的标记规则标出重音、笑声、叹气、停顿，预览后点「采用」即可，随时可「撤销」
6. **云端合成**：到 **设置 → 云端服务** 粘贴对应厂商的 API Key → 「保存」→「测试连接」；回到合成页把「合成引擎」切换到「火山豆包 Seed-TTS 3.0」或「阿里云百炼 Qwen-TTS」即可

## ☁️ 云端服务与 API Key

云端功能是可选的：不填 Key 时应用完全走本地引擎，本地合成与已有音色照常使用。配置好后，**AI 润色**、**云端合成** 与 **克隆文本稿识别** 只在调用对应厂商时联网。

| 服务 | 用来做什么 | 获取 Key |
| --- | --- | --- |
| DeepSeek | AI 润色 | [platform.deepseek.com](https://platform.deepseek.com/api_keys) |
| 火山引擎 豆包语音 | 云端合成 · Seed-TTS 3.0 | [火山引擎控制台](https://console.volcengine.com/speech/new/setting/apikeys) |
| 阿里云百炼 | 云端合成 · Qwen-Audio-TTS；克隆文本稿识别 · Qwen3-ASR-Flash | [百炼控制台](https://bailian.console.aliyun.com/?tab=model#/api-key) |

- **火山引擎**：使用 Seed-TTS 3.0 的 API Key 模式，在豆包语音控制台「API Key 管理」创建，不需要 App ID 或 Access Token；旧的 1.0 / 2.0 凭证不适用
- **阿里云百炼**：Key 与地域绑定，北京、新加坡、法兰克福互不通用；在设置里选择与 Key 相同的地域。业务空间 ID 在北京 / 新加坡可留空，法兰克福必填
- **克隆文本稿识别**：默认复用百炼 Key，也可以在设置里单独填一个只用于识别的 Key；只有点击「自动识别文字」时才会上传样本前 30 秒的音频。Qwen3-ASR-Flash 目前仅支持北京与新加坡地域，法兰克福暂不可用
- **音色规模**：火山预置 543 个音色；百炼预置 167 个音色，覆盖 4 个 Qwen-Audio-TTS 模型
- **安全**：Key 用 Windows DPAPI（Electron safeStorage）加密后保存在本机，界面只显示掩码提示；只有主进程在调用对应厂商时才发送 Key。云端调用产生的费用由你的云账号按量结算
- **自定义音色**：云端暂不提供复刻 / 设计音色的创建界面，可先在厂商控制台创建，再把音色 ID 填进合成页的「自定义音色」使用

<img src="docs/s-cloud.png" width="720" alt="设置 · 云端服务" />

## ❓ 常见问题

<details>
<summary><b>合成时报错 / 启动显示"后端启动失败"</b></summary>

打开 **下载管理** 页确认推理环境与模型均已安装；首次配置后需要重启应用使新环境生效。
</details>

<details>
<summary><b>上传 WMA / WMV 提示无法播放</b></summary>

浏览器内核不支持 Windows Media 容器。0.3.61 起，若电脑装有 ffmpeg 会自动转码；否则请先将音频转为 WAV / MP3 / M4A 再上传。
</details>

<details>
<summary><b>语音转语音为什么限制 30 秒？最长能处理多久？</b></summary>

模型单次只能处理 30 秒以内的源语音。应用会在超过 30 秒时自动在音量最低的静音处切段，每段控制在 29 秒以内，逐段转换后再拼接，因此总时长最长支持 10 分钟。如果找不到足够静音，会按时间硬切并提示，拼接处可能听到轻微断点。
</details>

<details>
<summary><b>局域网 API 如何鉴权</b></summary>

在 **对外服务** 页开启 API 鉴权并设置 Key；本机调用始终免鉴权，外部客户端需携带 Key 访问。
</details>

<details>
<summary><b>测试连接提示 API Key 无效</b></summary>

先确认 Key 与所选地域一致：**阿里云百炼** 的北京、新加坡、法兰克福 Key 互不通用，请在 **设置 → 云端服务 → 地域** 选对区域；法兰克福还需要填写业务空间 ID。**火山引擎** 请在豆包语音控制台「API Key 管理」创建 Seed-TTS 3.0 的 Key，旧的 1.0 / 2.0 凭证不能用于这里。
</details>

<details>
<summary><b>部分标记没有被读出来</b></summary>

云端合成前会按目标引擎清理标记：当前模式不支持的标记会被移除，**本次结果** 卡片会列出「云端不支持这些标记，已在合成前去掉：…」。例如火山的「音质优先」只允许 36 个标签的闭集，关闭后才可用全部 82 个；SSML 模式会移除所有内联标记。改用当前引擎支持的标记即可。
</details>

<details>
<summary><b>某些百炼音色无法输入语气指令</b></summary>

`loongeva_v3.6`、`loongjohn`、`loongmary` 三个英文音色（qwen-audio-3.0-tts-flash）不支持语气指令和 SSML，选中后对应输入框与开关会禁用；即使之前填过，发送时也会自动清掉这两项。
</details>

<details>
<summary><b>想释放磁盘空间</b></summary>

下载管理页支持卸载模型与推理环境；预置音色随应用自带，不占额外空间。
</details>

## 🛠️ 从源码构建

```bash
git clone https://github.com/yuukisnow1208/CosyVoice-Studio.git
cd CosyVoice-Studio
npm install
npm run dev      # 开发模式
npm run dist     # 打包 Windows 安装包
npm run test:cloud        # 云端单元测试
node scripts/cloud-e2e.mjs # 端到端（本地 mock，无需真实 Key）
```

- 前端：React + TypeScript + Electron，Material 3 设计体系
- 推理后端：见仓库 [yuukisnow1208/CosyVoice](https://github.com/yuukisnow1208/CosyVoice)（在 [QwenAudio/CosyVoice](https://github.com/QwenAudio/CosyVoice) 上游基础上的服务化 fork）
- 模型与环境托管：[ModelScope · yuukisnow/cosyvoice-studio-env](https://modelscope.cn/models/yuukisnow/cosyvoice-studio-env)

## 🙏 致谢

- [QwenAudio / Fun-CosyVoice3](https://github.com/QwenAudio/CosyVoice) — 语音合成模型
- [Material 3](https://m3.material.io/) — 设计体系

> ⚠️ 本软件仅供个人学习与研究使用，请勿用于伪装他人声音等违法违规用途；预置音色为演示样本，相关权利归原作者所有。
