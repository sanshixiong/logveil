# 更新说明 / Changelog

## 未发布 / Unreleased

### 中文

- 同一本机 VS Code 配置文件内的窗口在获得焦点时同步阅读进度、书签和显示设置，避免旧窗口状态整体覆盖最新更改。
- 同步失败后可重新尝试未确认的操作并恢复阅读，无需重启 VS Code。
- 主动前进或后退会保存进度；恢复、重排和关闭窗口不会将旧位置写回。
- 点击正文翻页时忽略小幅鼠标移动；拖动仍可选中文本而不翻页。
- 正文获得焦点时，可使用 A、D 翻页，使用 H 隐藏或显示正文。
- 书签图标改为打开列表，在列表标题处添加书签；原列表图标改为按预设或自定义规则生成可跳转的切割列表。
- 自定义切割规则支持使用 `*` 匹配任意文本，已有正则表达式规则继续可用。

### English

- Synchronize reading positions, bookmarks, and display settings when local VS Code windows in the same profile gain focus, avoiding whole-state overwrites from stale windows.
- Retry unconfirmed operations after synchronization failures and resume reading without restarting VS Code.
- Save progress on active forward and backward navigation without writing stale positions during restoration, relayout, or window closure.
- Ignore small pointer movements when clicking to turn a page; dragging still selects text without turning pages.
- Use A and D to turn pages and H to hide or show content while the text has focus.
- Open bookmarks from the bookmark icon and add them from the list header; use the list icon to open navigable sections based on preset or custom rules.
- Use `*` in custom text section rules to match arbitrary text; existing regular expression rules remain available.

## 1.0.0

### 中文

- 在 VS Code 底部面板分页阅读本地文本，使用模拟日志作为背景，并可快速隐藏正文。
- 支持书签、关键词搜索，以及字号、字体和文件编码设置。
- 支持创建密码保护的 `.plog` 加密副本。
- 保存阅读位置、书签和显示设置，方便下次继续阅读。
- 模拟日志使用本地时间，并定期更新。
- 可通过命令隐藏或显示正文，并自行设置快捷键。
- 当前文件发生变化或无法访问时，提示重新打开。
- 加密文件被替换后，可输入新密码重新打开。

### English

- Read local text in pages in the VS Code bottom panel, with simulated logs as a background and a quick-hide option.
- Use bookmarks, keyword search, and font size, font, and encoding settings.
- Create password-protected `.plog` encrypted copies.
- Save reading positions, bookmarks, and display settings for later.
- Use local time for simulated logs and refresh them periodically.
- Hide or show content with a command and assign a custom shortcut.
- Prompt to reopen the current file if it changes or becomes unavailable.
- Reopen a replaced encrypted file using its new password.
