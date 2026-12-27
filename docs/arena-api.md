# 競技對戰 V40 通訊協定

同源 `/arena` WebSocket，文字 JSON，第一次驗證可含簽章紀錄，最多 32 KiB。其餘請求最多 2 KiB。時間皆為 Unix 毫秒，行列與牌槽索引由 0 開始。兩位玩家使用不同匿名憑證，各自從伺服器取得自己的視角。排位佇列中只有真人。電腦只能加入獨立練習場，伺服器會在快照與結算標示對手類型。

## 客戶端指令

| type | 其他欄位 | 行為 |
|---|---|---|
| hello | token?, proof?, name? | 每條連線先送一次。新玩家省略 token，name 僅供初次建立使用。相同 token 再登入會替換舊連線，舊連線以 4001 關閉，勿自動重試該舊連線。 |
| rename | name | 配對前更名，1–12 個文字、數字、空白、減號或底線。 |
| queue | allowAI? | 先配真人。只有明確傳入布林 true 才會在等候 8 秒後由電腦補位。省略或 false 會持續等待真人。斷線即離隊，重連可重送。 |
| practice | | 立即開一局電腦練習。伺服器決定強度，不接受客戶端設定。 |
| host | | 建立好友房，回傳 room。重複送出會收到同一個仍有效的房號。 |
| join | code | 字串形式的六位房號，首位非零。房主在線時立即開始好友局並註銷房號。 |
| cancel | | 取消等待配對或關閉好友房，已配對會回傳 in_match 及權威快照。 |
| move | id, seq, i, r, c, rises? | 對局 ID、自己的下一步序號 me.moves + 1、牌槽、左上角行、列。rises 為放手時看到的升層數 me.rises，舊版可省略。若送達時已升層，回傳 board_changed 和快照，保留手牌與手數。不能送分數、結果或自訂牌。 |
| leave | id? | 進行中的對局必須附上當前 ID，視作認輸。等待或結束後省略 ID，取消搜尋或離開再戰。 |
| ack | id | 收到 result 後立即送出避免下次連線時再次顯示。 |
| rematch | id | 排位與好友局結束後 45 秒內雙方都同意即以原類型開始新局。電腦可直接再戰，也可用 practice 另開新局。 |
| ping | | 取得伺服器時間換算倒數，不需每幀傳送。 |

## 伺服器推送

| type | 其他欄位 | 行為 |
|---|---|---|
| hello | token, profile, proof?, computerWait, rooms | computerWait 為補位等待毫秒數，rooms 代表支援好友房。 妥善保存 token，勿在跨人分享的網址、畫面、日誌中顯示。之後若有進行中對局會補送 state，否則補送上一場未 ack 的 result。|
| profile | profile, proof? | 更名成功。 |
| queued | since, now, aiAt | since 為開始等候的時間，aiAt 為可補位時間或 null。同一輪判定會優先配對符合條件的真人。 |
| room | code, until, now | 房號及失效時間。有效 180 秒，等待期間重連可恢復。取消、配對成功或伺服器重啟時失效。 |
| cancelled | | 已取消。 |
| state | kind, id, start, end, now, overtime, me, op, event? | 全量快照。倒數結束才能下棋，進入延長賽時更新 end。只有狀態變動才推送。 |
| result | kind, id, now, me, op, result, reason, delta, profile, proof? | result 為 win、loss 或 draw；reason 為 time、overtime、overflow、blocked、disconnect、forfeit 或 draw；delta 是本人段位分變動。 |
| rematch | id, me, op, until | me/op 是雙方是否已同意的布林值，until 為最後期限。 |
| error | code | invalid、invalid_token、invalid_name、invalid_room、host_offline、room_expired、board_changed、in_match、rate、stale、illegal、not_started、not_in_match、opponent_left、expired、server_busy、replaced。對局落子錯誤後附加 state 進行校正。 |
| pong | now | 伺服器當下時間。 |

* kind 為 ranked、friend 或 practice。老版本沒有 kind 的既有紀錄視為 ranked。好友及電腦場 delta 恆為 0。
* profile.friend 和 profile.practice 各自包含 wins、losses、draws 及最近 10 筆 history。practice 另有 rating 和 calibrated（已校準局數）。只有打完至少三手、有勝負且非認輸或離線逾時的電腦場才影響校準。
* 排位 profile 包含 name, rating, rank, wins, losses, draws, history。history 最近 30 筆由新到舊，含 id, at, opponent, result, score, opScore, attack, cancelled, maxCombo, delta, reason。
* me 和 op 各含 name, rating, rank, ai, rises, b, parts, score, combo, maxCombo, lines, attack, cancelled, pending, connected, moves。ai 代表電腦身分，此時 rank 顯示強度。rises 為本局本人已收到的障礙列數。斷線時另有 reconnectUntil。b 為 8×8 可為 null 的色碼陣列，障礙色碼 `#8796b2`。parts 為 3 個可為 null 的牌，牌含 s（相對座標陣列）、c、color（同色碼）；op.parts 為空陣列。pending 是由早到晚的攻擊清單，每筆含 at、rows、gap，gap 代表下一列連續三格空位的起始列索引。
* event 含 type、who（me 或 op）。move 有 i, r, c, n, gain, erased（扁平索引 0..63）, attack（實際發出列數）, cancelled（本次抵銷列數）。rise 有 risen（本次升起列數）, erased。其他類型為 resume、offline、overtime。
* 伺服器初始 3 秒倒數，180 秒後依分數結算，平手延長 30 秒，再平手以和局結算。進行中斷線保留 25 秒，時間與障礙照常流逝。切換分頁不可主動送 leave。
* 初始雙方底部有兩列同缺口方塊與一個能補雙消的手牌，可測同時攻擊。單消可防一列，雙消一列、三消兩列、四消以上三列，連續消除三手以上且本手多消可再加一列。先抵銷再送剩餘攻擊，未消即斷連。攻擊預警 4 秒，同批多列隔 1.2 秒到達。
* 分數由伺服器計算，每放一格得 10 分，每線得 100 分，連消每多一手加 14%（最高加 84%）。認輸方在第一手三塊牌用完前退出，勝負照計但雙方積分不變。段位分採 Elo K32，起始 1000，青銅、白銀、黃金、白金、鑽石、大師門檻依序為 0、1000、1200、1400、1600、1800。

## 保存與復原

伺服器用 SQLite 保存身分摘要、勝敗和總數、最近 30 筆排位、各 10 筆練習與好友戰績、未確認結算及進行中的權威棋局，結算與兩位玩家積分在同一筆交易寫入。若環境變數 ARENA_SIGNING_KEY 已設定，hello、profile 和 result 會另回傳 proof。客戶端需與 token 成對保存，重連時一起提供。伺服器只在找不到該身分時才接受有效、綁定同一 token 的簽章備份，已存在的資料優先。

免費暫存磁碟被清空時，簽章備份僅能恢復最後一次收到的段位、戰績與紀錄。未收取的結果、匹配中與正在進行的場次和等候中的邀請無法靠簽章復原，且無法排除在資料庫遺失後重播較舊的有效簽章。正式長期天梯應把 ARENA_DB 指向持久化儲存，另行備份資料庫及簽章金鑰。
