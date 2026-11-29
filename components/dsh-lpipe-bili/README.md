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

- `bili_browse` 可以看首页推荐、搜索关键词、查看 UP 主最新投稿或找相关视频。可以组合筛选条件，各种浏览方式都支持 `limit`。有 `nextCursor` 时，把它作为下一次的 `cursor` 即可继续。
- `bili_video` 默认返回视频详情和分 P，也可以读评论、字幕、分镜、缩略图索引或弹幕。用 `part` 或链接中的 `p` 选择分 P。两者都省略时，详情列出所有分 P，字幕、分镜、索引和弹幕使用第 1 P。
- `bili_account` 可以检查登录状态和分镜环境，也可以开始、轮询或取消扫码登录。

分镜默认取起点后的 3 分钟，单次最多 10 分钟。结果附实际取帧区间和该区间可读取的站点字幕。同一账号下再次观看同一分 P 时，可以复用保留期内的下载。字幕单独读取时默认取 10 分钟，也可以指定更长区间。字幕超过单次文本预算时，会在区间内节选并标记。

缩略图索引使用站点的图和时间戳来定位画面。站点缺少可用时间表时，一次调用最多为一个分 P 补取开头 3 分钟的分镜。`all` 会保留已经取得的分 P。返回 `nextVideo` 时，将该链接和 `all` 一起传入即可续取。弹幕较少时直接列出带时间的消息，较多时对站点接口返回的样本做摘要。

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

- `bili_browse` finds homepage recommendations, keyword matches, an uploader's latest videos, or related videos. Selectors can be combined, and `limit` applies to every mode. When the result includes `nextCursor`, pass it as `cursor` to continue.
- `bili_video` defaults to video details and parts. It also reads comments, subtitles, storyboards, thumbnail indexes, and danmaku. Select a part with `part` or the URL's `p` value. Without either, details list all parts, while subtitles, storyboards, indexes, and danmaku use part 1.
- `bili_account` shows login and storyboard readiness and lets you begin, poll, or cancel a QR sign-in.

Storyboards sample the next 3 minutes by default, up to 10 minutes per call. The result includes the actual window and any site captions available for that window. Repeat views of the same part can reuse a retained download in the same account. Subtitle requests default to 10 minutes and accept a longer explicit range. The result indicates when captions were sampled to fit the text budget.

Thumbnail indexes use the site's images and timestamps to locate frames. If a timestamp map is unavailable, the call can generate a storyboard for the first 3 minutes of one part. An `all` request keeps the parts already retrieved. If the result includes `nextVideo`, pass that link with `all` to continue. Small danmaku samples list timed messages directly. Larger samples are summarized.

### Data and troubleshooting

Download retention is configurable and defaults to 7 days. Expired inactive temporary jobs are cleaned periodically. The host stores account credentials; protected temporary login files may also appear during downloads. Do not publish task folders.

A QR code or scan alone does not confirm login. If recommendations fail, check account access; searches are not substituted for recommendations. If browsing works but storyboards fail, check the three external programs, video access and selected interval.

### Credits and license

Thanks to dsh-video-storyboard, dsh-bili-subagent and dsh-bili-whale. Storyboard source comes from dsh-video-storyboard `0.8.1`; QR login and some adaptations reference dsh-bili-whale. See the linked third-party notices for provenance and Apache-2.0 / MIT terms. This package uses AGPL-3.0-or-later and includes upstream copyright and license notices.
