# 聚焦管线 · Focus Pipeline

[中文](#中文) · [English](#english)

## 中文

长对话里，模型可以把不再需要逐字保留的内容整理成等效层，留下决定、依据、验证结果及其适用范围。尚未兑现的用户请求和承诺单独保留。DSH 会保留原始聊天记录。

### 开启聚焦

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-focus`，或在整套生命管线里启用聚焦管线。绑定 LP 主对话后，默认覆盖这条对话及其子智能体。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 聚焦管线**。打开 **所有顶层对话生效** 可以让其他对话也使用聚焦。关闭 **包含子智能体** 可以单独停用子智能体里的聚焦功能。两个开关都会立即保存。

按平常的方式和模型对话即可。模型会在积累了大量不再需要原文的内容或上下文空间紧张时考虑整理。旧版等效层可以继续使用，过去写的「下一步」不再作为当前目标。需要逐字保留的内容可以提前告诉模型。

### 长对话的设置

- **闲置整理时长** 默认 60 分钟。闲置超过这个时间后再次继续时，管线会检查是否有已被新摘要完整替代的旧摘要可以从模型上下文移除。
- **过线整理阈值** 默认 512K 字符。模型上下文达到这个长度时，也会触发这项检查。
- **未转化提醒线** 默认 256K 字符。自上次整理以来，模型输出和工具内容会跨轮累计。两次整理之间，普通提醒和空间提醒各至多出现一次。

大多数时候可以沿用默认值。调整后点 **保存**，提醒线须小于或等于过线整理阈值。

聚焦管线以 AGPL-3.0-or-later 发布。

## English

Focus preserves decisions, evidence, verified results and their scope in long conversations. It tracks outstanding user requests and commitments separately. DSH keeps the original conversation history.

### Turn on Focus

1. Install and enable `dsh-lpipe-focus` in the DSH Plugin Manager, or enable Focus if you installed the Life Pipeline bundle. After you bind an LP main conversation, Focus applies there and to its subagents by default. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → 聚焦管线**. Turn on **所有顶层对话生效** to include your other top-level conversations. Turn off **包含子智能体** to exclude subagents. Both switches save immediately.

The model considers folding when it no longer needs a substantial amount of text verbatim or context space runs low. Older summaries still work, but their suggested next steps no longer become current objectives. Ask the model to keep exact wording when it matters.

### Settings for long conversations

- **闲置整理时长** defaults to 60 minutes. When you resume after that much idle time, Focus checks for older summaries that a newer summary has fully replaced so it can remove them from the model's context.
- **过线整理阈值** defaults to 512K characters. Reaching this context length triggers the same check.
- **未转化提醒线** defaults to 256K characters. Model output and tool content count across turns since the last summary. Each interval between folds receives at most one ordinary reminder and one space warning.

The default values are ready to use. If you change them, select **保存**. The reminder threshold must be at or below the cleanup threshold.

Focus Pipeline is licensed under AGPL-3.0-or-later.
