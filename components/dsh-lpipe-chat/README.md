# 聊天管线 · Chat Pipeline

[中文](#中文) · [English](#english)

## 中文

聊天管线把微信或 QQ 的消息接到生命管线主对话。你可以从手机发消息，在 DSH 里接着聊，也可以让模型把回复发回手机。

### 接入微信或 QQ

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-chat`。如果你已安装整套生命管线，启用其中的聊天管线即可。然后绑定 LP 主对话。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 聊天管线**，在微信或 QQ 的设置里点 **扫码接入**。微信使用 iLink，QQ 使用开放平台机器人。用相应的手机应用扫码，按提示确认。如果页面要求配对码，按页面提示填写。
3. 看到 **已连接** 后，从手机发一条消息。掉线时可以点 **重新连接**。凭据失效或需要换账号时，点 **重新扫码**。

扫码后如果手机显示 `ERR_NAME_NOT_RESOLVED`，表示手机未能解析腾讯授权域名 `q.qq.com`。切换 Wi-Fi 和移动网络，刷新二维码再扫。若电脑显示 QQ 网关拒绝登录（4903 或 OP_9），检查其他电脑是否也在运行同一机器人。管线依次等待 1、2、5、5 分钟再试，第五次被拒后需要手动重新连接。

### 收发消息

如果 0.8.0 能收到消息，但 LP 主对话找不到 `chat_send`，请升级到 0.8.1。这个版本修复了 DSH 注册发送工具时拒绝输出格式的问题，微信的续发规则不变。

- 微信可以发送原生视频。组合消息先发媒体再发文字，每条来信按 10 段安排回复。收到续发提示时，回复「继续」即可接收余下内容。暂存只在内存中，停用、换号或重载会清空。
- QQ 可以读取引用中的文字、图片和文件，以及平台提供的语音转写。可发送不超过 60 秒的语音，支持 SILK、WAV、MP3，另装 FFmpeg 可扩展格式。无法转码、超长或平台明确拒绝语音格式时改发原文件；结果不明时不会自动重发。

- 模型在 DSH 里生成的回复留在 DSH。要让手机收到消息，需要由模型通过聊天管线发送。接入后的消息会带进主对话，主对话空闲时，来信也可以启动一轮对话。
- **只接收 Owner 的消息** 默认关闭。开启后，管线按平台识别出的 Owner 身份筛选来信。**Owner 名字** 只用于显示。模型只能主动给已验证的 Owner 私聊发消息，也可以在平台允许的范围内回复其他来信。
- 支持收发文字、图片和文件，具体能力取决于平台。微信暂不支持向群聊发送消息。微信和 QQ 都可以直接发送颜文字和 Unicode 表情，暂不支持发送原生贴纸。旧消息中的附件可能过期。默认下载目录里的文件保留七天，自定义下载目录里的文件由你管理。

聊天管线以 AGPL-3.0-or-later 发布。微信与 QQ 接入基于 dsh-im，保留其 MIT 许可及署名。[第三方来源](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-chat/THIRD_PARTY/MANIFEST.md)

## English

Chat Pipeline connects WeChat or QQ to your Life Pipeline main conversation. You can send a message from your phone, pick up the conversation in DSH, or ask the model to send a reply back to your phone.

### Connect WeChat or QQ

1. Install and enable `dsh-lpipe-chat` in the DSH Plugin Manager, or enable Chat if you installed the Life Pipeline bundle. Then bind your LP main conversation. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → 聊天管线** and select **扫码接入** in the WeChat or QQ settings. WeChat uses iLink. QQ uses an Open Platform bot. Scan the code in the matching mobile app and confirm. If the page asks for a pairing code, follow the instructions shown there.
3. When the status shows **已连接** (connected), send a message from your phone. Use **重新连接** to reconnect. If your credentials expire or you want to switch accounts, use **重新扫码** to scan again.

If your phone reports `ERR_NAME_NOT_RESOLVED`, it could not resolve `q.qq.com`. Switch networks and scan a fresh code. If the desktop reports a QQ gateway refusal (4903 or OP_9), check for another instance of the bot. Chat retries after 1, 2, 5 and 5 minutes. Reconnect manually after the fifth refusal.

### Send and receive messages

If Chat 0.8.0 receives messages but the LP main conversation lacks `chat_send`, update to 0.8.1. DSH now accepts the tool’s output schema. WeChat still queues unsent parts as before.

- WeChat supports native video. Media goes first, with a shared budget of ten parts per incoming message. Reply **继续** to a continuation notice to receive the rest. Pending parts stay in memory only and are cleared on shutdown, account change or reload.
- QQ shows quoted text, images and files, and transcripts supplied by QQ. Voice notes support SILK, WAV and MP3 up to 60 seconds, with more formats available via FFmpeg. If conversion fails, the clip is too long or the format is explicitly rejected, Chat sends the original file instead. It does not retry uncertain deliveries.

- Replies generated in DSH stay in DSH. For a message to reach your phone, the model has to send it through Chat Pipeline. Incoming messages are added to the main conversation and can start a turn when it is idle.
- **只接收 Owner 的消息** (receive only Owner messages) is off by default. Turn it on to filter messages by the Owner identity verified by the platform. **Owner 名字** is a display name. The model can initiate messages only in a verified Owner's private chat. It can respond to other incoming messages where the platform permits it.
- The pipeline handles text, images, and files, subject to platform limits. WeChat group delivery is unavailable. Both channels accept kaomoji and Unicode emoji as text. Neither supports sending native stickers. Attachments in older messages can expire. Files in the default download folder are kept for seven days. You manage files in any custom download folder.

Chat Pipeline is licensed under AGPL-3.0-or-later. The WeChat and QQ integrations build on dsh-im and retain its MIT license and attribution. [Third-party sources](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-chat/THIRD_PARTY/MANIFEST.md)
