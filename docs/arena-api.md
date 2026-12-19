# 競技對戰 V40 通訊協定

同源 `/arena` WebSocket，文字 JSON，第一次驗證可含簽章紀錄，最多 32 KiB。其餘請求最多 2 KiB。時間皆為 Unix 毫秒，行列與牌槽索引由 0 開始。兩位玩家使用不同匿名憑證，各自從伺服器取得自己的視角。伺服器不會產生自動玩家或在配對池混入 AI。

## 客戶端指令

| type | 其他欄位 | 行為 |
|---|---|---|
| hello | token?, proof?, name? | 每條連線先送一次。新玩家省略 token，name 僅供初次建立使用。相同 token 再登入會替換舊連線，舊連線以 4001 關閉，勿自動重試該舊連線。 |
| rename | name | 配對前更名，1–12 個文字、數字、空白、減號或底線。 |
| queue | | 隨機配對。等待時斷線立即退出隊列，重連可重送 queue。 |
| cancel | | 取消等待配對，已配對會回傳 in_match 及權威快照。 |
| move | id, seq, i, r, c | 對局 ID、自己的下一步序號 me.moves + 1、牌槽、左上角行、列。不能送分數、結果或自訂牌。 |
| leave | id? | 進行中的對局必須附上當前 ID，視作認輸。等待或結束後省略 ID，取消搜尋或離開再戰。 |
| ack | id | 收到 result 後立即送出避免下次連線時再次顯示。 |
| rematch | id | 結束後 45 秒內雙方都同意即開始新局，改用 queue 可重新配對。 |
| ping | | 取得伺服器時間換算倒數，不需每幀傳送。 |

## 伺服器推送

| type | 其他欄位 | 行為 |
|---|---|---|
| hello | token, profile, proof? | 妥善保存 token，勿在跨人分享的網址、畫面、日誌中顯示。之後若有進行中對局會補送 state，否則補送上一場未 ack 的 result。|
| profile | profile, proof? | 更名成功。 |
| queued | since, now | 進入配對池，since 為開始等候的時間。 |
| cancelled | | 已取消。 |
| state | id, start, end, now, overtime, me, op, event? | 全量快照。倒數結束才能下棋，進入延長賽時更新 end。只有狀態變動才推送。 |
| result | id, now, me, op, result, reason, delta, profile, proof? | result 為 win、loss 或 draw；reason 為 time、overtime、overflow、blocked、disconnect、forfeit 或 draw；delta 是本人段位分變動。 |
| rematch | id, me, op, until | me/op 是雙方是否已同意的布林值，until 為最後期限。 |
| error | code | invalid、invalid_token、invalid_name、in_match、rate、stale、illegal、not_started、not_in_match、opponent_left、expired、server_busy、replaced。對局落子錯誤後附加 state 進行校正。 |
| pong | now | 伺服器當下時間。 |

* profile 包含 name, rating, rank, wins, losses, draws, history。history 最近 30 筆由新到舊，含 id, at, opponent, result, score, opScore, attack, cancelled, maxCombo, delta, reason。
* me 和 op 各含 name, rating, rank, b, parts, score, combo, maxCombo, lines, attack, cancelled, pending, connected, moves。斷線時另有 reconnectUntil。b 為 8×8 可為 null 的色碼陣列，障礙色碼 `#8796b2`。parts 為 3 個可為 null 的牌，牌含 s（相對座標陣列）、c、color（同色碼）；op.parts 為空陣列。pending 是由早到晚的攻擊清單，每筆含 at、rows、gap，gap 代表下一列連續三格空位的起始列索引。
* event 含 type、who（me 或 op）。move 有 i, r, c, n, gain, erased（扁平索引 0..63）, attack（實際發出列數）, cancelled（本次抵銷列數）。rise 有 risen（本次升起列數）, erased。其他類型為 resume、offline、overtime。
* 伺服器初始 3 秒倒數，180 秒後依分數結算，平手延長 30 秒，再平手以和局結算。進行中斷線保留 25 秒，時間與障礙照常流逝。切換分頁不可主動送 leave。
* 初始雙方底部有兩列同缺口方塊與一個能補雙消的手牌，可測同時攻擊。單消可防一列，雙消一列、三消兩列、四消以上三列，連續消除三手以上且本手多消可再加一列。先抵銷再送剩餘攻擊，未消即斷連。攻擊預警 4 秒，同批多列隔 1.2 秒到達。
* 分數由伺服器計算，每放一格得 10 分，每線得 100 分，連消每多一手加 14%（最高加 84%）。認輸方在第一手三塊牌用完前退出，勝負照計但雙方積分不變。段位分採 Elo K32，起始 1000，青銅、白銀、黃金、白金、鑽石、大師門檻依序為 0、1000、1200、1400、1600、1800。

## 保存與復原

伺服器用 SQLite 保存身分摘要、勝敗和總數、最近 30 筆對戰、未確認結算及進行中的權威棋局，結算與兩位玩家積分在同一筆交易寫入。若環境變數 ARENA_SIGNING_KEY 已設定，hello、profile 和 result 會另回傳 proof。客戶端需與 token 成對保存，重連時一起提供。伺服器只在找不到該身分時才接受有效、綁定同一 token 的簽章備份，已存在的資料優先。

免費暫存磁碟被清空時，簽章備份僅能恢復最後一次收到的段位、戰績與紀錄。未收取的結果、匹配中與正在進行的場次無法靠簽章復原，且無法排除在資料庫遺失後重播較舊的有效簽章。正式長期天梯應把 ARENA_DB 指向持久化儲存，另行備份資料庫及簽章金鑰。
