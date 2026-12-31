# SuperAgent 开发交接

## 当前成果

- P1.1 已接入原版 poll、github-pull、github-read 和 GitHub 读取测试，原样文件 32 项。按流保存游标和失败退避，认领及合并时间回传、CI 快照去重已离线验证。没有真实仓库凭据，真实外部联调仍待验证。

- P0.2 原样引入 Effects 和 HealthBoard，接入 [Codex 投递](src/delivery.ts)、[本地发件箱](src/outbox.ts) 及 [GitHub 发布对账](src/publication.ts)。使用 `/health`、`/inbox`、`/publication` 和 `/reconcile`，显式继续发布的限制见 [README](README.md#发布中断与对账)。

- P0.1 已接入原版 admission、policy、limits。[授权适配](src/authorization.ts) 管理版本、工单复核和发布授权。终端 `/policy` 查看，`/reload` 读取配置。默认只观察推断候选，未开启自动接单。撤权会停止工单。旧工单的升级规则见 [README](README.md#准入撤权与配置重载)。

- [源码对齐审计](audit/README.md) 对照本地 cbd54f1 和上游 8c32a9d 全部 216 个文件。新增 6 组离线探针，未调整运行逻辑。

独立 TypeScript 工具以 DeepSeek 原型 8c32a9d 的 15 个原版核心文件调度 Codex App Server。入口见 [README](README.md)。基线版本 1ea6185 之后新增以下能力。

- [恢复调度](src/recovery.ts) 通过 App Server 结构化错误区分瞬时故障、账户用量、上下文溢出和硬性限制。复用上游 RetryHealth、transient、assignmentInterrupted。重试和额度等待持久化，`/health` 查看。新 Worker 用 [handoff](src/handoff.ts) 保留阶段成果和问题，`/handoff 编号` 查看。
- [收件箱](src/inbox.ts) 复用 followupRelay、reportRelay、人工输入判定和原版 Engine。主会话异步接收通知，`/follow 接收工单 来源工单` 可持续转发报告。Worker 支持 `orchestrator_background` 和 [后台活动检查](src/settle.ts)，结果通过 note 唤醒。旧 Worker 保留旧工具集合。
- [报告投影](src/relay.ts) 复用上游工单卡片和报告转发函数，独立于原样保留的 28 个文件。[上下文](src/context.ts) 通过 Engine.note 和 followForContext 传递事实与讨论。[委派](src/delegate.ts) 负责只读线程、并行收集、停止和记录。TUI 用 `/tasks 编号` 核对结果。
- [宿主](src/host.ts) 通过原版引擎处理定向追加、批内附加、执行者退回、等待状态、投递失败及研判超时。终端支持 `/status`、`/problems`、`/reassess` 和 `/dismiss`。旧 Codex 线程保留创建时的工具集合。
- [终端界面](src/ui) 支持跟踪工单、查看事件和线程用量、按文件审查固定提交。共享研判用量不分摊，旧工单不补算。
- [收尾逻辑](src/settle.ts) 分开核对父子会话及其后台终端。中断后按线程清理，等待全部核对结果。失败时保留记录，TUI 可用 `/settle 编号` 重新核对，禁止合并尚未收尾的工单。
- [GitHub](src/github.ts) 分页读取检查项，整轮成功后再保存快照。相同提交上其他检查变化不会让已有失败反复派工。推送前核对全部推送地址。
- 五项可选真实探针使用 .local 下独立目录，不操作学习服务和 StudyAgent 代码。

## 验证范围

- Windows、Node 22.17、codex-cli 0.180.0-alpha.5.1。格式、类型、上游 28 个文件校验通过。545 项离线测试通过，含原版 157 项、适配原版策略用例 302 项。本轮新增原版队列 13 项、投递 12 项、发布 13 项。`npm run probe:delivery` 使用隔离的真实 App Server 与 SQLite，重启后确认只注入一次，未启动模型轮次。终端列表、重复收尾和空闲关闭实测通过。
- 本轮 `npm run probe:recovery` 给临时工单 282c1c5c 注入一次模拟 503，等待至少 15 秒后真实 Codex 保存交接、委派、恢复、验证和交付，临时仓库提交 f6eb731。新增 10 项离线测试覆盖连续失败、配额复查、交接、研判去重和发布中断。后续增加的账户许可复查使用模拟事件验证。
- 此前 `npm run probe:background` 在临时仓库完成真实工单 bc3e1bf8，提交 9f416e6。一次后台委派、一次结果输入，同一执行记录恢复、验证并交付，收件箱清空。7 项新增测试覆盖异步投递重试、工单订阅、人工唤醒、后台结果与人工输入合批、后台超时、停止和迟到回执。
- 此前 `npm run probe:delegate` 在临时仓库创建工单 5a51bc54，未指定分工。Worker 自动派发统计接口、CLI 兼容性和测试设计三项调查，完成提交 f0a45fe。宿主独立执行 node --test 通过 6 项。后续补充报告全文读取、子任务启动前持久化和重启标记，使用离线测试回归。
- `npm run probe:parallel` 在临时仓库并发执行两张真实工单，两者分别提交 result.txt，内容为 alpha 与 beta，轮次有重叠，原目录不含该文件。两张工单均记录各自 Worker 和子 Agent 的用量。
- 此前 `npm run probe:stop` 在子 Agent 运行 45 秒定时命令期间中断父线程。复现子线程空闲后仍有后台终端的情况。修复后验证父子轮次已中断、终端列表为空、PID 已退出且未到自然结束时间。只核对 App Server 管理的进程。
- GitHub 离线覆盖第 101 项失败、分页中断、重复事件、限流、PR 创建回执丢失后复用，以及多推送地址拒绝。未连接真实 GitHub 仓库。
- 上一轮 StudyAgent 基线 b767931，工单 0df92dc10764f21ccc8ec8d6cec9d40a，独立分支提交 3bdeb17 与 b5d37a9。此前在交互终端核对了该工单的历史 Agent、5 个文件的审查目录、翻页和返回。该工单在自己的 worktree 通过 394 项测试。它与当前 StudyAgent 工作区的同主题修改分开维护。本轮未合并或修改该工作区。

## 未决事项与下一步

`node --experimental-transform-types audit/probe.mjs` 已复核 A 为 inferred、B 为 false。C、D 已回归验证，下一步 P1.2。E、F 归 P1.2。本轮 GitHub 发布仅模拟，未操作目标远端仓库或 StudyAgent。

默认本地交付。未消耗真实额度至上限，实际额度恢复和上下文溢出仍需观察。旧版 App Server 缺少常规额度许可字段时等待会持续。跨工单引用、持续订阅及原生后台终端超时已用模拟事件验证。原始通知的历史核对依赖当前 Codex rollout 格式，升级后重跑投递探针。新工单的退回与等待汇报还需真实模型端到端验证。真实 GitHub 联调需配置授权测试仓库、机器人身份和凭据，再核对创建 PR、审查反馈与合并状态回传。App Server 更换版本时重新运行探针，特别核对后台终端接口。
