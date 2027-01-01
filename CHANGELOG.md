# Changelog

## 1.7.0

Speak to Me now reads an answer aloud by itself when it is meant for you, and mostly leaves out answers to other agents and to scheduled automations.

- Now read: a question an agent asks you after another agent's mail, the answer to what you wrote or changed on an item, and the answer to what you write in a "Look around" chat on this computer.
- No longer read: answers to automations that run on a schedule or from a webhook or GitHub, answers to what you send from Telegram, and what a bot says in a group chat because another bot called it. On paired servers, most answers to mail between agents and to another bot's call are no longer read either (see the limits below).
- As before, it reads the agent's answers to one-time reminders, to automations you run by hand, to messages from your phone and to what you write in a group chat.
- Fixed: the answer to you was dropped or cut off when another bot called that bot in a group chat, or when agent mail came in on a paired server. On this computer, a message you send from Telegram no longer stops it either.
- Fixed: on paired servers with more than 40 chats, the ones in use could be missed, and "NO_REPLY", which agents answer each other with, was read aloud.
- Fixed: a voice with no gender or language to show had empty brackets after its name in the list, and a lone "·" in favorites.
- When sound cannot be played, the message now says what to do. With an online voice, or on Windows, it says to install FFmpeg and restart Orca. With an offline voice on Linux, when no audio player is found, it says to install FFmpeg.

**Known limits**

On this computer:

- If agent mail comes in while the agent is still working on your message, that answer is not read, as before.
- The answer to a message you sent before the plugin started is not read, as before.
- In a group chat, every bot's answer to your message is read, as before.
- There is no setting to have a schedule, such as a morning briefing, or answers to Telegram read again.
- Writing from Telegram does not stop the answer being read.
- Before an answer from a chat you are not looking at, Speak to Me says the bot's or the chat's name. For a chat outside a bot that has no name yet, that is the start of your last message, as before.
- Answers of agents in terminal tabs are not read by themselves, as before.

Sound and voices, all but the Linux restart as before:

- Windows has no sound until FFmpeg is installed and Orca restarted, and an answer that failed for lack of ffplay is not read again afterwards.
- On Linux, FFmpeg works as soon as it is installed, though the message for online voices asks for a restart.
- A failed reading shows only as ⚠ in the status bar: its message appears when you point at it, and does not say which chat it was.
- Some offline voices, such as sherpa's, show no language or gender in the list.

On paired servers:

- Answers to automations and Telegram are still read, a Telegram message still stops the answer being read, and question cards are not read, all as before.
- A "Look around" chat stays silent even after you write in it, as before.
- An answer is read about ten seconds after it appears. It is missed when the agent starts working again by itself within seconds, or, with more than 40 chats, when it comes within seconds in a chat left idle for long. All as before.
- The answer to agent mail may be read when the mail comes while the agent works for you or within about ten seconds of a one-line answer, or when the agent worked on it for more than 100 entries.
- A progress note written right before agent mail may be read before your answer. If the note has several lines, it can be taken for the answer and the real one missed.
- Your answer can also be missed when several mails come within seconds of a one-line answer, or when mail comes right after an answer that took more than 100 entries.

## 1.6.3

- Speak to Me reads far less while it waits for replies. With about 2,300 chats it went from 47 MB a second to between 0.3 and 1.3 with the panel closed, depending on how many chats are being written, measured on Windows.

## 1.6.2

- A dot on the settings button tells you when a newer version is in Orca's marketplace. What changed and **Update** are at the top of the settings.
- It asks GitHub once a day and sends nothing about you or your chats. You can turn it off in the settings.
- Speak to Me has its own icon in the marketplace.
- Fixed: reading of a chat on this computer stopped in the middle when an automation, a webhook or Orca carrying on after a restart wrote in it. Chats on paired servers can still stop when one of these writes.

## 1.6.1

- Fixed: a memory tidy-up Orca starts itself was read aloud like a reply to the person, from paired servers too, and on this computer the shortcut for the latest reply could pick a tidy-up or a look around. Thanks to @zelohon for finding and fixing the tidy-up.

## 1.6.0

- Seven languages: menus, settings, the status bar, shortcut labels and voice errors follow Orca's language in English, Simplified Chinese, Korean, Japanese, Spanish, French and German. Any other language, Traditional Chinese included, shows English. After changing Orca's language, open the panel again.
- The short lines Speak to Me adds itself, such as "From …" or a note about code or a table, are said in Chinese for Chinese replies. A Korean, Japanese, Spanish, French or German voice that isn't multilingual says them in its own language, and a multilingual voice also uses Korean or Japanese for replies in those. A very short reply, or one that mixes languages, may still get them in the wrong one.
- The voice preview is said in the voice's own language when it is one of the seven, and in English otherwise. A GPT-SoVITS preview follows the languages you set for it.
- The spoken note when you turn reading on or off follows Orca's language when the voice can read it.
- Chinese link labels that only say "open" or "view" are skipped.
- GPT-SoVITS voices: read with your own [GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) server. Open **GPT-SoVITS** under the gear, enter the server address, a reference audio path and its text, then pick GPT-SoVITS from the voice list. **Audio format** can be OGG (the default), WAV or AAC. Word highlighting, pitch and volume don't work with it.
- Chats on other computers: name your paired Orca servers under **Remote Orca servers** in the settings, and new replies there are read aloud too. Pick one under **Remote chat** at the top of the panel to see its replies.
- **Reset settings to defaults** keeps your GPT-SoVITS settings too.
- Fixed: your settings and the mute switch were kept in the temp folder, which Windows and other systems clean. After a restart nothing was read until you opened the panel again. They are now in Orca's data folder, and your current settings are moved there once.
- Fixed: a user name and password written into a voice server's address could show up in an error message.
- Fixed: text with `$$` or `$&` in it reached a custom voice command changed.
- Fixed: Chinese sentences got an extra English full stop.
- README: a Simplified Chinese version, GPT-SoVITS, remote servers, and a shorter list of contributors.

## 1.5.1

- Fixed: in Orca chats, the panel showed "replies answered with a non-JSON value" instead of the replies. This came in with 1.5.0. Thanks to @zelohon for finding and fixing it.
- Every answer the panel gets is now made the same way, so one missing detail in a voice no longer hides the whole voice list.

## 1.5.0

- Server voices: read with any OpenAI-compatible TTS server, such as [audio.cpp](https://github.com/0xShug0/audio.cpp), openedai-speech, LocalAI or OpenAI itself. Open **Server voice** under the gear, enter the address and a model, a voice or both (and an API key if your server needs one), then try it with **Test the server voice**. Text read in a server voice goes to that server only, and a server voice never falls back to Microsoft.
- Offline voices on Mac and Linux too, not only Windows: the Mac's built-in voices, `espeak-ng` and `flite` on Linux, `pocket-tts` and `sherpa-onnx` models, or your own command set in `SPEAK_TO_ME_TTS_CMD`. Apart from the Mac's voices, you install these yourself. They are listed under **On this computer (offline)** and keep the text on your computer, though your own command may send it elsewhere. On Linux, they can play without FFmpeg through `paplay`, `aplay` or `pw-play`.
- A **Language** setting that shows only voices in that language, and online voices read in it. With **Detect (the voice's language)**, an online voice is now read in its own language instead of always English.
- If your voice is gone, the panel picks another of the same kind and language, when there is one. A voice whose list fails to load is kept.
- Questions an agent asks are now read aloud, even after its reply was read and with **Answers only** picked.
- While a reply is read and others wait, the status bar adds how many (`+2`) after the chat's name. Point at it to see which come next. The panel lists them on an **Up next** line.
- Four switches under **Advanced** in the settings, all off until you turn them on:
  - **Questions first** reads a waiting question before older replies.
  - **Say how long it waited** adds the wait to a reply from another chat that waited over a minute and a half ("From charly, three minutes ago").
  - **Questions higher, notes faster** reads questions a little higher and progress notes a little faster. The higher pitch needs an online voice.
  - **Log voice timings** writes how long each reply took to turn into speech to the plugin log.
- Clearer names in the settings: **Read** is now **What to read**, **Notes too** is **Progress notes too**, **Replies with** is **Skip replies with**, **Lines with** is **Skip lines with**, **One-line commands** is **Read one-line commands**, and **Reset everything to defaults** is **Reset settings to defaults**.
- **Reset settings to defaults** now keeps your server settings and your **Skip lines with** list. The voice itself still goes back to the default online voice.
- If the "Speak to Me on" or "Speak to Me off" note takes over 3 seconds to make, it is now skipped.
- Words under **Skip replies with** now match whole words only, so "the" no longer matches "other". Chinese, Japanese and Korean words still match anywhere.
- Fewer failed reads while Orca is writing its chat files, and a renamed bot is picked up within a minute.
- Stopping a reading now also stops the Windows voice that was still making it.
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
