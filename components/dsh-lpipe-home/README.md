# 栖所管线 · Home Pipeline

[中文](#中文) · [English](#english)

## 中文

栖所管线让你给 LP 主对话里的模型指定一个存放笔记、草稿和资料的文件夹。你可以使用主对话的工作区，也可以指定另一个已有文件夹。主对话的工作目录保持原样。

### 选一个栖所

1. 在 DSH 的插件管理器安装并启用 `dsh-lpipe-home`，或在整套生命管线里启用栖所管线。然后绑定 LP 主对话。[安装与绑定指南](https://github.com/Kaczev/dsh-life-pipline#安装与绑定主对话)
2. 打开 **Lpipe 设置 → 栖所管线**，在 **栖所位置** 选 **工作区**，即可使用主对话当前的工作目录。要用其他文件夹，选 **自定义**，在 **自定义绝对路径** 里填写已有、可写文件夹的完整路径。
3. 点 **保存**，确认面板显示的是你要用的目录。选 **未选择** 可以停用栖所。指定的目录无效时，栖所也会停用。

### 选定后，模型可以做什么

在 DSH 文件权限允许的范围内，模型可以自行创建、移动、覆盖或删除栖所里的文件，无需逐次向你确认。选 **工作区** 就是把整个工作区交给模型这样使用。想把笔记和项目文件分开，可以指定一个单独的文件夹。

接入微信或 QQ 后，模型只获准通过管线向经核验的 Owner 私聊发送栖所文件。

栖所管线以 AGPL-3.0-or-later 发布。

## English

Home Pipeline lets you give the model in your LP main conversation a folder for notes, drafts, and other files. You can use the main conversation's workspace or choose another existing folder. The main conversation keeps its working directory.

### Choose a home folder

1. Install and enable `dsh-lpipe-home` in the DSH Plugin Manager, or enable Home if you installed the Life Pipeline bundle. Then bind your LP main conversation. [Installation and binding guide](https://github.com/Kaczev/dsh-life-pipline#install-and-bind-the-main-conversation)
2. Open **Lpipe 设置 → 栖所管线**. Under **栖所位置** (home location), choose **工作区** to use the main conversation's working directory. To use a different folder, choose **自定义** and enter the full path of an existing writable folder under **自定义绝对路径**.
3. Select **保存** and check that the panel shows the folder you intended. Choose **未选择** to turn off the home folder. It also stays inactive if the chosen directory is invalid.

### What the model can do there

Within DSH's file permissions, the model can create, move, overwrite, or delete files in the folder without asking each time. Choosing **工作区** grants that discretion over the entire workspace. A dedicated folder keeps the model's notes separate from your project files.

If you connect WeChat or QQ, the model is authorized to send home files through the pipeline only to a verified Owner's private chat.

Home Pipeline is licensed under AGPL-3.0-or-later.
