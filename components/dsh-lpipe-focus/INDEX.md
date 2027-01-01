# 聚焦管线导航

聚焦 7.0 管理当前会话的工作记忆。默认用于 LP 主对话和它的子智能体。安装与设置见 [README.md](README.md)，工程约束与验收见仓库内 [DESIGN.md](DESIGN.md)。

- [src/index.js](src/index.js)：宿主装配、会话门禁、工具与提示注册、诊断。
- [src/prompt.mjs](src/prompt.mjs)、[src/memory.mjs](src/memory.mjs)：工作记忆提示、具名写入、区间展开、物化来源校验。
- [src/tools.mjs](src/tools.mjs)、[src/threads.mjs](src/threads.mjs)：写入执行、成功回执关联、状态重放及旧脉络解码。旧契约只用来读历史。
- [src/sources.mjs](src/sources.mjs)、[src/recall.mjs](src/recall.mjs)：真实发言号、撤回、按名回忆、原话与工具活动搜索、会话内分页。
- [src/render.mjs](src/render.mjs)、[src/surface.mjs](src/surface.mjs)：双向对话保护、分段替换、预算预检与 `agent/pre-step`。
- [src/images.mjs](src/images.mjs)：历史附件、哈希冲突、图片卸载和重新挂载。
- [src/reclaim.mjs](src/reclaim.mjs)、[src/archive.mjs](src/archive.mjs)：闲置重排、压力回收、原生压缩后的有限恢复。
- [src/cache.mjs](src/cache.mjs)、[src/pressure.mjs](src/pressure.mjs)：供应商缓存保护时长、目标线路估价、图片与文字提醒节流。
- [src/config.mjs](src/config.mjs)、[src/rpc.mjs](src/rpc.mjs)：设置迁移、原子保存和只读保护时长。
- [client/panel.js](client/panel.js)：设置面板；从仓库的 [构建脚本](scripts/build-client.mjs) 生成 [lib/client.js](lib/client.js)。
- [package.json](package.json)、[cordis.patch.yml](cordis.patch.yml)、[assets/icon.png](assets/icon.png)：组件声明、挂载行与图标。

## 仓库回归

- [写入与旧契约](test/contract.test.mjs)、[发言来源](test/sources.test.mjs)、[检索与分页](test/recall.test.mjs)。
- [表层、重放与会话隔离](test/surface.test.mjs)、[旧回收](test/reclaim.test.mjs)、[图片投影](test/images.test.mjs)。
- [保护时长](test/cache.test.mjs)、[提醒与计价](test/pressure.test.mjs)、[设置](test/config.test.mjs)、[接口](test/rpc.test.mjs)、[面板](test/client.test.mjs)、[发布清单](test/package.test.mjs)。
