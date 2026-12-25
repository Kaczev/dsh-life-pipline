# 聚焦管线导航

聚焦管线只依赖生命核心。等效层保留各条脉络的经历、依据和结果，单独更新未兑现事项，不安排下一步。默认作用于 LP 主会话及其子智能体；范围和整理阈值可在「Lpipe 设置」中调整。

- [src/index.js](src/index.js)：宿主装配、会话门禁、工具和系统提示注册、`agent/pre-step` 与诊断写入。
- [src/config.mjs](src/config.mjs)：两个作用域开关、闲置时间与两组压力阈值，旧配置兼容和原子保存。
- [src/rpc.mjs](src/rpc.mjs)：`focus.config` 与 `focus.config.save` 接口；有效保存后即时刷新 Agent 工具范围。
- [src/tools.mjs](src/tools.mjs)：`focus_equate` 契约、逐字引用核验、出处锚层和新旧回执重放。
- [src/sources.mjs](src/sources.mjs)：真人用户、助手及上下文消息的序号定位和低频 `focus_read` 工具。
- [src/images.mjs](src/images.mjs)：从会话历史解析附件 ID、唯一哈希前缀和已有旧编号，验证附件并生成当前参考集。
- [src/pressure.mjs](src/pressure.mjs)：按模型预算和在场图片合并提醒，含 [压力回归](test/pressure.test.mjs)。
- [src/render.mjs](src/render.mjs)：等效层、旧摘录回放、未兑现请求和两种阈值提醒。
- [README.md](README.md) 是中英使用指南，介绍长对话中的聚焦行为、生效范围和面板设置。
- [src/surface.mjs](src/surface.mjs)：核算替换成本、保留系统更新、替换工作区间与参考图；闲置或过线时仅回收显式覆盖的旧层。
- [src/prompt.mjs](src/prompt.mjs)：英文系统提示词，定义等效层并说明折叠时机；替换区间见工具说明。
- [client/panel.js](client/panel.js)：作用域、数值编辑、保存、撤回与读取失败重试；由 [构建脚本](scripts/build-client.mjs) 生成 [lib/client.js](lib/client.js)。
- [assets/icon.png](assets/icon.png)：插件图标。
- [test/surface.test.mjs](test/surface.test.mjs)：连续区间、定义更新、覆盖回收、会话恢复、压缩锁与作用域。
- [test/contract.test.mjs](test/contract.test.mjs)：字段约束、键不复用、回执匹配与新版事件重放。
- [test/config.test.mjs](test/config.test.mjs)、[test/rpc.test.mjs](test/rpc.test.mjs)、[test/client.test.mjs](test/client.test.mjs)：配置、接口与设置面板回归。
- [package.json](package.json)、[cordis.patch.yml](cordis.patch.yml)：组件声明与挂载行。
