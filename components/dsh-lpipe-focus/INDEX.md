# 聚焦管线导航

聚焦 7.1 管理当前会话的图文工作记忆。默认用于 LP 主对话和它的子智能体。安装与设置见 [README.md](README.md)，工程约束与验收见仓库内 [DESIGN.md](DESIGN.md)。

- [src/index.js](src/index.js)：宿主装配、会话门禁、首次工具快照前的归属核验、提示注册与诊断。
- [src/prompt.mjs](src/prompt.mjs)、[src/memory.mjs](src/memory.mjs)：工作记忆提示、具名写入、区间展开、物化来源校验。
- [src/tools.mjs](src/tools.mjs)、[src/threads.mjs](src/threads.mjs)：同批预备、独立折叠、成功回执关联、状态重放及旧脉络解码。旧契约只用来读历史。
- [src/sources.mjs](src/sources.mjs)、[src/recall.mjs](src/recall.mjs)：真实发言号、撤回、按名回忆、原话与工具活动搜索、会话内分页。
- [src/render.mjs](src/render.mjs)、[src/surface.mjs](src/surface.mjs)：双向对话保护、预算预检、连续落层与 `agent/pre-step`。
- [src/layout.mjs](src/layout.mjs)：识别工具增删与系统提示更新，处理旧层间隔、宿主重建、计量和兼容回退。
- [src/images.mjs](src/images.mjs)、[src/pictures.mjs](src/pictures.mjs)：核验历史图源和编号，按用途更新关联，处理共享附件、卸载和重新挂载。
- [src/attention.mjs](src/attention.mjs)、[src/visual-recall.mjs](src/visual-recall.mjs)：分开维护下次折叠意图和当前图片选择；临时回图、能力和预算检查。
- [src/trail.mjs](src/trail.mjs)、[src/evidence.mjs](src/evidence.mjs)：按整段位置提取回顾、底稿与历史目录，生成分类提醒并规划自动内容回收。
- [src/reclaim.mjs](src/reclaim.mjs)、[src/archive.mjs](src/archive.mjs)：闲置重排、压力回收、原生压缩后的有限恢复。
- [src/cache.mjs](src/cache.mjs)、[src/pressure.mjs](src/pressure.mjs)：供应商缓存保护时长、目标线路估价、舒适与压力分档、图片独立提醒。
- [src/config.mjs](src/config.mjs)、[src/rpc.mjs](src/rpc.mjs)：设置迁移、原子保存和只读保护时长。
- [client/panel.js](client/panel.js)：设置面板与两个工具展示入口；从仓库的 [构建脚本](scripts/build-client.mjs) 生成 [lib/client.js](lib/client.js)。
- [client/tool-model.mjs](client/tool-model.mjs)：从当前调用与回执生成摘要、记忆项、引用和回读片段，不读取当前记忆状态。
- [client/tool-views.js](client/tool-views.js)、[client/tool-views.css](client/tool-views.css)：工具行、可展开的图文、原始记录、主题和窄屏适配。
- [package.json](package.json)、[cordis.patch.yml](cordis.patch.yml)、[assets/icon.png](assets/icon.png)：组件声明、挂载行与图标。

## 仓库回归

- [写入与旧契约](test/contract.test.mjs)、[发言来源](test/sources.test.mjs)、[经历底稿](test/trail.test.mjs)、[图文检索与分页](test/recall.test.mjs)。
- [表层、重放与会话隔离](test/surface.test.mjs)、[旧层回收与无损写回](test/reclaim.test.mjs)、[图片投影](test/images.test.mjs)、[用途增量更新](test/pictures.test.mjs)。
- [保护时长](test/cache.test.mjs)、[提醒与计价](test/pressure.test.mjs)、[设置](test/config.test.mjs)、[接口](test/rpc.test.mjs)、[面板与注册](test/client.test.mjs)、[工具展示与回执](test/tool-model.test.mjs)、[发布清单](test/package.test.mjs)。
