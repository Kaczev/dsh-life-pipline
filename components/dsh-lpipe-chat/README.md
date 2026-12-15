# 聊天管线 · Chat Pipeline

[中文](#中文) · [English](#english)

## 中文

聊天管线把微信或 QQ 的消息接到生命管线主对话。你可以从手机发消息，在 DSH 里接着聊，也可以让模型把回复发回手机。

### 接入微信或 QQ

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-chat`。如果你已安装整套生命管线，启用其中的聊天管线即可。然后绑定 LP 主对话。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 聊天管线**，在微信或 QQ 的设置里点 **扫码接入**。微信使用 iLink，QQ 使用开放平台机器人。用相应的手机应用扫码，按提示确认。如果页面要求配对码，按页面提示填写。
3. 看到 **已连接** 后，从手机发一条消息。掉线时可以点 **重新连接**。凭据失效或需要换账号时，点 **重新扫码**。

### 收发消息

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

### Send and receive messages

- Replies generated in DSH stay in DSH. For a message to reach your phone, the model has to send it through Chat Pipeline. Incoming messages are added to the main conversation and can start a turn when it is idle.
- **只接收 Owner 的消息** (receive only Owner messages) is off by default. Turn it on to filter messages by the Owner identity verified by the platform. **Owner 名字** is a display name. The model can initiate messages only in a verified Owner's private chat. It can respond to other incoming messages where the platform permits it.
- The pipeline handles text, images, and files, subject to platform limits. WeChat group delivery is unavailable. Both channels accept kaomoji and Unicode emoji as text. Neither supports sending native stickers. Attachments in older messages can expire. Files in the default download folder are kept for seven days. You manage files in any custom download folder.

Chat Pipeline is licensed under AGPL-3.0-or-later. The WeChat and QQ integrations build on dsh-im and retain its MIT license and attribution. [Third-party sources](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-chat/THIRD_PARTY/MANIFEST.md)
