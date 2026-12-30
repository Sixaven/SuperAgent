# SuperAgent

本地多 Agent 开发工具。你在交互式终端提交需求，DeepSeek 的领域引擎管理工单，Codex App Server 负责研判和执行。默认只生成本地提交。工作区与学习服务的数据库相互独立。

## 启动

已在 Windows、Node 22.17、Git 和 codex-cli 0.180.0-alpha.5.1 上验证。需要能从 PATH 启动 codex.exe，具备有效的 Codex 登录和 Git 提交身份。首次安装运行 `npm ci`。目前使用 Node 的实验性 TypeScript 转换与 SQLite。

```powershell
Set-Location D:\VsCode\Project\SuperAgent
npm start
```

默认目标为同级 StudyAgent。可在启动前设置 `$env:SUPERAGENT_REPO` 为另一个可信 Git 仓库的根目录。先检查当前分支，工单从已提交的 HEAD 创建 worktree，不复制主目录的未提交改动。目标须有至少一次提交且检出了分支。包含 package-lock.json 的工作区会自动执行 `npm ci --ignore-scripts`。

直接输入需求，例如“为 learning:coverage 增加 --summary 参数并验证两种模式的退出码”。消息会发往 Codex 并消耗账号额度。输入后可退出界面再连接，未确认的操作留在后台。工单记录、代码和日志保存在本机，勿在工单中输入密钥。

| 命令 | 用法 |
| --- | --- |
| `/list`、`/log` | 查看工单、研判或错误。交互终端每 3 秒更新列表。 |
| `/watch 编号` | 查看 Worker、子 Agent、最近事件、报告和审批数。每 3 秒检查变化，输入时暂停刷新，`/list` 返回。 |
| `/timeline 编号`、`/tokens 编号` | 查看最近 50 条事件（UTC）或各线程累计用量。 |
| `/review 编号` | 按文件审查从工单基线到交付提交的差异。 |
| `/show 编号`、`/diff 编号` | 查看执行记录、目录、变更和最新交付哈希。编号可用唯一前缀。 |
| `/tell 编号 内容` | 补充要求。活跃会话尝试追加指令，轮次变化时在后续轮次处理。已完成的本地工单可重新打开。 |
| `/approvals`、`/approve 请求号`、`/deny 请求号` | 核对单次命令或文件审批。额外权限扩张请求默认拒绝。 |
| `/status 编号` | 请求等待外部事件的执行者只读汇报。`/watch` 只读本地记录，`/status` 会发起模型轮次。 |
| `/problems`、`/reassess 决策号`、`/dismiss 决策号` | 查看研判失败、重新排队原批消息或隐藏记录。决策号可用唯一前缀。 |
| `/settle 编号` | 工单显示“待收尾”时，重新核对并清理该工单的父子线程后台终端。失败记录会保留，清理成功不会重新派工。 |
| `/stop 编号`、`/retry 编号` | 请求停止，或在核对阻塞、失败的工单后重试。已主动停止的工单需要重新发起。 |
| `/merge 编号 完整提交哈希` | 仅允许在原目标分支、两边都干净且 SHA 未变时快进合并。分叉时保留两边，交由用户处理。 |
| `/quit`、`/shutdown` | 关闭界面保留后台，或空闲时关闭后台。修改配置后需重启后台。 |

也可以执行 `npm start -- --once /list`。命令行模式也会启动后台。启动不会安装系统服务，不承诺重启电脑后自动运行。后台异常退出后，下次启动将未完成的写入标为待核对，先检查 worktree、执行记录、Git 历史和 PR，再决定是否重试。不会自行删除工单分支或工作区。

## 追加、退回与恢复

- `/tell` 只将人工要求交给指定工单。执行者已经提交最终报告时，追加内容留到下一轮。新线程可用 `orchestrator_handback` 退回超出授权范围的独立要求。原版 [followupOwners](src/core/model.ts) 判断还有哪些执行者负责，最后一个执行者退回后由 [Evals](src/core/evals.ts) 重新排队。主会话重新研判是否立项。退回不会复制原工单的工作区或未合并代码。
- 同一批消息里只有一条明确指向某个工单时，主会话可以单独附加该消息。其余消息交回原版引擎重评。批量研判不允许直接停止工单，可用 `/stop` 单独指定。
- 研判从 Codex 开始轮次时计时。超过 180 秒未决策，原版引擎最多重新排队两次。宿主中断旧轮次并换用新的只读线程。连续超时或研判出错后使用 `/problems` 检查。对同一批消息只要一条已经进入其他研判，就拒绝整批重放。
- 追加消息在启动轮次前投递失败时，查看 `/show` 后使用 `/retry`。原版 [Assignments](src/core/assignments.ts) 记录失败，[Tickets](src/core/tickets.ts) 保留待投递输入并创建下一次执行记录。后台异常退出仍需人工核对后重试。
- 升级前先在空闲时执行 `/shutdown`，然后重新启动。已创建的 Codex 线程沿用原工具集合，退回和等待事件能力适用于升级后首次创建执行线程的工单。

## 跟踪和审查工单

以教材覆盖摘要工单为例，先输入 `/watch 0df92dc1`，再输入 `/review 0df92dc1`。输入 `3` 并回车查看第三个文件，用 `n`、`p` 前后翻页，`0` 返回目录，`q` 回到跟踪界面。每次输入后按回车。审查时暂停自动刷新，普通文字不会创建任务。需要返工时可用 `/tell 0df92dc1 修改要求`。

翻页会核对完整提交哈希。交付版本变化后请重新进入审查。未提交内容用 `/diff` 查看。

用量按线程保留最新累计值，缓存输入已包含在输入中，共享研判线程不计入工单。旧工单缺失的用量显示为未上报，历史子 Agent 无法确定父线程时单独列出。

## GitHub 可选接入

无 config.json 时完全本地交付。要开启远程模式，将 [config.example.json](config.example.json) 复制为 config.json，核对 repository、account 和 allowed。account 是机器人账号，忽略自身消息。allowed 是可以发起和追加任务的 GitHub 用户名列表，只填写受信任的用户，空列表不接收人工指令。设置进程环境变量 `SUPERAGENT_GITHUB_TOKEN` 提供所需的仓库 API 访问权限，Git 推送使用独立的本机凭据。只在有权限的仓库启用。

- delivery 选择 local 或 github。选择 github 后，Worker 报告就绪且产生提交时，后台会推送 origin 的开发分支并创建或复用 PR。不会执行远程合并。配置 github 同时开启轮询，首轮从启动时间附近开始。
- 默认每 60 秒跟进已有 PR 的评论、审查、检查和合并状态。trackComments、trackReviews、trackChecks 可以分别关闭。observeIssues、observePulls、observeComments、observeCi 按需扩大到整个仓库。CI 失败会作为已有工单的上下文；默认分支 CI 记录事件，不独立授予开发权限。
- 仅支持 github.com。Checks 每页读取 100 项，分页失败时保留上一份快照。相同提交上已知的失败项不会因其他检查变化重复派发。推送前要求 origin 仅有一个推送地址且与配置匹配。API 限流或网络中断时延迟重试。使用相同工单分支核对已存在的 PR，外部操作与 SQLite 不能跨系统原子提交。断网后应通过 /log 和远程仓库核对。
- 这是本机个人开发工具。Agent 可以在工作区执行目标仓库命令。仅对可信代码使用。子 Agent 的只读分工由指令约束，工作树隔离以工单为单位。默认策略只接收明确授权的开发请求，不自动认领陌生人消息。

## 停止与收尾

`/stop` 发出中断后，正在执行的工单先进入收尾阶段。宿主检查子线程状态和 App Server 报告的后台终端。正常交付时等待终端退出，中断时清理关联终端并核对结果。仍有终端或接口异常时保留记录，禁止本地合并。使用 `/show 编号` 检查详情，再用 `/settle 编号` 重试。宿主只处理 App Server 管理的终端，不能保证发现独立脱离会话的外部进程。

## 从一次请求阅读源码

1. [main.ts](src/main.ts) 通过本地命名管道把界面与后台分离。[console.ts](src/console.ts) 将命令交给宿主。
2. [engine.ts](src/engine.ts) 注入策略和端口。[原版引擎](src/core/engine.ts) 执行 receive、evaluateDue、decide 和 report。[store.ts](src/store.ts) 将工单和待执行操作保存在同一 SQLite 事务。
3. [host.ts](src/host.ts) 在事务提交后执行研判、派工、追加和停止。最多同时处理三个动作，同一工单串行写入。[workspace.ts](src/workspace.ts) 建立隔离分支。
4. [codex.ts](src/codex.ts) 通过标准输入输出连接 App Server。主线程只读，各工单有独立持久线程。动态工具传递路由、退回和报告，宿主检查线程、轮次和执行记录。模型报告 ready 代表交付候选，不保证所有验证通过，合并前请核对测试证据。
5. [github.ts](src/github.ts) 组合轮询与 PR 交付。来源事件由原版 [github-trigger.ts](src/sources/github-trigger.ts) 规范化。

## 验证与上游

`npm run verify` 校验上游文件，`npm run check` 检查类型，`npm run format:check` 检查自有代码，`npm test` 运行离线测试。只在需要真实模型验证时使用 `npm run probe`，它会创建真实会话并消耗额度。协议变化时可运行 `codex app-server generate-ts --experimental --out .local/protocol` 对照本机类型。

另外两个可选实测会调用真实 Codex，消耗账号额度。测试材料保存在本仓库忽略的 .local 目录，均不触碰目标仓库。

- `npm run probe:parallel` 在临时 Git 仓库发起两张工单，验证真实轮次重叠、相同文件名内容互不干扰、提交与工单匹配。
- `npm run probe:stop` 委派子 Agent 执行一个写入自身 PID 的定时进程，中断父会话，核对线程、终端列表和进程是否提前退出。

上游 [DeepSeek SuperAgent 原型](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4) 采用 [MIT 许可](LICENSE.deepseek)。[校验清单](UPSTREAM.sha256) 包括未修改的 src/core、GitHub 事件与文本工具、两套上游测试及许可证。保留原版源码风格。SQLite 适配、宿主、终端和 Codex 协议为本项目实现。
