# B 站管线 · Bilibili Pipeline

[中文](#中文) · [English](#english)

## 中文

B 站管线让 LP 主对话里的模型浏览哔哩哔哩。你可以给它视频链接、标题或想找的内容，也可以让它看看某位 UP 主的投稿。它能查找视频、浏览推荐和相关视频、读取评论。管线只读取站内内容。

### 登录并开始使用

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-bili`，或在整套生命管线里启用 B 站管线。然后绑定 LP 主对话。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → B 站管线**，点 **扫码登录**，在哔哩哔哩手机应用里扫码确认。面板显示 **已登录** 后即可开始使用。登录过期时点 **重新登录**。
3. 在 LP 主对话里提出想看的内容。看视频时，可以告诉模型你关心哪一集或哪个时间点。

### 模型能看到哪些视频内容

模型可以读到网站提供的字幕和部分弹幕，也能查看按时间抽取的视频画面。画面之间发生的事可能看不到，字幕、弹幕和视频是否可用也取决于网站和账号权限。

如果缩略图只多出一到三个时间点，管线会去掉末尾多出的时间点，保留开头的重复时间。字幕覆盖时间短或内容偏少时，模型会看到可能不完整的提示。如果字幕明显超出分 P 时长或极度稀疏，管线会再查一次同语种字幕地址，仅在地址变化时重新下载，并舍弃仍然异常的字幕。

要使用分镜功能，请在运行 DSH 的电脑上安装 `ffmpeg`、`ffprobe` 和 `yt-dlp`，并让 DSH 能找到它们。搜索、浏览投稿和读取评论等操作可以独立使用。分镜的临时文件默认保留七天。要调整，在面板的 **下载保留天数** 填写天数并点 **保存**。

B 站管线以 AGPL-3.0-or-later 发布。感谢 dsh-video-storyboard、dsh-bili-subagent 和 dsh-bili-whale，相关代码保留原有许可及署名。[第三方许可与署名](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-bili/THIRD-PARTY-NOTICES.md)

## English

Bilibili Pipeline lets the model browse Bilibili from your LP main conversation. Give it a video link, a title, or a topic, or ask it to look through a creator's uploads. It can search for videos, browse recommendations and related videos, and read comments. Access to Bilibili is read-only.

### Sign in and get started

1. Install and enable `dsh-lpipe-bili` in the DSH Plugin Manager, or enable Bilibili if you installed the Life Pipeline bundle. Then bind your LP main conversation. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → B 站管线** and select **扫码登录**. Scan and confirm in the Bilibili mobile app. The panel shows **已登录** when you are signed in. Use **重新登录** to sign in again if your session expires.
3. Ask for what you want to see in the LP main conversation. For a particular video, you can point the model to an episode or timestamp.

### What the model can see in a video

The model can read available captions and samples of on-screen comments (danmaku). It can also look at frames sampled across the video. It may miss what happens between frames. Availability of captions, comments, and videos depends on the site and your account's access.

When the thumbnail index has one to three extra timestamps, the pipeline trims them from the end and preserves repeated timestamps at the start. It flags captions with short coverage or sparse text as potentially incomplete. If captions run well past the end of the part or are extremely sparse, the pipeline checks once for a new URL in the same language. It downloads captions again only if the URL changes and discards tracks that still fail the check.

To use storyboards, install `ffmpeg`, `ffprobe`, and `yt-dlp` on the computer running DSH and make them available to it. Search, uploads, and comments work without the storyboard tools. Storyboard files are kept for seven days by default. To change this, enter the number of days under **下载保留天数** and select **保存**.

Bilibili Pipeline is licensed under AGPL-3.0-or-later. Thanks to dsh-video-storyboard, dsh-bili-subagent, and dsh-bili-whale. Their code retains its original licenses and attribution. [Third-party licenses and attribution](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-bili/THIRD-PARTY-NOTICES.md)
