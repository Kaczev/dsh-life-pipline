# dsh-life-pipline · 生命管线

[中文](#中文) · [English](#english)

## 中文

生命管线是 DeepSeek Harness（DSH）的一组插件。生命核心负责绑定 LP 主对话、提供公共设置和管理组件依赖。整合包 `dsh-life-pipline` 会启用生命核心和七条管线，每条管线都有独立开关。

### 安装与绑定主对话

整合包要求 DSH `>=0.3.0-rc.1`，Node.js `^22.19 || >=24`。

整合包 1.0.33 包含聚焦 7.1.1。模型可以随时登记约定，正式等效时再一起带入。等效层连续排列，不再夹着已失效的工具增删记录。展开聚焦工具行可以查看登记内容、原话和图片。默认到 256K 时提醒模型考虑等效；如果工作仍需要这些细节，可以继续。70% 的整理提醒和 85% 的紧迫提醒独立生效。

1. 在 DSH 的插件管理中安装并启用 `dsh-life-pipline`。只需要其中几项功能时，也可以直接安装下表中的 `dsh-lpipe-*` 插件。每条管线只依赖生命核心 `dsh-life-core`，整合包可选。
2. 打开 **设置 → Lpipe 设置**，选择一种方式绑定 LP 主对话。
   - 使用已有会话时，在侧栏的会话菜单中点击 **设为 LP 主对话**，或在「公共」的「主会话」一栏粘贴会话 ID，再点 **保存**。
   - 从空白会话开始时，在「公共」中选一个已有工作区，再点 **新建 LP 主会话**。DSH 会直接创建、绑定并打开会话，不会在创建时调用模型。
3. 在 **Lpipe 设置** 按需连接聊天账号、选择栖所、配置唤醒或保存习惯用语，然后回到主对话使用。

整合包详情页和各插件条目都可以管理组件开关。关闭生命核心也会关闭依赖它的管线。重新开启核心后，按需逐条开启管线。找不到 **Lpipe 设置** 时，先检查生命核心是否启用。

### 七条管线

| 管线 | 能做什么 | 说明 |
| --- | --- | --- |
| 聊天 `dsh-lpipe-chat` | 扫码接入微信 iLink 或 QQ 开放平台，把来信送到 LP 主对话。模型可以查看历史和附件，也可以显式发送消息。主动发送限于经过核验的 Owner 私聊。 | [聊天](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-chat/README.md) |
| 栖所 `dsh-lpipe-home` | 为模型指定可自行整理的文件夹，与主对话的工作目录分开配置。模型可在指定目录内创建、覆盖和删除文件，实际操作受宿主权限约束。 | [栖所](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-home/README.md) |
| B 站 `dsh-lpipe-bili` | 只读浏览推荐、搜索视频、查看 UP 主投稿和评论，读取字幕、分镜、缩略图索引和弹幕。分镜另需 `ffmpeg`、`ffprobe` 和 `yt-dlp`。 | [B 站](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-bili/README.md) |
| 唤醒 `dsh-lpipe-wake` | 主对话闲置后自然唤醒，或在模型安排的时间继续。两种唤醒独立配置，投递时需要 DSH 正在运行且能够恢复主对话，唤醒可能产生模型用量。 | [唤醒](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-wake/README.md) |
| 记忆 `dsh-lpipe-memory` | 保存模型的欲望、跨话题适用的设定，以及按情景组织的回忆和想法。默认每天按本机时间安排一次记忆回顾，可能产生模型用量。 | [记忆](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-memory/README.md) |
| 语气 `dsh-lpipe-tone` | 把已保存的习惯用语写进系统提示词。清空并保存后可停用。 | [语气](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-tone/README.md) |
| 聚焦 `dsh-lpipe-focus` | 管理当前会话的工作记忆，按名称、发言编号或关键词回读经历。可以只整理图片而保留文字。舒适工作窗口默认 256K，可关闭。 | [聚焦](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-focus/README.md) |

### 生效范围

- 聊天、栖所、B 站和唤醒只在 LP 主对话生效。
- 记忆和语气默认只对 LP 主对话生效，各有一个 **所有顶层对话生效** 开关。语气共用已保存的习惯用语。记忆只共享在各页签勾选的清单，默认只勾选设定。两条管线均不覆盖子智能体。
- 聚焦默认覆盖 LP 主对话及其子智能体。可以扩展到所有顶层对话，也可以单独关闭子智能体继承。

### 许可与致谢

本包采用 AGPL-3.0-or-later。感谢 dsh-im 对聊天管线的贡献，以及 dsh-video-storyboard、dsh-bili-subagent 和 dsh-bili-whale 对 B 站管线的贡献。第三方版权和许可随对应组件保留。聊天记录和账号信息保存在宿主侧，备份数据目录时请留意其中的私人内容。[项目仓库](https://github.com/Kaczev/dsh-life-pipline)

## English

Life Pipline is a set of plugins for DeepSeek Harness (DSH). Life Core binds the LP main conversation, provides shared settings, and manages component dependencies. The `dsh-life-pipline` package enables Life Core and seven pipelines, each with its own switch.

### Install and bind the main conversation

The aggregate package requires DSH `>=0.3.0-rc.1` and Node.js `^22.19 || >=24`.

Version 1.0.33 includes Focus 7.1.1. The model can register commitments as they happen and carry them into the next fold. Folded memories appear together without obsolete tool changes between them. Expand a Focus row to inspect a registration or recall. At 256K tokens, Focus suggests a fold but lets work that still needs the details continue. The 70% and 85% budget reminders remain independent.

1. In DSH Plugin Manager, install and enable `dsh-life-pipline`. If you only need a few features, install the corresponding `dsh-lpipe-*` plugins listed below. Each pipeline requires only `dsh-life-core`. The aggregate package is optional.
2. Open **Settings → Lpipe 设置** and choose how to bind the LP main conversation.
   - To use an existing conversation, choose **设为 LP 主对话** (Set as LP main conversation) from its sidebar menu, or paste the conversation ID into **主会话** under **公共** and click **保存** (Save).
   - To start fresh, select an existing workspace under **公共** and click **新建 LP 主会话** (New LP main conversation). DSH creates, binds and opens the conversation without a model call.
3. In **Lpipe 设置**, connect a chat account, choose a Home folder, configure Wake, or save a phrase in Tone. Then return to the main conversation.

Manage component switches on the aggregate package's detail page or in the individual plugin entries. Disabling Life Core also disables its dependent pipelines. After re-enabling Life Core, turn each pipeline you want back on. If **Lpipe 设置** is missing, check whether Life Core is enabled.

### Seven pipelines

| Pipeline | What it does | Guide |
| --- | --- | --- |
| Chat `dsh-lpipe-chat` | Connects WeChat iLink or QQ Open Platform by QR code and delivers incoming messages to the LP main conversation. The model can read history and attachments and send messages explicitly. Proactive messages are limited to verified Owner private chats. | [Chat](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-chat/README.md) |
| Home `dsh-lpipe-home` | Gives the model a folder to manage, configured independently of the main conversation's working directory. The model can create, overwrite and delete files in that folder, subject to host permissions. | [Home](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-home/README.md) |
| Bilibili `dsh-lpipe-bili` | Provides read-only access to recommendations, search, uploader posts, comments, subtitles, storyboards, thumbnail indexes and danmaku. Storyboards also require `ffmpeg`, `ffprobe` and `yt-dlp`. | [Bilibili](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-bili/README.md) |
| Wake `dsh-lpipe-wake` | Resumes the main conversation after inactivity or at a time the model schedules. The two modes are configured separately. DSH must be running and able to recover the conversation to deliver a wake-up, which can incur model usage. | [Wake](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-wake/README.md) |
| Memory `dsh-lpipe-memory` | Stores the model's wishes, settings that apply across topics, and recollections and thoughts organized by scene. A daily review is scheduled by default using the host's local time and can incur model usage. | [Memory](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-memory/README.md) |
| Tone `dsh-lpipe-tone` | Adds a saved phrase to the system prompt. To turn it off, clear the phrase and save. | [Tone](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-tone/README.md) |
| Focus `dsh-lpipe-focus` | Manages working memory within a conversation. Recall by name, message number or keyword, or tidy images without folding text. The optional comfort window defaults to 256K tokens. | [Focus](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-focus/README.md) |

### Where each pipeline applies

- Chat, Home, Bilibili and Wake apply only to the LP main conversation.
- Memory and Tone default to the LP main conversation. Each has its own switch for all top-level conversations. Tone shares the saved phrase. Memory shares only the lists checked in its tabs, with Settings preselected by default. Both exclude subagents.
- Focus covers the LP main conversation and its subagents by default. You can extend it to all top-level conversations and control subagent inheritance separately.

### License and credits

This package uses AGPL-3.0-or-later. Thanks to dsh-im for its contributions to Chat and to dsh-video-storyboard, dsh-bili-subagent and dsh-bili-whale for their contributions to Bilibili. Third-party notices remain with their components. Chat records and account details are stored on the host and may contain private information. [Project repository](https://github.com/Kaczev/dsh-life-pipline)
