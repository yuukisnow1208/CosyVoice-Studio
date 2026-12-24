<div align="center">

<img src="build/icon.png" width="96" alt="Voice Desktop" />

# Voice Desktop

**多引擎本地语音工作台 —— 开箱即用的语音合成与声音克隆桌面端**

CosyVoice3 · IndexTTS-2.5 · GPT-SoVITS V5 · VoxCPM2 · 火山 / 百炼 / MiniMax 云端引擎

Windows 桌面应用 · Material 3 设计 · 中英双语 · 无需命令行

</div>

<div align="center">

| 声音广场 | 合成工作台 |
| --- | --- |
| <img src="docs/s-square.png" width="420" /> | <img src="docs/s-synth.png" width="420" /> |

| 声音克隆 | 云端合成 |
| --- | --- |
| <img src="docs/s-clone.png" width="420" /> | <img src="docs/s-cloud-volc.png" width="420" /> |

| 对外服务 | AI 润色 |
| --- | --- |
| <img src="docs/s-stream.png" width="420" /> | <img src="docs/s-polish.png" width="420" /> |

</div>

---

## 📢 0.9.2 更新说明

- **模型权重一一对应**：使用某一模型时只能选择该模型对应的原始权重或训练权重，切换底模（Base / RL / OV、V5 Dev / V5 Turbo）后不再混用其他模型的权重；训练页与权重弹窗会直接说明不匹配原因。
- **自动加载上次使用的本地模型**：启动时按上次实际使用的模型预热，上次使用云端引擎时不再加载本地模型。
- **未安装模型快捷跳转**：在右上角模型列表点击尚未安装的模型，会直接跳转到「设置 → 下载管理」并定位到对应项目。
- **合成页入口调整**：「对外服务」移到「流式合成」之前，常用入口顺序更顺手。
- **安装目录**：全新安装默认使用 `Voice Desktop`；从旧版本升级时保留原有安装目录，不影响已下载的模型与设置。
- **版权与致谢**：版权统一为 Yuukisnow，并补充 IndexTTS-2.5、GPT-SoVITS V5、VoxCPM2 的开源致谢。
- **GPT-SoVITS V5**：支持 3–10 秒参考音频的自动适配与校验。

完整更新内容见 [NOTICE.md](NOTICE.md)。

## ✨ 功能一览

### 🎙️ 本地多引擎

同一时间加载一个本地引擎，可在右上角模型菜单或「设置 → 推理性能」中切换：

| 引擎 | 采样率 | 模型 / 变体 | 特点 |
| --- | --- | --- | --- |
| **CosyVoice3** | 24 kHz | Base 基础版 / RL（推荐） / OV（OpenVINO） | 内置引擎；零样本克隆、语气指令、19 个预置音色 |
| **IndexTTS-2.5** | 22.05 kHz | 固定模型 | 8 维情感向量 / 情感文本，参考文本可选 |
| **GPT-SoVITS V5** | 48 kHz | V5 Dev / V5 Turbo | 完整采样参数，克隆需参考文本；支持自定义权重与 LoRA 微调 |
| **VoxCPM2** | 48 kHz | 固定模型 | 支持设计 / 基础模式、LoRA 微调与权重目录、训练清单校验 |

- **按需下载**：除内置 CosyVoice3 外，其余引擎提供预打包的 GPU / CPU 运行环境与模型压缩包，从「设置 → 下载管理」或首次启动向导安装，支持断点续传、暂停、取消与后台下载。
- **Base / RL / OV**：Base 与 RL 使用 PyTorch 引擎；OV 使用 OpenVINO 引擎（核显 / NPU / CPU），适合不占用独立显卡的场景。OV 模型单独下载，切换时不会覆盖 Base / RL 选择。
- **统一表达控制**：每个引擎有独立的语气 / 情感 / 风格预设与参数面板；切换引擎时共享音色会自动适配可用性。
- **本地训练与权重切换**：在「训练」页管理 CosyVoice3、GPT-SoVITS V5 与 VoxCPM2 的训练任务；完成后可在合成页权重弹窗中切换原始权重或训练权重（IndexTTS-2.5 仅支持推理）。

### 🗣️ 语音合成

- **文字转语音**：预置音色、克隆音色与云端音色统一管理；支持语速、音量、情感、种子等参数，支持插入呼吸、笑声、叹气等副语言标签。
- **语音转语音**：上传或录制 2 秒–10 分钟音频，本地模式保留原内容与停顿、只替换音色；超过 30 秒会自动在静音处切段。
- **长文本与流式**：按句合成并补入自然停顿，边缘平滑淡入淡出；IndexTTS-2.5、GPT-SoVITS V5 使用引擎原生长文本 / 流式能力；支持逐句流式播放与整段播放。
- **固定分句种子**：默认开启，逐句合成时固定随机种子，减少同一文本不同句子的音色漂移；可按引擎单独调整。
- **跨模型 A/B 对比**：同一段文本可生成多个模型的结果并排试听比较。
- **音频质量与预处理**：上传 / 克隆前可裁剪静音、降噪，并查看音频质量分析。

### 🎧 声音与克隆

- **零样本声音克隆**：上传音频或直接录音，几秒样本即可创建本地音色；支持常见格式自动转码。
- **克隆文本稿识别（可选）**：调用阿里云百炼 Qwen3-ASR-Flash 自动填写参考文本，结果可手动修改。
- **音色分享**：将克隆音色导出为 `.cvvoice` 分享包（音频 + 文本 + 校验清单），导入时校验结构、SHA256 与音频内容。
- **云端音色克隆（可选）**：支持火山引擎、阿里云百炼与 MiniMax，10–60 秒录音即可创建云端音色。
- **声音广场**：按分类浏览音色、试听、收藏、搜索与管理自己的音色。

### ☁️ 云端能力（可选）

配置对应厂商 API Key 后启用，不配置时本地功能照常使用：

| 服务 | 用途 |
| --- | --- |
| **火山引擎 · 豆包 Seed-TTS 3.0** | 云端合成、云端克隆 |
| **阿里云百炼** | 云端合成（Qwen-Audio-TTS）、云端克隆、语音识别（Qwen3-ASR-Flash） |
| **MiniMax Speech** | 云端合成（Speech 02 / 2.8）、云端克隆 |
| **DeepSeek** | AI 润色（按当前引擎标记规则标注重音、笑声、叹气、停顿等） |

- 云端语音转换：逐段识别后重新朗读，保留内容与停顿，不保留原音色与原韵律。
- 云端功能按厂商实际返回的音色与可用状态展示；Key 使用 Windows DPAPI（Electron safeStorage）加密保存在本机，界面仅显示掩码。

### 🛠️ 桌面体验

- **1280×800 紧凑布局**：合成、声音克隆两页无页面滚动；对外服务、合成参数、AI 润色等以弹窗打开；设置页使用横向子页。
- **合成历史**：保留每次合成，支持回放、按音色 / 指令 / 日期筛选、多选记录、导出 WAV / CSV / JSON。
- **对外服务**：一键开放 OpenAI 风格局域网接口，支持 API Key 鉴权；服务配置在弹窗内以标签页查看，不再提供独立窗口。
- **设置**：`Studio设置 / 推理性能 / 云端服务 / 下载管理 / 详情`；软件更新检查与版本信息在「详情」中。
- **主题与语言**：浅色 / 深色主题，选中态反色高对比；右上角地球按钮切换中文 / English。
- **关闭行为**：首次关闭主窗口时可选择最小化到系统托盘或直接退出，并在设置中修改。
- **手动更新安装**：应用内检查并下载新版本后，通过常规安装向导完成更新，已下载的模型与环境会保留。

## 📥 安装

前往 [**Releases**](https://github.com/yuukisnow1208/Voice-Desktop/releases) 下载最新版 `Voice_Desktop_0.9.2_Beta_Setup.exe`，双击安装即可（也可从 [ModelScope](https://modelscope.cn/models/yuukisnow/voice-desktop-env/files) 下载）。

**系统要求**

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 10 / 11（x64） |
| 显卡 | 可选。NVIDIA 显卡可启用 CUDA / PyTorch 加速；无 NVIDIA 显卡时推荐 OpenVINO（核显 / CPU）或各引擎的 CPU 运行环境 |
| 磁盘 | 安装约 90 MB；首次启动按需下载推理环境与模型 |

## 🚀 首次启动

安装包不内置大规模模型与环境，首次启动会弹出向导，按需从 ModelScope 国内直连下载（均支持断点续传）：

1. **推理环境**（必选其一）
   - `CPU 环境` 约 210 MB —— 无显卡也能跑，速度约为实时的 1/3
   - `GPU 加速包` 约 2.3 GB —— 含 CUDA 与 OpenVINO 完整运行时，N 卡推荐
2. **语音模型**（必选其一）
   - `精简版` 约 5.4 GB —— 日常使用推荐
   - `完整版` 约 9.1 GB —— 音质与稳定性更佳

下载完成后即可直接使用；这些内容以及 IndexTTS-2.5、GPT-SoVITS V5、VoxCPM2 的模型 / 运行环境都可在 **设置 → 下载管理** 随时补装、切换或卸载。

## 🎧 快速上手

1. **选择模型**：点击右上角模型胶囊。CosyVoice3 或 GPT-SoVITS V5 悬停后会展开右侧子菜单，直接选择 Base / RL / OV 或 V5 Dev / V5 Turbo；IndexTTS-2.5、VoxCPM2 点击即可切换。
2. **音色广场**：挑一个喜欢的音色试听，点击「开始合成」直接进入合成。
3. **合成工作台**：切换「文字转语音」与「语音转语音」；写好文本、更换音色、调整语气或参数，`Ctrl+Enter` 立即合成。
4. **声音克隆**：本地克隆按步骤提供样本、核对参考文本并命名入库；也可以在「云端克隆」使用云服务商创建音色。
5. **AI 润色**：在合成页点击「AI 润色」，预览标记结果后可「采用」或「撤销」。
6. **对外服务**：在合成页打开「对外服务」弹窗，查看接口、鉴权与调用示例，局域网设备即可调用。
7. **设置与下载**：在「设置 → 推理性能」调整推理引擎、设备与显存策略；在「设置 → 下载管理」管理模型、运行环境与软件更新。

## ☁️ 云端服务与 API Key

云端功能完全可选：不填 Key 时应用走本地引擎，本地合成、克隆与已有音色照常使用。

| 服务 | 获取 Key |
| --- | --- |
| DeepSeek | [platform.deepseek.com](https://platform.deepseek.com/api_keys) |
| 火山引擎 豆包语音 | [火山引擎控制台](https://console.volcengine.com/speech/new/setting/apikeys) |
| 阿里云百炼 | [百炼控制台](https://bailian.console.aliyun.com/?tab=model#/api-key) |
| MiniMax | [MiniMax 开放平台](https://platform.minimaxi.com/user-center/basic-information/interface-key) |

- **火山引擎**：使用 Seed-TTS 3.0 的 API Key，不需要 App ID / Access Token；旧版 1.0 / 2.0 凭证不适用。
- **阿里云百炼**：Key 与地域绑定（北京 / 新加坡 / 法兰克福互不通用），请在「设置 → 云端服务」选择一致的地域；法兰克福需填写业务空间 ID。
- **MiniMax**：只需 API Key；GroupId 可选，默认国内节点，海外使用可在设置中切换国际站。
- **克隆文本稿识别**：默认复用百炼 Key，也可单独配置只用于识别的 Key；仅点击「自动识别文字」时上传样本前 30 秒音频。
- **云端语音转换**：识别固定使用百炼 Qwen3-ASR-Flash，需配置对应合成引擎 Key 与识别 Key（可复用同一百炼 Key）。
- **费用与隐私**：Key 使用系统加密保存在本机；云端调用由你的云账号按量计费。

## ❓ 常见问题

<details>
<summary><b>合成时报错 / 后端启动失败</b></summary>

打开 **设置 → 下载管理**，确认当前引擎的推理环境与模型均已安装；首次配置环境后需要重启应用生效。
</details>

<details>
<summary><b>为什么右上角看不到模型选择？</b></summary>

窗口宽度低于 1180px 时会隐藏模型胶囊；请放大窗口到 1280×800 或以上，或进入 **设置 → 推理性能** 切换本地引擎。
</details>

<details>
<summary><b>OV 模型和 Base / RL 有什么区别？</b></summary>

Base / RL 是 PyTorch 权重，走 NVIDIA CUDA 或 CPU；OV 是转换后的 OpenVINO 静态图权重，走核显 / NPU / CPU，不占用独立显卡。OV 需要在「设置 → 下载管理」单独下载约 2.7 GB 的模型，切换 OV 不会覆盖你之前的 Base / RL 偏好。
</details>

<details>
<summary><b>上传 WMA / WMV 提示无法播放</b></summary>

浏览器内核不支持 Windows Media 容器。若系统装有 ffmpeg 会自动转码；否则请先转换为 WAV / MP3 / M4A。
</details>

<details>
<summary><b>语音转语音为什么限制 30 秒？</b></summary>

本地模型单次只能处理约 30 秒源语音。应用会在超过 30 秒时自动在静音处切段，每段控制在 29 秒以内，逐段转换后拼接，总时长最长支持 10 分钟。找不到足够静音时会按时间硬切并在拼接处提示。
</details>

<details>
<summary><b>云端语音转换和本地转换有什么区别？</b></summary>

本地转换只换音色：内容、语气、停顿和情绪来自源语音。云端转换会先用百炼 Qwen3-ASR-Flash 识别每段文字，再用目标云端音色重新朗读并补回停顿，因此保留内容与停顿，不保留原音色、情绪和韵律。
</details>

<details>
<summary><b>更新时为什么还要点安装程序？</b></summary>

应用下载完新版本后会停在「已下载」，点击「打开安装程序」进入常规安装向导；应用会先正常退出，向导结束后自动启动新版本，并清理旧安装包。
</details>

<details>
<summary><b>部分标签没有生效</b></summary>

不同引擎与云端服务支持的副语言标签不同，不支持的标签会在合成前移除并在结果中提示；AI 润色会按当前模型自动使用可识别的标记。
</details>

<details>
<summary><b>想释放磁盘空间</b></summary>

在 **设置 → 下载管理** 可卸载模型、运行环境或附加资源；预置音色随应用自带。
</details>

## 🛠️ 从源码构建

```bash
git clone https://github.com/yuukisnow1208/Voice-Desktop.git
cd Voice-Desktop
npm install
npm run dev              # 开发模式
npm run dist             # 打包 Windows 安装包
npm run test:cloud       # 前端 / 云端单元测试
```

- 桌面端：Electron + React + TypeScript + Vite + Zustand
- 推理后端：[yuukisnow1208/CosyVoice](https://github.com/yuukisnow1208/CosyVoice)（基于 [QwenAudio/CosyVoice](https://github.com/QwenAudio/CosyVoice) 的服务化 fork）
- 模型与环境托管：[ModelScope · yuukisnow/voice-desktop-env](https://modelscope.cn/models/yuukisnow/voice-desktop-env)

## 🙏 致谢

- [QwenAudio / Fun-CosyVoice3](https://github.com/QwenAudio/CosyVoice) — CosyVoice3 语音合成模型
- [IndexTTS](https://github.com/index-tts/index-tts) — IndexTTS-2.5 语音合成模型
- [GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) — GPT-SoVITS V5 语音合成模型
- [VoxCPM](https://github.com/OpenBMB/VoxCPM) — VoxCPM2 语音合成模型
- [Material 3](https://m3.material.io/) — 设计体系

> ⚠️ 本软件仅供个人学习与研究使用，请勿用于伪装他人声音等违法违规用途；预置音色为演示样本，相关权利归原作者所有。
