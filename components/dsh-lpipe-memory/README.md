# 记忆管线 · Lpipe Memory

[中文](#中文) · [English](#english)

## 中文

在 **设置 → Lpipe 设置 → 记忆管线** 管理欲望、设定和回忆。记忆管线保存条目，对话历史由 DSH 保存。

- **欲望**记录模型自己想探索、制作或体验的事。模型空闲时可以挑一项继续。保存欲望不会创建待办、发送提醒或授予权限。
- **设定**记录在不同话题下都适用的事实与偏好，例如称呼、术语和长期约定。
- **回忆**页签按情景保存两种条目。**回忆**记录当时的经历或背景，**想法**记录模型当时产生的念头或解释。

### 情景与共享

模型能看到情景目录以及当前情景的条目。偶尔查阅其他情景时，可以只读条目，继续保留当前情景。面板里也可以新建情景、编辑简介和增删两种条目。情景和条目 ID 最多 32 个字符，使用小写英文字母和数字，分段用单个连字符。删除情景前需清空其中的回忆和想法。

三类记忆默认启用，范围限于 LP 主对话。打开 **所有顶层对话生效** 后，其他顶层对话只会用到各页签中勾选共享的清单，初始只有设定勾选。共享回忆会同时共享情景中的回忆和想法，每个顶层对话各自选择当前情景。子智能体不使用记忆管线。关闭总开关后，各页签的共享选择会保留。

### 每日回顾

回顾默认开启，安排在运行 DSH 的电脑本地时间 **04:00**。到点后，只要任一已启用的记忆类型有条目，记忆管线就会在 LP 主对话空闲时发起一轮回顾，让模型检查并按需修订条目。回顾独立于唤醒管线，可能产生模型用量。可在记忆面板调整 **每日回顾时间（本机时间）**，也可关闭 **开启回顾**。

### 容量与保存

默认最多保存 12 个情景，每个情景最多 8 条回忆和 4 条想法。情景简介最多 64 字，每条回忆或想法最多 160 字。默认超过 30 天未加载的非空情景会在目录中标为长期未加载，条目仍会保留。

**模型写入字数留余量**默认开启。模型看到的上限是配置上限的 90%，向下取整，最少 1 字。欲望、设定、情景简介、回忆和想法都适用。关闭后，模型看到完整上限。面板编辑和保存校验始终采用配置上限。

修改容量或某类记忆的启用状态后，点击 **保存选项**。生效范围、共享、字数余量和回顾设置即时保存。已有条目超过新上限时，先缩短或移除超限内容，再保存新上限。关闭某类记忆后，仍可在面板管理已有内容。

## English

Open **Settings → Lpipe 设置 → Memory Pipeline** to manage wishes, settings and recollections. Memory stores individual entries. DSH stores the conversation history.

- **Wishes** are things the model wants to explore, make or experience. The model can pick one to revisit when it has no user task. Saving a wish creates no task, reminder or permission to act.
- **Settings** hold facts and preferences that apply across topics, such as names, terminology and standing agreements.
- The **Recollections** tab organizes two kinds of entries by scene. **Recollections** record what happened or the context at the time. **Thoughts** record the model's ideas or interpretations from the scene.

### Scenes and sharing

The model can see the scene catalog and the entries in the current scene. It can look up another scene without switching to it. In the panel, you can create scenes, edit their descriptions, and manage both kinds of entries. Scene and entry IDs use up to 32 characters, with lowercase ASCII letters and digits and single hyphens between groups. Remove both recollections and thoughts before deleting a scene.

All three lists start enabled and are limited to the LP main conversation by default. Turn on **Apply to all top-level conversations** to share the lists checked in their tabs. Only Settings is checked by default. Sharing recollections includes both kinds of scene entries, and each conversation still selects its current scene independently. Subagents are outside the scope of Memory. Turning off the main sharing switch preserves the selections in each tab.

### Daily review

Review is enabled by default and scheduled for **04:00** in the DSH host's local time. Once the review is due, Memory starts a review turn when the LP main conversation is idle, provided at least one enabled list has entries. The model can use that turn to check and revise entries. Review runs independently of Wake and can incur model usage. In the Memory panel, change **Daily review time (local)** or turn off **Enable review**.

### Limits and saving

The defaults are 12 scenes, with up to 8 recollections and 4 thoughts per scene. Descriptions allow up to 64 characters, and each recollection or thought allows up to 160. By default, the catalog flags nonempty scenes that have gone more than 30 days without being loaded. The entries are retained.

**Leave room under model writing limits** is on by default. The model sees 90% of the configured character limit, rounded down to a minimum of one character. This applies to wishes, settings, scene descriptions, recollections and thoughts. Turn the option off to show the full limit. Editing in the panel and saving always use the configured limit.

Click **Save options** after changing a limit or enabling or disabling a list. Scope, sharing, writing headroom and review settings save immediately. If existing entries exceed a new limit, shorten or remove the affected content before saving the limit. Disabled lists remain editable in the panel.
