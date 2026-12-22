# Speak to Me for Orca

[English](README.md) · [한국어](README.ko.md)

<p align="center"><a href="https://github.com/impinethanku/speak-to-me-for-orca/releases"><img src="docs/badges/release.svg" alt="release" height="28"></a> <a href="LICENSE"><img src="docs/badges/license.svg" alt="license" height="28"></a> <a href="https://orca.dev/download"><img src="docs/badges/orca.svg" alt="Orca version" height="28"></a> <a href="#安装"><img src="docs/badges/platforms.svg" alt="platforms" height="28"></a></p>

**简介：** Speak to Me 会朗读最多 40 个最近活跃的 Orca 聊天中的新回复，即使侧边栏关闭也能继续。支持 Windows、Mac 和 Linux，并且可以为每个 Agent 单独设置语音。

<img src="docs/cover.png" alt="Speak to Me：回复旁有一个大播放按钮，正在朗读的单词被标记出来">

https://github.com/user-attachments/assets/853a3833-e805-4354-b223-b188cc09b556

你是否曾经离开座位，回来后想知道 Agent 是否已经完成工作？

我希望在离开座位时也能通过耳机听到 Agent 在说什么。Speak to Me 会在新回复到达时朗读出来，最多支持 40 个最近活跃的 Orca 聊天，即使侧边栏关闭也会继续。

韩语和中文回复会分别用韩语和中文朗读。菜单和设置跟随 Orca 的界面语言：英文或简体中文。

它可以在 Windows、Mac 和 Linux 上运行。Microsoft 的在线语音支持这三个平台，朗读的文本会发送到 Microsoft。在 Windows 上，你还可以使用离线语音。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-demo-dark.gif">
  <img src="docs/stm-demo-light.gif" alt="新回复到达后被朗读，每个单词都被标记；随后回到上一句并播放更早的回复">
</picture>

## 你会听到什么

- **工作过程中的说明。** 像“正在检查日志”这样的短句会随着 Agent 写出而朗读，完成后再朗读回答。
- **是谁的回复。** 如果回复来自你当前没有查看的聊天，会先读出 Agent 名称；如果聊天没有 Agent，则读出聊天标题，例如“来自 Research。”
- **只读新内容。** 如果它在朗读时你发送了消息，它会停止。如果 Agent 在消息后继续工作，Speak to Me 会等到回复完成。
- **第一条回复也会读。** 全新聊天从第一条回答开始朗读，即使回答很快。
- **一次一条。** 其他聊天的回复会排队等待。
- **绝不重复。** 已经听过的回复，或因为你发送新消息而越过的回复，不会自动再次播放。当你在面板中播放一条回复时，其余回复会等待。
- **不读噪音。** 链接、提交哈希、ID、箭头和表情符号会被忽略，只包含链接或文件的行也会被跳过。你可以重新打开链接和 ID。链接文字有实际含义时仍会朗读；只会忽略地址、文件名或“打开”“查看”这类词。只链接到本机或家庭网络页面的行也会被跳过。代码会简短提示，路径会裁剪为文件名。Agent 之间的消息和 Orca 的“Look around”建议不会被朗读。

## 听声辨人

给 Agent 设置独立语音后，不用看屏幕也能知道是谁的回复。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-bots-dark.png">
  <img src="docs/stm-bots-light.png" alt="Agent 语音设置的两部分说明：Agent 的独立语音和添加 Agent">
</picture>

- 可为 Agent 选择任意可用语音并试听。用 × 移除设置，恢复默认语音。从 Orca 的 Agent 列表添加 Agent；没有 Agent 的聊天使用默认语音。
- 语速、音调和音量由所有语音共享。离线语音忽略音调。
- 面板底部的语音切换器可以在该 Agent 的回复播放时切换其语音。
- 如果 Agent 的语音失效，其回复会用默认语音朗读。离线语音永远不会被换成在线语音。
- 这部分会在 Orca 中有 Agent 后显示。

## 快捷键

| 按键 | 作用 |
| --- | --- |
| `Ctrl+M` | 打开或关闭朗读，并说明当前状态。关闭时也会停止正在播放的内容。 |
| 连按两次 `Ctrl` | 跳到下一条等待中的回复 |
| `Ctrl+Alt+R` | 停止正在播放的内容。如果没有播放，则重新朗读最新回复。 |

在 Mac 上，最后一个快捷键是 `Control+Option+R`，其他相同。如果在使用其他语言输入时 `Control+M` 无效，请先切换到英文输入法。

在 Windows 上，即使另一个应用在前台，这些快捷键也能工作，按键仍会传给该应用。若要只在 Orca 内使用，请在面板的“快捷键”中关闭“在 Orca 外也可使用”。

面板在前台时，`空格` 播放或暂停，`←` `→` 移动一句，`Esc` 停止。

### 状态栏

Orca 状态栏中的 **Speak to Me** 显示朗读状态。点击它可以打开或关闭朗读。

| 状态栏 | 含义 |
| --- | --- |
| ▶ **Speak to Me** | 正在朗读新回复 |
| ❚❚ **Speak to Me** | 已关闭 |
| ⓘ **Speak to Me** | 打开一次面板即可开始 |
| ⚠ **Speak to Me** | 语音服务失败，重试后仍失败。按 `Ctrl+Alt+R` 重新听这条回复。 |

朗读回复时，**Speak to Me** 左侧还会出现两个项：一个红色 ■，用于停止当前回复并继续下一条；以及回复来自的 Agent 和聊天。点击名称可以打开该聊天。面板的“朗读”部分设置每个名称显示的字符数。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-status-dark.png">
  <img src="docs/stm-status-light.png" alt="Orca 状态栏正在朗读回复，包含三个编号部分：停止、正在朗读的 Agent 和聊天，以及 Speak to Me">
</picture>

## 面板

你不需要一直打开它。想再听一遍时，它就在那里。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-panel-dark.png">
  <img src="docs/stm-panel-light.png" alt="面板的六个编号部分：朗读开关、设置、回复、正在朗读、播放按钮和语音">
</picture>

- 它会跟随你当前查看的聊天。长回复会显示“展开全部”。

## 安装

需要 Orca 1.4.248 或更高版本。已在 Windows 11、macOS 15 和 Ubuntu 26.04 上测试。

1. **Windows 和 Linux：** 安装 FFmpeg，然后重启 Orca。Speak to Me 通过 `ffplay` 播放声音。Mac 不需要额外安装。

   在 Windows 上，在 PowerShell 中运行：

   ```sh
   winget install Gyan.FFmpeg
   ```

   在 Ubuntu 上，在终端中运行：

   ```sh
   sudo apt install ffmpeg
   ```

2. 在 Orca 中打开“设置 → 插件”，搜索“Speak to Me”。如果找不到，请先添加社区市场：`https://github.com/stablyai/orca-community-plugins.git`，ref 为 `main`，然后重新搜索。也可以打开终端（如果需要，先在“设置 → 常规”中开启 Orca CLI）并运行：

   ```sh
   orca plugin install impinethanku/speak-to-me-for-orca
   ```

   在 Linux 上，请输入 `orca-ide` 而不是 `orca`。在那里，`orca` 是 GNOME 屏幕阅读器。
3. 批准访问请求。Speak to Me 需要完全访问权限，才能读取 Orca 的聊天文件并播放声音。
4. **打开一次面板。** 它在右侧边栏的 **Speak to Me** 中。打开后才会开始朗读，因为这时才会保存你的语音和设置。之后可以再次关闭面板。

如果你在用原版 Whalesong，请先关闭它，否则每条回复会听两遍。

## 设置

点击面板中的齿轮。

### 语音

最多可以收藏 10 个语音，并通过拖动排序。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-voice-dark.png">
  <img src="docs/stm-voice-light.png" alt="语音设置的五个部分说明：语音、在线或离线、收藏、语速、音调和音量">
</picture>

| | 在线语音 | 离线语音 |
| --- | --- | --- |
| 支持平台 | Windows、Mac 和 Linux | Windows |
| 声音 | 自然，支持多种语言 | 较机械 |
| 逐词高亮 | 支持 | 不支持 |
| 音调 | 可调 | 固定 |
| 网络 | 需要 | 不需要 |
| 文本去向 | 发送到 Microsoft 语音服务 | 留在本机 |

如果你的默认语音是离线语音，但某个 Agent 使用在线语音，那么该 Agent 的回复会发送到 Microsoft。

### GPT-SoVITS

可以使用你自己运行的 GPT-SoVITS 服务器。

1. 启动 API：

   ```sh
   python api_v2.py -a 127.0.0.1 -p 9880
   ```

2. 把参考音频放在 GPT-SoVITS 服务器上，并记下它在服务器上的路径。
3. 在“设置 → 语音 → GPT-SoVITS”中填写服务器地址、参考音频路径、参考文本、参考语言和合成语言。
4. 在语音列表中选择 GPT-SoVITS，点击扬声器试听。

参考音频路径是 GPT-SoVITS 服务器上的路径，不是运行 Orca 的电脑上的路径。GPT-SoVITS 不提供单词时间戳，因此不支持逐词高亮、音调和音量；语速会映射为服务器的 speed factor。文本会发送到配置的服务器。该 API 没有鉴权，请只在可信网络中使用。

### 远程 Orca 服务器

Speak to Me 也可以朗读已配对的 Orca 服务器上的会话，例如通过 `orca --environment Orca-Server` 访问的服务器。

1. 先在 Orca 中配对该服务器。
2. 在“设置 → 远程 Orca 服务器”中填写环境名称，例如 `Orca-Server`；多个环境用逗号分隔。
3. 这些会话中的回复会像本机会话一样被朗读。
4. 打开面板顶部的“远程会话”菜单，选择要查看的服务器会话。

插件会通过本机的 `orca` CLI 列出并读取远程会话。远程回复可能需要约十秒才会被发现；CLI 不提供消息是否来自其他 Agent 的标记，因此 Agent 之间的邮件也可能被朗读。

### 朗读哪些内容

**逐句流式朗读回复** 会在 Agent 还在输出时开始朗读完整句子。需要开启“过程说明”；出现工具调用时会停止，最终答案会跳过已经读过的内容。关闭后保持等待完整回复再朗读。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-reading-dark.png">
  <img src="docs/stm-reading-light.png" alt="朗读设置的逐项说明：过程说明或回答、逐词高亮、状态栏中的 Agent 名称和聊天标题、代码、单行命令、链接、文件路径、ID 和表格">
</picture>

### 保持安静的内容与快捷键

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-quiet-dark.png">
  <img src="docs/stm-quiet-light.png" alt="设置的逐项说明：Agent、包含以下词的回复、包含以下词的行、快捷键、在 Orca 外也可使用，以及重置">
</picture>

- **包含以下词的回复** 会让整条回复保持安静。**包含以下词的行** 只跳过该行，其余内容继续朗读。
- 你仍然可以在面板中手动播放被静音的回复。
- 新快捷键在重启 Orca 后生效。若要立即使用，请打开 Orca 的“设置 → 快捷键”，在“在 Orca 中编辑文件”旁的菜单中选择“从磁盘重新加载”。

面板跟随 Orca 的浅色或深色主题。面板语言跟随 Orca 的界面语言：英文或简体中文。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-themes-dark.png">
  <img src="docs/stm-themes-light.png" alt="浅色主题和深色主题下的面板并排显示">
</picture>

## 隐私

- Speak to Me 只读取你电脑上的聊天，不会修改它们。它不会保存回复历史。播放或离线语音合成需要临时音频或文本文件时，Speak to Me 会在之后删除这些文件。
- **在线语音** 会把正在朗读的文本发送到 Edge 朗读功能背后的语音服务。使用在线语音不需要账号。
- **离线语音** 随 Windows 提供，不会离开你的电脑。
- **GPT-SoVITS 语音** 会把正在朗读的文本发送到你配置的 GPT-SoVITS 服务器。
- **远程 Orca 服务器** 会通过本机的 Orca CLI 读取，聊天内容来自该服务器。

<details>
<summary><b>它读取和保存什么</b></summary>

- 它读取 Orca 的聊天数据库（Windows 上位于 `%APPDATA%\orca`）、Orca 的窗口布局（用于判断当前显示哪个聊天）、Agent 文件夹中的 `bot.json`（用于读取名称），以及 Claude Code 和 Codex 的终端会话记录文件。
- 它把设置保存在面板中、临时文件夹中的两个小文件（`speak-to-me-prefs.json` 和 `speak-to-me-muted.json`），以及你在 Orca 自己的 `~/.orca/keybindings.json` 中修改的快捷键。
- 完全访问权限意味着它以你的账户作为普通程序运行。它用这些权限读取上述文件、访问语音服务并播放声音（Windows 和 Linux 上使用 `ffplay`，Mac 上使用 `afplay`，离线语音使用 PowerShell）。

</details>

## 如果听不到声音

- 查看状态栏标签和上面的表格。
- 在 Windows 或 Linux 上，在终端运行 `ffplay -version`。如果找不到，请安装 FFmpeg 并重启 Orca。
- `orca plugin logs impinethanku.speak-to-me` 会显示它在做什么。

要完全关闭插件，请运行 `orca plugin disable impinethanku.speak-to-me`。

## 反馈

如果你发现 bug 或有建议，请提交 [issue](https://github.com/impinethanku/speak-to-me-for-orca/issues)。

## 致谢

Speak to Me 基于 Adam Sadler 的 [Whalesong](https://github.com/adamski93/whalesong-for-orca) 构建，Whalesong 在侧边栏面板中为每条回复添加播放按钮。Speak to Me 增加了后台朗读最多 40 个聊天的新回复、Agent 独立语音、快捷键、状态栏开关和离线语音。它的语音客户端和播放器来自 [Read Aloud for Orca](https://github.com/shu-vro/orca-read-aloud)。两者均采用 MIT 许可证；声明见 [LICENSE](LICENSE)。开发说明见 [CONTRIBUTING.md](CONTRIBUTING.md)。