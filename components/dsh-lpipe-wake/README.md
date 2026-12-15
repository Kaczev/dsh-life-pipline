# 唤醒管线 · Wake Pipeline

[中文](#中文) · [English](#english)

## 中文

唤醒管线可以在 LP 主对话空闲时开启一轮新对话。唤醒本身不会发消息。需要联系某人时，模型醒来后还要另行发送。**自然唤醒**等主对话空闲一段时间，**主动唤醒**等某个计划到点。两项默认开启，可以分开设置。

### 开启和安排唤醒

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-wake`，或在整套生命管线里启用唤醒管线。然后绑定 LP 主对话。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 唤醒管线**。自然唤醒默认等主对话空闲两小时。主对话再次有活动时，空闲时间重新计算。如果模型临时锁住了自然唤醒，可以点 **解除锁定**。
3. 想安排主动唤醒，直接在主对话里告诉模型什么时候唤醒、到时做什么。可以说多久以后，也可以说本机时间。开着 **主动唤醒** 时，面板里的 **现在唤醒** 会加入一条立即到期的计划。

### 查看和取消计划

面板会显示下一次唤醒的时间和缘由。只有一条计划时，点 **取消**。有多条时，可以点 **取消最近一个** 或 **全部取消**。要取消其他某一条，可以在主对话里请模型处理。最多保留二十条待执行计划。日常聊天或关闭 **主动唤醒** 都会保留已有计划。

DSH 运行、主对话能够恢复且处于空闲状态时，管线才能唤醒它。电脑休眠、DSH 关闭或主对话正忙时，唤醒会延后。**心跳间隔** 默认每三十秒检查一次。每次成功唤醒都会开启一轮模型对话，可能产生模型用量。

唤醒管线以 AGPL-3.0-or-later 发布。

## English

Wake Pipeline can start a new turn when your LP main conversation is idle. A wake never sends a message on its own. To contact someone, the model must send the message after waking. **自然唤醒** (natural wake) waits for a period of inactivity. **主动唤醒** (planned wake) waits until a plan is due. Both are on by default and can be configured separately.

### Turn on wake and make a plan

1. Install and enable `dsh-lpipe-wake` in the DSH Plugin Manager, or enable Wake if you installed the Life Pipeline bundle. Then bind your LP main conversation. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → 唤醒管线**. Natural wake waits for two hours of inactivity by default. New activity starts the idle timer over. If the model has temporarily locked natural wake, select **解除锁定** to unlock it.
3. To schedule a wake, tell the model in the main conversation when to wake and what to do. You can give a delay or a local time. When **主动唤醒** is on, **现在唤醒** adds a plan that is due immediately.

### Check and cancel plans

The panel shows when the next wake is due and why it was scheduled. If there is one plan, select **取消** to cancel it. If there are several, select **取消最近一个** to cancel the next one or **全部取消** to cancel them all. To cancel a different plan, ask the model in the main conversation. You can have up to twenty pending plans. Ordinary chats and turning off **主动唤醒** both leave existing plans in place.

DSH must be running, and the main conversation must be recoverable and idle. Wakes are delayed if the computer is asleep, DSH is closed, or the conversation is busy. **心跳间隔** controls how often Wake checks for work and defaults to thirty seconds. Each successful wake starts a model turn and can count toward usage.

Wake Pipeline is licensed under AGPL-3.0-or-later.
