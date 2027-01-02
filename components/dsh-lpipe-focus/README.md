# 聚焦管线 · Lpipe Focus 7.1

[中文](#中文) · [English](#english)

## 中文

一件事谈完了，留下的约定可能还要遵守。聚焦让模型把这类内容留在当前对话里，同时把暂时用不到的经历按名收起来。以后需要细节时，模型可以回到双方的原话，不用请你重新讲一遍。原始记录仍由 DSH 保存。聚焦不跨会话共享工作记忆，也不另请模型总结。

### 开启聚焦

在 DSH 插件管理器里安装并启用 `dsh-lpipe-focus`，或在生命管线整合包里开启聚焦。单装只依赖生命核心 `dsh-life-core`（`^0.1.6`）。[绑定 LP 主对话](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)后，默认在主对话和它的子智能体内生效。每个会话单独整理自己的记录。

打开 **Lpipe 设置 → 聚焦管线**。开启 **所有顶层对话生效** 可以扩大范围；关闭 **包含子智能体** 可以单独排除子智能体。两个开关立即保存，数值改动需要点 **保存**。

### 先记住，再折叠

一项约定刚说定时，模型就可以用 `focus_equate` 的 `prepare: true` 做**等效预备**。登记成功即可回读，不替换对话，也不立即装卸图片。预备能与其他独立工具同批发出，不必专门多等一轮模型回复。它仍算一次工具调用，不能引用同批工具尚未交付的结果。

正式折叠需要单独调用，会自动带上最新登记。可以补写、更正或撤销；若已登记齐全，直接传空对象即可。没有未应用的预备、没有新的工作，或替换后不能节省空间时，不会执行空参折叠。

- `keep` 直接展示正文或完整原话。`remember` 只展示名称和回读线索。模型独立命名会分别变化的事项，同名更新，未提到的继续保留。`true` 在两种方式之间移动原内容，`null` 让它退出工作记忆，不会删除历史。
- 聚焦从上次折叠处开始处理，系统和开发者消息留在原位。整理提醒会回顾这段对话，并列出预备名称。预算允许时，折后除最近两次完整往来和当前未答完的发言外，还会附上一份覆盖较早经历的底稿。摘录有明确标记，编号可查原文。下次正式折叠会收起这份底稿，不会一代代累积。重要原话仍应明确引用。
- `focus_read` 留空列目录，也能按 `memory` 名称、`seq` 发言号或闭区间、`query` 关键词查找，用 `cursor` 续读。单条编号和区间可以混用，区间须写作嵌套的首尾数字对。引用按原序展开，重叠只算一次。系统注入、内部推理和工具输出不冒充原话。搜索可以找回工具活动。混入错号也会返回正确的发言，并提示附近可读编号。游标只在当前会话实例内有效，重载后请重新查询。
- 旧会话中的等效层、未兑现的请求、原话组、参考图和归档仍能接续。可按原来的层号、原话组号或 `pending:` 加脉络名回读。已退出和已替代的内容标为历史。旧工具参数只用于重放，不再接受新写入。升级不会凭空补出当时遗漏的约定，也不会修复损坏的日志。

### 记住一张图，也记住它的用途

`images` 按记忆名称、`keep` 或 `remember`、用途分层指定图片。正文可以收起而图片继续展示，反过来也可以。引用原始对话时会自动关联区间内的图片，新增图片默认只留入口。没有文字的照片可以单独记住，工具生成的图片也有来源编号。

- 图片可用 `#事件号.图序号`、附件 ID 或不少于 8 位的唯一 SHA-256 十六进制前缀定位。用途值为 `true` 时复用原图，`null` 只解除这个关联。把某种状态设为 `true` 可一次调整这条记忆的全部图片。多条记忆共用同一张图时，只展示一次。
- 仅改图片时不折叠文字。未提及的用途不变。仍可用旧版数组替换整个可见集合；空数组收起所有图片，保留用途和原附件。
- `focus_read` 默认只返回文字、图片位置和当前状态。按名或编号读取时加 `images: true` 可临时重看；读取单条记忆时也可指定用途列表。每页至多 8 张，实际数量取决于模型能力、字节及剩余空间。临时回图不会把它们改成长期展示。

图片提醒会区分直接保留、临时回图和未关联图片，并列出用图较多的记忆。展示意图不保证图片一直可见：宿主可能卸载，附件也可能失效。收起早先的图片可能影响缓存，和文字一起整理通常更省。

### 长对话设置

| 设置 | 默认值 | 作用 |
| --- | ---: | --- |
| 最短缓存保护时长 | 60 分钟 | 从正常请求的缓存统计学习各供应商的保护时长，面板只读展示。超过保护时间，也只在有明显收益时才重排。 |
| 舒适工作窗口 | 256,000 tokens | 和普通提醒线取先到者。填 0 只关闭这一项，不限制实际可用窗口。 |
| 上下文整理 / 紧迫提醒线 | 70% / 85% | 按预计的 DSH 自动压缩预算计算。刚折过的记忆和保留原话不算新工作。 |
| 大抛弃回落目标 | 40% | 用量达到预算 100% 时尝试回落到此处。目标必须低于普通提醒线。 |
| 图片整理提醒线 | 40 张 | 只统计可见图片。达到提醒线不代表必须折叠文字，也不代表允许保留的上限。 |

保护时间通常最多学到 6 小时，手动设置更长的下限时以该下限为准。它不代表供应商承诺的缓存寿命。聚焦不定时探测，不把缺少统计当作零命中。旧配置只在下次成功保存时移除废弃字段。

空间吃紧时，聚焦先清理旧版本、重复内容和自动底稿，再收起临时回图、较早展开的经历与参考图，最后精简目录。不会只因年代久远就丢掉 `keep` 正文，也不会在下次折叠时自动重挂因压力收起的图。如果仍然装不下，交给 DSH 原生压缩，再按余量补回必要的当前内容和有限目录。保留何种影响最终取决于模型的判断，不能保证每次折叠都毫无遗漏。

## English

Focus keeps commitments in view while letting the model set other experiences aside by name. Later, it can recover what both sides actually said. DSH retains the original log. Focus does not share working memory across sessions or call a second model to summarize it.

### Enable Focus

Install `dsh-lpipe-focus` in DSH Plugin Manager or enable it in the Life Pipline bundle. The standalone plugin requires only `dsh-life-core` (`^0.1.6`). [Bind the LP main conversation](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation). By default, Focus applies there and to its subagents. Each session manages its own history.

Under **Lpipe 设置 → 聚焦管线**, enable **所有顶层对话生效** to include other top-level conversations. Disable **包含子智能体** to exclude subagents. These switches save immediately. Click **保存** to save numeric settings.

### Register now, fold later

With `prepare: true`, `focus_equate` registers an agreement while it is fresh. A successful registration is immediately readable but leaves the conversation and visible images alone. It can share a batch with independent tools, saving a model round trip when there is already other work. It still costs a tool call and cannot cite results from that batch.

Call `focus_equate` alone to fold. It includes the latest registrations automatically, with any additions, corrections or retirements supplied now. An empty object works only when registrations remain unapplied, there is fresh work to fold, and the replacement saves space and fits the budget.

- `keep` displays an account or the original messages. `remember` displays a name and a way back to the details. The model names independently changing items separately. Updating a name leaves all others alone. `true` moves the existing content between modes. `null` retires the item without deleting the log.
- A fold covers the conversation since the last fold. System and developer messages stay in place. Context reminders review the span and list registrations. Within budget, Focus retains two recent exchanges and the unanswered user message, plus a temporary trail of earlier exchanges. Excerpts are marked and point to the originals. The next fold retires the trail. Explicitly reference wording that must survive.
- `focus_read` lists memories with no arguments. Use `memory` for names, `seq` for individual message numbers and inclusive ranges, `query` for a keyword search, or `cursor` for the next page. A range is a nested pair of event numbers. Overlapping references expand once in source order. A bad number does not hide valid results. Search can find tool activity, but injections, reasoning and tools are not dialogue. Start the read again after a reload.
- Existing layers, source groups, open commitments, images and archived accounts remain accessible. Read an old layer or source group by its ID, or an open item by its thread name prefixed with `pending:`. Retired versions are historical evidence. Old write formats are replay-only. An upgrade cannot infer missing commitments or repair corrupt logs.

### Reference images

Under `images`, group pictures by memory name, then `keep` or `remember`, then purpose. Text and pictures can be kept in view independently. Quoting a span links its pictures without automatically displaying new ones. Photo-only messages and verified images from tools have their own source positions.

- Use a source position (`#event.ordinal`), attachment ID or unique SHA-256 prefix of at least eight hex digits. A purpose value of `true` reuses the image; `null` unlinks that purpose. Set a mode to `true` to move all pictures of a memory. Shared images appear once.
- An image-only update never folds text. Unmentioned purposes persist. The older array form replaces the entire selection. An empty list hides all images without deleting links or attachments.
- `focus_read` returns text, positions and visibility by default. With `memory` or `seq`, use `images: true` for temporary visual recall. For one memory, a list of purposes selects just those pictures. A page can hold up to eight images, subject to model support, byte limits and context space. Looking at an image does not pin it.

Image reminders distinguish kept, temporarily recalled and unlinked pictures and identify memories with the most images. The host may offload images, and attachments may become unavailable. Changing an early image can disrupt prefix caching. Combine image and text updates when practical.

### Long conversations

- The **comfort window** defaults to **256,000 tokens**. Set it to 0 to disable this early reminder. The normal reminder uses the earlier of that window and 70% of the estimated DSH compaction budget. Critical pressure starts at 85% of the budget. Retained memories and quotations are not fresh work.
- The separate **image reminder** defaults to **40 visible images**, not a selection limit.
- **Cache protection** starts at 60 minutes. Focus learns a separate interval for each provider from ordinary requests, up to six hours or a higher manual floor. These read-only estimates are not provider guarantees. Focus never probes on a timer or treats missing usage data as a miss. It only reorganizes after the interval when doing so is worthwhile.
- At **100%** of the budget, Focus tries to return to **40%**. It removes stale versions, duplicates and automatic excerpts first, then sets aside temporary images, older quotations and reference images before shortening the directory. It does not reload offloaded pictures on the next fold. Age alone never evicts a named `keep` account. If necessary, DSH handles compaction. Focus restores current accounts and a limited directory as space allows. The model still decides what matters; no fold guarantees perfect recall.

Licensed under AGPL-3.0-or-later.
