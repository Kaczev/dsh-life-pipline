# 语气管线 · Tone Pipeline

[中文](#中文) · [English](#english)

## 中文

语气管线让你保存一句希望模型平时挂在嘴边的话。保存后，模型从下一轮开始就能看到这条偏好，会按对话的语境决定什么时候用。

### 设置习惯用语

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-tone`，或在整套生命管线里启用语气管线。绑定 LP 主对话后，默认只在这条对话里生效。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 语气管线**，在 **习惯用语** 里填一句话，点 **保存**。想放弃尚未保存的修改，可以点 **撤回**。
3. 想让其他对话也用这句话，打开 **所有顶层对话生效**。开关会立即保存，子智能体不在作用范围内。

**习惯用语** 默认留空。想停用这句话，清空后点 **保存**。

语气管线以 AGPL-3.0-or-later 发布。

## English

Tone Pipeline lets you save a phrase you would like the model to use in conversation. The model sees the preference from the next turn and decides when the phrase fits.

### Set a habitual phrase

1. Install and enable `dsh-lpipe-tone` in the DSH Plugin Manager, or enable Tone if you installed the Life Pipeline bundle. After you bind an LP main conversation, Tone applies there by default. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → 语气管线**, type a phrase under **习惯用语**, and select **保存**. Select **撤回** to discard unsaved changes.
3. To use the same phrase in your other conversations, turn on **所有顶层对话生效** (apply to all top-level conversations). The switch saves immediately. Subagents are outside its scope.

The phrase is blank by default. To stop using a phrase, clear the field and save it.

Tone Pipeline is licensed under AGPL-3.0-or-later.
