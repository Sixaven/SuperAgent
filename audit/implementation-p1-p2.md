# 第二轮调度实施记录

[原审计](alignment-a93e63d.md) 保留 a93e63d 的问题快照。P0 的四项修复见本地提交 `ab96563`。本轮按审计最后的实施顺序完成 P1.1、P1.2、P1.3 和列明的 P2 项。对照 [DeepSeek 8c32a9d](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4)，保留原版核心引擎及 MIT 许可。

|范围|实现和验收结果|
|---|---|
|P1.1 I|[子任务](../src/delegate.ts) 在启动响应前按线程和轮次暂存正文，最多 16 个轮次，每项 4000 字符。早到和正常顺序都取得 verified，取消、空正文、旧轮次和重复事件见 [history 测试](../tests/history.spec.ts)。|
|P1.1 K、P、Q|[恢复扫描](../src/restore.ts) 对照上游 DshExecutor 恢复开放工单。K 留下 1 个待投输入及 1 个退避任务。P 给虚构工单补上真实执行和 waiting 报告作为可交接条件，首次恢复明确丢失的线程后新建一次，后续复用。无交接证据、未决回执、未决发布和网络超时有独立反例。Q 缺失的 pending 启动任务已被领取。见 [runtime 测试](../tests/runtime.spec.ts)。|
|P1.1 N、输入回执|[投递](../src/delivery.ts) 区分 Eval 和实际批次。即使没有通知也生成稳定编号。已投、仍运行或不确定且未决策时，保留 unavailable 供人工核对。只有完整历史确认未投且没有已受理轮次才会重排。N 模拟读历史失败时只调用一次启动。已提交的决定不会重新开单。Worker 受理、消息入史和业务结果分别记录。|
|P1.2 主会话|[独立反馈轮次](../src/feedback.ts) 与候选共用主槽位，采用不同的只读线程和工具。问题、答案、结果和一次性授权重试按来源、工单、执行和版本入库。普通 waiting 和进度不会另开反馈轮次。对照上游 notices、runtime 和 tools/main，保留 Engine.reply、requestStatus、note、retryTicket 与本地发件箱。中断后只对账和补发允许的原文，不重新执行整轮。见 [协调测试](../tests/coordination.spec.ts)。|
|P1.2 O|[分派卡](../src/worker-card.ts) 和 [限域资源](../src/resources.ts) 提供原始编号、来源、关联线程、授权范围和分页读取。O 首轮两个标识均可见，后台结束仍保留问题。只投影工单消息，避免原始会话文件携带撤权正文与命令参数。|
|P1.3 M|[调度器](../src/scheduler.ts) 复用上游 WorkerSlots。普通投递和启动按入队次序，人工追加可多用一个名额。M 从 0 次启动、45 次投递改为 1 次启动、44 次投递。这个结果针对固定负载。并发缩容、暂停后异步返回、退避、回滚、停止与恢复见 [local 测试](../tests/local.spec.ts)。|
|P2 J|[订阅](../src/linked-report.ts) 按订阅周期、执行、状态和全文生成版本。J 两份末尾不同的报告产生两条通知。相同内容不重复发送，退订后旧引用失效。|
|P2 观察与配置|直接引入 [admission-context](../src/sources/admission-context.ts)、[TextCache](../src/app/cache.ts) 和 [缓存测试](../tests/cache.spec.ts)。[观察](../src/observe.ts) 使用上游 assessmentOutcome、逐条规则核验、方向检查与 would_accept。观察只给提案，未开放 auto。角色模型和补充提示由本机操作者配置。|

### 验证与边界

- `npm run check`、`npm run format:check`、`npm run verify`、`npm test` 通过，20 个文件 715 项测试。相对 P0 增加 69 项。校验 35 个原样文件和 41 个上游声明指纹，包含 WorkerSlots、消息和卡片展示逻辑。原审计文件分类统计没有改写。
- `node --experimental-transform-types audit/probe.mjs` 与 `node --experimental-transform-types audit/coordination.mjs` 用作观察记录。断言在测试套件内。N 允许恢复时没有新任务，P 用有报告的活跃工单，G 保留 P0 后的停单判定。
- `npm run probe:receipt` 使用隔离 CODEX_HOME、真实 Codex App Server 和回环 HTTP 服务。立即中断一次、请求抵达后中断一次。实测两次都在启动响应之后观察到消息入史，第一次本地模型请求数为 0。入史不证明模型已执行。再用固定响应跑通问题回复和只读提案。没有评估真实模型决策质量。
- 独立临时 Git 仓库通过终端和后台命名管道测试暂停、关闭、重新启动、继续、反馈和观察查询。未操作 StudyAgent，未做真实 GitHub 验收。
- 主会话只向有事实引用关系的等待工单定向传递信息。没有开放让模型修改权限、自动外发或自动合并的能力。跨工单 DAG、并行写入、飞书及 DSH 运行时仍按原范围裁剪。
