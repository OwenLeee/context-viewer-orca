# Context Viewer

[English](README.md)

Orca 右邊欄嘅 plugin，逐步顯示 Claude Code chat 傳咗啲乜畀 model：system prompt、工具說明、`CLAUDE.md`、skill、檔案、工具結果同你嘅訊息。㩒任何一項就睇到原文，可以搜尋同複製。

呢個係非官方 plugin，同 Orca 同 Anthropic 都冇關係。

<p align="center"><img src="docs/readme/chinese.png" width="100%" alt="中文介面。左邊係第 1 步，共 7 步，20,960 token，列出每一項；右邊係最新一步，19,507 token，下面係每一步，有一條線標明由 29,835 壓縮到 17,402。資料全部係作出嚟嘅。"></p>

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
- 只會經 Orca 記低兩個設定：語言同自動跟。唔會喺硬碟另存你嘅文字，亦唔會寫入 log。㩒「複製」就會將文字放入剪貼簿。
- 記錄入面可能有密碼、key 同私人內容，批准之前要知道。
- 佢會問 Orca 攞四個權限：
  - `workspace:read`：你喺邊個 workspace 同佢個名。為咗搵 project 名，會問 Orca 攞全部 workspace 嘅清單。
  - `agent:read`：邊啲 chat 開緊、係咪做緊嘢。
  - `history:read`：以往 session 嘅清單。
  - `settings:own`：佢自己嗰兩個設定。
- 想自己查證：睇 [`src/worker.ts`](src/worker.ts)，或者行[英文版入面嘅兩句 grep](README.md#check-it-yourself)。
- 移除：行 `orca plugin list` 搵 key，再行 `orca plugin uninstall <key>`。

## 限制

- 只支援 Claude Code。
- 只會喺行 Orca 嗰部電腦嘅 `~/.claude/projects` 搵記錄。Claude Code 將記錄放喺第二度嘅話，會寫「搵唔到呢個 chat 嘅記錄檔」。
- 靠一個冇公開說明嘅記錄格式，Claude Code 更新之後可能會壞。記錄入面冇請求資料嘅 chat，會寫「暫時未支援」。
- 每一項嘅大細係估算（標「約」）；每一步嘅總數就係記錄入面嘅準確數字，冇記低就寫「冇總數」。
- 證明唔到邊段文字屬於一個訊息，就寫「搵唔到原文」，唔會估。
- AI 思考最多只有摘要；圖片會註明，但唔顯示。
- 唔顯示 subagent 自己嘅 context。
- 佢唔知你開緊邊個 chat，只會跟你最後傳訊息嗰個。淨係開一個 chat 嚟睇，佢唔會跟過去。
- 只喺 macOS 26.4 同 Orca 1.4.320 試過，記錄來自 Claude Code 2.1.321 至 2.1.357。

授權：[MIT](LICENSE)
