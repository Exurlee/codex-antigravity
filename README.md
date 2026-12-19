# AntiGravity · AGY

在 Codex 对话里用 Google Antigravity CLI 讨论需求。默认由 Neon 提问和拟方案，Codex 根据项目事实补充风险。你可以点名 Claude 给第二意见或接手讨论。

> 启动 AGY。我们想给老系统加微信登录。先问清楚老账号怎么处理，再给方案。

说「就按这个定了」，Codex 会做只读技术评审，列出步骤和验收标准。你可以选择在当前对话实施、交给新的 Codex 对话实施，或继续改稿。AGY 只负责讨论。

## 安装

在 Windows 上准备好 Node.js 22+、Codex CLI 和 Antigravity CLI。确认 `node`、`codex`、`agy` 在 PATH 中可用，两个客户端均已登录。Codex CLI 需要支持 `codex plugin`。

将仓库放在固定目录，在该目录用 PowerShell 运行以下命令。

```powershell
.\install.ps1
.\verify.ps1 -CheckHost
```

安装脚本使用 Windows 自带的 .NET Framework C# 编译器构建后台启动器，注册本地插件市场 `agy-local` 并启用插件。完成后在 Codex 新开对话。可选的 Hooks 需在设置中自行审阅和信任。只运行离线测试可用 `.\verify.ps1`。

## 使用与隐私

- 说「AGY，查看可用模型和思考档位」可检查当前账号的选项。Claude 仅在点名时参与，实际可用性和用量取决于你的订阅。
- Codex 在本地读取项目，默认只向 AGY 发送需求、相关事实和已定结论。源码片段需要单独确认。请勿在议题中填写密钥或个人资料。
- 说「先停一下」暂停外发，说「结束议题」清除本地议题正文和关联。服务端记录由对应服务管理。
- 为避免 Windows 后台更新时弹出终端，插件仅为自己启动的 AGY 进程设置 [`AGY_CLI_DISABLE_AUTO_UPDATE`](https://antigravity.google/docs/cli/troubleshooting/)。单独运行 AGY 仍沿用原有更新设置。

详见[讨论和交接规则](plugins/antigravity/skills/agy/SKILL.md)。本项目是非官方的本地插件。
