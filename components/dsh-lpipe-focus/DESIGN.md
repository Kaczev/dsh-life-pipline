# 聚焦：多脉络等效与回收契约

本次定稿用于实施和回归。聚焦保存经历、认识和决定的影响，不调度任务，不按教学或工程特化。普通等效仍只调用一次 `focus_equate`。不修改 DSH 或预设，不关闭原生压缩。

## 模型契约

系统提示：

```text
## Context equivalence (`focus_equate`)

A fold preserves the meaning and effects of earlier conversation in independent threads of equivalence layers. A topic change does not end a thread.

Fold when substantial history can be represented more concisely or a context or image pressure reminder arrives. At critical pressure, fold before continuing other work.

Preserve exact wording when it matters later. User and assistant messages are identified by their source event seqs.
```

工具说明：

```text
Replace the conversation since the last fold. Call alone after other tool calls return.

Write each distinct thread separately. Preserve what was learned, established, and experienced, including what still matters after work ends. Distinguish requests, proposals, decisions, attempts, and verified results.

Unmentioned threads retain their state. Earlier layers remain unless explicitly superseded.
```

- 顶层仅 `threads` 和可选 `images`（省略继承，空数组清空）。每批每条脉络至多一个条目；`id` 即可读名称，小写英文、数字、单连字符。程序分配层 `id:批次` 和锚 `id:批次:组号`。追加 `context` 不自动覆盖，历史 ID 不复用。兼容旧会话与未物化成功调用。
- `pending` 表示整条脉络的全部待续事项（包括暂停或有条件的约定），不是立即执行。未涉及的脉络继承；已有待续的脉络写正文时必须重申字符串或 null 清除；允许仅 id + pending 更新已有状态。最后有效正文被跨脉络接替时须处理旧 pending。只在尾部渲染当前完整快照，不改前辈。
- 方案 A：每条新层的 `supersedes` 可跨脉络，引用精确旧层或独立锚点，不支持整批/整脉络覆盖。同批多个新层可共同替代同一旧层，实现拆分；多个旧层可合并；整批原子提交。部分提取不等于替代。替代正文不自动放弃其锚点。
- `verbatim` 分组仅 `note` 和真实数字 `seq` 数组，运行时核验并展开原始 user/assistant 文字，不让模型抄原文或用片段定位。持续按提交顺序提示尚未告知的真实发言号，绝不猜号、漏掉助手之前的真人消息或报告上下文注入。不加首折目录。旧上下文引用只兼容重放。
- `focus_read` 按 seq 回原话、按 layers 回指定等效层、按 thread 有界查归档及更早页面；区分来源，不把历史当新指令。索引过大可按需列目录。

## 缓存与恢复

前辈层按生成顺序冻结，不随 pending、替代或锚点变化立即改写。闲置按既有配置回收已替代项；未闲置时 70/85% 仅提醒。正常压力按总量达到 DSH 自动压缩预算 100% 时，在 pre-step 的 next 前优先回收，考虑目标模型、预算策略和新增输入。无独立触发设置。一次规划净收益，回落目标默认 40%，面板可配，低于提醒线，旧低阈值兼容。顺序：显式替代项 → 旧逐字原文退化为 note+seq（正文仍在）→ 旧有效正文归档 → 缩短目录。尽量保留缓存前缀、近期层与待续最近层，保护 pending 和无权改写的内容。没有 supersedes 也能退化归档。保留可回查的原始日志，归档不等于替代。

场景 C：即使清空前辈也不足以降到宿主线以下，不徒劳破坏前缀，不删未等效近期内容，交给 DSH。原生压缩后只恢复有效 pending 和轻量历史入口供 focus_read，幂等，不重灌全文或覆盖宿主摘要。手动压缩、溢出重试及其他会话保留宿主能力。

验收：模电暂停等回答与物理并存；壁纸约定不被自动执行、旧交付不复活；首句 #10 在助手 #22 之前仍提示，#1 非发言拒绝；合并拆分、重放与失败原子性；无替代大抛弃、缓存冻结、原生检查点恢复和无可回收场景。程序回归与真实模型表现分开报告。
