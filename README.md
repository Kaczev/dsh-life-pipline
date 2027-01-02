# 生命管线 · Life Pipline

[中文](#中文) · [English](#english) · [GitHub](https://github.com/Kaczev/dsh-life-pipline)

## 中文

生命管线是一套用于 DeepSeek Harness（DSH）的长期对话插件。用户可指定一个会话作为 **LP 主对话**，在 DSH、微信和 QQ 之间延续同一段交流。模型可保留重要约定和长期偏好，并在对话空闲时或指定时间继续先前的活动。

整合包包含生命核心和七条可独立启用的管线。生命核心负责主对话管理和公共设置。

### 功能概览

| 管线 | 主要功能 | 独立安装包 |
| --- | --- | --- |
| [聊天](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-chat/README.md) | 将微信和 QQ 来信接入主对话，支持消息收发、历史查询和附件管理。 | `dsh-lpipe-chat` |
| [唤醒](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-wake/README.md) | 支持空闲后自然唤醒和按计划主动唤醒，无需用户发送新消息即可启动下一轮对话。 | `dsh-lpipe-wake` |
| [记忆](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-memory/README.md) | 保存长期设定和模型自身的欲望，按情景管理回忆与想法，支持定期回顾和跨会话共享。 | `dsh-lpipe-memory` |
| [聚焦](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-focus/README.md) | 管理当前会话的工作记忆，降低长对话的上下文占用，支持回查原始发言和图片。 | `dsh-lpipe-focus` |
| [语气](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-tone/README.md) | 支持自定义习惯用语，由模型根据对话语境使用。 | `dsh-lpipe-tone` |
| [栖所](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-home/README.md) | 为模型提供可自主管理的文件夹，无需更改主对话的工作目录。 | `dsh-lpipe-home` |
| [B 站](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-bili/README.md) | 提供哔哩哔哩只读访问，支持视频搜索、投稿浏览、分镜查看及字幕、弹幕和评论读取。 | `dsh-lpipe-bili` |

### 安装与绑定主对话

在 DSH 插件管理器中安装并启用整合包 `dsh-life-pipline`，或单独安装所需管线。各管线仅依赖生命核心 `dsh-life-core`。

已有会话可通过侧栏菜单中的 **设为 LP 主对话** 进行绑定。**设置 → Lpipe 设置 → 公共** 支持按会话 ID 绑定或新建主会话。

### 生效范围

- **聊天、唤醒、栖所、B 站** 仅对 LP 主对话生效。
- **记忆、语气** 默认仅对 LP 主对话生效，可分别扩展至所有顶层对话，不包含子智能体。记忆仅共享选定的清单。
- **聚焦** 默认对 LP 主对话及其子智能体生效，可扩展至所有顶层对话，也可排除子智能体。各会话的工作记忆相互独立。

### 用量与权限

- 自然唤醒、主动唤醒和每日记忆回顾默认开启。唤醒、记忆回顾及外部来信均可能触发模型调用，产生额外用量。唤醒本身不向外部平台发送消息。
- 聊天管线默认接收所有发送者的来信，可启用 **只接收 Owner 的消息**。模型仅可向已核验的 Owner 主动发送私信。聊天记录和账号凭据保存在运行 DSH 的设备上。
- 栖所默认未指定目录。指定后，模型可在 DSH 权限范围内自行创建、移动、覆盖和删除该目录中的文件。

### 运行要求与许可

DSH `>=0.3.0-rc.1` · Node.js `^22.19 || >=24` · [AGPL-3.0-or-later](https://github.com/Kaczev/dsh-life-pipline/blob/main/LICENSE)

第三方许可与署名：[dsh-im](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-chat/THIRD_PARTY/MANIFEST.md) · [dsh-video-storyboard、dsh-bili-subagent 和 dsh-bili-whale](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-bili/THIRD-PARTY-NOTICES.md)

## English

Life Pipline is a suite of DeepSeek Harness (DSH) plugins for ongoing conversations. Users can designate one session as the **LP main conversation** and continue it across DSH, WeChat and QQ. The model can retain commitments and long-term preferences and resume earlier activities after a period of inactivity or at a scheduled time.

The bundle includes Life Core and seven independently configurable pipelines. Life Core manages the LP main conversation and provides a shared settings page.

### Features

| Pipeline | Function | Standalone package |
| --- | --- | --- |
| [Chat](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-chat/README.md#english) | Connects WeChat and QQ to the main conversation. Supports messaging, history lookup and attachments. | `dsh-lpipe-chat` |
| [Wake](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-wake/README.md#english) | Starts a new turn after a period of inactivity or at a time the model schedules, without waiting for a new user message. | `dsh-lpipe-wake` |
| [Memory](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-memory/README.md#english) | Stores standing preferences and the model’s wishes, organizes recollections and thoughts by scene, and supports periodic review and sharing across conversations. | `dsh-lpipe-memory` |
| [Focus](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-focus/README.md#english) | Manages working memory within a session, reduces context usage in long conversations and retrieves original messages and images. | `dsh-lpipe-focus` |
| [Tone](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-tone/README.md#english) | Lets the model use a preferred expression when it fits the conversation. | `dsh-lpipe-tone` |
| [Home](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-home/README.md#english) | Gives the model a folder it can manage independently of the main conversation’s working directory. | `dsh-lpipe-home` |
| [Bilibili](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-bili/README.md#english) | Provides read-only access to video search, uploads, sampled frames, subtitles, danmaku and comments. | `dsh-lpipe-bili` |

### Install and bind the main conversation

Install and enable `dsh-life-pipline` in DSH Plugin Manager, or install individual pipelines. Each pipeline requires only Life Core (`dsh-life-core`).

To bind an existing conversation, select **设为 LP 主对话** (Set as LP main conversation) in its sidebar menu. **Settings → Lpipe 设置 → 公共** (General) also supports binding by session ID or creating a new main conversation.

### Scope

- **Chat, Wake, Home and Bilibili** apply only to the LP main conversation.
- **Memory and Tone** apply only to the LP main conversation by default. Each can extend to all top-level conversations, excluding subagents. Memory shares only the selected lists.
- **Focus** applies to the LP main conversation and its subagents by default. It can extend to all top-level conversations or exclude subagents. Each session has its own working memory.

### Usage and permissions

- Natural wake, planned wake and daily memory review are on by default. Wakes, reviews and incoming messages can trigger additional model calls and incur charges. A wake does not itself send an external message.
- Chat accepts messages from all senders by default. **只接收 Owner 的消息** restricts incoming messages to the verified Owner. The model can initiate contact only in a verified Owner’s private chat. The DSH host stores chat history and account credentials.
- Home has no folder selected by default. Once a folder is selected, the model can create, move, overwrite and delete files there, subject to DSH permissions.

### Requirements and license

DSH `>=0.3.0-rc.1` · Node.js `^22.19 || >=24` · [AGPL-3.0-or-later](https://github.com/Kaczev/dsh-life-pipline/blob/main/LICENSE)

Third-party licenses and credits: [dsh-im](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-chat/THIRD_PARTY/MANIFEST.md) · [dsh-video-storyboard, dsh-bili-subagent and dsh-bili-whale](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-bili/THIRD-PARTY-NOTICES.md)
