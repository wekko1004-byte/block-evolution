# 方塊進化 V40

**[手機直接試玩](https://block-evolution-v40.onrender.com/)** · [1 對 1 配對、好友與電腦實測](docs/competitive-v40.md) · [五模式平衡](docs/balance-v40.md)

這是隔離試玩分支 `preview/v40`。原版仍在 `main`，開發前另有 [V30 備份分支](https://github.com/wekko1004-byte/block-evolution/tree/backup/v30-before-v40) 和原始提交 [8bf3a4f](https://github.com/wekko1004-byte/block-evolution/commit/8bf3a4f95ab8b519f69df580fccf49c28f6d658b)。

## 競技對戰

- **尋找對手**會先搜尋積分相近的真人。8 秒後仍無適合的對手，會改成有明確標示的電腦練習。開啟「只配真人」可持續排隊，瀏覽器會記住選擇。
- **電腦練習**會直接開一局。電腦只看自己的手牌、棋盤和預警。它依之前的手速、消線效率與勝負調整下一局的難度。
- **好友對戰**由一人建立房間，另一人在自己的裝置上輸入六位房號，或開啟邀請連結並點「加入房間」。房號三分鐘內一次有效。
- 三種對戰的勝率與紀錄分開。只有隨機配對的真人排位會改變 Elo。放置前可預覽攻擊和防禦，網路延遲遇到升層會保留手牌供重放。

[極速 12 排、最快 5 秒與各模式發牌實測](docs/balance-v40.md)

## 玩法

極速使用 8 欄 × 12 排，其餘模式為 8 × 8。把方塊拖入棋盤，拼滿整行或整列消除。可先點手牌再點落點。鍵盤用 Tab 選牌，Enter 拿取或放下，方向鍵移動，Esc 取消或暫停。手牌抬起時會預覽即將消除的線。

| 模式 | 規則 |
| --- | --- |
| 進化模式 | 開局與局內升級三選一。17 種技能會充能自動施放，結算累積永久經驗與各技能熟練度 |
| 經典模式 | 自由放置、消線與連擊。不限時，手上所有方塊都放不下時結束 |
| 競技對戰 | 可排位、邀好友或與電腦練習。雙方共用牌序，三分鐘決勝，平手再打 30 秒 |
| 極速模式 | 開局 12 秒，最快每 5 秒升一層。鎖格不能放牌，每消一線退一層，升到頂端判負。上方預告下一組三塊 |
| 解謎冒險 | 十章共 300 關，有消線、標記、十字、多消、連消、清空六種目標。燈泡會依目前棋盤提供下一步 |

### 存檔

- 在相同瀏覽器與來源，V40 讀取 V30 的 `block-evolution-v6-profile`，結算寫入 `block-evolution-v40-profile`。升級後仍可在遊戲紀錄查看舊魔王成績。
- 獨立測試網址與正式網址無法彼此讀取資料。試玩版首頁「設定 → 單機存檔管理」可匯出 V40 或匯入 V30／V40 的 JSON。V30 首頁沒有匯出鍵，沒有 JSON 備份時請保留原瀏覽器的網站資料。
- 競技身分、積分與單機存檔分離。不要分享瀏覽器中的競技憑證。匿名身分跟隨瀏覽器，清除網站資料可能無法復原。

## 執行

建議使用 Node.js 24。專案只有一個正式執行依賴 `ws`，SQLite 由 Node 提供。

```sh
npm ci
npm run build
npm start
```

瀏覽器開啟 [http://localhost:3000](http://localhost:3000)。同一區域網路內的手機可以透過主機位址與連接埠連線。對外使用 HTTPS 及同源 WSS。首頁不會連線配對，競技故障時仍可使用單機。HTTPS 下離線快取首次成功後，四個單機模式可離線重開。在 localhost 可用 `/?offline` 主動測試快取。

| 項目 | 用途 |
| --- | --- |
| `public/app.js`、`game.js`、`style.css` | 首頁與模式、圖鑑、紀錄、設定、單機遊戲及結算 |
| `public/solo.js`、`lines.js` | 單機規則、技能、解謎資料、求解與存檔相容 |
| `public/board.js`、`board.css` | 共用 Canvas 棋盤、手勢、寶石繪製、消除與低特效 |
| `public/sound.js`、`art/` | 原創程序音樂和音效、為試玩版製作的生成式場景與圖示 |
| `public/duel.js`、`duel.css` | 競技大廳、對戰操作、畫面預測、連線恢復與再戰 |
| `server/index.js`、`hub.js`、`rules.js`、`ladder.js` | 靜態服務、配對池、伺服器判定與 SQLite 戰績 |
| `server/computer.js` | 電腦落子、節奏與局間強度調整 |
| `scripts/cache.mjs` | 依公開檔案內容產生快取版本。調整 public 後重跑 build，連同 sw.js 一起提交 |

網頁伺服器僅公開 `public/`。儲存庫根目錄的 `index.html` 供靜態預覽轉向使用，靜態檔案服務無法提供 1 對 1 對戰。不要把整個儲存庫設成正式網站的公開目錄。

## 驗收

```sh
npm test
npx playwright install --with-deps chromium webkit
npm run test:browser
npm run test:campaign
npm run test:solo
npm run test:arena
npm run test:practice
npm run test:casual
npm run test:forecast
npm run test:perf
npm run test:capacity
npm run test:preview
npm run test:paced
```

完整瀏覽器測試含正常 180 秒計時與延長賽，需保留執行時間。只做網路操作抽查可用 `npm run test:quick`。另有以正常節奏遊玩的長局測試 `npm run test:paced`。存檔遷移測試與 V30 對照測試需要 Git 歷史。測試預設使用隔離的本機服務。`test:casual` 在獨立試玩站只用電腦練習與好友房，不進入公開隨機配對池。

- [初版五模式驗收摘要與限制](docs/acceptance.md)
- [V30 及 V40 同策略比較](docs/solo-versions.md) · [單機分布、技能組合與解謎](docs/solo.md)
- [棋盤與手勢](docs/board.md) · [音訊及觸覺](docs/sound.md)
- [雙瀏覽器實戰](docs/multi-browser.md) · [對戰規則和平衡](docs/arena-acceptance.md) · [協定](docs/arena-api.md) · [容量和成本](docs/arena-capacity.md)

## 獨立部署

公開測試使用一個 Render Free Node Web Service，手動部署 `preview/v40`。建置執行 `npm ci --omit=dev && npm run build`，啟動執行 `node server/index.js`。健康路徑 `/healthz` 回傳版本與 `arena` 狀態。HTTP 正常時仍需確認 `arena` 為 true 並以兩個客戶端完成配對。在部署的提交上設定 `PREVIEW_ORIGIN` 為新服務網址，執行 `npm run test:release`，可唯讀比對公開站資源與 V30 頁面。

| 環境變數 | 作用 |
| --- | --- |
| `PORT` | 服務商指定，網頁與 WebSocket 共用 |
| `NODE_ENV` | 正式服務設 `production`。規則時鐘覆寫只在隔離測試時開啟 |
| `ARENA_MAX_CLIENTS` | 同時連入大廳、配對、對戰、重連的總上限。試玩先設為 32 |
| `ARENA_DB` | 預設 `server/data/arena.sqlite`。不可放入公開檔案目錄 |
| `ARENA_SIGNING_KEY` | 在服務端秘密設定中保留固定隨機值。只允許用已驗證的戰績備份補回空白資料庫，不要提交到版本庫 |

單實例維持配對與線上棋局。免費主機磁碟為暫存，重建時可能遺失進行中對戰及未送達的結算。公開排名前需有持久儲存和可靠的身分復原流程。更新或回復試玩版時只操作獨立服務，選定已驗收的試玩提交重新部署。正式版的替換另待確認。
