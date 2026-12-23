# Context Viewer

[English](README.md)

Orca 右邊欄嘅 plugin，逐步顯示 Claude Code chat 傳咗啲乜畀 model：system prompt、工具說明、`CLAUDE.md`、skill、檔案、工具結果同你嘅訊息。㩒任何一項就睇到原文，可以搜尋同複製。

呢個係非官方 plugin，同 Orca 同 Anthropic 都冇關係。

<p align="center"><img src="docs/readme/chinese.png" width="100%" alt="中文介面。左邊係第 1 步，共 7 步，20,960 token，列出每一項；右邊係設定同最新一步，19,507 token。資料全部係作出嚟嘅。"></p>

## 安裝

要有 Orca 1.4.320 或以上，並且喺 Settings → Plugins 開咗 plugin。

```sh
orca plugin install OwenLeee/context-viewer-orca
```

Orca 會先列出權限，再畀一句有批准碼嘅指令你。睇完下面嘅私隱部分，同意先好行。之後㩒右邊欄嘅「Context」圖示。語言預設跟 Orca，可以喺設定改。

## 私隱

- 佢用你帳戶嘅權限運行，Orca 唔會將佢隔離。
- 佢讀到 `~/.claude/projects` 入面全部 Claude Code 記錄。平時只會打開而家嗰個 workspace 嘅 chat。
- 只讀，唔改任何 session。唔上網，亦唔會開其他程式。
- 只會記低兩個設定：語言同自動跟。
- 想自己查證：睇 [`src/worker.ts`](src/worker.ts)，或者行[英文版入面嘅兩句 grep](README.md#check-it-yourself)。
- 移除：行 `orca plugin list` 搵 key，再行 `orca plugin uninstall <key>`。

## 限制

- 只支援 Claude Code。
- 靠一個冇公開說明嘅記錄格式，Claude Code 更新之後可能會壞。
- 每一項嘅大細係估算（標「約」）；每一步嘅總數就係記錄入面嘅準確數字。
- 佢唔知你開緊邊個 chat，只會跟你最後傳訊息嗰個。
- 只喺 macOS 26.4 同 Orca 1.4.320 試過。

授權：[MIT](LICENSE)
