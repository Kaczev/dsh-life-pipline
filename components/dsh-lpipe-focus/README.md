# 聚焦管线 · Lpipe Focus

[中文](#中文) · [English](#english) · [Life Pipline](https://github.com/Kaczev/dsh-life-pipline)

## 中文

聚焦管线是 DeepSeek Harness（DSH）的会话工作记忆插件。它在降低长对话上下文占用的同时，帮助模型在话题切换或任务中断后继续遵循既有约定，减少用户重复说明背景和要求的次数。

### 主要功能

- **对话等效**：保留重要信息和近期交流，尽可能使模型在整理上下文前后保持一致的理解、判断、行为和语气。
- **等效预备**：支持在对话过程中随时登记和查阅重要信息，不改变模型当前可见的对话和图片。
- **历史回溯**：支持按记忆名称、发言编号或关键词查找信息，核对双方原话、历史决定及相关工具记录。
- **图片管理**：文字和图片可分别保留或收起。模型可按用途回看原图，无需在上下文中持续保留全部图片。
- **上下文管理**：根据上下文用量和可见图片数量提醒模型整理内容。空间不足时，自动移除上下文中过期或重复的内容。
- **操作记录**：用户可在对话中查看模型登记、保留和回读的内容，以及相关原话和图片。

### 安装与生效范围

在 DSH 插件管理器中单独安装 `dsh-lpipe-focus`，或在生命管线整合包中启用聚焦。单独安装仅依赖生命核心 `dsh-life-core`，无需安装记忆管线。

聚焦默认对 [LP 主对话](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)及其子智能体生效。**设置 → Lpipe 设置 → 聚焦管线** 支持将范围扩展至所有顶层对话，也可单独排除子智能体。

### 数据与使用限制

- 各会话的工作记忆相互独立。整理上下文不会删除 DSH 保存的原始会话记录。跨会话共享设定由[记忆管线](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-memory/README.md)提供。
- 聚焦不额外调用模型生成摘要。保留和回读的内容仍占用上下文。图片回看受原附件、模型能力和可用空间限制。
- 由模型判断哪些信息需要保留、何时回查原始记录。对话等效无法保证所有细节都能被保留或主动回忆。

### 许可

[AGPL-3.0-or-later](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-focus/LICENSE) · 工具图标来自 [Lucide](https://github.com/lucide-icons/lucide/blob/main/LICENSE)，包含源自 Feather 的图标。

## English

Lpipe Focus manages working memory in DeepSeek Harness (DSH). It reduces context usage in long conversations and helps the model honor prior commitments across topic changes and interruptions, so users have less need to repeat background information and requirements.

### Features

- **Context folding:** Retains important information and recent exchanges to help preserve the model’s understanding, judgment, behavior and tone as context is reduced.
- **Memory registration:** Records important information as it arises. Registered entries are immediately available for recall without changing the current conversation or visible images.
- **History lookup:** Finds information by memory name, message number or keyword. The model can verify what both parties said, review earlier decisions and check related tool activity.
- **Image management:** Text and images can remain in view independently. The model can retrieve images by purpose without keeping every image in context.
- **Context management:** Prompts the model to review content as context usage or the number of visible images increases. When space runs low, Focus automatically removes outdated or duplicate content from context.
- **Activity records:** Users can inspect what the model registered, retained and retrieved directly in the conversation, including related messages and images.

### Installation and scope

Install `dsh-lpipe-focus` in DSH Plugin Manager or enable Focus in the Life Pipline bundle. The standalone plugin requires only Life Core (`dsh-life-core`). It does not require Memory.

Focus applies to the [LP main conversation](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation) and its subagents by default. Under **Settings → Lpipe 设置 → 聚焦管线**, the scope can be extended to all top-level conversations. Subagents can be excluded separately.

### Data and limitations

- Each session has its own working memory. Folding leaves the original DSH session history intact. [Memory](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-memory/README.md#english) provides shared preferences across conversations.
- Focus makes no additional model calls to generate summaries. Retained and retrieved content still uses context. Image retrieval depends on attachment availability, model capabilities and available space.
- The model decides what to retain and when to look back. Folding aims to reduce information loss but cannot guarantee that the model will retain or recall every detail.

### License

[AGPL-3.0-or-later](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-focus/LICENSE) · Tool icons from [Lucide](https://github.com/lucide-icons/lucide/blob/main/LICENSE), including icons derived from Feather.
