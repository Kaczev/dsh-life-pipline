# 聚焦管线 · Lpipe Focus 7.0

[中文](#中文) · [English](#english)

## 中文

一件事谈完了，留下的约定可能还要遵守。聚焦让模型把这类内容留在当前对话里，同时把暂时用不到的经历按名收起来。以后需要细节时，模型可以回到双方的原话，不用请你重新讲一遍。原始记录仍由 DSH 保存。聚焦不跨会话共享工作记忆，也不另请模型总结。

### 开启聚焦

在 DSH 插件管理器里安装并启用 `dsh-lpipe-focus`，或在生命管线整合包里开启聚焦。单装只依赖生命核心 `dsh-life-core`（`^0.1.6`）。[绑定 LP 主对话](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)后，默认在主对话和它的子智能体内生效。每个会话单独整理自己的记录。

打开 **Lpipe 设置 → 聚焦管线**。开启 **所有顶层对话生效** 可以扩大范围；关闭 **包含子智能体** 可以单独排除子智能体。两个开关立即保存，数值改动需要点 **保存**。

### 模型看得见什么

- `keep` 直接展示正文或完整原话。`remember` 只展示名称和回读线索。模型独立命名会分别变化的事项，同名更新，未提到的继续保留。`true` 在两种方式之间移动原内容，`null` 让它退出工作记忆，不会删除历史。
- 普通 `focus_equate` 一次处理上次折叠以来的整段对话。系统和开发者消息留在原位。只有替换后确实能缩小时才执行。预算允许时，聚焦还会带上最近两次完整往来和当前未答完的用户发言，整条选取，不截半句。重要原话仍应明确引用。
- `focus_read` 留空列目录，也能按 `memory` 名称、`seq` 发言号或闭区间、`query` 关键词查找，用 `cursor` 续读。单条编号和区间可以混用，区间须写作嵌套的首尾数字对。引用按原序展开，重叠只算一次。系统注入、内部推理和工具输出不冒充原话。搜索可以找回工具活动。混入错号也会返回正确的发言，并提示附近可读编号。游标只在当前会话实例内有效，重载后请重新查询。
- 旧会话中的等效层、未兑现的请求、原话组、参考图和归档仍能接续。可按原来的层号、原话组号或 `pending:` 加脉络名回读。已退出和已替代的内容标为历史。旧工具参数只用于重放，不再接受新写入。升级不会凭空补出当时遗漏的约定，也不会修复损坏的日志。

### 单独整理图片

`images` 接受附件 ID 或至少 8 位的唯一 SHA-256 十六进制前缀。省略继承上次选择，列表替换整组，空列表清空。仅传图片时，聚焦保留文字、工具结果和工作记忆，借用 DSH 的图片卸载能力移出未选图片。原附件还在，就可以从历史中重新选择。没有可用的卸载机制、附件不可读、前缀冲突或超出宿主限制时，工具会说明原因。

图片既可能消耗视觉 token，也受张数、尺寸和字节限制。移出早先的图片可能影响缓存，和文字一起整理通常更省。宿主仍可按线路限制卸载图片。

### 长对话设置

| 设置 | 默认值 | 作用 |
| --- | ---: | --- |
| 最短缓存保护时长 | 60 分钟 | 从正常请求的缓存统计学习各供应商的保护时长，面板只读展示。超过保护时间，也只在有明显收益时才重排。 |
| 舒适工作窗口 | 256,000 tokens | 和普通提醒线取先到者。填 0 只关闭这一项，不限制实际可用窗口。 |
| 上下文整理 / 紧迫提醒线 | 70% / 85% | 按预计的 DSH 自动压缩预算计算。刚折过的记忆和保留原话不算新工作。 |
| 大抛弃回落目标 | 40% | 用量达到预算 100% 时尝试回落到此处。目标必须低于普通提醒线。 |
| 图片整理提醒线 | 40 张 | 只统计可见图片。达到提醒线不代表必须折叠文字，也不代表允许保留的上限。 |

保护时间通常最多学到 6 小时，手动设置更长的下限时以该下限为准。它不代表供应商承诺的缓存寿命。聚焦不定时探测，不把缺少统计当作零命中。旧配置只在下次成功保存时移除废弃字段。

空间吃紧时，聚焦优先清理旧版本、重复引用及自动摘录，再把较早展开的经历收成入口，最后精简目录。不会只因年代久远就丢掉 `keep` 正文。如果仍然装不下，交给 DSH 原生压缩，再按余量补回必要的当前内容和有限目录。保留何种影响最终取决于模型的判断，不能保证每次折叠都毫无遗漏。

## English

Focus keeps commitments in view while letting the model set other experiences aside by name. Later, it can recover what both sides actually said. DSH retains the original log. Focus does not share working memory across sessions or call a second model to summarize it.

### Enable Focus

Install `dsh-lpipe-focus` in DSH Plugin Manager or enable it in the Life Pipline bundle. The standalone plugin requires only `dsh-life-core` (`^0.1.6`). [Bind the LP main conversation](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation). By default, Focus applies there and to its subagents. Each session manages its own history.

Under **Lpipe 设置 → 聚焦管线**, enable **所有顶层对话生效** to include other top-level conversations. Disable **包含子智能体** to exclude subagents. These switches save immediately. Click **保存** to save numeric settings.

### Working memory and recall

- `keep` displays an account or the original messages. `remember` displays a name and a way back to the details. The model names independently changing items separately. Updating a name leaves all others alone. `true` moves the existing content between modes. `null` retires the item without deleting the log.
- A normal `focus_equate` replaces the conversation since the previous fold only when doing so saves space. System and developer messages stay in place. Within budget, Focus also retains up to two recent exchanges and the pending user message, without cutting messages in half. Explicitly reference wording that must survive.
- `focus_read` lists memories with no arguments. Use `memory` for names, `seq` for individual message numbers and inclusive ranges, `query` for a keyword search, or `cursor` for the next page. A range is a nested pair of event numbers. Overlapping references expand once in source order. A bad number does not hide valid results. Search can find tool activity, but injections, reasoning and tools are not dialogue. Start the read again after a reload.
- Existing layers, source groups, open commitments, images and archived accounts remain accessible. Read an old layer or source group by its ID, or an open item by its thread name prefixed with `pending:`. Retired versions are historical evidence. Old write formats are replay-only. An upgrade cannot infer missing commitments or repair corrupt logs.

### Reference images

Select `images` using attachment IDs or unique SHA-256 prefixes of at least eight hex digits. Omit the field to inherit the selection or pass an empty list to clear it. An image-only update uses DSH offloading without folding the conversation. Reselect earlier images while their attachments are available. Focus checks storage, ambiguity and host limits, and reports when independent offloading is unavailable. Changing an early image can disrupt prefix caching. Combine image and text updates when practical. Visual tokens, image count and encoded bytes are separate limits.

### Long conversations

- The **comfort window** defaults to **256,000 tokens**. Set it to 0 to disable this early reminder. The normal reminder uses the earlier of that window and 70% of the estimated DSH compaction budget. Critical pressure starts at 85% of the budget. Retained memories and quotations are not fresh work.
- The separate **image reminder** defaults to **40 visible images**, not a selection limit.
- **Cache protection** starts at 60 minutes. Focus learns a separate interval for each provider from ordinary requests, up to six hours or a higher manual floor. These read-only estimates are not provider guarantees. Focus never probes on a timer or treats missing usage data as a miss. It only reorganizes after the interval when doing so is worthwhile.
- At **100%** of the budget, Focus tries to return to **40%**. It removes stale versions, duplicate quotes and automatic excerpts first, then collapses older quotations and shortens the directory. Age alone never evicts a named `keep` account. If that cannot free enough space, DSH handles compaction. Focus restores current accounts and a limited directory as space allows, not the entire archive. The model still decides what matters; no fold guarantees perfect recall.

Licensed under AGPL-3.0-or-later.
