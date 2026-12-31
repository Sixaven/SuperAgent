# SuperAgent 第二轮源码对齐审计

本地 `a93e63df0aef5ce05700ec6ef30b39c65010392e` · [上游 HEAD 8c32a9d](https://github.com/deepseek-ai/dsh-superagent-prototype/commit/8c32a9dc5d72c033816c6a8110b37f40cf94fba4) · [216 个文件逐项对照](files-a93e63d.md) · [新探针](coordination.mjs) · [首轮与实施记录](README.md)

## 结论

**工单引擎已经直接复用。最大差距发生在引擎之外，特别是模型收到消息后能做什么、何时唤醒、由谁决定继续。** 原版的主会话可以被执行者的提问和结果推动，再查询、协调和回复。本地的主会话围绕候选研判运行。普通报告即使已经写进 Codex 历史，也可能一直等到下一次有人提交新需求才参与推理。需要人来处理的状态目前更依赖终端。

如果只做一个改动，建议先守住“谁有权让任务继续”。后台结果会清掉未答问题，已经到达执行者的停止请求缺少主会话控制入口，被撤权的消息还可能从交接和收件箱重新进入上下文。此时增加自动唤醒，会放大这几条路径的风险。

本轮为审计，未改生产逻辑。表内 P0、P1、P2 是**本轮建议优先级**。首轮 A–F 的直接样例已回归，不能据此推断所有时序等价。按要求暂不做真实 GitHub 验收。

## 一条需求经过哪些决策

|阶段|原版实际分工|当前 Codex 实现|判断|
|---|---|---|---|
|消息进入|Engine 依线程、准入强度和在办归属，生成候选或直接追加|原版 [Intake](../src/core/intake.ts)、[Evals](../src/core/evals.ts)，另有本机定向追加和账号复核|状态机原样。追加已有归属时通常没有新候选，这正是 G 的前提|
|派单与合批|[dispatch](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/dispatch.md#L11-L17) 要求主会话决定接单、关联、忽略或停止，实施方案由 Worker 从原文推导|[Host](../src/host.ts#L407) 最多给出 20 张本机操作员卡片，逐项独立提交。不同外部请求不跨线程拼批|批量路由有效。上游 [Assessment](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts#L93-L104) 中的 4 是候选投递并发上限，不代表四个主模型同时研判|
|主动研判|[Assessment](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts#L183-L279) 可读来源窗口、复用快照、评估规则和方向。符合规则的推断请求在观察模式可记录 would_accept|[策略](../src/authorization.ts#L69) 固定空规则、180 秒，只配置 observe/off。[Host](../src/host.ts#L407) 直接忽略推断卡|原版 policy.ts 已引入，完整评估链未接。即使继续禁止自动接单，也可提供只读的“为什么可能接单”记录|
|分配执行槽|[WorkerSlots](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L166-L198) 同步预留，人工追加有额外槽。暂停期间保留待办|[priority](../src/inbox.ts#L19)、[tick](../src/host.ts#L274) 先占槽再异步执行，同工单串行。常规 3，人工追加最多第 4 个|核心思路相同。普通投递严格先于新启动，持续负载会推迟新工单。数字写死、无暂停|
|拆解与执行|[执行契约](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/003-execution.md#L23-L47) 允许 Worker 使用 DSH 工作工具和嵌套子 Agent，受工单权限约束|[Delegation](../src/delegate.ts#L30) 每轮累计最多三个不同的只读任务，可同步汇总或一次后台批次。单个结果截到 4,000 字符，父 Worker 统一写入和验收|这是本地明确增加的协作方式。子任务记录可查，但没有独立工单的恢复、依赖和交付语义|
|反馈与协调|[Sessions](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L99-L105) 把 relay 交给 steer，把 notice 静默注入。[运行时](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/runtime.ts#L133-L146) 区分自身操作和外部事件|[收件箱](../src/inbox.ts#L61)、[投递](../src/delivery.ts#L66) 有序持久化，空闲时注入或随候选带入。已有主线程才单独注入，动态工具处理器只在研判期安装|能传递信息，缺独立协调轮次。新报告不会自动触发主会话追问、重试、收尾或有条件的跨工单传递|
|后台与人工接手|[workerIdle](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L583-L627) 区分仍需等待、已经交给人、收到更新。移交后可收集后台结果留待下轮|[settle](../src/settle.ts#L90) 轮询终端和子线程，默认最多 30 分钟。[Host](../src/host.ts#L838) 汇总后台结果并写 note|常规唤醒、人工追加合批与明确停止有测试。后台完成与人工问题同时存在时仍有冲突|
|重启与重放|[执行器](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L520-L536) 逐一检查开放工单的执行状态。[投递](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/delivery.ts#L65-L85) 同时核对历史、待投队列和持久化|[启动恢复](../src/host.ts#L134) 扫描发布与 inflight，按阶段选择恢复、对账或人工复核|保守处理外部动作合理。没有 inflight 的遗留待投、已删除线程和无通知的主研判仍有缺口|

### 对“自动拆解”的判断

批量路由、单工单委派和多工单协同是三种操作。上游 [route](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts#L122-L153) 的每一项都指向现有触发消息。原版支持模型拆解与嵌套协作，在本次原型仓库中未找到把任意一句需求编译成持久依赖图、自动调度多写入者并合并分支的通用实现。此结论限于固定原型源码，不推断 DSH 其他版本的能力。

本地可以并行执行多个独立工单，也能让单个 Worker 并行调查。一个复杂需求如果需要“接口设计完成后并行修改两个模块，最后统一验收”，当前由 Worker 自己记住依赖并决定顺序。跨工单 `/follow` 只转发信息，不能表达“前置成功才能启动、失败则冻结下游”。若需要这种能力，应单列为产品增强，不能算成原版已有而漏移植。

## 先修的四个问题

|优先级和复现|证据、影响与限制|建议修复与验收|
|---|---|---|
|P0.1 撤权消息重新进入上下文，[L](coordination.mjs#L171)|本地工单绑定模拟 PR，收到合法评论后撤销评论者。正常 [inputs](../src/host.ts#L526) 隐去原文，但送达占位提示后原输入仍被标成已读。[continuation](../src/handoff.ts#L29) 的 recent 和[待投 relay](../src/inbox.ts#L70) 都保留测试原文。证明存在再次提供内容的通路，未证明模型已执行撤权指令|在最终组装、重放和注入前统一复核原始 trigger。区分已读与因撤权跳过，旧回执不能重新授权。验证撤权前排队、撤权后交接、重启、已读历史和同批其他合法消息。保留审计原文，避免重新送模|
|P0.2 后台结果清除未答问题，[O](coordination.mjs#L254)|执行真实 Host 控制流，模拟工作区、模型和收尾。交接先记录 `A or B?`，子任务完成后快照仍有问题，工单 attention 消失并新排 delivery。[后台分支](../src/host.ts#L873) 显式传 question:null，而[引擎](../src/core/assignments.ts#L114) 据此清除问题|按原版 handedOff 规则核对问题、最后报告与新人工输入时间。后台结论先落盘、释放槽位，不替人清除问题。覆盖无人答复、答复先到、结果先到、重复结果和显式停止，只有满足恢复条件才唤醒一次|
|P0.3 追加停止请求没有可用控制路径，[G](coordination.mjs#L46)|在已有归属的线程追加完整编号的 stop，产生 follow_up，但没有候选卡。新主工具拒绝该 trigger，直接调用原版 Engine 得到 stop。[转发提示](../src/relay.ts#L115) 仍指向旧工具。新线程点名和终端 `/stop` 仍可用|为 follow_up 增加仅限明确人工停止的处理路径，实时校验授权、归属和目标执行版本。允许同一消息分别停掉它实际到达的工单，禁止把报告、引用或普通上下文变成派工许可。迁移[原版用例](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/tools.spec.ts#L219-L231)|
|P0.4 已决策的主轮次占住唯一槽位，[H](coordination.mjs#L68)|首卡已 ignore，丢掉 turn/completed，推进时钟 10 分钟。旧任务仍 inflight，busy.main 为真，assessing 已清空，第二项仍排队。补到完成事件才释放。[候选超时](../src/host.ts#L274) 只覆盖决定前，[Server.run](../src/codex.ts#L197) 等待完成没有独立上限|分开候选截止与决定后的收尾期限。超时先核对线程，必要时隔离旧线程，按轮次令牌释放槽位。验证第二候选与通知可继续，迟到完成不能结束新轮次，也不能重做已提交的决定|

临时操作建议：明确停止用 `/stop 编号`，不要只在关联讨论里留言。涉及人工选择时同时看 `/handoff` 与 `/trace`。撤权后若涉及敏感内容，先停止相关工单并核对待投消息，不能假设历史和未投摘要会自动清除。

## 其余复现和优先级

下面记录观察值和可执行的验收标准。K、N、Q 是注入的中断或异常状态，不能据此推断线上出现频率。

|级别|探针与观察|建议改法与验收|
|---|---|---|
|P1 高|[K](coordination.mjs#L147) 等待中的 Worker 收到人工追加，模拟 opening 普通连接异常，运行一次 tick 再 init 后待投 1、队列 0。调用原版 [assignmentInterrupted](../src/core/assignments.ts#L83) 后出现 delivery|[异常路径](../src/host.ts#L379) 已记投递失败，人工重试可用。参考[原版恢复扫描](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L520-L536)，只对确认未开始且可安全重试的投递补队。验证退避上限、撤权、明确停止、待核对回执和未完成发布均不会盲重放|
|P1 高|[N](coordination.mjs#L225) 研判启动后模拟宿主退出并保留 inflight。用原库重建 Host，eval、线程、提示相同，两次 clientUserMessageId 均缺失|[prepareBatch](../src/delivery.ts#L116) 只给带通知的研判生成编号。参考[原版候选键](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts#L96-L104)。分开候选身份与实际投递尝试，重启先查是否已投、是否仍运行、是否已决策。确认最多结算一次。当前证明的是可能重复送模，未证明重复开单或扣费|
|P1 高|[I](coordination.mjs#L109) 同一个子线程、轮次和正文，先发正文与完成事件再回 RPC 会被判 failed，反序成功|[Server.run](../src/codex.ts#L184) 暂存了早到完成事件，但[委派](../src/delegate.ts#L73) 在拿到轮次前忽略正文。缓存早到正文，按 threadId、turnId 确认，限制容量。新增旧轮次正文、已取消、重复及空正文四组对照|
|P1|[M](coordination.mjs#L200) 让三个既有 Worker 在每次 tick 前各收到一条普通 note，替身只消费输入。15 轮投递 45 次，最早排队的新 launch 启动 0 次|原版 [Effects](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/effects.ts#L103-L118) 按注册处理器及各队列顺序分派，[执行器](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L227-L235) 分开限额。原版也无任意负载下的全局公平保证。本地应保留人工额外槽，普通到期任务按等待时间或轮换调度，验证持续输入下 launch 和 delivery 都有进展|
|P1|[P](coordination.mjs#L322) 模拟两次明确 thread not found，两次仍 resume 同一个已失效线程。没有自动重建|只有明确“已删除”且无未决投递、发布或活动线程时，才从交接创建新线程。网络超时保持待核对。移植[原版丢失会话测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/runtime-concurrency.spec.ts#L128-L190)|
|P1|[O 的首轮上下文](coordination.mjs#L295) 测试请求不含任何绑定 ID，首轮文本也没有本单 ID 和来源 trigger ID。追加虽有 triggerId，却缺通用来源线程键|把[原版分派卡](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L112-L131) 的必要标识、来源、授权边界与可读路径送到 Worker。验证无需猜测即可读取本单、定位追加、退订辅助线程。禁止跨工单和撤权读取|
|P2|[J](coordination.mjs#L133) 两份报告状态相同，前 600 字符相同，只有末尾不同。主收件箱 2 条，关联工单仅 1 条|这是本地扩展的边界。[订阅](../src/inbox.ts#L108) 用截断摘要判重。若要求持续跟进，用完整报告版本判重，摘要附可授权读取的版本引用。相同内容重放仍只送一次|
|P2|[Q](coordination.mjs#L335) 手工移除唯一 launch 后 init 与 tick，执行记录仍 pending，无队列、无运行|仅证明旧库或不一致状态未自愈，正常事务没有被证明会丢任务。启动时核对开放工单、队列、inflight、回执和发布，能排除冲突时补排，否则提示人工核对|

另有一个需补测试的协议差异。[原版](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L489-L503) 在用户消息进入会话历史后记已读。本地 [start](../src/host.ts#L815) 回应轮次编号就会确认整批读取，[steer](../src/host.ts#L550) 则先标受理再查事件或历史。应注入“已返回 turn ID，第一步前中断”并在真实 App Server 版本上核对持久历史。目前没有证据说明每一次 start 都会丢输入，也不能把获得编号和模型消费视为同一事实。

## 主会话和 Worker 的工具契约

统计只含 SuperAgent 暴露的动态工具，不计 Codex 或 DSH 内置工具。原版 [main](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts#L127-L288)、[executor](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/executor.ts#L26-L102) 各含一个共用 [read](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/tool.ts#L19-L32)。当前 [Host.session](../src/host.ts#L234) 给新主线程 3 个工具，给新 Worker 11 个工具。旧 Worker 恢复原工具版本，GitHub 相关调用受配置和范围限制。

|原版主会话 14 项，省略 orchestrator_ 前缀|当前入口|缺失的行为|
|---|---|---|
|route|route_batch，旧 route 仍有兼容处理器|只处理本次候选。原版可重复 accept 返回原结果、按同一追加分别停止多个相关工单。当前重复项拒绝，未观察到重复派单|
|read|主线程只读近期报告|[原版资源目录](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/resources.ts#L24-L54) 还包括工单列表、触发、线程、决定、历史、配置、模型与来源等|
|ticket_note|note 暂存最多三份报告的原文，每份不超过 100 词和 600 字符|[上下文](../src/context.ts#L27) 只列最近 12 份报告，[批量提交](../src/routing.ts#L255) 仅把暂存内容传给首卡。不能自主向任意相关在办工单补充事实|
|ticket_retry、ticket_request_status|终端 /retry、/status|主会话没有在授权范围内主动唤起这些命令的工具|
|trigger_requeue|终端 /reassess 仅处理符合条件的失败决定|缺通用按触发重新入队与路由审计回执|
|eval、eval_read、eval_decide|未开放|缺来源窗口、评估期读缓存、规则判断、方向核验、观察提案|
|reply|本地确认回执由 Worker 或接单路径产生|缺主会话将答案、就绪结果、待答问题关联到原始提问的动作。外部评论发送维持关闭|
|thread_unsubscribe|终端 /unsubscribe|操作者能执行。主会话没有工具|
|settings_save、policy_sync、prompts_save|文件 /reload 和只读历史|缺基于版本的编辑和同步。可优先保留人工配置边界，不必开放给模型|

|原版 Worker 6 项|当前实现|需要注意|
|---|---|---|
|read|[resources.ts](../src/resources.ts) 支持本单卡片和已到达且授权的触发正文，另有 github_read|缺 assignment、inputs、result、历史报告与会话分页|
|ack|复用 Engine.reply 和回执字数限制|本地 outbox 有幂等键，外部回执为 dropped，不能当作已发送|
|thread_unrelated、thread_follow|thread_unrelated、follow|退订辅助讨论仍受引擎保护。follow 只能关注由已共享事实导出的相关讨论，不等同终端 /follow 工单报告订阅|
|trigger_handback|handback|本地额外要求本次执行已读取、仍有归属，理由截断 1,000 字符。原工具严格限制 300 字符|
|report|report 另加 handoff、claim_pr|上游支持 dropped、answers、提问、PR 认领与报告同事务。本地有 waiting，问题与 PR 分开提交，缺指定回答目标及完整原子性。一次工具成功不能证明后续报告也成功|

本地其他新增工具为 delegate 和 background。委派的“只读”有 [Codex 沙箱](../src/codex.ts#L147) 支持。禁止再次委派的部分约束来自提示。原版 [sessions](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L289-L313) 为 Worker 及其后代应用工具限制和存活检查。本地未找到覆盖所有原生后代、逐工具执行前复核工单存活的等价守卫。没有据此认定发生了越权写入。

## 其他模块的对齐范围

|模块|已核实|保留的差距或取舍|
|---|---|---|
|领域内核、准入与策略|[core](../src/core/) 15 个文件原样，admission、policy、limits 原样。原先缺的 reply、unsubscribe、markUnrelated、policyChanged 已分别在 resources、console、authorization 接线|原样包含类型、内存仓库和辅助代码。reply 只接确认，不能由此推导出全套回复。配置未暴露全部原版字段|
|事务与副作用|[Store](../src/store.ts#L39) 使用 SQLite WAL 和保存点。Effects 和 HealthBoard 原样用于 relay、reply 等|[engine.ts](../src/engine.ts#L21) 的 assessment、launch、delivery、stop 仍走自有 queue/inflight。不能把 Effects 的重试上限、排序和暂停能力推及所有执行路径。缺原版通用迁移与缓存服务|
|瞬时重试、额度|[Recovery](../src/recovery.ts) 复用原版瞬时判定、RetryHealth。结构化模型失败有 15/30/60 秒三次恢复，常规额度许可为真才放行。无字段时继续检查|与 K 的普通打开失败分流。额度检查影响整个调度器。真实额度耗尽未实测。后台收尾、交付和发布不应套用模型重试|
|交接、提示、模型|[handoff](../src/handoff.ts) 保存阶段证据、问题和近五条已读人工输入。提示及策略能查询版本与差异|原版 15 份模板没有直接加载，缺技能热绑定、分角色模型选择、配置预览与按修订提交。上下文轮换依赖本次执行保存的交接，历史只取有限片段|
|服务生命周期|[main](../src/main.ts#L68) 支持退出界面后台继续，空闲时关闭。终端可看线程树、用量、版本、重试、投递和交接|App Server 断连会退出服务进程，缺无人值守自动重连。忙时拒绝 shutdown，不能代替 [原版暂停](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/runtime.ts#L199-L200)。缺跨实体查询与线程总览|
|工作区与执行环境|独立 Git worktree、固定提交核对、显式本地合并。[环境过滤](../src/infra/environment.ts) 去掉 Git 定位变量和专用令牌。工作区名作为别名，实际分支使用完整工单 ID|没有完整复用原版环境注入、按角色命令限制和可配置准备命令。独立 worktree 不保证所有子进程完全隔离|
|GitHub 来源和发布|原样复用 github-trigger、github-pull、github-read、poll。监听分流、认领、审查返工、重开、绑定及发布对账由本地适配。临时裸 Git 测试包含真实推送、合并，REST 为模拟|依用户要求搁置真实远端验收。保留默认本地交付、按需监听和人工远程合并。未接原版对外会话发信，不建议为本轮调度修复增加外部写权限|
|主动裁剪|Codex App Server、独立 Git 仓库、后台服务、交互 TUI 满足当前载体选择|不恢复飞书、浏览器面板、Cordis 部署、DSH 运行时或通用来源插件。原版队列、权限、交接的语义仍值得复用|

## 下一轮实施顺序

1. **先阻止误继续。** 依次处理 L、O、G、H。每个探针先转为断言正确行为的独立回归，再改适配层。尽量保持原版 core 不动。任何路径都不能用附注、报告、子任务输出或过期执行授予新权限。
2. **补齐重启和结果归属。** 在 Q 的启动核对中覆盖 K、P、N。保留发布对账隔离，绝不能只因队列空就重新执行全部工单。单独修 I 的事件乱序。优先参考 [delivery 测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/delivery.spec.ts)、[并发测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/runtime-concurrency.spec.ts#L51-L190) 和 [followups 测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/followups.spec.ts)。
3. **补主会话协调。** 引入与候选决策分开的反馈处理轮次。区分需要行动的追问、明确停止、待确认结果和只记历史的状态变化。先接限域读取、定向事实、状态查询，再接授权重试和回复。按来源消息、工单、执行和报告版本去重，阻断自身动作触发的新循环。对照 [notices](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts#L45-L108)、[runtime](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/runtime.ts#L138-L146)、[tools 测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/tools.spec.ts#L304-L373)。验收时即便没有第二条用户需求，主会话也应能处理一次需要人答复的问题，且不能重复唤醒。
4. **恢复可控并发和公平性。** M 加入持续积压负载，验证新启动、普通投递和人工追加均有进展。接入 maxWorkers、暂停与继续，暂停后仍收消息，准备完成和退避到期都要复核，恢复不得重复执行。复用 [passes](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/passes.ts#L63-L68)、[并发暂停测试](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/runtime-concurrency.spec.ts#L108-L127)。
5. **完善可选能力。** 处理 J，补来源窗口和只读规则评估，再按需要提供模型和提示配置。跨工单依赖图、并行写入和自动合并不计入本轮原版对齐承诺。

## 审计方法与可复现证据

- 通过 GitHub 只读查询核对原版 HEAD 与本地归档锁定提交相同。核对归档、Git tree 和索引路径集合完全一致，对全部 216 个 blob 重算 Git 对象 ID。原样文件另比对本地整文件字节与 SHA-256 清单。26 个摘取声明做 TypeScript 语法树指纹比对，不计为额外原样文件。
- [全量索引](files-a93e63d.md) 按主要职责互斥分类。216 项中 32 原样、64 适配、36 未接、84 裁剪。仅看 111 个 src 文件则为 26、40、7、38。与首轮相比 31 个文件的分类改变，包含口径修订。适配有时仅是少数函数，不能由文件数计算完成百分比。
- 7 个未接源码文件分别为缓存、通用迁移、角色模型、技能文件加载、线程视图、准入来源窗口和 GitHub 发送渠道。其他重要缺口多数位于已适配的模块，特别是主工具、执行器、会话和恢复。
- 本次运行 `npm run check`、`npm run format:check`、`npm run verify`、`npm test` 均通过。18 个测试文件共 624 项，原样四套 164 项，适配策略 302 项、重试健康 29 项，其他本地与适配场景共 129 项。没有执行完整 DSH 服务或整套上游测试，没有调用真实模型或向远端写入。
- 在项目根目录运行下列命令。使用 Node 22.17，第二份脚本用 registerHooks 为 O 替换工作区端口。脚本输出观察值，未把缺陷固化为应通过的测试，也不计入 624 项。G–Q 使用内存 SQLite，模拟 App Server、执行端、时钟或异常顺序。它们证明特定控制流可达，不估计真实发生率。

```powershell
node --experimental-transform-types audit/probe.mjs
node --experimental-transform-types audit/coordination.mjs
```

首轮 A–F 复跑结果为未点名消息 inferred、撤权后不可运行、Issue 类型保留、合并回传 merged、定向追加未广播且拒绝 220 词摘录、显式命名目标可见。新探针 G 说明“候选可见目标”和“在办追加能形成候选”是两件不同的事。
