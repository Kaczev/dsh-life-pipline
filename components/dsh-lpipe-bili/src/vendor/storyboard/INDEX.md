# 内置分镜导航

这里存放 dsh-video-storyboard v0.8.4（Apache-2.0）的源码快照。B 站组件直接导入其中的模块。快照保留六个入口、它们的传递依赖、运行时资源和许可文件，内容与上游固定提交逐字节一致。

## 入口

- 分镜主流程与清单，由 B 站隔离工作线程调用。[pipeline.js](lib/pipeline.js)
- 下载器发现和媒体探测。[ytdlp.js](lib/ytdlp.js)、[probe.js](lib/probe.js)
- 远程探测和取帧共用的请求参数。本地文件不附加请求头。[http-input.js](lib/http-input.js)
- 站方缩略图索引和弹幕读取。[sprite-index.js](lib/sprite-index.js)、[danmaku.js](lib/danmaku.js)
- 字幕有效性判断和转写预取。[transcript-pass.js](lib/transcript-pass.js)

## 运行时资源与维护

- 取帧模型和可选 OCR 桥接脚本按上游模块所用的相对路径存放。[lnn-model.json](lib/lnn-model.json)、[ocr_bridge.py](ocr_bridge.py)
- 上游许可、版权与贡献说明原样保留。[LICENSE](LICENSE)、[NOTICE](NOTICE)、[CREDITS.md](CREDITS.md)
- 快照清单记录来源提交、入口和逐文件 SHA-256。[upstream.json](upstream.json)
- 更新脚本从本地 Git 对象库读取固定提交的原始 blob 字节，不联网，也不覆盖既有快照。可先在临时目录生成新快照，再核对文件差异与清单。[更新脚本](../../../scripts/vendor-storyboard.mjs)
- 回归测试核对文件清单、哈希、依赖闭包和运行时资源路径，并检查 B 站组件只导入本地入口。[回归测试](../../../test/storyboard-vendor.test.mjs)

ffmpeg、ffprobe、yt-dlp 和可选引擎仍由本机提供，不随快照分发。
