# dsh-lpipe-bili · B 站管线

[中文](#中文) · [English](#english)

## 中文

让 DeepSeek Harness 的 LP 主对话浏览 B 站推荐、搜索视频、查看 UP 主投稿和评论，并读取字幕、查看视频分镜、缩略图索引和弹幕。站内操作只读，不发评论、私信，不点赞或投币。

### 安装与登录

在 DSH 插件管理中安装并启用 `dsh-lpipe-bili`。插件需要生命核心，无需先装整合包。要求 DSH `>=0.2.0-rc.2`，Node.js `^22.19 || >=24`。

1. 打开 **设置 → Lpipe 设置**，绑定 LP 主对话。
2. 在 B 站设置中扫码登录，等待页面确认成功。
3. 回到主对话，直接请模型搜索感兴趣的内容，或发送 B 站视频链接。

观看分镜还需要另外安装 ffmpeg、ffprobe 和 yt-dlp，并让程序能够被系统找到。npm 包不包含这些外部程序。能搜索和浏览，不代表分镜环境也已经准备好。

### 浏览与观看

- `bili_browse` 可以看首页推荐、搜索关键词、查看 UP 主最新投稿或找相关视频。
- `bili_video` 默认返回视频详情和分 P，也可以读评论、字幕、分镜、缩略图索引或弹幕。分 P 默认取链接中的 `p`，没有则取第 1 P。
- `bili_account` 可以检查登录状态和分镜环境，也可以开始、轮询或取消扫码登录。

分镜默认取起点后的 3 分钟，单次最多 10 分钟。缩略图索引使用站点已有的图和时间戳，适合定位画面。多 P 可以请求 `all`，达到单次上限时，将返回的下一 P 链接和 `all` 一起传入即可继续。弹幕摘要来自站点接口的样本，仅供了解观众在什么时间说了什么。

字幕每次最多读取 10 分钟、300 条。站点没有可用字幕，或字幕时长明显超过当前分 P 时，会返回原因。字幕工具仅读取站点字幕。账号权限、平台风控、视频可访问性和外部程序故障都可能影响结果。

### 数据与常见问题

设置页可以调整下载保留时间，默认 7 天。过期且没有运行中的临时任务会定期清理。账号凭据由宿主保管；临时下载中也可能包含受保护的登录文件，请勿公开任务目录。

- **扫码了却还没登录？** 等待页面确认成功，二维码或扫码动作本身不代表登录完成。
- **推荐页无法打开？** 检查登录与账号权限；插件不会用搜索结果冒充推荐。
- **能浏览但无法看分镜？** 检查三个外部程序是否可用，以及视频和指定区间是否能访问。

### 致谢与许可

感谢 dsh-video-storyboard、dsh-bili-subagent、dsh-bili-whale 的作者与贡献者。分镜内置 [dsh-video-storyboard](https://github.com/SAOS-3624/dsh-video-storyboard) `0.8.1` 的源码；扫码与部分接口适配参考 [dsh-bili-whale](https://github.com/Alterssss/dsh-bili-whale)。来源及 Apache-2.0 / MIT 声明见 [第三方声明](https://github.com/Kaczev/dsh-life-pipline/blob/main/components/dsh-lpipe-bili/THIRD-PARTY-NOTICES.md)。本包采用 AGPL-3.0-or-later，上游版权与许可随包保留。

## English

Let the LP main conversation in DeepSeek Harness browse Bilibili recommendations, search videos, read uploader pages and comments, fetch subtitles, view storyboards and site thumbnail indexes, and read sampled danmaku. Site operations are read-only: no posting, private messages, likes or coins.

### Install and sign in

Install and enable `dsh-lpipe-bili` through DSH plugin management. It requires Life Core, not the aggregate package. Requires DSH `>=0.2.0-rc.2` and Node.js `^22.19 || >=24`.

Bind the LP main conversation in **Settings → Lpipe settings**, scan the Bilibili login code and wait for confirmed success. Return to the conversation and ask for a search or share a video link.

Storyboards additionally require discoverable ffmpeg, ffprobe and yt-dlp executables. These programs are not bundled in the npm package. Successful browsing alone does not confirm that storyboard prerequisites are ready.

### Browse and watch

- `bili_browse` finds homepage recommendations, keyword matches, an uploader's latest videos, or related videos.
- `bili_video` defaults to video details and parts. It also reads comments, subtitles, storyboards, thumbnail indexes, and danmaku. The part defaults to the URL's `p` value or 1.
- `bili_account` shows login and storyboard readiness and lets you begin, poll, or cancel a QR sign-in.

Storyboards sample the first 3 minutes after the selected start by default, with a 10-minute maximum per call. Thumbnail indexes use the site's images and timestamps to help locate frames. Request `all` for every part. If the call reaches its delivery limit, pass the returned link with `all` to continue from the next part. Danmaku summarizes a site sample of timed viewer messages.

Subtitles are limited to 10 minutes and 300 entries per request. The subtitle tool reports when the site captions are missing or when their duration clearly exceeds the selected part. It reads site captions only. Account access, platform restrictions, video availability and external-program failures can affect results.

### Data and troubleshooting

Download retention is configurable and defaults to 7 days. Expired inactive temporary jobs are cleaned periodically. The host stores account credentials; protected temporary login files may also appear during downloads. Do not publish task folders.

A QR code or scan alone does not confirm login. If recommendations fail, check account access; searches are not substituted for recommendations. If browsing works but storyboards fail, check the three external programs, video access and selected interval.

### Credits and license

Thanks to dsh-video-storyboard, dsh-bili-subagent and dsh-bili-whale. Storyboard source comes from dsh-video-storyboard `0.8.1`; QR login and some adaptations reference dsh-bili-whale. See the linked third-party notices for provenance and Apache-2.0 / MIT terms. This package uses AGPL-3.0-or-later and includes upstream copyright and license notices.
