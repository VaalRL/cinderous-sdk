# 0151. `CinderEkKeyring` 補強：指定宣告的引擎、匯入匯出 EK、空金鑰環、舊釘選

- 狀態：**已接受（Accepted，2026-12-23）**——使用者 2026-12-23 同意 Cinderous ADR-0434
- 日期：2026-12-23
- 對應：SDK ADR 0010（Cinder EK 金鑰環）、0014（引擎協商）；Cinderous ADR-0302（釘選記強度）、0322（裝置間 EK 分發）、0403（種子不得被洗掉）、0434（App 改用金鑰環）

## Context

Cinderous ADR-0434 決定 App 的 EK 改用本金鑰環，磁碟格式不動、執行時轉接。比對後金鑰環少了五件事：

1. 公告的 `crypto_engines` 標籤一定宣告 `double-ratchet`；App 沒有雙棘輪，照用等於宣稱支援它。
2. 沒辦法加入自己其他裝置分發來的 EK（App 的 `receiveEkEnvelope`）。
3. 沒辦法把 EK 匯出成 `EkKey[]`（分發給其他裝置用的 `buildEkEnvelope` 要這個）。
4. `fromState` 不收 App 舊的布林釘選 `true`。
5. `fromState` 不收 `keys: []`，但 App 的「未啟用／已退場」就是沒有 EK、釘選仍要留著。

## Decision

- `CinderEkOptions.engines?: readonly CryptoEngineType[]`：公告宣告哪些引擎，預設 `SUPPORTED_ENGINES`（行為不變）。
- `exportEkKeys(): EkKey[]`：目前＋寬限期內的 EK，格式同 `ek-envelope` 的 `EkKey`（`nsec`、`pk`、`at`、`pq?`）。
- `addKeys(keys): boolean`：
  - 每把都驗（`nsec` 解得開、算出的公鑰等於 `pk`、`at` 是有限數、種子展得開），任何一把不對就整批丟例外，狀態不變。
  - 已經有同一把時，只在補得上種子時才動（ADR-0403）。
  - 合併後照寬限期修剪。回傳有沒有變動。
- `fromState`：
  - 接受 `keys: []`。此時 `hasKeys` 是 false、`rotateIfDue()` 不會自己生一把、`buildAnnounce()` 與 `currentPublicKey` 丟例外、`seal()` 不夾 EK hint、`open()` 退回身分金鑰。
  - 布林釘選 `true` 讀成 `{ scheme: 'ek-v1', at: 0 }`（同 `readPin`），匯出時寫成物件。其他非物件值照舊丟例外。
- 新增 getter `hasKeys`。

## Consequences

- 正面：App 能用轉接層把 `fsState` 交給金鑰環，不改磁碟格式。
- 行為變更：`fromState('{"v":1,"keys":[]}')` 以前丟例外，現在回傳空金鑰環。依賴「空 keys 會丟例外」來偵測壞狀態的應用要改成看 `hasKeys`。
