# Changelog

## 1.5.0

- Server voices: point Speak to Me at a TTS server that speaks the OpenAI API, such as [audio.cpp](https://github.com/0xShug0/audio.cpp), openedai-speech, LocalAI or OpenAI itself. Set the address, API key, model and voice under the gear, and try it with **Test the server voice**. Text read in a server voice goes to that server only, and a server voice never falls back to Microsoft.
- Offline voices on Mac and Linux too, not only Windows: the Mac's built-in voices, `espeak-ng` and `flite` on Linux, `pocket-tts` and `sherpa-onnx` models if you install them, or your own command set in `SPEAK_TO_ME_TTS_CMD`. They are listed under **On this computer (offline)**. The built-in ones keep the text on your computer; your own command does whatever it does. On Linux, offline voices can play without FFmpeg.
- While replies wait in line, the status bar shows how many (`+2`) and names the next ones when you point at it. The panel shows them under **Up next**.
- Questions an agent asks are now read aloud, even after its reply was read and with **Answers only** picked.
- Four switches under **Advanced** in the settings, all off until you turn them on: **Questions first** reads a waiting question before older replies. **Say how long it waited** adds the wait to a reply from another chat that waited over a minute and a half ("From charly, three minutes ago"). **Questions higher, notes faster** changes how each is read (the higher pitch needs an online voice). **Log voice timings** writes one line per reply to the plugin log.
- A **Language** setting that narrows the voice list and reads online voices in that language. Without it, an online voice is now read as its own language instead of always English.
- If a voice is gone, another one of the same kind and language takes its place, when there is one. A voice list that fails to load no longer changes your voice.
- Some settings have clearer names: **What to read** with **Progress notes too**, **Skip replies with**, **Skip lines with**, **Read one-line commands** and **Reset settings to defaults**.
- **Reset settings to defaults** now keeps your server settings and your **Skip lines with** list. Favorites, bot voices and the bots and words you skip stay, as before.
- Words you chose not to hear now match whole words only, so "the" no longer matches "other". Chinese, Japanese and Korean words still match anywhere.
- Fewer failed reads while Orca is writing its chat files, and a renamed bot is picked up within a minute.
- On Linux and Mac, the settings file in the temp folder, which holds your server's API key, can be read only by you.
- Security reports now go to GitHub's private form.
- README: offline voices, server voices, several chats at once, and links to our other Orca plugins.

## 1.4.0

- While a reply is read, the status bar shows a red ■ that stops it and goes on to the next one, and the bot and chat it comes from. Click the name to open that chat. The panel's Reading section sets how many letters of each to show.

  ![The stop button, the bot and chat being read, and Speak to Me in the status bar](https://raw.githubusercontent.com/impinethanku/speak-to-me-for-orca/0dfe6f2/docs/stm-status-light.png)

- **Speak to Me** in the status bar keeps the same text, with a ▶, ❚❚, ⓘ or ⚠ icon for its state.
- On Windows, the shortcuts also work while another app is in front (**Also outside Orca**, on by default). The key still reaches that app.
- README: the status bar items while a reply is read, and the new settings.

## 1.3.4

- README: a demo video, a TL;DR and badges.

## 1.3.3

- A GitHub button at the bottom of the settings opens this repository.

## 1.3.2

- README: how to report a bug or suggest a setting.

## 1.3.1

- Install from the repository: `orca plugin install impinethanku/speak-to-me-for-orca`. The plugin files moved from `plugin/` to the top of the repository.

## 1.3.0

- Mute and unmute with Ctrl+M (was Ctrl+Alt+M).
- New: press Ctrl twice to skip what is being read.
- New: pick other shortcuts under the gear, from the keys Orca leaves free.
- On a Mac, replies are read without installing FFmpeg, and the shortcut for the latest reply no longer clashes with Orca's own.
- Tested on Linux (Ubuntu), where it plays through FFmpeg as on Windows.
- New: give a bot its own voice.
- New: name bots or words whose replies should not be read on their own, and words whose lines are left out.
- Links, commit hashes, arrows and emoji are no longer spoken, and a line that only holds links or files is left out. Each can be turned back on under the gear, except arrows and emoji.
- The first answer of a new chat is read even when it comes within seconds.
- A reply you already played, or asked past, is not read again.
- The background reading keeps quiet while you play a reply in the panel.
- When the voice service fails, the reply is tried again. If it still cannot be read, the status bar says so.
- When no sound can come out, for example without a sound device, the reply is no longer counted as read, and the status bar says why.
- Before the panel has been opened once, the status bar says that reading is not set up yet.
- The panel opens on your replies. Voice settings moved under the gear, with online and offline voices in one list.
- The panel always follows the chat on screen. The tab for picking another chat is gone.
- Speed, pitch and volume no longer change when you switch voices.
- One setting decides whether notes are read along with answers.
- The settings say whether the chosen voice sends text to Microsoft.
- Removed the box for pasting text.

## 1.2.0

- The agent's notes are read as it writes them, then the answer. Turn it off under the gear: "Read the agent's notes while it works".
- README rewritten.

## 1.1.0 (Speak to Me)

First release under the name Speak to Me for Orca, based on Whalesong 1.0.0. Replies are read aloud in the background from every chat, with mute and stop shortcuts, a status bar switch, offline Windows voices and Windows data-folder support. The full list is in the README.

## Whalesong, unreleased

- Repository moved to github.com/adamski93/whalesong-for-orca (the GitHub account was renamed from adam93sadler-ux). Whalesong installs from a local folder, so its plugin ID (`local.whalesong`) is unchanged.

## 1.0.0

Initial public release of Whalesong for Orca. Listen to chat and terminal replies with sentence navigation, word highlighting, automatic playback and per-voice settings.
