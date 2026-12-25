# 聚焦管线 · Focus Pipeline

[中文](#中文) · [English](#english)

## 中文

模型用更短的等效层替代一段对话。即使工作已经结束或话题发生变化，模型也应保留仍会影响理解、回应和行动的经验、共同经历与既定做法，并说明判断依据和验证范围。每次折叠时，模型都要完整列出尚未兑现的请求和承诺，包括暂缓或附带条件的事项。需要逐字保留的内容按来源序号分组；聚焦会自动取回原文，并在大抛弃时留下轻量出处锚层。`focus_read` 可以按序号精读原始用户或助手消息。DSH 保留原始聊天记录。

### 开启聚焦

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-focus`，或在整套生命管线里启用聚焦管线。绑定 LP 主对话后，默认覆盖这条对话及其子智能体。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 聚焦管线**。打开 **所有顶层对话生效** 可以让其他对话也使用聚焦。关闭 **包含子智能体** 可以单独停用子智能体里的聚焦功能。两个开关都会立即保存。

当大量历史可以简写或上下文、图片空间紧张时，模型会考虑折叠。新折叠不再自动附上近期对话。运行时会为用户、助手及可见上下文消息提供来源序号。需要保留原话时，模型在 `focus_equate` 的 `verbatim` 中按主题分组列出序号；工具会核对并取回原文。低频需要时可调用 `focus_read` 读取序号。旧会话仍可恢复。

### 保留参考图

模型在 `focus_equate` 的 `images` 中填写 DSH 附件 ID 或至少 8 位的 SHA-256 唯一前缀。若前缀重复，工具会给出能区分图片的更长前缀。省略保留上次选择，传入列表替换整组，传入 `[]` 清空。参考图和未兑现请求独立于文字层，替换旧文字层不会丢图。图片仍计入模型用量。

宿主可能因模型限制卸载图片。已卸载的图片不计入可见张数。只要原附件仍可用，模型仍可从当前会话历史中重新选取。附件不可用、引用无效、选择超出宿主消息限制或折叠无法缩小上下文时，工具会报告原因，不会悄悄删图。

Imagen 1.4 起可以独立使用同一套引用。聚焦不再为新图片编号，旧会话中已记录的编号仍可使用。

### 长对话的设置

- **闲置整理时长** 默认 60 分钟。闲置超过这个时间后再次继续时，管线会检查是否有已被新摘要完整替代的旧摘要可以从模型上下文移除。
- **上下文提醒** 默认在预计压缩预算的 70% 提醒，85% 提示优先整理。预算参考模型窗口、输出预留和 DSH 默认压缩策略，可能与自定义策略不同。无法取得窗口时仍可按图片数量提醒。
- **图片提醒** 默认在 32 张、40 张可见图片时分别提醒。这不是保图上限。两种压力取较高等级，紧迫状态下继续明显增长才会再提醒一次。提醒不会替模型调用聚焦工具，也不禁止宿主压缩或卸载。

调整后点 **保存**，每组整理提醒线必须低于紧迫提醒线。升级到 4.0 后保留作用域和闲置时间，旧字符线不再参与判断。新阈值默认如上，下次成功保存才移除废弃字段。

聚焦管线以 AGPL-3.0-or-later 发布。

## English

Focus replaces part of a conversation with a shorter account. Even after work ends or the topic changes, the model should retain lessons, shared experiences and established practices that still inform its understanding, responses and actions, along with the evidence and scope of verified results. Each fold lists all open requests and commitments, including paused or conditional ones. Exact wording is grouped by source seq and resolved by Focus; old layers can become lightweight source anchors during large discard. `focus_read` retrieves an original user or assistant message by seq. DSH keeps the original history.

### Turn on Focus

1. Install and enable `dsh-lpipe-focus` in the DSH Plugin Manager, or enable Focus if you installed the Life Pipeline bundle. After you bind an LP main conversation, Focus applies there and to its subagents by default. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → 聚焦管线**. Turn on **所有顶层对话生效** to include your other top-level conversations. Turn off **包含子智能体** to exclude subagents. Both switches save immediately.

The model considers folding when substantial history can be shortened or context or image pressure rises. New folds no longer append recent dialogue automatically. Runtime context includes source seqs for user, assistant and visible context messages. To preserve exact wording, group source seqs by reason in `focus_equate`'s `verbatim` field; Focus validates the references and retrieves the original text. Call `focus_read` for an original passage when needed. Older layers still work.

### Keeping reference images

The model selects images by DSH attachment ID or a unique SHA-256 prefix of at least eight hex digits. If a prefix matches multiple attachments, the tool offers longer prefixes. In `focus_equate`, omitting `images` keeps the selection, a list replaces it, and `[]` clears it. The selection survives text-layer consolidation. Images still consume model tokens. The model can reselect an offloaded image from session history while its attachment remains available. Invalid or unavailable images, host message limits and non-shrinking replacements produce errors rather than silently dropping images.

Imagen 1.4 and later accept the same references independently. Focus still recognizes recorded legacy labels and no longer assigns new ones.

### Settings for long conversations

- **闲置整理时长** defaults to 60 minutes. When you resume after that much idle time, Focus checks for older summaries that a newer summary has fully replaced so it can remove them from the model's context.
- **Context** reminders start at 70% and become critical at 85% of the estimated compaction budget. The estimate uses the logged model window, output reservation and default DSH policy. Custom policies may differ.
- **Image** reminders start at 32 and become critical at 40 visible images, even without a known context window. These are not selection limits. The higher pressure level wins. One critical reminder may repeat after substantial growth. Reminders do not force a fold or disable host recovery.

Select **保存** to save. Each warning threshold must be below its critical threshold. Version 4 preserves scope and idle settings, ignores old character thresholds and removes obsolete fields on the next successful save.

Focus Pipeline is licensed under AGPL-3.0-or-later.
