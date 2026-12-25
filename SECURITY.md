# Security

Found something that could expose someone's chats or files? Please don't open an issue. Use **Security → Report a vulnerability** on this repository, so it stays private until it's fixed. Leave transcripts, database files, credentials and real reply text out of your report.

Speak to Me uses a trusted worker with filesystem and network access. It opens conversation databases read-only and sends text selected for playback to Microsoft’s online speech service. Once a day it asks GitHub whether a newer version is out.
