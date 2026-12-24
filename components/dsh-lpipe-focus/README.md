# 聚焦管线 · Focus Pipeline

[中文](#中文) · [English](#english)

## 中文

长对话里，模型可以把不再需要逐字保留的内容整理成等效层，跨话题保留经历、兴趣、决定、依据和结果。每次折叠都会完整更新尚未兑现的用户请求与承诺；管线还会自动附上一段有界的近期公开对话原文，并在下次折叠时更新它。DSH 会保留完整原始聊天记录。

### 开启聚焦

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-focus`，或在整套生命管线里启用聚焦管线。绑定 LP 主对话后，默认覆盖这条对话及其子智能体。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 聚焦管线**。打开 **所有顶层对话生效** 可以让其他对话也使用聚焦。关闭 **包含子智能体** 可以单独停用子智能体里的聚焦功能。两个开关都会立即保存。

按平常的方式和模型对话即可。模型会在积累了大量不再需要原文的内容或上下文空间紧张时考虑整理。较早的等效层仍可恢复；新折叠要求完整提交当前未完成事项，近期公开对话由管线保留。需要逐字保留的内容可以提前告诉模型。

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

Focus preserves continuity across topics in long conversations, including interests, decisions, evidence and results. Each fold supplies a complete snapshot of open user requests and commitments. Focus retains one bounded excerpt of recent public dialogue and updates it at the next fold. DSH keeps the full original conversation history.

### Turn on Focus

1. Install and enable `dsh-lpipe-focus` in the DSH Plugin Manager, or enable Focus if you installed the Life Pipeline bundle. After you bind an LP main conversation, Focus applies there and to its subagents by default. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → 聚焦管线**. Turn on **所有顶层对话生效** to include your other top-level conversations. Turn off **包含子智能体** to exclude subagents. Both switches save immediately.

The model considers folding when it no longer needs a substantial amount of text verbatim or context space runs low. Older summaries still work. Each new fold supplies a complete open-work snapshot, while Focus preserves recent public dialogue automatically. Ask the model to keep exact wording when it matters.

### Keeping reference images

The model selects images by DSH attachment ID or a unique SHA-256 prefix of at least eight hex digits. If a prefix matches multiple attachments, the tool offers longer prefixes. In `focus_equate`, omitting `images` keeps the selection, a list replaces it, and `[]` clears it. The selection survives text-layer consolidation. Images still consume model tokens. The model can reselect an offloaded image from session history while its attachment remains available. Invalid or unavailable images, host message limits and non-shrinking replacements produce errors rather than silently dropping images.

Imagen 1.4 and later accept the same references independently. Focus still recognizes recorded legacy labels and no longer assigns new ones.

### Settings for long conversations

- **闲置整理时长** defaults to 60 minutes. When you resume after that much idle time, Focus checks for older summaries that a newer summary has fully replaced so it can remove them from the model's context.
- **Context** reminders start at 70% and become critical at 85% of the estimated compaction budget. The estimate uses the logged model window, output reservation and default DSH policy. Custom policies may differ.
- **Image** reminders start at 32 and become critical at 40 visible images, even without a known context window. These are not selection limits. The higher pressure level wins. One critical reminder may repeat after substantial growth. Reminders do not force a fold or disable host recovery.

Select **保存** to save. Each warning threshold must be below its critical threshold. Version 4 preserves scope and idle settings, ignores old character thresholds and removes obsolete fields on the next successful save.

Focus Pipeline is licensed under AGPL-3.0-or-later.
