# 全量文件对照 · a93e63d

[本次审计](alignment-a93e63d.md) · [上次索引](files.md) · [上游固定提交](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4)

按 Git tree 的 blob 路径核对全部 216 个文件，逐项重算归档的 Git blob ID。原样栏同时比对本地字节、UPSTREAM.sha256 和上游数据。适配包括局部摘取、接口替换和明确移植的部分测试。未接表示当前未接入相应实现或原测试，可能有本地替代用例。裁剪包括不分发的上游文档、界面、渠道和部署依赖。每个文件按主要职责记一次。复用文件数不表示行为覆盖率。源码对应栏的短路径相对 src/，测试对应相对 tests/。

|范围|原样|适配|未接|裁剪|合计|
|---|---:|---:|---:|---:|---:|
|全部|32|64|36|84|216|
|src/|26|40|7|38|111|
|tests/|5|7|26|27|65|
|prompts/|0|13|2|0|15|
|其他|1|4|1|19|25|

## 根目录

|上游文件|本次|上次|当前对应或边界|Git blob 前缀|
|---|---|---|---|---|
|[.gitignore](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/.gitignore)|适配|适配|独立工程同名文件|c2a9a5e07b|
|[LICENSE](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/LICENSE)|原样|原样|[LICENSE.deepseek](../LICENSE.deepseek)|df5ef0e6d9|
|[README.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/README.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|39e1c4af12|
|[SETUP.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/SETUP.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|87a83660ff|
|[cordis.patch.yml](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/cordis.patch.yml)|裁剪|裁剪|原版构建、锁文件或部署方式|5ada6dffe1|
|[package.json](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/package.json)|适配|适配|独立工程同名文件|6afd24bce2|
|[pnpm-lock.yaml](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/pnpm-lock.yaml)|裁剪|裁剪|原版构建、锁文件或部署方式|f484dfc99f|
|[tsconfig.json](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tsconfig.json)|适配|适配|独立工程同名文件|69654d7d9e|
|[tsdown.config.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tsdown.config.ts)|裁剪|裁剪|原版构建、锁文件或部署方式|0aabd0064c|
|[vitest.config.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/vitest.config.ts)|适配|适配|独立工程同名文件|577ea02538|

## docs

|上游文件|本次|上次|当前对应或边界|Git blob 前缀|
|---|---|---|---|---|
|[docs/000-philosophy.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/000-philosophy.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|8422db912f|
|[docs/001-domain.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/001-domain.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|fd5300132e|
|[docs/002-authorization.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/002-authorization.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|287e3fedd5|
|[docs/003-execution.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/003-execution.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|6cb33a88c5|
|[docs/004-prompts.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/004-prompts.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|d53639ada0|
|[docs/005-panel.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/005-panel.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|cffcac86e2|
|[docs/006-deployment.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/006-deployment.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|d4e810f4c5|
|[docs/007-architecture.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/007-architecture.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|184ea543da|
|[docs/008-cookbook.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/008-cookbook.md)|裁剪|裁剪|未随本地工具分发，本地另有说明与审计|22c279a473|

## examples

|上游文件|本次|上次|当前对应或边界|Git blob 前缀|
|---|---|---|---|---|
|[examples/profile.cordis.patch.yml](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/examples/profile.cordis.patch.yml)|裁剪|裁剪|原版构建、锁文件或部署方式|74f0859966|

## locale

|上游文件|本次|上次|当前对应或边界|Git blob 前缀|
|---|---|---|---|---|
|[locale/en.json](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/locale/en.json)|裁剪|裁剪|Web 面板及本地化|beca888d09|
|[locale/zh.json](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/locale/zh.json)|裁剪|裁剪|Web 面板及本地化|b57192f6b3|

## prompts

|上游文件|本次|上次|当前对应或边界|Git blob 前缀|
|---|---|---|---|---|
|[prompts/admission.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/admission.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|3e347e1072|
|[prompts/cli.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/cli.md)|未接|未接|未接原命令或对外回复指导|ad7aa3f824|
|[prompts/dispatch.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/dispatch.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|5e02ffdeb7|
|[prompts/handoff-orchestrator.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/handoff-orchestrator.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|9063fb4863|
|[prompts/handoff-worker.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/handoff-worker.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|94fe88f592|
|[prompts/handoff.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/handoff.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|2872ea9c2f|
|[prompts/orchestrator.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/orchestrator.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|f02cc04b04|
|[prompts/replies.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/replies.md)|未接|未接|未接原命令或对外回复指导|34d07bb81d|
|[prompts/shared.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/shared.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|a875e8474d|
|[prompts/subscriptions.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/subscriptions.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|731e4d6c33|
|[prompts/team/communication.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/team/communication.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|43a97f79b8|
|[prompts/team/delivery.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/team/delivery.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|08a180334d|
|[prompts/team/scope.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/team/scope.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|3b53fe1956|
|[prompts/work.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/work.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|b6f532cdd8|
|[prompts/worker.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/worker.md)|适配|适配|prompts.ts、host.ts 或工具提示覆盖部分职责，未加载上游模板|f117f9fcb8|

## scripts

|上游文件|本次|上次|当前对应或边界|Git blob 前缀|
|---|---|---|---|---|
|[scripts/dsh-superagent](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/scripts/dsh-superagent)|裁剪|裁剪|原版构建、锁文件或部署方式|59c0429bb0|

## skills

|上游文件|本次|上次|当前对应或边界|Git blob 前缀|
|---|---|---|---|---|
|[skills/dsh-superagent-feishu/SKILL.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/skills/dsh-superagent-feishu/SKILL.md)|裁剪|裁剪|不接飞书|00ad462b50|
|[skills/dsh-superagent-github/SKILL.md](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/skills/dsh-superagent-github/SKILL.md)|未接|未接|未加载原 GitHub 技能|2a1cd00d55|

## src

|上游文件|本次|上次|当前对应或边界|Git blob 前缀|
|---|---|---|---|---|
|[src/admission.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/admission.ts)|原样|适配|[src/admission.ts](../src/admission.ts)|5a80b52585|
|[src/app/api.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/api.ts)|裁剪|裁剪|浏览器、部署或通用插件层|bc71d625db|
|[src/app/assessment.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts)|适配|适配|routing.ts、host.ts 处理明确候选。缺按 evalId 缓存上下文、规则打分和分页读取|11d2f5b6c9|
|[src/app/cache.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/cache.ts)|未接|未接|缺对应运行服务或完整契约|b50a6d28b7|
|[src/app/cards.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/cards.ts)|适配|适配|relay.ts 只摘取卡片与通知函数|134c2b8138|
|[src/app/context.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/context.ts)|适配|适配|context.ts、host.ts、handoff.ts 组装固定上下文|a60684b9a3|
|[src/app/delivery.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/delivery.ts)|适配|适配|delivery.ts、host.ts 对账线程历史。主研判无通知时缺稳定投递键|c64aeac9f5|
|[src/app/effects.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/effects.ts)|原样|适配|[src/app/effects.ts](../src/app/effects.ts)|9255cda8f7|
|[src/app/execution-environment.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/execution-environment.ts)|适配|适配|workspace.ts、main.ts 路径和子进程环境，缺完整隔离|155ca6f4ad|
|[src/app/http.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/http.ts)|裁剪|裁剪|浏览器、部署或通用插件层|13c0115e7b|
|[src/app/links.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/links.ts)|适配|未接|host.ts 组装候选卡，未还原来源链接解析服务|d54a858aac|
|[src/app/migration.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/migration.ts)|未接|未接|缺对应运行服务或完整契约|567c628c01|
|[src/app/notices.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/notices.ts)|适配|适配|relay.ts、inbox.ts 转发报告与追加，未还原完整领域事件通知|7e8e318bab|
|[src/app/outbox.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/outbox.ts)|适配|适配|outbox.ts 本地回执和撤回，外部发送记 dropped|a5f64b56ec|
|[src/app/passes.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/passes.ts)|适配|适配|host.ts、main.ts 每 500ms 调度，未接暂停与按类别动态限额|d0c5a1e2f1|
|[src/app/prompts.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/prompts.ts)|适配|未接|prompts.ts、history.ts 固定指令与版本记录，无在线编辑与技能绑定|51fde05f0b|
|[src/app/resources.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/resources.ts)|适配|适配|resources.ts、context.ts 仅本单卡片、已到达的授权消息和近期报告|f19f7423e2|
|[src/app/retry-health.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/retry-health.ts)|原样|原样|[src/app/retry-health.ts](../src/app/retry-health.ts)|5bdd7eb530|
|[src/app/role-models.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/role-models.ts)|未接|未接|缺对应运行服务或完整契约|5b01e6bfe7|
|[src/app/runtime.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/runtime.ts)|适配|适配|host.ts、engine.ts、main.ts 宿主编排和停止，缺主动主会话反馈与静默通知分流|a8cfe52df7|
|[src/app/sessions.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts)|适配|适配|codex.ts、host.ts、settle.ts 线程复用、背景活动与收尾，缺角色预设与后代工具守卫|1a22388dfa|
|[src/app/settings-history.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/settings-history.ts)|适配|未接|changes.ts、history.ts 摘取字段差异与白名单行比较|6a4af25d20|
|[src/app/settings.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/settings.ts)|适配|适配|authorization.ts、main.ts 文件重载与授权复核，无多块乐观锁和全局暂停|f3d034d2fe|
|[src/app/setup.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/setup.ts)|适配|适配|main.ts、console.ts 启动和配置子集|a1d353f169|
|[src/app/skill-files.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/skill-files.ts)|未接|未接|缺对应运行服务或完整契约|ead95b8d7f|
|[src/app/source-context.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/source-context.ts)|适配|适配|resources.ts、sources/bridge.ts 仅有限正文与 GitHub 查询，无评估期来源窗口|6f06016ccf|
|[src/app/store-read.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/store-read.ts)|适配|适配|store.ts SQLite 和本地查询|4ffd045b2a|
|[src/app/store.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/store.ts)|适配|适配|store.ts SQLite 和本地查询|6dcb8b09d9|
|[src/app/tools/executor.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/executor.ts)|适配|适配|host.ts、resources.ts、delegate.ts 新 Worker 11 个动态工具，报告字段和原子边界有差异|b1a609960c|
|[src/app/tools/main.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts)|适配|适配|routing.ts、host.ts 主会话暴露 3 个动态工具，保留旧路由处理器|d499004d0a|
|[src/app/tools/tool.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/tool.ts)|适配|适配|codex.ts、routing.ts、resources.ts 工具定义、回执校验及有限读取|e63e62b654|
|[src/app/versions.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/versions.ts)|适配|未接|versions.ts 复用 Versions 类体，history.ts 适配双键存储|9289cc37f3|
|[src/app/views/overview.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views/overview.ts)|适配|适配|console.ts 和 ui/ 终端视图子集|66f0a77ce4|
|[src/app/views/records.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views/records.ts)|适配|适配|console.ts 和 ui/ 终端视图子集|74dab2eeea|
|[src/app/views/settings.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views/settings.ts)|适配|未接|console.ts、history.ts 终端显示策略与提示版本，缺面板编辑|bc138d15a5|
|[src/app/views/sources.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views/sources.ts)|适配|未接|history.ts 只展示监听游标、失败和复查时刻|08c9728640|
|[src/app/views/text.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views/text.ts)|适配|裁剪|main.ts、relay.ts 终端控制字符清理和摘要，缺完整 Markdown 投影|1435499c78|
|[src/app/views/threads.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views/threads.ts)|未接|未接|缺对应查询视图|8119de4e14|
|[src/app/views/tickets.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views/tickets.ts)|适配|适配|console.ts 和 ui/ 终端视图子集|e5b18bbb4c|
|[src/client/api.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/api.ts)|裁剪|裁剪|Web 面板及本地化|f58f44ee1a|
|[src/client/app.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/app.tsx)|裁剪|裁剪|Web 面板及本地化|3263005de9|
|[src/client/client.css](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/client.css)|裁剪|裁剪|Web 面板及本地化|7a1bf77660|
|[src/client/controls.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/controls.tsx)|裁剪|裁剪|Web 面板及本地化|8f894da567|
|[src/client/css.d.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/css.d.ts)|裁剪|裁剪|Web 面板及本地化|f65af49ade|
|[src/client/deployment.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/deployment.tsx)|裁剪|裁剪|Web 面板及本地化|a345811d58|
|[src/client/draft.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/draft.tsx)|裁剪|裁剪|Web 面板及本地化|4f0d1fcf8e|
|[src/client/eval.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/eval.tsx)|裁剪|裁剪|Web 面板及本地化|9eac0ef290|
|[src/client/execution.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/execution.tsx)|裁剪|裁剪|Web 面板及本地化|8c018387b4|
|[src/client/index.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/index.tsx)|裁剪|裁剪|Web 面板及本地化|fb0b84ba92|
|[src/client/locales.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/locales.ts)|裁剪|裁剪|Web 面板及本地化|d81d0d4e9c|
|[src/client/markdown.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/markdown.ts)|裁剪|裁剪|Web 面板及本地化|23a4e497bd|
|[src/client/marks.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/marks.ts)|裁剪|裁剪|Web 面板及本地化|c6fd27d6b3|
|[src/client/overview.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/overview.tsx)|裁剪|裁剪|Web 面板及本地化|721a4376b5|
|[src/client/prompt-config.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/prompt-config.ts)|裁剪|裁剪|Web 面板及本地化|474bae8862|
|[src/client/prompts.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/prompts.tsx)|裁剪|裁剪|Web 面板及本地化|aa392c24fb|
|[src/client/provider.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/provider.tsx)|裁剪|裁剪|Web 面板及本地化|ec5bb57d4c|
|[src/client/route.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/route.ts)|裁剪|裁剪|Web 面板及本地化|61413b6229|
|[src/client/rows.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/rows.tsx)|裁剪|裁剪|Web 面板及本地化|54fcd74230|
|[src/client/settings-kit.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/settings-kit.tsx)|裁剪|裁剪|Web 面板及本地化|4a36a6521d|
|[src/client/settings.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/settings.tsx)|裁剪|裁剪|Web 面板及本地化|bad58c370f|
|[src/client/source.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/source.tsx)|裁剪|裁剪|Web 面板及本地化|94143359f0|
|[src/client/text.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/text.ts)|裁剪|裁剪|Web 面板及本地化|573692299d|
|[src/client/thread.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/thread.tsx)|裁剪|裁剪|Web 面板及本地化|fdfb5285f0|
|[src/client/ticket.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/ticket.tsx)|裁剪|裁剪|Web 面板及本地化|f240a95327|
|[src/client/trigger.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/trigger.tsx)|裁剪|裁剪|Web 面板及本地化|62402fe00f|
|[src/client/widgets.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/client/widgets.tsx)|裁剪|裁剪|Web 面板及本地化|9ddb0f5649|
|[src/core/assignments.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/assignments.ts)|原样|原样|[src/core/assignments.ts](../src/core/assignments.ts)|2264b42b04|
|[src/core/engine.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/engine.ts)|原样|原样|[src/core/engine.ts](../src/core/engine.ts)|c2198adf9c|
|[src/core/errors.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/errors.ts)|原样|原样|[src/core/errors.ts](../src/core/errors.ts)|9c7096aff7|
|[src/core/evals.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/evals.ts)|原样|原样|[src/core/evals.ts](../src/core/evals.ts)|35de470e2c|
|[src/core/ids.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/ids.ts)|原样|原样|[src/core/ids.ts](../src/core/ids.ts)|f3aeab4c86|
|[src/core/index.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/index.ts)|原样|原样|[src/core/index.ts](../src/core/index.ts)|143058bca0|
|[src/core/intake.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/intake.ts)|原样|原样|[src/core/intake.ts](../src/core/intake.ts)|145c721920|
|[src/core/memory.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/memory.ts)|原样|原样|[src/core/memory.ts](../src/core/memory.ts)|114e8c7140|
|[src/core/model.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/model.ts)|原样|原样|[src/core/model.ts](../src/core/model.ts)|5778312173|
|[src/core/part.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/part.ts)|原样|原样|[src/core/part.ts](../src/core/part.ts)|14d5c6d47b|
|[src/core/ports.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/ports.ts)|原样|原样|[src/core/ports.ts](../src/core/ports.ts)|08c7a1cccf|
|[src/core/reasons.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/reasons.ts)|原样|原样|[src/core/reasons.ts](../src/core/reasons.ts)|59604812de|
|[src/core/replies.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/replies.ts)|原样|原样|[src/core/replies.ts](../src/core/replies.ts)|ee5790a21f|
|[src/core/stage.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/stage.ts)|原样|原样|[src/core/stage.ts](../src/core/stage.ts)|62bc9e9d54|
|[src/core/tickets.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/tickets.ts)|原样|原样|[src/core/tickets.ts](../src/core/tickets.ts)|21376e17fc|
|[src/deployment.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/deployment.ts)|适配|裁剪|deployment.ts、github.ts 保留 GitHub 仓库和账号契约|76340cbae4|
|[src/executor/background.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/background.ts)|适配|适配|settle.ts、delegate.ts 用 Codex 子线程与终端状态近似，缺后台任务结果持久收集|792bd69f64|
|[src/executor/dsh.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts)|适配|适配|host.ts、codex.ts、recovery.ts、transient.ts 替代执行端、摘取瞬时错误判定|26234f3aa5|
|[src/index.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/index.ts)|适配|适配|main.ts、console.ts 启动和配置子集|1889daf506|
|[src/infra/commands.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/infra/commands.ts)|适配|未接|infra/commands.ts REST 只读子集，workspace.ts 运行 Git|120f5a47dc|
|[src/infra/environment.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/infra/environment.ts)|适配|适配|infra/environment.ts 过滤定位变量与专用令牌，未等价实现原命令限制|b6d92c33da|
|[src/infra/health.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/infra/health.ts)|原样|未接|[src/infra/health.ts](../src/infra/health.ts)|75d19fc422|
|[src/infra/paths.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/infra/paths.ts)|裁剪|裁剪|浏览器、部署或通用插件层|c7d1d24112|
|[src/infra/text.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/infra/text.ts)|原样|原样|[src/infra/text.ts](../src/infra/text.ts)|a8918446f2|
|[src/kv.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/kv.ts)|适配|适配|versions.ts 摘取类型与键生成，store.ts 保存本地记录|e7ed6953eb|
|[src/limits.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/limits.ts)|原样|适配|[src/limits.ts](../src/limits.ts)|75bb2b5465|
|[src/navigation.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/navigation.ts)|裁剪|适配|原 DSH 工作区会话导航不适用，另有 TUI 导航|2d3f6ca5b4|
|[src/policy.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/policy.ts)|原样|未接|[src/policy.ts](../src/policy.ts)|b6a66cfd10|
|[src/setup.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/setup.ts)|适配|适配|main.ts、console.ts 启动和配置子集|ecae26e320|
|[src/sources/admission-context.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/admission-context.ts)|未接|适配|缺候选评估期的来源消息窗口，不能由事后读取代替|b75629d9fc|
|[src/sources/feishu-channel.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-channel.ts)|裁剪|裁剪|不接飞书|db2d33d30f|
|[src/sources/feishu-image.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-image.ts)|裁剪|裁剪|不接飞书|0a6b4f8687|
|[src/sources/feishu-loops.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-loops.ts)|裁剪|裁剪|不接飞书|b520face77|
|[src/sources/feishu-read.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-read.ts)|裁剪|裁剪|不接飞书|de3a8be8bd|
|[src/sources/feishu-trigger.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-trigger.ts)|裁剪|裁剪|不接飞书|e2c6cb68d7|
|[src/sources/feishu.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu.ts)|裁剪|裁剪|不接飞书|075d5597df|
|[src/sources/github-channel.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-channel.ts)|未接|未接|缺对应渠道读写接口|34c4aea2ad|
|[src/sources/github-pull.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-pull.ts)|原样|适配|[src/sources/github-pull.ts](../src/sources/github-pull.ts)|87976b5135|
|[src/sources/github-read.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-read.ts)|原样|未接|[src/sources/github-read.ts](../src/sources/github-read.ts)|e1ed8b38dc|
|[src/sources/github-trigger.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-trigger.ts)|原样|原样|[src/sources/github-trigger.ts](../src/sources/github-trigger.ts)|fffd86d663|
|[src/sources/github.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github.ts)|适配|适配|github.ts、sources/round.ts、sources/ci.ts 分流轮询与 CI，真实外部验收搁置|f9b80b6f05|
|[src/sources/host.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/host.ts)|适配|裁剪|sources/host.ts、sources/bridge.ts 缩窄为 GitHub 端口|20f2088cbd|
|[src/sources/kind.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/kind.ts)|适配|裁剪|sources/kind.ts 类型子集，无可注册多源插件|3a8b32e76f|
|[src/sources/poll.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/poll.ts)|原样|适配|[src/sources/poll.ts](../src/sources/poll.ts)|1e402c80b1|
|[src/sources/registry.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/registry.ts)|裁剪|裁剪|浏览器、部署或通用插件层|a4e0e77b84|

## tests

|上游文件|本次|上次|当前对应或边界|Git blob 前缀|
|---|---|---|---|---|
|[tests/admission-context.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/admission-context.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|36b51e1e63|
|[tests/assessment.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/assessment.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|a18a256f69|
|[tests/background.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/background.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|958c7cdeec|
|[tests/bundle-patch.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/bundle-patch.spec.ts)|裁剪|裁剪|随原版外围组件移除|33c027a28a|
|[tests/cache.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/cache.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|1091887002|
|[tests/cards.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/cards.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|9266542053|
|[tests/class-docs.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/class-docs.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|6bda35d031|
|[tests/client.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/client.spec.tsx)|裁剪|裁剪|随原版外围组件移除|22417991cd|
|[tests/commands.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/commands.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|004e65e004|
|[tests/controls.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/controls.spec.tsx)|裁剪|裁剪|随原版外围组件移除|6fb3c0adbb|
|[tests/core-engine.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/core-engine.spec.ts)|原样|原样|[tests/core-engine.spec.ts](../tests/core-engine.spec.ts)|733d134a7d|
|[tests/delivery.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/delivery.spec.ts)|适配|未接|tests/delivery.spec.ts 适配 Codex 回执和重放场景|82f349e701|
|[tests/deployment.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/deployment.spec.ts)|裁剪|裁剪|随原版外围组件移除|532b40bba2|
|[tests/docs.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/docs.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|f41b456ad0|
|[tests/draft.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/draft.spec.ts)|裁剪|裁剪|随原版外围组件移除|1310e79807|
|[tests/effects.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/effects.spec.ts)|原样|未接|[tests/effects.spec.ts](../tests/effects.spec.ts)|c022237c9c|
|[tests/environment.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/environment.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|db2bf3e921|
|[tests/feishu-image.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/feishu-image.spec.ts)|裁剪|裁剪|不接飞书|4e55571998|
|[tests/feishu-read.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/feishu-read.spec.ts)|裁剪|裁剪|不接飞书|0d20602d06|
|[tests/fixtures/async.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/fixtures/async.ts)|原样|未接|[tests/fixtures/async.ts](../tests/fixtures/async.ts)|2c832fd4d5|
|[tests/fixtures/deployment.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/fixtures/deployment.ts)|适配|裁剪|同名 GitHub 测试夹具，去除其他部署依赖|f3d919a963|
|[tests/fixtures/git.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/fixtures/git.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|a55cb8ba6b|
|[tests/fixtures/host.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/fixtures/host.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|70ace2effa|
|[tests/fixtures/panel-server.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/fixtures/panel-server.ts)|裁剪|裁剪|随原版外围组件移除|513d91aad3|
|[tests/fixtures/panel.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/fixtures/panel.tsx)|裁剪|裁剪|随原版外围组件移除|13add7ff8e|
|[tests/followups.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/followups.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|b4d04c8fb9|
|[tests/github-read.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/github-read.spec.ts)|原样|未接|[tests/github-read.spec.ts](../tests/github-read.spec.ts)|5e869210de|
|[tests/health.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/health.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|a3355a9e3d|
|[tests/http.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/http.spec.ts)|裁剪|裁剪|随原版外围组件移除|19086c5a89|
|[tests/index.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/index.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|5f4d64297d|
|[tests/locales.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/locales.spec.ts)|裁剪|裁剪|随原版外围组件移除|89385811ec|
|[tests/markdown.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/markdown.spec.ts)|裁剪|裁剪|随原版外围组件移除|0b0f5da742|
|[tests/marks.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/marks.spec.ts)|裁剪|裁剪|随原版外围组件移除|85984645b9|
|[tests/migration.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/migration.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|ce86bb13dc|
|[tests/model-surface.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/model-surface.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|13f9d41f89|
|[tests/navigation.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/navigation.spec.ts)|裁剪|裁剪|随原版外围组件移除|b6da7955b1|
|[tests/outbox.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/outbox.spec.ts)|适配|未接|tests/delivery.spec.ts 移植部分本地发件箱场景|bc00f93156|
|[tests/panel-deployment.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/panel-deployment.spec.tsx)|裁剪|裁剪|随原版外围组件移除|33348ba207|
|[tests/panel-eval.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/panel-eval.spec.tsx)|裁剪|裁剪|随原版外围组件移除|de3b3598cb|
|[tests/panel-execution.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/panel-execution.spec.tsx)|裁剪|裁剪|随原版外围组件移除|0fca556af5|
|[tests/panel-overview.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/panel-overview.spec.tsx)|裁剪|裁剪|随原版外围组件移除|1ac9f611e3|
|[tests/panel-panel.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/panel-panel.spec.tsx)|裁剪|裁剪|随原版外围组件移除|0f0a953b99|
|[tests/panel-prompts.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/panel-prompts.spec.tsx)|裁剪|裁剪|随原版外围组件移除|827a0fd959|
|[tests/panel-settings.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/panel-settings.spec.tsx)|裁剪|裁剪|随原版外围组件移除|0208e06343|
|[tests/panel-source.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/panel-source.spec.tsx)|裁剪|裁剪|随原版外围组件移除|781155e26a|
|[tests/panel-trigger.spec.tsx](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/panel-trigger.spec.tsx)|裁剪|裁剪|随原版外围组件移除|8853b0a992|
|[tests/passes.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/passes.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|9f921d1579|
|[tests/policy.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/policy.spec.ts)|适配|未接|同名文件替换来源注册夹具，保留规则用例|4a25b144cf|
|[tests/prompt-config.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/prompt-config.spec.ts)|裁剪|裁剪|随原版外围组件移除|17a2618da9|
|[tests/prompts.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/prompts.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|f94d027a11|
|[tests/queue.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/queue.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|f6e7e0af37|
|[tests/registry.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/registry.spec.ts)|裁剪|裁剪|随原版外围组件移除|35045f0528|
|[tests/retry-health.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/retry-health.spec.ts)|适配|未接|同名文件用消息数据替换 DSH 构造器|f8f1a5ef0b|
|[tests/role-models.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/role-models.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|1be1405926|
|[tests/runtime-concurrency.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/runtime-concurrency.spec.ts)|适配|未接|tests/runtime.spec.ts 摘取停止、重试等场景，缺暂停和会话丢失恢复|1a7eac3548|
|[tests/runtime.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/runtime.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|fd737f2fae|
|[tests/service-script.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/service-script.spec.ts)|裁剪|裁剪|随原版外围组件移除|8a899af1d9|
|[tests/settings.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/settings.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|5e5e1b3741|
|[tests/sources.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/sources.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|f4d03320f9|
|[tests/stage.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/stage.spec.ts)|原样|原样|[tests/stage.spec.ts](../tests/stage.spec.ts)|ab49b09c95|
|[tests/store.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/store.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|057e20b77e|
|[tests/styles.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/styles.spec.ts)|裁剪|裁剪|随原版外围组件移除|61d4c4cff9|
|[tests/timeline.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/timeline.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|8c63e7cbae|
|[tests/tools.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/tools.spec.ts)|适配|未接|tests/routing.spec.ts 与 runtime.spec.ts 移植部分校验与回执场景|f3dde91130|
|[tests/views.spec.ts](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/tests/views.spec.ts)|未接|未接|未移植原测试或夹具，局部有本地用例|8056e9e4fe|
