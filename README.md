<p align="center"><img src="docs/readme/banner.png" width="100%" alt="Context Viewer, an Orca plugin for Claude Code. Two panels show a made-up chat: step 1 with 21,480 tokens in light colours, and step 8 with 20,122 tokens in dark colours."></p>

<p align="center">
  <a href="#install">Install</a> · <a href="#privacy">Privacy</a> · <a href="#limits">Limits</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="README.zh-HK.md">繁體中文</a>
</p>

# Context Viewer

Context Viewer is a panel for Orca's right sidebar that shows what a Claude Code chat sends to the model. Each request is a step, with its size and what it added: the system prompt, tool definitions, `CLAUDE.md`, skills, files, tool results and your messages. Press any part to read its original text.

It is unofficial, and not affiliated with Orca or Anthropic.

**Why:** a chat's context is mostly things you did not type. Seeing them helps you find what takes the space, check that an instruction or a skill really arrived, and see what is left after a compaction.

## How it works

All pictures show made-up sessions.

### 1. Every request to the model becomes a step

The top shows the size of the whole context and how it divides. Below it, each step has the change since the step before. A grey line marks a compaction, here from 31,204 to 17,930 tokens. New steps appear by themselves.

<p align="center"><img src="docs/readme/step-1-steps.png" width="100%" alt="Two views of one chat in light colours. Left: step 1 of 8, 21,480 tokens, opened to list tool definitions, system prompt, startup hooks, environment, skills, CLAUDE.md and the first message. Right: the latest step, 20,122 tokens, above the list of steps, with a line that says Context compacted 31,204 to 17,930."></p>

### 2. Press a part to read its original text

The text comes from the session log as it was recorded. You can search it and copy it. If the plugin cannot prove which text belongs to a message, it says "Original text not found" and does not guess.

<p align="center"><img src="docs/readme/step-2-text.png" width="100%" alt="Dark colours. Left: the parts of step 1. Right: the text of CLAUDE.md and project instructions, about 661 tokens and 777 characters, with a search for frost that shows match 1 of 5."></p>

### 3. The panel follows the chat you last wrote in

Mail from other agents and automations do not count as you. Press the name at the top to pick another chat; that turns auto-follow off. The target button goes back to the chat you last wrote in and turns it on again.

<p align="center"><img src="docs/readme/step-3-chats.png" width="100%" alt="Left: the chat list, with two open chats and three earlier sessions, each with a date and its first message. Right: the settings, with Language set to Auto and Auto-follow ticked."></p>

## Install

You need Orca 1.4.320 or later, with plugins turned on in Settings → Plugins.

```sh
orca plugin install OwenLeee/context-viewer-orca
```

Orca first lists the access the plugin asks for and prints the same command with an approval code. Read the [privacy part](#privacy), then run that second command if you agree. To show the panel, press the layers icon ("Context") in the right sidebar.

## Settings

Both are behind the settings button in the panel, and in Orca's own settings for the plugin.

| Setting | Default | What it does |
|---|---|---|
| Language | Auto | Follows Orca: Chinese if Orca is in any Chinese, else English. Or choose 中文 or English. Text from your sessions is never translated. |
| Auto-follow | On | Shows the chat you last wrote in. |

<p align="center"><img src="docs/readme/chinese.png" width="100%" alt="The panel in Traditional Chinese. Left: step 1 of 7, 20,960 tokens, with its parts. Right: the latest step, 19,507 tokens, above the list of steps, with a line that marks a compaction from 29,835 to 17,402."></p>

## Privacy

Session logs can hold passwords, keys and private text, so know what you are allowing.

- **It runs with your user account's access.** Orca does not sandbox this kind of plugin. What follows describes what the code does, not a limit that Orca enforces.
- **It reads your Claude Code session logs,** in `~/.claude/projects`. It can read all of them. In use, it looks through the folders there and opens the logs of the chats Orca lists for the workspace you are in.
- **It opens logs read-only** and never changes a session or a Claude Code setting.
- **It uses no network,** and starts no other programs.
- **It saves two settings only,** language and auto-follow, through Orca. It keeps no copy of your text on disk and writes none to its log. The Copy button puts text on your clipboard.

It asks Orca for four permissions:

| Permission | Used for |
|---|---|
| `workspace:read` | Which workspace you are in, and its name. To find the name of its project, it asks Orca for the list of all your workspaces. |
| `agent:read` | Which chats are open, and whether they are working |
| `history:read` | The list of earlier sessions |
| `settings:own` | Its own two settings |

### Check it yourself

There is no build step and there are no dependencies: the files here are the files that run. When the plugin runs, all file access is in [`src/worker.ts`](src/worker.ts). One test, `src/i18n/i18n.test.ts`, also reads `orca-plugin.json`. From a clone of this repository:

```sh
# Network or other programs: prints nothing
grep -rnE "fetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|node:(http|https|net|tls|dns|child_process)" src panel

# Anything saved: prints one line, the two settings
grep -rnE "writeFile|appendFile|createWriteStream|O_WRONLY|O_RDWR|localStorage|indexedDB|settings\.set" src panel
```

### Remove it

Find its key with `orca plugin list`, then run `orca plugin uninstall <key>`. The plugin makes no files of its own, and your session logs stay as they were.

## Limits

- **Claude Code only.** Chats with other agents are not listed.
- **It looks for logs only in `~/.claude/projects`** on the computer that runs Orca. If Claude Code keeps its logs somewhere else, the panel says no log was found.
- **The log format is undocumented.** A Claude Code update can change it and break this plugin. A chat whose log has no request records shows "not supported yet".
- **Sizes of single parts are estimates,** marked "about". The total of each step is exact: it is the input token count in the log. A step without that count shows "No total".
- **It cannot tell which chat you have open,** because Orca does not tell plugins. It goes by your last message, so if you only open a chat to read it, the panel stays on the other one.
- **Thinking is a summary at most,** and images are noted but not shown, because the plugin shows only text from the log.
- **Subagents' own contexts are not shown.**
- **Tested only on macOS 26.4 with Orca 1.4.320,** with logs from Claude Code 2.1.321 to 2.1.357.

## Development

| Path | What it holds |
|---|---|
| `orca-plugin.json` | The manifest |
| `panel/` | The page in the sidebar |
| `src/worker.ts` | Finds and opens logs, and answers the panel |
| `src/log.ts`, `src/entries.ts` | Rebuild each step, then name and size its parts |
| `src/author.ts`, `src/follow.ts`, `src/names.ts` | Who wrote a message, which chat to show, and chat names |
| `src/i18n/` | One file per language |

```sh
orca plugin types .      # writes the typings to .orca/
orca plugin validate .
orca plugin test .
orca plugin check .
tsc -p .                 # needs TypeScript
```

All test data is made up. To add a language, copy `src/i18n/en.ts`, translate it, then list it in `src/i18n/index.ts` and `orca-plugin.json`.

## License

[MIT](LICENSE) © 2026 OwenLeee
