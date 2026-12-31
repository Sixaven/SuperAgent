# SuperAgent 源码对齐审计

> 最新结论见 [第二轮源码对齐审计](alignment-a93e63d.md) 和 [当前文件索引](files-a93e63d.md)。以下为首轮计划和后续实施记录。原先验证的单项能力在跨阶段组合时仍有问题，尤其是撤权重放、人工接手、追加停止与主轮次收尾。真实 GitHub 验收已按用户要求搁置。

## 首轮实施记录

下表记录基线之后的实际进展。后文的文件分类、缺陷观察和优先级表保留审计当时的结论。启动和复查命令见 [使用说明](../README.md)，本次验证范围见 [交接](../HANDOFF.md)。

| 项目 | 已实施和验证 | 仍需区分的边界 |
| --- | --- | --- |
| P0.1 准入 | `c224eba` 接入原版策略、授权复核和撤权停止。探针 A 为 inferred，B 为 false | 未启用推断请求自动接单 |
| P0.2 投递 | `f205206` 持久化投递与发布意图，断线后核对历史及外部回执。真实 App Server 注入后重启未重复发送 | 接收不代表模型已读。远端状态不明时保留待核对记录 |
| P1.1 GitHub | `c8cb186`、`c2f7fcb`、`81dc220` 引入上游轮询、读取与 PR 归属规则。C 保留 Issue 类型，D 合并后为 merged。分页、通知开关、重开同轮唤醒、CI 去重、作者和独占归属已回归 | [发布和监听集成测试](../tests/publication.spec.ts) 使用模拟 GitHub。仍缺授权测试仓库的真实建 PR、审查及合并回传 |
| P1.2 协作 | `4c09b57`、`d3aa8fb` 复用逐项校验、回执、退回和订阅规则。E 只定向追加且拒绝 220 词摘录，F 可见显式指定的目标。陈旧停止、后台唤醒和只读委派有正反测试 | 只有本机操作员的独立请求跨线程合批。主会话提供事实，Worker 决定技术拆解 |
| P1.3 恢复 | `d073ba5` 迁入 29 项 retry-health 测试，替换 DSH 消息夹具。验证延迟回执、额度许可缺失、SQLite 重新打开与交接保留。真实 Codex 在模拟 503 后继续同一工单 | 未人为耗尽真实账户额度 |
| P2 维护 | `dc2810a`、`e180b23` 迁入版本快照和设置差异投影，终端可查投递、提示、策略、重试和交接。新增两张工单在真实 Git worktree 的离线回归 | [片段指纹](fragments.json) 对照固定上游声明的 TypeScript 语法树，忽略排版与括号。验证 26 个片段和 32 个原样文件，不能证明整个宿主与 DSH 行为完全一致 |

### 真实 GitHub 验收条件

[本地远端回归](../tests/remote.spec.ts) 已通过临时裸仓库执行真实 Git 推送与快进合并，模拟 GitHub REST 的建单丢回执、审查重放和关闭事件。真实服务验收仍需授权。

在获准发布的测试仓库中，运行 `npm run github:check` 核对唯一的 origin 推送地址、目标分支和机器人身份。先用只读配置检查 `/policy` 与 `/health`，再显式启用 GitHub 交付并提交一个新的小任务。验证 `/publication` 记录的分支、完整 SHA 和 PR 与远端一致，白名单审查者追加一次要求后通过 `/trace` 确认只投递一次。返工应复用同一 PR。由有权限的人合并后，核对 `/show` 结束状态和远端时间，再等一轮确认不会重复开单。验收过程中不自动合并或发表外部评论。

## 历史基线

本地基线 `cbd54f1c980647cd3c00f4c2aa8e5e20893f87ce`，对照 [DeepSeek 固定提交 8c32a9d](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4)。本次只审计与复现，未改调度行为。结论只适用于这两个版本。

**工单状态机可以继续原样保留。下一轮优先修 GitHub 准入、任务授权和投递恢复。** 当前适合默认本地交付。修复前建议保持全仓观察关闭，先在受控仓库验证 PR 模式。普通 Issue 被视为显式请求的路径已复现，但评估器仍需作出接单决定。

[216 个文件逐项对照](files.md) · [隔离探针](probe.mjs) · [本地哈希清单](../UPSTREAM.sha256)

## 如何读结果

对照固定提交的完整 Git 树与源码压缩包，逐个重算 216 个 Git blob 标识，全部匹配。再按本地清单逐字节对比 21 项，许可证映射为 LICENSE.deepseek。日常 `npm run verify` 只检查本地清单，独立上游比对在此次审计中另行执行。

|范围|原样|适配|未接|裁剪|
|---|---:|---:|---:|---:|
|111 个 src 文件|18|36|16|41|
|其余 105 个文件|3|17|38|47|
|全部 216 个文件|21|53|54|88|

文件索引按主要职责单选。以下按能力拆开，一个文件可以同时包含已接与缺失路径。原样文件也可能没有运行入口。适配包含少量函数摘取，不能据此推算完成百分比。外围裁剪按独立项目、终端、Codex App Server 和只接 GitHub 的目标判断，未将授权与可靠性缺口算作裁剪。

## 原样复用与函数摘取

- [core](../src/core/) 的 15 个文件整体保留。模型、端口、错误、原因、标识和导出支撑 intake、evals、tickets、assignments、replies、stage、memory 与 Engine。宿主通过 [engine.ts](../src/engine.ts) 注入仓储和策略，通过 [InboxEngine](../src/inbox.ts) 补充事件。核心已有回复和记忆逻辑，宿主未完整使用。
- [文本规则](../src/infra/text.ts)、[GitHub 触发器](../src/sources/github-trigger.ts)、[重试健康状态](../src/app/retry-health.ts) 原样保留。解析出 addressed 并不保证准入使用它，提供 wordCount 也不保证各入口都调用它。
- [core-engine](../tests/core-engine.spec.ts) 113 项、[stage](../tests/stage.spec.ts) 31 项与许可证原样保留。其余上游测试文件和夹具没有整文件移植。
- [relay.ts](../src/relay.ts) 从 [github-pull](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-pull.ts)、[cards](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/cards.ts)、[notices](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts) 摘取 PR 编号解析、ticketCard、resultRelay、reportRelay、followupRelay 及辅助定义。[transient.ts](../src/transient.ts) 摘取 [DSH](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts) 的 PASSING、transient、重试次数与间隔、RETRIED，[inbox.ts](../src/inbox.ts) 摘取 fromPerson。以上按适配记账，整文件哈希不保护这些片段，升级应补原函数输入输出对照测试。

## 逐模块运行审计

|模块与原版依据|已接到本地的行为|缺口或边界|
|---|---|---|
|[Engine](../src/core/engine.ts) 与 [Stage](../src/core/stage.ts)|接收、候选、决定、追加、启动、投递、结束、退回、重试、绑定及关闭均有对应宿主路径|按公开方法排除构造器共 27 项。宿主缺 reply、unsubscribe、markUnrelated、policyChanged 的直接调用。方法存在不能证明完整接线|
|[准入](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/admission.ts) 与 [policy](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/policy.ts)|本地 operator 与 GitHub 人类白名单，禁止推断接单|固定 local-1，没有策略版本差异和重评。白名单直接给 explicit，绕过原版对未指名消息的分级，见 A、B|
|[上下文](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/source-context.ts) 与 [resources](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/resources.ts)|[context.ts](../src/context.ts) 提供近期工单、结果和引用，主会话可读近期 12 项、暂存最多 3 条引用|缺完整资源语法、来源线程窗口、Worker 限域读取和通用记忆接线。中文长度与跨线程可见性见 E、F|
|[评估](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts) 与 [主工具](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts)|[host.ts](../src/host.ts) 主会话用 route、read、note，单次提交一个路由决定|原版含通用 read 共 14 个主工具，route 可批量处理最多 20 项，每项独立决定。缺原版批量校验、回执和工作区命名契约，以及工具侧重排、评估查询与决策、回复、退订、策略和提示管理。部分重试和状态操作可由终端完成|
|[Worker 工具](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/executor.ts) 与 [会话](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts)|report、handback、follow，加上本地 delegate、background、handoff。支持等待、人类问题和进度回传|原版 read、ack、thread_unrelated 缺入口，报告缺 dropped、pr_number、reply_to_trigger_id 等语义。两边工具数相同也不能互换|
|[DSH 执行](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts) 与拆解|[codex.ts](../src/codex.ts) 管理 App Server 线程和轮次。[delegate.ts](../src/delegate.ts) 由 Worker 决定拆分，最多 3 个并行只读子任务，父 Worker 统一写入、验收|原版可由模型结合评估、工单与会话协调任务。批量路由处理多个决定，不能推导出单需求必然生成持久依赖图。本地子任务也没有独立可恢复的写入工单。自动拆解质量依赖模型|
|[并发与轮询](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/passes.ts)、[limits](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/limits.ts)|单主路由，普通 Worker 上限 3，人工追加可用第 4 个名额，停止优先|原版可配置限制未完整迁移。TUI 退出后服务继续运行，App Server 断线后进程退出，缺自动拉起|
|[存储](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/store.ts) 与 [effects](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/effects.ts)|[store.ts](../src/store.ts) SQLite、保存点、持久化队列与运行记录，事务后执行外部操作|缺原版完整效果排序、重试、迁移与版本历史。重启对 opening、handoff 有专门处理，其他中断仍可能需人工重试|
|[delivery](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/delivery.ts) 与 [outbox](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/outbox.ts)|flushMail 注入、活跃轮次 steer、追加输入和结果转发，收到接口成功后确认。本地 out 保存即视为 sent|DSH 的 inbox claimed 与 Codex 接口接收不同。请求已执行但回执丢失可能重投。未实现原版外部回复送达、撤回与对账|
|[持续协作](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts)|/follow 通过 links 转发后续汇报，防循环。Worker 可登记上下文关注，人工追加可以退回重评|/unfollow 只删本地链接。工单汇报订阅、来源线程关注和消息追加是三条路径。轮询未遍历所有上下文订阅，见 E|
|[后台工作](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/background.ts)|异步只读委派完成可唤醒等待者。[settle.ts](../src/settle.ts) 检查原生后台终端，约每秒轮询，最长 30 分钟，收尾清理子任务|委派结果唤醒与等待原生进程安静采用不同机制。服务崩溃跨进程重连、迟到结果去重仍需故障注入|
|[重试与额度](../src/recovery.ts)|原判定与 RetryHealth 加 Codex 错误映射，瞬时退避 15、30、60 秒。额度按重置时间或未知时 5 分钟复查，检查 ordinaryUsageAllowed|旧接口缺许可字段可能持续等待。真实耗尽和恢复未验证。模型重试不能代替 Git 操作对账|
|[交接](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/handoff.md) 与提示|[handoff.ts](../src/handoff.ts) 保存阶段进度、验证与下一步，历史取最近 5 条并限长，支持一次上下文轮换|未加载上游 15 份原模板和技能体系，角色模型选择、提示版本、历史回滚未接。实际上下文耗尽仍待验证|
|[GitHub 来源](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github.ts) 与 [poll](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/poll.ts)|[github.ts](../src/github.ts) 支持按需全仓观察及关联评论、审查、检查跟踪，分页、去重、限流有离线测试|缺原版逐流和逐订阅游标、14 天窗口及 5 秒回看等完整语义。单轮出错会影响后续流。检查以失败标识为主，缺完整基线后变化指纹。会话类型见 C|
|[PR 归属](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-pull.ts) 与 [读取](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-read.ts)|本地发布后 bindThread，跟踪关联 PR 的关闭和合并，可复用已有 PR|缺 claimPull 对来源、分支和唯一活跃归属的校验，缺完整重开、事件时间、仓库读取及 CI 详情工具。见 D。没有外部评论发送工具|
|[执行环境](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/infra/environment.ts) 与交付|[workspace.ts](../src/workspace.ts) 独立 worktree、本地快进合并、检查远端地址。[main.ts](../src/main.ts) 移除专用 GitHub token，按配置启用发布|缺原版 Git 定位变量过滤和 Worker 命令隔离的完整等价实现。子进程继承环境需单测，未证实泄露。提交、推送、建 PR、绑定、报告存在跨系统中断窗口|
|[视图](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views) 与配置|[console.ts](../src/console.ts)、[ui](../src/ui/) 提供工单树、活动、用量、时间线、审查和本地操作|主动裁剪浏览器、HTTP 面板、Cordis 部署、DSH 启动器、飞书和多来源插件体系。线程检索、来源健康看板、配置历史等信息能力可补到终端，无需恢复 Web|

## 六组隔离复现

在根目录运行 `node --experimental-transform-types audit/probe.mjs`。内存 SQLite、模拟 GitHub 请求和事件对象。脚本打印观察值，供修复前后比较，不把缺陷固化为断言。

|组|操作与观察值|判读|
|---|---|---|
|A|observeIssues 开启，白名单用户普通 Issue 没有点名，addressed 为空，strength 为 explicit|原版 listedUnaddressed 通常给 inferred。未测试模型最终接单|
|B|手动接受 A，在同一存储上以空白名单重建 Host，current 对旧 launch 仍返回工单|只验证队列有效性判断，未执行 Worker。策略变动应区分存续授权、需复评及禁止发布|
|C|普通 Issue 7 经 /issues/7/comments，原始 isPr=false，评论变为 true|轮询把传入编号当作 PR 依据。需分别覆盖全仓与单线程、Issue 与 PR 四种组合|
|D|手动接受 PR 10 行内评论，follows 为空，注入 merged 后仍为 open|来源 PR 不等于归属。应支持显式认领，验证归属后关闭、未认领保持独立、冲突认领被拒绝|
|E|关注来源线程后对原工单 /tell，关注者收到 0 项。另将“教材覆盖。”重复 110 次，原版计数 220 词，stage 仍接受|定向追加使用新线程，可保留隔离，需明确与汇报订阅的差异。引用应复用 wordCount，按主工具校验 100 词和路由短注 30 词|
|F|新本地线程中写入完整旧工单 ID，candidate.tickets 不含目标|自然语言跨线程定位受限。保留 /tell 和 /stop，补同权限完整 ID 精确查找|

**静态风险**另有三处。发布函数按启动配置全局挂载，未见工单固定交付模式，旧任务可能取得新的交付能力。steer 或 inject 成功后回执丢失可能重投。远端建 PR 成功到本地绑定之间可能中断。这些推断尚未通过故障注入证明，未观察到真实越权推送或重复发布。

## 开发顺序与验收

|顺序|优先复用的原版边界|完成标准|
|---|---|---|
|P0.1 准入与授权|先移植 admission 纯判定和 [policy 测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/policy.spec.ts) 场景，再接 policyChanged。工单固定授权依据、仓库和交付方式属于本地补充|A、B 转为回归测试。排队后撤权、重启从本地切到 PR、执行中变更配置均不能静默扩大权限。领取和发布前分别复核，隔离 Git 环境|
|P0.2 投递与发布恢复|复用 delivery 稳定消息标识、effects 领取与重放顺序及 [delivery 测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/delivery.spec.ts)，保留 SQLite 与 Codex 适配器|模拟断线、晚回执、重复启动和停止竞态。区分接口接收和消费。提交 SHA、分支、PR 可对账，结果不明时禁止盲重放|
|P1.1 GitHub 生命周期|依赖 P0。提取 poll 游标计算和 github-pull 归属、关闭规则，参考 [来源测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/sources.spec.ts) 和 [读取测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/github-read.spec.ts)|C、D 及跨页、同秒更新、单流失败、重开与重复 CI 回归通过，再用授权测试仓库验证建 PR 到合并。外发评论另行配置|
|P1.2 主从协作|可与 P1.1 并行。复用文本校验和 resources 权限规则，移植 [tools 测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/tools.spec.ts) 的批量校验、回执、退回和退订场景|E、F 有正反测试。重复、陈旧和越权决定不会误派。后台完成仅唤醒一次，明确停止不再唤醒|
|P1.3 故障恢复|依赖 P0.2。迁入 [retry-health 测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/retry-health.spec.ts) 和 [并发测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/runtime-concurrency.spec.ts) 的独立部分|虚拟时钟覆盖 3 次重试、额度字段缺失和恢复。断线重启后保留交接与待投消息，旧轮次不能覆盖新结果|
|P2 可维护性|复用设置、提示版本和健康状态数据结构|终端可查策略变化、投递位置、重试时间与交接依据。为摘取函数增加上游固定样例对照|

基线时建议下一次提交聚焦 P0.1，先落失败用例，再替换准入实现。依赖 DSH 或 Cordis 的模块只提取纯规则与契约测试，执行端口继续由 Codex 实现。原样引入文件更新哈希清单，摘取片段保留来源和差异说明。

## 验证范围

基线运行 `npm run verify`、`npm run format:check`、`npm run check` 和 `npm test` 均通过。192 项中 144 项直接来自上游，48 项为本地用例。另运行上述 6 组探针。没有运行原版整套服务或完整上游测试，没有调用真实模型、耗尽额度、创建远端 PR 或修改 StudyAgent。文件清单全覆盖，行为验证限于上述路径。
