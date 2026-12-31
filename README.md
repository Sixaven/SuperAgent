# SuperAgent

本地多 Agent 开发工具。你在交互式终端提交需求，DeepSeek 的领域引擎管理工单，Codex App Server 负责研判和执行。默认只生成本地提交。工作区与学习服务的数据库相互独立。

[第二轮实施结果](audit/implementation-p1-p2.md) · [第二轮调度与协作审计](audit/alignment-a93e63d.md) · [216 个文件对照](audit/files-a93e63d.md) · [历史审计](audit/README.md)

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
| `/health` | 查看 Codex 内部额度等待、账号复查时间及排队重试，时间均为 UTC。 |
| `/handoff 编号` | 查看最近一次交接的成果、验证、下一步和待答复问题。 |
| `/inbox` | 查看主会话下一批待投递通知，最多 12 条。 |
| `/follow 接收工单 来源工单`、`/unfollow 接收工单 来源工单` | 订阅或取消后续报告。订阅可能唤醒 Worker 并消耗模型额度。 |
| `/links` | 查看报告订阅，箭头由来源指向接收方。 |
| `/tasks 编号` | 查看每项只读委派、子线程尾号、状态和结论，含失败记录。 |
| `/status 编号` | 请求等待外部事件的执行者只读汇报。`/watch` 只读本地记录，`/status` 会发起模型轮次。 |
| `/problems`、`/reassess 决策号`、`/dismiss 决策号` | 查看研判失败、重新排队原批消息或隐藏记录。决策号可用唯一前缀。 |
| `/settle 编号` | 工单显示“待收尾”时，重新核对并清理该工单的父子线程后台终端。失败记录会保留，清理成功不会重新派工。 |
| `/stop 编号`、`/retry 编号` | 请求停止，或在核对阻塞、失败的工单后重试。已主动停止的工单需要重新发起。 |
| `/merge 编号 完整提交哈希` | 仅允许在原目标分支、两边都干净且 SHA 未变时快进合并。分叉时保留两边，交由用户处理。 |
| `/quit`、`/shutdown` | 关闭界面保留后台，或空闲时关闭后台。修改配置后需重启后台。 |

也可以执行 `npm start -- --once /list`。命令行模式也会启动后台。启动不会安装系统服务，不承诺重启电脑后自动运行。后台异常退出后，下次启动按执行阶段核对未完成工单。标为待核对的工单应先检查 worktree、执行记录、Git 历史和 PR，再决定是否重试。不会自行删除工单分支或工作区。

## 版本和投递排查

| 终端命令 | 可以核对的事实 |
| --- | --- |
| `/policies`、`/policies 2` | 最近 50 个策略版本或指定快照。查看相对上一版的准入、白名单和观察设置变化，以及收到策略输入的工单。升级已有库时只保留能读到的旧快照。 |
| `/prompts`、`/prompts 1` | 查看内置主会话与 Worker 指令版本。变化后在启动时留存新版本，不保存每次拼接的用户输入。 |
| `/trace 工单编号` | 查看准入依据、当前执行、最近启动的线程和轮次、当时的提示与策略版本、未决回执、最近 20 条输入、重试时间和交接证据。接口受理后仍可处于未读状态。 |
| `/health` | 查看模型退避、本地发件箱、主会话投递，以及启用 GitHub 后各监听流的游标和最早复查计划。 |
| `/unsubscribe github:9` | 按原版规则取消该线程的订阅，可能影响多个工单。只想停止一条报告转发时使用 `/unfollow 接收工单 来源工单`。 |

`/list` 的短编号用于终端命令。用自然语言要求跨线程追加或停止时，通过 `/show 短编号` 查看并写明完整的 32 位目标编号。也可以直接用 `/tell 短编号 内容` 或 `/stop 短编号`。

## 调度、反馈和观察

|终端命令|作用|
|---|---|
|`/queue`|查看主会话、Worker 槽位、积压、暂停和退避原因。|
|`/pause`、`/resume`|暂停或恢复新轮次、追加投递和本地回复。暂停期间仍接收消息和停止请求，运行中的任务继续收尾。暂停状态随仓库持久化。|
|`/feedback`|查看待协调事件和最近 20 条协调结果，包括本地问题、答复和回复状态。|
|`/allow-retry 编号`|只授权主 Agent 针对当前失败尝试一次重试，执行版本改变后失效。要直接登记重试用 `/retry 编号`。|
|`/observations`|查看最近 20 份只读规则评估，包含匹配证据和可能的提案。|

主会话可以在没有新需求时处理 Worker 的问题、答复和结果，每个有效反馈可能额外消耗一个 Codex 轮次。候选和反馈轮流使用主槽位。反馈只能读取本次工单、对应消息和已提供的相关工单。可向有报告引用关系的等待工单转交原文摘录或请求一次状态。同一对执行之间最多转交一次摘录。主会话不会替人回答问题，用户仍用 `/tell 编号 内容` 回复。确认消息和结果仅在本地交付。

在已有 `config.json` 中按需合并以下字段。默认不配置规则，不增加观察模型调用。

```json
{
  "executor": { "maxWorkers": 3 },
  "evaluation": "observe",
  "rules": [
    {"id":"confirmed_bug","name":"明确缺陷","enabled":true,"instruction":"只记录明确要求修复且目标行为有依据的缺陷。"}
  ],
  "promptAppend": {"worker":"报告中列明复现命令和验证结果。"}
}
```

`executor.maxWorkers` 范围 1 至 16，缩容保留正在执行的 Worker。规则和并发可用 `/reload` 更新。可选 `models` 与 `promptAppend` 均按 `main`、`worker`、`feedback`、`observe` 分别设置字符串，前者填本机可用的 Codex 模型名，后者在内置指令前补充项目约定。修改这两项后需在空闲时 `/shutdown` 并重新启动。规则评估还需要启用对应 GitHub 观察范围和发送者白名单。窗口最多读取 3 页，选前 5 条和来源前后各 5 条。评估结果只供查阅。

## 主会话、Worker 和委派

[批量路由](src/routing.ts) 每轮最多向主会话提供 20 张本机操作员候选卡。不同外部来源的请求不跨线程合批。每项独立校验和提交，有问题的项返回原因，未处理的工单留在队列。操作目标重试或重开后，旧卡不能再停止新执行。接单范围来自准入检查通过的原文，`worktree_name` 只用作显示别名，Git 分支仍按唯一工单编号隔离。

[Worker 资源](src/resources.ts) 限于本工单、已到达的授权消息、订阅期间获准读取的关联报告版本和相关线程。可分页查看当前执行、输入、报告及过滤后的消息历史。新建的第 8 版 Worker 可用 `orchestrator_answer` 向本次执行已读的人工追问提交答复。新 Worker 可使用 `orchestrator_ack` 确认接手，`orchestrator_thread_unrelated` 退订无关的辅助讨论。来源线程和正式绑定的 PR 受引擎保护。接单确认与追加确认使用稳定消息编号，默认只在本地留回执，不向 GitHub 发布评论。路由附注最多 30 词，确认最多 100 词，中文按分词计算。

主会话判断是否接单、附加到已有工单或停止。技术方案与分工由工单 Worker 决定。简单工作可以直接执行。复杂工作先汇报拆解和验收条件，可调用 `orchestrator_delegate` 并行核对接口、实现和测试等独立问题。Worker 收到各项结论后按依赖顺序实现和验证，最终交付一份提交。用 `/watch` 查看进度，`/tasks` 核对每项结论，`/review` 核对实际改动。

[委派适配](src/delegate.ts) 用独立的只读 Codex 线程共享工单目录。每轮最多三个不同任务，单项结果最多保留 4000 字符，批次超过十分钟中断剩余调查。单项失败会返回给 Worker，其他结果仍可用。停止工单时中断委派，等待收尾。主 Worker 是唯一负责写入的执行者。自动拆解由模型判断，未强制每轮拆分，也未实现跨工单依赖图或并行写入。

[报告投影](src/relay.ts) 从原版 [cards.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/cards.ts)、[notices.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts) 与 github-pull.ts 提取函数，适配导入和格式，沿用 [MIT 许可](LICENSE.deepseek)。[上下文适配](src/context.ts) 使用以下规则。

- 主会话在下一次研判时查看最多 12 张最近的结果或提问卡片，常规进度只留在工单内。摘要按上游规则截取 600 字符，`orchestrator_read` 可读取所列报告全文。只有需要协调的反馈才会独立唤醒主会话。
- 主会话可先用 `orchestrator_note` 从最多三份报告各摘录一条事实，每条不超过 100 词和 600 字符。接单或附加成功时同事务写入原版 `Engine.note`，来源变化会跳过旧摘录。这些事实不授予权限，也不会复制来源工单的代码。
- Worker 可通过 `orchestrator_follow` 订阅被引用工单的来源讨论或未关闭的关联 PR。原版 `followForContext` 只传递后续上下文，不转移消息归属，也不唤醒已结束的工单。`/tell` 始终定向投递。
- 升级后空闲时用 `/shutdown` 重启后台。主会话按需更换工具版本。已有 Worker 保留历史和原工具集合，请用新建 Worker 体验异步委派。

## 收件箱、后台唤醒和持续协作

[收件箱](src/inbox.ts) 复用原版 [notices.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts) 的 followupRelay、reportRelay 和原版 [执行器](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts) 的人工输入判定。以下投递和唤醒由 Codex 适配层实现。

- 人工追加、提问和结果通知与工单变更在同一 SQLite 事务中保存。原版 [Effects](src/app/effects.ts) 按顺序发送主会话通知，同键更新保留队列位置，旧回执不能清除新内容。第一次失败后等待 2 秒，后续按倍数增加，最长 60 秒。连续失败 3 次后 `/health` 显示错误。`/inbox` 查看待送达消息。
- [追加停止](src/followup-stop.ts) 在新消息入库时检查人工身份、工单归属和当前执行。单独一行 `停止工单 <完整32位编号>` 或 `stop <完整32位编号>` 只停指定工单。仅有一个负责工单时也可用 `停一下` 或 `stop`。使用 `都先停一下` 或 `stop all` 会停止这条消息实际到达的全部负责工单，旁听工单不受影响。`/tell` 只送达指定工单。引用、模型转发和通知重放不走这条控制路径。直接管理工单仍可用 `/stop`。
- [人工交接](src/wakeup.ts) 期间，后台结束不会清除未答问题。尚在运行的只读委派会收到取消请求。收集到的结论或中断信息按执行编号保存，随下一条有效人工输入一起交给 Worker。Worker 用空的 `human_action` 明确清除问题。
- [投递适配](src/delivery.ts) 对每份通知生成稳定 ID，随研判携带，或在主会话空闲时逐条调用 `thread/inject_items`，不唤醒模型。回执丢失后先查指定线程。当前 Codex 的原始注入项不出现在普通轮次历史中，因此只读检查 App Server 返回的、与该线程 ID 相符的 rollout 文件，按完整通知匹配。路径不可用或历史不完整时保留记录。切换主线程时允许向新目标补送。通知只作参考，不授权派工。
- Worker 通过 `clientUserMessageId` 关联输入。启动响应和 steer 响应只表明受理。匹配的用户消息事件、持久历史，或本次启动轮次产生的工具调用用于确认读取。消息入史不能证明模型已经完成工作。重启时，只有确认历史中没有相应启动输入且满足恢复条件，才重新排队。已经开始但执行结果未知的工作仍需人工核对。协议版本、历史裁剪和跨系统断电窗口会影响判断，不承诺端到端恰好一次。
- [发件箱](src/outbox.ts) 复用原版的持久回执、去重和撤回方式。只启用本地日志交付，外部渠道回复记为 dropped，不会自动向 GitHub 发送评论。
- Worker 可用 `orchestrator_background` 启动一次只读调查，继续独立工作，然后报告 waiting 并结束当前轮次。该批结束且收尾成功后，结果通过原版 `Engine.note` 写回原工单，与待处理的人工补充一起在同一线程继续。运行中新增的输入优先尝试 `turn/steer`，失败或回执过晚时先核对历史，再决定是否留给下一轮。后台调查中断后可用 `/tasks` 核对保留的记录。
- [后台检查](src/settle.ts) 在 Worker 报告 waiting 或未给最终报告时检查 App Server 可见的终端和子线程。后台活动仍占用 Worker 名额。观察到的活动全部结束后合并唤醒，终端消失只表示不再运行，退出码需另行核对。最长观察 30 分钟，超限时尝试中断并清理，成功后进入等待，清理失败用 `/settle` 核对。与原版不同，这里也会中断超时的子线程。自建只读委派仍有十分钟的独立限制。
- 例如 `/follow bbbb aaaa` 让工单 bbbb 接收 aaaa 后续的非进度报告。只转发状态及前 600 字符，不共享分支和写权限。相邻相同报告去重，禁止循环订阅。已结束或等待审查的接收方跳过转发，失败和受阻状态遵循原版自动输入暂缓规则。`/unfollow bbbb aaaa` 只取消未来转发。这是本项目额外提供的显式工单订阅，与原版讨论线程订阅独立。

## 追加、退回与恢复

- `/tell` 只将人工要求交给指定工单。执行者已经提交最终报告时，追加内容留到下一轮。新线程可用 `orchestrator_handback` 退回超出授权范围的独立要求。原版 [followupOwners](src/core/model.ts) 判断还有哪些执行者负责，最后一个执行者退回后由 [Evals](src/core/evals.ts) 重新排队。主会话重新研判是否立项。退回不会复制原工单的工作区或未合并代码。
- 同一批消息里只有一条明确指向某个工单时，主会话可以单独附加该消息。其余消息交回原版引擎重评。一张候选卡包含多条消息时不能直接停止工单，可用 `/stop` 单独指定。
- 研判从 Codex 开始轮次时计时。超过 180 秒未决策，原版引擎最多重新排队两次。宿主中断旧轮次并换用新的只读线程。决定已提交后另等 30 秒，若仍缺完成事件，用最多 3 秒核对线程。确认末轮已完成则复用线程，否则隔离并请求中断，已提交的决定不重新执行。连续超时或研判出错后使用 `/problems` 检查。对同一批消息只要一条已经进入其他研判，就拒绝整批重放。
- 追加消息在启动前因可识别的瞬时连接错误投递失败时，按 15、30、60 秒有限重试。重启核对队列缺口，明确丢失的 Worker 线程只有在交接或末次报告可用、无未决副作用时才重建。研判投递状态不明时使用 `/problems` 核对。投递重试耗尽时，查看 `/show` 后使用 `/retry`。原版 [Assignments](src/core/assignments.ts) 记录失败，[Tickets](src/core/tickets.ts) 保留待投递输入并创建下一次执行记录。
- 升级前先在空闲时执行 `/shutdown`，然后重新启动。已创建的 Codex 线程沿用原工具集合，退回和等待事件能力适用于升级后首次创建执行线程的工单。

## 跟踪和审查工单

以教材覆盖摘要工单为例，先输入 `/watch 0df92dc1`，再输入 `/review 0df92dc1`。输入 `3` 并回车查看第三个文件，用 `n`、`p` 前后翻页，`0` 返回目录，`q` 回到跟踪界面。每次输入后按回车。审查时暂停自动刷新，普通文字不会创建任务。需要返工时可用 `/tell 0df92dc1 修改要求`。

翻页会核对完整提交哈希。交付版本变化后请重新进入审查。未提交内容用 `/diff` 查看。

用量按线程保留最新累计值，缓存输入已包含在输入中，共享研判线程不计入工单。旧工单缺失的用量显示为未上报，历史子 Agent 无法确定父线程时单独列出。

## GitHub 可选接入

无 config.json 时完全本地交付。要开启远程模式，将 [config.example.json](config.example.json) 复制为 config.json，核对 repository、account 和 allowed。account 是机器人账号，忽略自身消息。allowed 是可以发起和追加任务的 GitHub 用户名列表，只填写受信任的用户，空列表不接收人工指令。设置进程环境变量 `SUPERAGENT_GITHUB_TOKEN` 提供所需的仓库 API 访问权限，Git 推送使用独立的本机凭据。只在有权限的仓库启用。

- delivery 选择 local 或 github。选择 github 后，Worker 报告就绪且产生提交时，后台会推送 origin 的开发分支并创建或复用 PR。不会执行远程合并。配置 github 同时开启轮询，首轮从启动时间附近开始。
- 默认每 60 秒跟进已有 PR 的评论、审查、检查和合并状态。trackComments、trackReviews、trackChecks 可以分别关闭。observeIssues、observePulls、observeComments、observeCi 按需扩大到整个仓库。CI 失败会作为已有工单的上下文；默认分支 CI 记录事件，不独立授予开发权限。
- 仅支持 github.com。Checks 每页读取 100 项，分页失败时保留上一份快照。PR 首次观测只记录基线，之后检查或提交状态快照变化时发送一次更新。默认分支只在失败集合变化或完全恢复时通知。推送前要求 origin 仅有一个推送地址且与配置匹配。API 限流或网络中断时延迟重试。按照机器人账号、仓库、工单分支、目标分支和唯一归属核对已存在的 PR。返工推送前固定仍在跟踪的 PR 编号，查询不到时暂停发布，外部操作与 SQLite 不能跨系统原子提交。断网后应通过 /log 和远程仓库核对。
- 这是本机个人开发工具。Agent 可以在工作区执行目标仓库命令。仅对可信代码使用。通过委派工具创建的子线程使用只读沙箱，模型原生派生的其他线程仍依赖其自身权限配置，工作树隔离以工单为单位。默认策略只接收明确授权的开发请求，不自动认领陌生人消息。

### 发布前只读检查

在 SuperAgent 仓库运行 `npm run github:check`。命令读取 config.json、SUPERAGENT_REPO 和 SUPERAGENT_GITHUB_TOKEN，不启动后台或模型，不提交和推送。它与实际发布共用 origin 检查，并通过 GitHub GET 核对当前用户、仓库、目标分支和 PR 列表。令牌需能读取 `/user`。账号与配置不匹配时停止，缺少独立审查者、关闭审查监听、基线不同或处于本地交付模式时输出提示。只读检查无法证明具有远端写入权限。

### GitHub 来源与认领

可选 `github.notifications` 读取当前仓库的用户通知，不改变已读状态。默认关闭。通知回放的评论和审查也受 trackComments 和 trackReviews 控制。全仓观察与各订阅线程独立保存游标，回看 5 秒，按确定性事件 ID 去重。无活跃工单的订阅保留最近 14 天。单页失败只阻塞对应流，限流时整体遵守服务端时间。

- `/claim 工单编号 PR编号` 显式认领来源 PR 或机器人在该工单分支创建的 PR。只允许一个活跃所有者，使用远端合并或关闭时间。新 Worker 可调用 `orchestrator_claim_pr`。仅关注上下文不会获得 PR 归属。
- `/github github/issues/7/comments/1`、`/github github/pulls/9/checks`、`/github github/pulls/9/thread/123` 可读讨论、CI 和行内审查。终端另支持 `github/file/README.md` 和 `github/directory/src`。Worker 只能读取其已订阅讨论。外部信息只作参考。

### 准入、撤权与配置重载

- 仅处理已被轮询采集的事件。白名单按 GitHub 用户名忽略大小写匹配。点名机器人的白名单请求可以进入研判，已有工单线程内的授权追加可直接到 Worker。开启全仓观察不会自动接单，陌生人和机器人不能通过人工消息入口派工。
- 顶层 `evaluation` 默认 `observe`。未点名且无在办关系的白名单消息按原版归为推断候选，未配置启用规则时直接记录忽略。配置规则后只读评估，满足条件时记录 `would_accept`，不启动 Worker。设为 `off` 可关闭推断。可在 `github.admission` 下按 `issues`、`pulls`、`comments` 分别设置，例如 `{"issues":{"listedUnaddressed":"ignore"}}`。只接受 `ignore` 或 `inferred`。暂未开放 `auto`。
- 编辑 config.json 后在终端输入 `/reload` 才应用变更，或重启后台。用 `/policy` 查看版本、推断方式、交付目标与名单。重载可调整白名单、观察和跟踪选项、交付模式及轮询间隔。首次接入、移除 GitHub 或更换账号、凭据需要重启。已绑定的仓库不能直接换成另一仓库。配置错误会拒绝重载。
- 启动与重载时复核在办工单。策略版本改变会让未决研判重新排队，轮询间隔变化不改变版本。撤销发起人权限会停止对应工单，清理待执行任务并请求中断活跃 Worker。重新授权后需重新提交。旧版只记录 listed 且无法确认曾点名的 GitHub 工单也会停止。已执行的本地操作和发出的网络请求无法撤回。
- 撤销追加消息发送者的授权时，会取消其待投通知、阻止原文再次进入交接或输入重放。占位提示不算已读。重新授权后请发送新消息。审计原文和不确定的投递回执保留，已经进入模型历史的内容无法撤回。
- 只有收件时已允许向同一仓库、同一机器人身份交付的请求，才可在当前配置仍授权时发布。升级前没有记录发布授权的工单及本地请求保留本地成果。远端查询后、推送后分别复核，若推送已经完成，撤权可以阻止后续建 PR，但不会删除分支。
- Git、依赖准备与 App Server 子进程不继承宿主 Git 仓库定位变量、环境注入的 Git 配置项及常见 GitHub 令牌。仍需信任所在机器和目标项目，本机 Git 凭据不是进程隔离边界。

### 发布中断与对账

[发布记录](src/publication.ts) 保存执行编号、仓库、源分支、目标分支、完整提交哈希及 PR 编号。推送固定 SHA，建 PR 前先记意图。绑定 PR、恢复报告或安排待处理输入与结清记录在同一事务内完成。异常和重启时优先只读核对 GitHub。远端结果不明确时不自动重发推送或建 PR 请求。

|终端命令|用途|
|---|---|
|`/publication 编号`|查看当前发布阶段与完整 SHA。pushing 为推送待确认，pushed 为已推送，creating 为建 PR 待确认，confirmed 为已取得回执，bound 为完成绑定|
|`/reconcile 编号`|只读查询远端，匹配唯一的开放 PR、来源仓库、分支、目标和提交后恢复绑定。已绑定时返回本地回执|
|`/resume-publish 编号 完整SHA`|显式继续已确认推送、尚未发起建 PR 的记录。复查工作区、当前授权和远端分支后可创建 PR。不会重复推送|

若 creating 阶段查不到 PR，稍后再次对账。目标冲突、分支缺失或 PR 已关闭时需人工核查。未结清的发布会阻止 `/retry`，避免新执行覆盖原记录。提交前后尚未写入发布意图的中断仍需查看 worktree 与 Git 历史。

## 故障恢复和上下文交接

[恢复调度](src/recovery.ts) 使用原版 [瞬时错误判定](src/transient.ts) 和 [RetryHealth](src/app/retry-health.ts)。原版的 RetryHealth 只跟踪额度重试，Codex 的账户复查、持久化排队和线程切换由本地适配层实现。

- 模型端明确返回连接故障、408、429、5xx 或过载时，主会话和 Worker 可在 15、30、60 秒后最多重试三次。等待不占执行名额。Codex 内部还在重试时宿主不另开轮次。工作区准备、已提交最终报告的轮次、收尾、Git 和 PR 发布不走这条重试路径。子任务失败仍由 Worker 汇总。
- 收到 `usageLimitExceeded` 后暂缓本仓库新的研判和 Worker 调度。首次复查至少等一分钟，若已知耗尽窗口则等到重置时间之后。只有 `account/rateLimits/read` 显式返回 `ordinaryUsageAllowed: true` 才继续，拒绝、未知或读失败时每五分钟再查一次。后台不自动切换模型或启用额外额度。会话预算、支出上限和认证错误需要人工处理。等待中的队列和复查时间会持久化，关闭后台期间不会运行。
- 新 Worker 可调用 `orchestrator_handoff` 写入[交接记录](src/handoff.ts)。普通进度保留待答问题，明确清除或就绪时解除。用户可用 `/tell` 答复。上下文溢出时，Worker 必须有本次执行的交接才会自动换线程，每个执行记录最多一次。恢复信息包括目标、范围、交接、上一报告、待答问题、最近五条已读人工输入摘要和已有交付哈希。主会话可从研判候选重建。历史为有限摘要，恢复后仍需核对文件和外部状态。
- 宿主重启时，正在打开模型线程或停在交接点的运行中工单，若无待答问题及未收尾标记，交给原版 `assignmentInterrupted` 判断重启或继续投递。其他遗留写入进入人工核对。若看到发布中断，先查远端是否已有分支或 PR。App Server 断开时后台退出，下次 `npm start` 恢复。升级前可在空闲时使用 `/shutdown`，新工具仅对升级后创建的 Worker 线程生效。

## 停止与收尾

`/stop` 发出中断后，正在执行的工单先进入收尾阶段。宿主检查子线程状态和 App Server 报告的后台终端。正常交付时等待终端退出，中断时清理关联终端并核对结果。仍有终端或接口异常时保留记录，禁止本地合并。使用 `/show 编号` 检查详情，再用 `/settle 编号` 重试。宿主只处理 App Server 管理的终端，不能保证发现独立脱离会话的外部进程。

## 从一次请求阅读源码

1. [main.ts](src/main.ts) 通过本地命名管道把界面与后台分离。[console.ts](src/console.ts) 将命令交给宿主。
2. [engine.ts](src/engine.ts) 注入策略和端口。[原版引擎](src/core/engine.ts) 执行 receive、evaluateDue、decide 和 report。[store.ts](src/store.ts) 将工单和待执行操作保存在同一 SQLite 事务。
3. [host.ts](src/host.ts) 在事务提交后执行研判、派工、追加和停止。主会话独立调度，常规 Worker 默认最多三个，人工唤醒可额外占用一个名额，同一工单串行写入。[workspace.ts](src/workspace.ts) 建立隔离分支。
4. [codex.ts](src/codex.ts) 通过标准输入输出连接 App Server。主线程只读，各工单有独立持久线程。动态工具传递路由、退回和报告，宿主检查线程、轮次和执行记录。模型报告 ready 代表交付候选，不保证所有验证通过，合并前请核对测试证据。
5. [github.ts](src/github.ts) 组合轮询与 PR 交付。来源事件由原版 [github-trigger.ts](src/sources/github-trigger.ts) 规范化。

## 验证与上游

`npm run verify` 校验 35 个原样文件及 [41 个上游声明的语法树指纹](audit/fragments.json)，`npm run check` 检查类型，`npm run format:check` 检查自有代码，`npm test` 运行离线测试。用 `npm run probe:receipt` 验证本地 App Server 的中断、反馈工具和规则提案，使用回环模拟响应。只在需要真实模型验证时使用 `npm run probe`，它会创建真实会话并消耗额度。协议变化时可运行 `codex app-server generate-ts --experimental --out .local/protocol` 对照本机类型。

`npm run probe:delivery` 在 .local 的临时 CODEX_HOME 中启动本机 App Server，注入一条测试通知，模拟丢失响应后重启并验证没有二次注入。探针不会启动模型轮次。

另外五个可选实测会调用真实 Codex，消耗账号额度。测试材料保存在本仓库忽略的 .local 目录，均不触碰目标仓库。

- `npm run probe:recovery` 在临时仓库为 Worker 首轮注入一次模拟 503，检查至少等待 15 秒后调用真实 Codex、写入交接并完成异步交付。
- `npm run probe:background` 在临时仓库验证一次异步委派、同一执行记录恢复、模块交付和通知清空。
- `npm run probe:delegate` 在临时仓库提交跨模块教材统计任务，不指定委派数量或角色，检查至少两个子任务完成、四个文件交付和原始分支不变。此探针依赖模型判断，可能因拆分方式不同而失败。
- `npm run probe:parallel` 在临时 Git 仓库发起两张工单，验证真实轮次重叠、相同文件名内容互不干扰、提交与工单匹配。
- `npm run probe:stop` 委派子 Agent 执行一个写入自身 PID 的定时进程，中断父会话，核对线程、终端列表和进程是否提前退出。

上游 [DeepSeek SuperAgent 原型](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4) 采用 [MIT 许可](LICENSE.deepseek)。[校验清单](UPSTREAM.sha256) 包括未修改的 src/core、src/admission.ts、src/policy.ts、src/limits.ts、src/app/retry-health.ts、src/app/effects.ts、src/infra/health.ts、GitHub 事件与文本工具、四套上游测试、异步夹具及许可证。保留原版源码风格。SQLite 适配、宿主、终端和 Codex 协议为本项目实现。
