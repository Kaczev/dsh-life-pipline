# 聚焦管线 · Focus Pipeline

[中文](#中文) · [English](#english)

## 中文

聚焦把一段对话按脉络分别写成更短的等效层。换话题不会结束上一条脉络。即使工作已经结束，模型也应保留仍会影响理解、回应和行动的经验、共同经历与既定做法，并说明判断依据和验证范围。DSH 保留原始聊天记录。

### 开启聚焦

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-focus`，或在整套生命管线里启用聚焦管线。绑定 LP 主对话后，默认覆盖这条对话及其子智能体。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 聚焦管线**。打开 **所有顶层对话生效** 可以让其他对话也使用聚焦。关闭 **包含子智能体** 可以单独停用子智能体里的聚焦功能。两个开关都会立即保存。

### 折叠和回读

折叠遇到系统提示更新时，聚焦会分段处理对话，保留每条更新的原始位置和身份，不在步骤之间重写系统消息。升级可防止这种写入错误，不能自动修复已损坏的历史日志。

当大量历史可以简写或上下文、图片空间紧张时，模型可用一次 `focus_equate` 更新多条脉络。每条脉络用 `id` 延续。已有待续事项时，更新该脉络必须用 `pending` 重述全部未兑现的请求和承诺，包括暂缓或附带条件的事项，或用 `null` 清空。未提及的脉络保持原状。

新层默认追加。只有 `supersedes` 指明的旧层或原话组才算被完整替代。多条脉络可以在同一次折叠中合并或拆分，替代正文不会自动移除原话组。

聚焦持续标出真人用户和助手的发言序号，不给系统注入编号。每组 `verbatim` 只填用途 `note` 和真实事件编号 `seq`，由聚焦核对并展开原文。`focus_read` 留空列出脉络，也可按 `thread` 翻查历史、按 `layers` 读指定层，或按 `seq` 读原话。旧会话仍可恢复。

### 保留参考图

模型在 `focus_equate` 的 `images` 中填写 DSH 附件 ID 或至少 8 位的 SHA-256 唯一前缀。若前缀重复，工具会给出能区分图片的更长前缀。省略保留上次选择，传入列表替换整组，传入 `[]` 清空。参考图和未兑现请求独立于文字层，替换旧文字层不会丢图。图片仍计入模型用量。

宿主可能因模型限制卸载图片。已卸载的图片不计入可见张数。只要原附件仍可用，模型仍可从当前会话历史中重新选取。附件不可用、引用无效、选择超出宿主消息限制或折叠无法缩小上下文时，工具会报告原因，不会悄悄删图。

Imagen 1.4 起可以独立使用同一套引用。聚焦不再为新图片编号，旧会话中已记录的编号仍可使用。

### 长对话的设置

- **闲置整理时长** 默认 60 分钟。闲置超过这个时间后再次继续时，管线会检查是否有已被新摘要完整替代的旧摘要可以从模型上下文移除。
- **上下文提醒** 默认在预计压缩预算的 70% 提醒，85% 提示优先整理。按 DSH 默认策略，取窗口的 90% 和窗口减去 32,768 tokens 中的较小值，不再扣除输出上限。小窗口的保守估算和自定义策略可能不同。无法取得窗口时仍可按图片数量提醒。
- **图片提醒** 默认在 32 张、40 张可见图片时分别提醒。这不是保图上限。两种压力取较高等级，紧迫状态下继续明显增长才会再提醒一次。提醒不会替模型调用聚焦工具，也不禁止宿主压缩或卸载。

- **大抛弃回落目标** 默认 40%，须低于上下文整理提醒线。达到预计自动压缩预算的 100% 时，聚焦会尝试一次回落到目标：先移除已替代项，再把旧原话收为用途和序号，必要时归档旧正文、缩短索引。归档的正文仍能回读。

如果清空等效层也无法降到压缩线以下，聚焦把处理交给 DSH。原生压缩后，聚焦保留宿主摘要，只补回当前待续事项和历史读取入口。

如果旧配置没有回落目标，聚焦会保留原有提醒线。上下文整理提醒线不高于 40% 时，初始回落目标比它低 1 个百分点，最低为 0.5%。之后单独调整提醒线不会改变回落目标。

调整后点 **保存**，每组整理提醒线必须低于紧迫提醒线。升级到 4.0 后保留作用域和闲置时间，旧字符线不再参与判断。下次成功保存时才写入回落目标并移除废弃字段。

聚焦管线以 AGPL-3.0-or-later 发布。

## English

Focus folds around system prompt updates, preserving the original events in place. It never writes a copy between steps. Upgrading prevents this logging error but does not repair existing damaged logs.

Focus shortens a conversation one thread at a time. Changing topics does not close a thread. Even after work ends, the model should retain lessons, shared experiences and established practices that still inform its understanding, responses and actions, along with the evidence and scope of verified results. DSH keeps the original history.

### Turn on Focus

1. Install and enable `dsh-lpipe-focus` in the DSH Plugin Manager, or enable Focus if you installed the Life Pipeline bundle. After you bind an LP main conversation, Focus applies there and to its subagents by default. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → 聚焦管线**. Turn on **所有顶层对话生效** to include your other top-level conversations. Turn off **包含子智能体** to exclude subagents. Both switches save immediately.

### Folding and reading history

When substantial history can be shortened or context or image pressure rises, the model can update several threads in one `focus_equate` call. Each thread keeps its `id`. When updating a thread with open items, `pending` must restate all outstanding requests and commitments, including paused or conditional ones, or use `null` to clear them. Unmentioned threads keep their state.

New layers append by default. Only layers or source groups named in `supersedes` count as fully replaced. Threads can merge or split in one fold. Replacing a layer does not automatically retire its source groups.

Focus reports event numbers for human and assistant messages, excluding injected context. Each `verbatim` group contains a reason (`note`) and original event numbers (`seq`). Focus verifies them and inserts the original wording. Call `focus_read` without arguments to list threads, or use `thread` for paged history, `layers` for specific layers or `seq` for original messages. Older sessions remain readable.

### Keeping reference images

The model selects images by DSH attachment ID or a unique SHA-256 prefix of at least eight hex digits. If a prefix matches multiple attachments, the tool offers longer prefixes. In `focus_equate`, omitting `images` keeps the selection, a list replaces it, and `[]` clears it. The selection survives text-layer consolidation. Images still consume model tokens. The model can reselect an offloaded image from session history while its attachment remains available. Invalid or unavailable images, host message limits and non-shrinking replacements produce errors rather than silently dropping images.

Imagen 1.4 and later accept the same references independently. Focus still recognizes recorded legacy labels and no longer assigns new ones.

### Settings for long conversations

- **闲置整理时长** defaults to 60 minutes. When you resume after that much idle time, Focus checks for older summaries that a newer summary has fully replaced so it can remove them from the model's context.
- **Context** reminders start at 70% and become critical at 85% of the estimated compaction budget. DSH defaults to the smaller of 90% of the window and the window minus 32,768 tokens, without subtracting the output cap. Small-window estimates and custom policies may differ.
- **Image** reminders start at 32 and become critical at 40 visible images, even without a known context window. These are not selection limits. The higher pressure level wins. One critical reminder may repeat after substantial growth. Reminders do not force a fold or disable host recovery.

- **大抛弃回落目标** defaults to 40% and must be below the context warning threshold. At 100% of the estimated compaction budget, Focus tries to reach this target in one pass. It removes superseded entries, reduces older quotations to notes and event numbers, then archives older accounts and shortens the index as needed. Archived accounts remain readable.

If removing every Focus layer would still leave the conversation over budget, Focus defers to DSH. After native compaction, Focus keeps the host summary and adds only outstanding items and a way to look up history.

If an older configuration has no target, Focus keeps the existing thresholds. For a context warning threshold of 40% or less, the initial target is one percentage point below that threshold, with a minimum of 0.5%. Changing the warning threshold alone does not change the target.

Select **保存** to save. Each warning threshold must be below its critical threshold. Version 4 preserves scope and idle settings and ignores old character thresholds. Focus writes the target and removes obsolete fields on the next successful save.

Focus Pipeline is licensed under AGPL-3.0-or-later.
