# 记忆管线 · Lpipe Memory

在 **设置 → Lpipe → 记忆管线** 管理三种记忆：

- **欲望**：想做、想看看或想体验的事。助手需要时可以查看，不会定时提醒，也不会把它当成待办。
- **设定**：希望助手在不同话题下都能默认采用的事实或偏好。
- **回忆**：按情景保存的经历或收获。对话中可以看到情景目录，以及当前情景下的回忆。浏览其他情景不会改变当前情景。

每种记忆都有独立的启用开关和共享开关。打开 **所有顶层对话生效** 后，只会共享各页签中已勾选的清单；关闭总开关不会清除这些选择。子代理始终不参与。回忆默认启用、不共享。即使共享回忆，每个会话仍单独选择当前情景。

页面顶部的 **模型写入字数留余量** 默认开启，切换后立即保存。开启时，模型看到的字数上限是实际配置的 90%，向下取整且至少为 1 字。此设置适用于欲望、设定、情景简介、回忆和想法。关闭后，模型会看到完整的上限。面板编辑和保存校验始终使用实际配置。

在回忆页可以创建情景、编辑简介，再按短名添加或编辑条目。情景和条目 ID 最多 32 字符，可用小写英文字母和数字，分段用单个连字符。默认最多 12 个情景，每个情景 8 条回忆；简介最多 64 字符，单条回忆最多 160 字符。调低上限不会裁剪已有数据。删除情景前需先清空条目。

容量和启用状态改完后点 **保存选项**；共享开关立即保存。关闭记忆类型后，仍可在面板管理已有内容。记忆管线不会自动归档聊天。

## English

Open **Settings → Lpipe → Memory Pipeline** to manage Wishes, Settings, and Recollections. Wishes are interests, not tasks or reminders. Settings are facts or preferences that apply across contexts. Recollections preserve experiences in named scenes. Browsing a scene does not select it.

Each tab has its own enable and sharing switches. Sharing requires the master scope switch and never includes subagents. Recollections are enabled by default and limited to the Lpipe main conversation. Conversations that share scenes still select their current scenes independently.

**Leave room under model writing limits** is on by default and saves immediately. It shows the model 90% of the configured character limit, rounded down to at least one character, for wishes, settings, scene descriptions, recollections, and thoughts. Turn it off to show the full limit. The panel and storage always use the configured limit.

Scene and entry IDs use lowercase ASCII letters and digits, with single hyphens between segments, up to 32 characters. The defaults are 12 scenes, 8 entries per scene, 64 characters per description, and 160 per entry. Empty a scene before deleting it. Lowering a limit never truncates stored entries. Select **Save options** to apply limits or enable changes. Sharing changes take effect immediately. Disabled lists remain editable in the panel. Memory does not automatically archive chats.
