# 聚焦管线 · Focus Pipeline

[中文](#中文) · [English](#english)

## 中文

长对话里，模型可以把不再需要逐字保留的内容整理成等效层，留下决定、依据、验证结果及其适用范围。尚未兑现的用户请求和承诺单独保留。DSH 会保留原始聊天记录。

### 开启聚焦

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-focus`，或在整套生命管线里启用聚焦管线。绑定 LP 主对话后，默认覆盖这条对话及其子智能体。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 聚焦管线**。打开 **所有顶层对话生效** 可以让其他对话也使用聚焦。关闭 **包含子智能体** 可以单独停用子智能体里的聚焦功能。两个开关都会立即保存。

按平常的方式和模型对话即可。模型会在积累了大量不再需要原文的内容或上下文空间紧张时考虑整理。旧版等效层可以继续使用，过去写的「下一步」不再作为当前目标。需要逐字保留的内容可以提前告诉模型。

### 保留参考图

模型按照消息中的图片顺序看到会话内短编号，同一个附件再次出现时沿用原编号。模型调用 `focus_equate` 时可以用 `images` 选图。省略保留上次选择，传入列表替换整组，传入 `[]` 清空。参考图和未兑现请求独立于文字层，替换旧文字层不会丢图。图片仍计入模型用量。

宿主可能因模型限制卸载图片。已卸载的图片不计入可见张数；只要原附件仍可用，模型仍可按编号重新选取。附件不可用、引用无效、选择超出宿主消息限制或折叠无法缩小上下文时，工具会报告原因，不会悄悄删图。

支持联动的 Imagen 可以直接用这些编号引用本会话的原图。解析编号时，聚焦管线会重新检查会话范围。停用聚焦后，仍可向 Imagen 提供附件 ID 或本地路径。

### 长对话的设置

- **闲置整理时长** 默认 60 分钟。闲置超过这个时间后再次继续时，管线会检查是否有已被新摘要完整替代的旧摘要可以从模型上下文移除。
- **上下文提醒** 默认在预计压缩预算的 70% 提醒，85% 提示优先整理。预算参考模型窗口、输出预留和 DSH 默认压缩策略，可能与自定义策略不同。无法取得窗口时仍可按图片数量提醒。
- **图片提醒** 默认在 32 张、40 张可见图片时分别提醒。这不是保图上限。两种压力取较高等级，紧迫状态下继续明显增长才会再提醒一次。提醒不会替模型调用聚焦工具，也不禁止宿主压缩或卸载。

调整后点 **保存**，每组整理提醒线必须低于紧迫提醒线。升级到 4.0 后保留作用域和闲置时间，旧字符线不再参与判断。新阈值默认如上，下次成功保存才移除废弃字段。

聚焦管线以 AGPL-3.0-or-later 发布。

## English

Focus preserves decisions, evidence, verified results and their scope in long conversations. It tracks outstanding user requests and commitments separately. DSH keeps the original conversation history.

### Turn on Focus

1. Install and enable `dsh-lpipe-focus` in the DSH Plugin Manager, or enable Focus if you installed the Life Pipeline bundle. After you bind an LP main conversation, Focus applies there and to its subagents by default. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → 聚焦管线**. Turn on **所有顶层对话生效** to include your other top-level conversations. Turn off **包含子智能体** to exclude subagents. Both switches save immediately.

The model considers folding when it no longer needs a substantial amount of text verbatim or context space runs low. Older summaries still work, but their suggested next steps no longer become current objectives. Ask the model to keep exact wording when it matters.

### Keeping reference images

The model sees short session-local IDs in image order. Repeated attachments reuse their IDs. In `focus_equate`, omitting `images` keeps the selection, a list replaces it, and `[]` clears it. The selection survives text-layer consolidation. Images still consume model tokens. DSH may offload them; the model can select an offloaded ID again while the attachment remains available. Invalid or unavailable images, host message limits and non-shrinking replacements produce errors rather than silently dropping images.

Compatible versions of Imagen can use these IDs as references to original images in this session. Focus rechecks session scope when resolving them. With Focus off, Imagen still accepts attachment IDs and local paths.

### Settings for long conversations

- **闲置整理时长** defaults to 60 minutes. When you resume after that much idle time, Focus checks for older summaries that a newer summary has fully replaced so it can remove them from the model's context.
- **Context** reminders start at 70% and become critical at 85% of the estimated compaction budget. The estimate uses the logged model window, output reservation and default DSH policy. Custom policies may differ.
- **Image** reminders start at 32 and become critical at 40 visible images, even without a known context window. These are not selection limits. The higher pressure level wins. One critical reminder may repeat after substantial growth. Reminders do not force a fold or disable host recovery.

Select **保存** to save. Each warning threshold must be below its critical threshold. Version 4 preserves scope and idle settings, ignores old character thresholds and removes obsolete fields on the next successful save.

Focus Pipeline is licensed under AGPL-3.0-or-later.
