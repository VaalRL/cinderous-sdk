# 0149. `CallManager` 補齊 Cinderous App 的通話能力：只走中繼、應用自己餵信令、換鏡頭、ICE 路徑

- 狀態：**已接受（Accepted，2026-12-23）**——使用者 2026-12-23：「好 繼續」（重複清單「SDK 要先補」的通話缺口）
- 日期：2026-12-23
- 對應：SDK ADR 0016（通話執行期）、0141（群組通話、非同步取裝置的漏關）；
  Cinderous ADR-0339（切換鏡頭）、0344（ICE 路徑）、0424（實機驗收）、0425（連按換鏡頭）

## Context

Cinderous App 的 `packages/engine/src/backend/webrtc-call.ts` 與 SDK 的 `CallManager` 用同一個 `CallSession` 狀態機，
但 App 那份多了幾項 SDK 沒有的能力，App 因此不能換成 SDK：

1. **只走中繼**：App 有「只用 TURN、不洩漏自己 IP」的設定。
2. **應用自己餵信令**：App 有自己的連線層，kind 21002 是它收的；`CallManager` 一建立就自己訂閱。
3. **換鏡頭**（`setCamera`，ADR-0339／0424／0425）：一對一通話沒有；SDK 的 `GroupCallManager` 有。
4. **ICE 路徑**（ADR-0344）：判斷位元組是直連還是經 TURN（計費），App 的 UI 與大檔把關要用。

ADR-0425 的「取裝置晚回來時漏關」SDK 已在 ADR 0141 修過，不算缺口。

## Decision

- `CallManagerOptions` 新增：
  - `iceTransportPolicy?: 'all' | 'relay'`（`'relay'` 時建立連線帶 `iceTransportPolicy: 'relay'`）。
  - `subscribe?: boolean`（預設 true；false 時不自己訂閱）＋公開方法 `ingest(event)`。
  - `camera?: CameraSelection`（初始鏡頭）。
- `setCamera(selection)`：照 `GroupCallManager` 的做法——排隊一次換一個；先開新的，遇到鏡頭忙碌就先停舊的再開；
  新的開不了重開原本那顆；都開不了就降成語音並通知對方。沒在視訊中只記下來。`onCamera(facing)` 回報實際朝向（`getSettings().facingMode`）。
- ICE 路徑：App 的 `ice-path.ts` 原樣搬進 `src/call/ice-path.ts`（`classifyIcePath`、`probeIcePath`、`IcePathTracker`，主入口匯出）。
  `CallManager` 連上後探測（0、1、4、15 秒），`icePath()`、`refreshIcePath()`、`onIcePath(path)`；掛斷歸回 `unknown`。
- 型別：`MediaTrackLike.getSettings?()`、`CallPeerConnectionLike.getStats?()`、`CallRtcFactory` 的設定多 `iceTransportPolicy`，都是選用欄位。

## Consequences

- 正面：其他應用的一對一通話也有這些能力；App 換成 SDK 的前提齊了。
- 負面：無破壞性變更。
- 後續：App 的 `WebRtcCall` 換成 `CallManager` **要實機通話驗收**（ADR-0424 那一輪抓到的問題都只在真機出現），
  驗收之前 App 照用自己的；那一步另開 App ADR。
