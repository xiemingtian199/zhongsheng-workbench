# AGENTS.md — 多 Agent 协作总规范

本文件供接入本仓库的 CLI Agent（Antigravity `agy`、Codex、Claude Code 或通过第三方 API / 中转站接入的模型）优先阅读。

## 协作角色分工
- **总控调度**：`agents/baiyou/SOUL.md` — 需求拆解、结构化 `[派单]`、3 轮熔断与收口。
- **研发工程**：`agents/wuxian/SOUL.md` / `agents/nezha/SOUL.md` / `agents/xiaohei/SOUL.md` — 按边界开发、自测与 `[提测]`。
- **质量测试**：`agents/luye/SOUL.md` / `agents/zeyu/SOUL.md` / `agents/xuhuai/SOUL.md` — 真实运行态实测与 `[验收 · PASS/FAIL]`。
- **业务代表**：`agents/kali/SOUL.md` — 业务逻辑与使用体验审核。
- **平台维护**：`agents/laojun/SOUL.md` — 众生之门工作台底座维护。

## 工程协作铁律
1. 不同角色尽量隔离修改范围，避免同时修改同一文件产生冲突。
2. 所有提测必须附带自测结果；所有验收必须基于真实运行态与 `checklists/QA_CHECKLIST.md`。
3. 严禁将真实 API Key、Token、私人业务数据或 `.data/` 运行目录提交到 Git 仓库。
