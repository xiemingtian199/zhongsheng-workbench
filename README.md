<div align="center">

![众生之门 Hero Banner](docs/showcase/hero-banner.png)

# 众生之门 · 本地多 Agent 协作工作台（开源通用版）

**把 9 个各司其职的 AI 放进同一间本地聊天室：自动拆单、并行写代码、真机测 Bug、动画头像实时看板、语音克隆播报！**

[![Web](https://img.shields.io/badge/网页端-React_%2B_Vite_%2B_Node.js-38bdf8?style=flat-square)](#1-启动网页端与后端服务必需)
[![Desktop](https://img.shields.io/badge/电脑桌面端-Electron-34d399?style=flat-square)](#3-运行或打包电脑桌面端electron)
[![Mobile](https://img.shields.io/badge/手机端-Capacitor_Android-fbbf24?style=flat-square)](#4-构建手机端android--capacitor)
[![Engines](https://img.shields.io/badge/引擎支持-Antigravity_|_Codex_|_第三方API与中转站-f472b6?style=flat-square)](#2-配置引擎与-api按需选择)

[快速开始](#-快速开始3-分钟跑起来) · [全员角色图鉴](#-全员-9-位角色图鉴静态--工作态真动图) · [小白图文指南](docs/GUIDE.md) · [三端部署](#-快速开始3-分钟跑起来)

</div>

---

## ✨ 一眼看懂「众生之门」长什么样

> 拒绝枯燥的“加载中...”！当任意角色接到任务开始干活时，头像会**自动从静态切换为专属工作态动画名场面**，谁在忙、谁空闲一眼看清：

<div align="center">

![众生之门全员静态切动态头像演示](docs/showcase/all-avatars-demo.gif)

*▲ 实拍演示：9 位角色从待命静态头像一键切换为工作态真动图（支持电脑/手机自由拖拽排序）*

</div>

---

## 🧭 工作原理与协作闭环

![众生之门工作原理与多引擎架构](docs/showcase/architecture-flow.png)

```mermaid
flowchart LR
  U["👤 用户一句话下达目标<br/>(网页 / 桌面 / 手机)"] --> B["🧠 白游 · 总控大脑<br/>拆解任务 + 结构化派单"]
  B -->|并行派单| DEV["⚡ 研发三将<br/>无限 / 哪吒 / 小黑"]
  DEV -->|自测后提测| QA["🔍 测试三煞<br/>鹿野 / 泽宇 / 虚淮"]
  QA -->|验收 FAIL 打回| DEV
  QA -->|验收 PASS 汇报| B
  K["📊 卡里 · 业务代表"] -.->|审核业务逻辑| B
  L["🛠️ 老君 · 平台架构师"] -.->|维护工作台底座| U
```

---

## 🎯 四大核心亮点

![四大核心亮点](docs/showcase/features-highlight.png)

---

## 👥 全员 9 位角色图鉴（静态 + 工作态真动图）

> 仓库已内置全部 9 位角色的**基础人设（`agents/*/SOUL.md`）**、**静态/动态头像（`workbench/public/avatars/`）**以及**参考语音干音（`agents/*/voice.wav`）**，不含任何个人隐私或私密业务数据，下载即可开箱体验。

| 静态头像 | 工作态动图 | 角色 | 分组与职责 | 工作态动效巧思 |
| :---: | :---: | :---: | :--- | :--- |
| <img src="workbench/public/avatars/baiyou.jpg" width="64" /> | <img src="workbench/public/avatars/baiyou-work.png" width="64" /> | **白游** | **核心总控** · 需求拆解、自动 `[派单]`、3 轮熔断与收口 | 开启「烛微」纯白双瞳，统筹全局 |
| <img src="workbench/public/avatars/wuxian.jpg" width="64" /> | <img src="workbench/public/avatars/wuxian-work.gif" width="64" /> | **无限** | **主力开发 A** · 核心全栈架构实现与疑难 Bug 攻坚 | 原片御空疾驰，全栈极速出击 |
| <img src="workbench/public/avatars/nezha.jpg" width="64" /> | <img src="workbench/public/avatars/nezha-work.gif" width="64" /> | **哪吒** | **主力开发 B** · 前端/UI 精修与独立模块并行加速 | 金色轨迹绕黑球 + 弹幕「空间系真是烦死啦！」 |
| <img src="workbench/public/avatars/xiaohei.jpg" width="64" /> | <img src="workbench/public/avatars/xiaohei-work.gif" width="64" /> | **小黑** | **替补开发** · 机动补位、脚本工具与快速热修 | 原片啃鸡腿待命，随时补位救火 |
| <img src="workbench/public/avatars/luye.jpg" width="64" /> | <img src="workbench/public/avatars/luye-work.gif" width="64" /> | **鹿野** | **主力测试 A** · 追毫细节与真实浏览器端到端验收 | 暗调红瞳全开，专揪隐藏 Bug |
| <img src="workbench/public/avatars/zeyu.jpg" width="64" /> | <img src="workbench/public/avatars/zeyu-work.gif" width="64" /> | **泽宇** | **主力测试 B** · 鹿野搭档，双轨并行回归实测 | 双红瞳追踪，极速扫雷验证 |
| <img src="workbench/public/avatars/xuhuai.jpg" width="64" /> | <img src="workbench/public/avatars/xuhuai-work.gif" width="64" /> | **虚淮** | **候补测试** · 高标准复审兜底与边界漏洞排查 | 冰蓝双目微光，冷峻严审兜底 |
| <img src="workbench/public/avatars/kali.jpg" width="64" /> | <img src="workbench/public/avatars/kali.jpg" width="64" /> | **卡里** | **业务代表** · 梳理真实业务逻辑、核算口径与交互体验 | 墨镜稳重把关，贴合业务落地 |
| <img src="workbench/public/avatars/laojun.jpg" width="64" /> | <img src="workbench/public/avatars/laojun-work.gif" width="64" /> | **老君** | **平台架构师** · 众生之门底座功能、多引擎与稳定性维护 | Q 版老君托腮守阁，守护底座 |

---

## 🚀 快速开始（3 分钟跑起来）

### 1. 启动网页端与后端服务（必需）

环境要求：**Node.js >= 20**

```bash
git clone https://github.com/xiemingtian199/zhongsheng-workbench.git
cd zhongsheng-workbench/workbench
npm install
npm run build
node server/index.mjs
```

启动后浏览器访问：**`http://127.0.0.1:3847/`**

> Windows 用户也可在仓库根目录直接运行 `./start-workbench.ps1` 一键启动。

### 2. 配置引擎与 API（按需选择）

- **使用本地 CLI 订阅**：本机安装并登录 `agy`（Antigravity CLI）或 `codex`（OpenAI Codex CLI）即可直接使用。
- **使用国内外第三方 API / 中转站**：
  1. 点击顶栏 **🔑 钥匙图标（第三方 API / 中转站）**；
  2. 选择一键预设（**OpenAI / DeepSeek / 硅基流动 / 通义千问 / 智谱 GLM / Kimi / 火山豆包 / OpenRouter / Meta Muse / 自定义 One2API & NewAPI 中转站**）；
  3. 填入 `Base URL`、`API Key` 与模型名，测试连通并设为默认；
  4. 将顶栏引擎切到 **`API`**，即可直接与 9 位角色对话（也可为单个角色绑定不同 API）。
- **使用角色声音克隆朗读**：点击顶栏 **🔊 语音设置**，填入你自己的 **硅基流动（CosyVoice2）** 或 **Fish Audio** API Key（系统会自动读取 `agents/*/voice.wav` 复刻声线），或直接使用免费的 Edge-TTS。
- **使用 Muse 视频工坊**：点击顶栏 **🎬 胶片图标**，填入你的 Muse 网关 `Base URL` 与 `API Key`，即可体验文生视频 / 图生视频与内置预览下载。

### 3. 运行或打包电脑桌面端（Electron）

```bash
cd workbench/desktop
npm install
npm start          # 开发模式启动桌面客户端
npm run build:win  # 打包 Windows 安装包
```

### 4. 构建手机端（Android / Capacitor）

```bash
cd workbench
npx cap sync android
cd android
./gradlew assembleDebug
```

安装到手机后，可在连接页添加电脑局域网 IP（如 `http://192.168.1.100:3847`）或异地组网地址（Tailscale / EasyTier 等），实现出门在外随时手机派活。

---

## 📂 目录结构

```text
.
├── AGENTS.md                   # 多 Agent 协作总规范
├── start-workbench.ps1         # Windows 一键启动脚本
├── checklists/                 # 质量验收检查清单
├── docs/
│   ├── GUIDE.md                # 小白从 0 到 1 上手指南
│   └── showcase/               # 项目图文演示与全员动态头像 GIF
├── agents/                     # 9 位基础角色设定（SOUL.md / meta.json / 参考语音 voice.wav）
└── workbench/
    ├── src/                    # 网页端前端源码（React + Vite + TypeScript）
    ├── server/                 # 本地后端服务（多引擎调度 / 第三方 API / Muse 视频 / TTS）
    ├── public/                 # 静态图标、角色静态头像与工作态 GIF 动图
    ├── desktop/                # 电脑桌面端（Electron）源码
    ├── mobile-shell/           # 手机端连接引导壳页面
    └── android/                # Capacitor Android 原生工程源码
```

---

## 🔒 隐私与安全说明

本开源版已完整清理所有个人聊天记录、运行时目录（`.data/`）、个人经验记忆、真实内网/异地 IP 及 API 密钥。所有配置与聊天数据仅保存在你本机的 `workbench/.data/`（已被 `.gitignore` 忽略），绝不上传至任何第三方服务器。
