# 收编清单

本包不依赖 dsh-im，直接把两条通道的协议层拿过来自己驱动。

| 文件 | 来源 | 说明 |
| --- | --- | --- |
| `src/weixin/vendor/weixin-api.mjs` | `dsh-im` 5.16.1 · `src/channels/weixin/weixin-api.mjs`（MIT） | iLink 协议含原生视频（`33208c31`），保留本地 `fetchImageBuffer`，避免引入私有目录。 |
| `src/weixin/reply-outbox.mjs` 与通道测试 | `dsh-im` · `166eb4d0`、`5924dbb4`（MIT） | 参考按来信预算续发，适配聊天工具的分段结果、显式目标和归档。 |
| `src/qq/gateway.mjs` 与网关测试 | `dsh-im` · `df2a6d48`（MIT，#621） | 适配 SDK 1.1.0 的拒连退避和生命周期。 |
| `src/qq/inbound.mjs` 与来信测试 | `dsh-im` · `41427cde`、`72f7586a`（MIT） | 参考引用附件与语音转写处理。文件只按需下载，引用不归于当前说话人。 |
| `src/qq/voice.mjs`、`src/qq/voice-worker.mjs` 与语音测试 | `dsh-im` · `14174487`（MIT，#661） | 适配显式语音发送、转码与原文件回退。 |
| `src/qrcode.mjs`、`test/qrcode-loading.test.mjs` | `dsh-im` · `fc2ceab217309f8973afa03c58cdd8ff3e900130`（MIT，#537） | 原生 CommonJS 加载与重复清缓存测试，调整本地路径。 |
| `src/qq/channel.mjs` | 自写，基于官方 SDK；回复窗口策略参考 `dsh-im` · `b9baa78bf5750df9a2b340982e672c56c76e68e1`（MIT，#464） | 不复制桥接层；适配为按目标自动选消息、预算预留和明确拒绝后的单次主动降级。 |

## 跟进方式

1. 上游发新版时，diff `src/channels/weixin/weixin-api.mjs` 与 `vendor/weixin-api.mjs`。
2. 保留本地替身，核对协议和桥接层的额度、媒体与失败处理，不复制会话逻辑。
3. QQ 侧固定 `@tencent-connect/*` 版本，升级时验证网关、引用附件和媒体路由。

## 为什么不用 dsh-im 当传输

- 5.16.0 起 QQ 提供 `exclusive-text-consumer`，但独占文本入口不能替代本组件的图片、文件和引用处理。
- 装插件走 pnpm，生命周期脚本被 `~/.npmrc` 的 `allow-scripts` 拦死，补丁不会随安装生效。
- `patchedDependencies` 只认 profile 根目录，插件无权改。

结论：要么 fork，要么自己收通道。选了后者——保留 MIT 声明，协议层照抄，业务层自己写。
