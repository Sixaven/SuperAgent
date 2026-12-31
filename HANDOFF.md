# SuperAgent 开发交接

## 当前成果

独立仓库使用 DeepSeek 原型 `8c32a9d` 的核心引擎，执行端为 Codex App Server。入口见 [使用说明](README.md)，各阶段提交与验收见 [源码审计](audit/README.md)。旧后台不会热加载代码，空闲时用 `/shutdown` 退出再启动。已有 Worker 保留原工具集合。主会话工具升级后会新建只读线程。

- 先做准入与策略复核，再由主会话按卡片独立决策。Worker 在独立 worktree 中写入，按需拆解并委派只读调查。接单、附加和停止都校验当前授权和执行身份。旧卡不能误停重试后的新执行。
- SQLite 保存工单、异步通知、输入回执、重试和交接。恢复时通过线程历史和执行编号核对，区分受理与读取。终端用 `/trace`、`/health`、`/policies`、`/prompts` 和 `/handoff` 排查。
- 默认本地交付。可选 GitHub 轮询、认领、PR 发布及对账。返工推送前固定已有 PR 编号，核对作者、分支、提交、唯一归属和授权。旧 PR 不可见时禁止另建。用 `/publication`、`/reconcile`、`/show` 查证。未实现飞书、Web 面板或自动远程合并。

## 验证范围

- Node 22.17 环境下 `npm run format:check`、`npm run check`、`npm run verify` 和 `npm test` 通过。18 个测试文件共 624 项，其中原样上游测试 164 项。另有 29 项重试健康测试仅替换 DSH 事件夹具。上游清单校验 32 个文件与 26 个语法树片段。审计探针 A 至 F 均符合当前预期。
- 本轮 `probe:delivery` 在真实 App Server 模拟注入响应丢失，重启后只注入一次，未启动模型。隔离仓库通过命名管道连续查询策略版本、提示版本、健康状态并关闭后台。
- 本轮 `probe:parallel` 运行真实 Codex，两张工单 `9d3f6ca8` 和 `bc470cb2` 的执行时间重叠，均完成子任务，分别提交内容为 alpha 和 beta 的同名文件。原仓库未生成该文件。主工具升级到第 5 版后，`probe:recovery` 在工单 `102f9974` 的 Worker 首次执行时注入模拟 503，等待至少 15 秒后真实 Codex 保存交接、完成一次后台调查、恢复同一执行并提交 Node 模块，收件箱清空。
- 先前 StudyAgent 验收基线为 `b767931`，教材覆盖摘要工单 `0df92dc10764f21ccc8ec8d6cec9d40a` 的独立分支提交为 `3bdeb17` 和 `b5d37a9`，当时通过 394 项测试。本轮未改动或合并 StudyAgent。

- [本地远端集成测试](tests/remote.spec.ts) 使用临时裸 Git 仓库、真实 worktree 和磁盘 SQLite。模拟 GitHub 地址校验结果及 REST 响应，首次建 PR 后丢弃回执，重开数据库后只读恢复。审查重放两次只投递一次，返工后核对两次真实本地推送、一次建单请求和合并时间回传。只读预检已验证无配置时在联网前退出。

## 未决事项与下一步

- 真实 GitHub 闭环仍需获准的测试仓库、机器人身份、API 令牌及 Git 推送权限。当前无生效的 config.json 或专用令牌。条件具备后先运行 `npm run github:check`。模拟验收已覆盖建 PR、审查、返工复用、合并、重开、断线对账和拒绝冒领，未向 GitHub 推送或发消息。外部验收步骤见 [审计记录](audit/README.md#真实-github-验收条件)。
- 未消耗真实额度至上限，额度恢复、缺字段与上下文溢出按模拟事件回归。缺少普通额度明确许可时保留等待。升级 Codex 后重跑投递探针，原始通知的核对依赖当前 rollout 格式。
