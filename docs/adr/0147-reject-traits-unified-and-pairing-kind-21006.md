# 0147. 拒收分類與 Cinderous 統一（`pow`、`rate-limited`），配對改用 kind 21006

- 狀態：**已接受（Accepted，2026-12-23）**——使用者 2026-12-23：「發送失敗的分類兩邊不一致 先與我討論兩邊差異　配對的事件 kind 撞號。需要處理」
  → 看過逐類比較與三個換號方案後：「兩項都同意」
- 日期：2026-12-23
- 對應：SDK ADR 0028（QR 配對）、0038（拒收詞元與分類）、0039／0041（借用、耐久度）、0006（kind 分配）；
  Cinderous ADR-0041（外送匣）、0072（桌面配對克隆）、0376、0378（中繼滿了才換座、限速不換座）

## Context

比對 Cinderous App 與 SDK 的重複程式（2026-12-23）時發現兩件事。

### 1. 發送失敗的分類兩邊不一致

2026-09-30 兩邊各自照 ADR 0038 P0-C 實作，之後沒有對齊過。

- App（`packages/core/src/outbox.ts` 的 `classifyOk`／`okRetryElsewhere`）只有一個軸：重試或永久失敗；只有「中繼滿了」（`ceiling`／`quota`）額外換座。
- SDK（`src/protocol/relay-reject.ts`）分兩個軸：`retryable`（同一座稍後再送有沒有機會）、`tryOtherRelays`（改寄別座有沒有用）。

| 中繼回的 | App | SDK（改前） |
|---|---|---|
| `pow` | 永久 | 同座✓、換座✓ |
| `rate-limited` | 重試、不換座（ADR-0378） | 同座✓、換座✓ |
| `blocked:` 其他、`mute`、`restricted`、`too-large` | 永久 | 同座✗、換座✓ |
| `error`、不認得 | 重試、不換座 | 同座✓、換座✓ |
| `OK true` ＋ `warning: borrowed` | 成功 | 收下但不耐久、要耐久就換座 |

其餘（收下、`duplicate`、`ceiling`／`quota`、`invalid`、`stale`、`auth-required`）兩邊一致。

### 2. 配對的 kind 21003 撞號

- Cinderous App 的桌面配對克隆（ADR-0072，先做）：一次性房間金鑰發 kind 21003，`p` 指向房間金鑰自己，內容 AEAD。
- SDK 的 QR 配對（ADR 0028）：NIP-59 禮物包，kind 21003，`p` 指向對方身分公鑰。ADR 0006 照 Cinderous 的分配表把 21003 記成「配對」，
  卻在同一個 kind 上做了不相容的另一套協定。已有使用方：obsidian-cindersync。
- 目前靠 `#p` 過濾與「解不開就略過」互不干擾，但同一程式要同時用兩種配對、kind 分配表、除錯工具都會混淆。

## Decision

### 1. 以 SDK 的兩軸模型為唯一標準，改兩格

| 分類 | `retryable` | `tryOtherRelays` | 理由 |
|---|---|---|---|
| `pow` | **否**（原為是） | 是 | 同一則事件的 id 不會變，原樣再送一定還是被拒；重新算工作量就是另一則事件。別座可能不要求工作量 |
| `rate-limited` | 是 | **否**（原為是） | 限速是對寄件人的；把量平移到別座只會連別座一起撞上限（Cinderous ADR-0378）。私訊要送到收件人讀的那幾座，換座對方多半也收不到 |

- 其他分類維持 SDK 原值：政策類拒收「這座不收、別座可能收」比 App 的「永久」精確；`error`／不認得換座沒有壞處；
  `borrowed` 是收下但不耐久，要耐久就另找一座。
- `durability.standby`（ADR 0041）照舊：那是應用設定要幾份耐久副本，不是「因為限速而換座」。
- Cinderous App 改用 SDK 的分類：`classifyOk`／`okRetryElsewhere` 以 `classifyRelayMessage` 加兩軸實作，
  並處理 `borrowed`（收下，但為了耐久改送別座）。App 那邊另開 ADR。
- 契約測試：`tests/protocol/relay-reject.test.ts`「拒收分類的兩個軸」。

### 2. SDK 的配對改用 kind 21006，分三階段過渡

21000 檔案／SDP、21001 刻意跳過、21002 通話、21003 Cinderous 桌面配對、21004 在線、21005 保留給協同邀請（ADR 0006），
21006 本機所有 repo 都沒有用（2026-12-23 查過）。白名單中繼對 ephemeral 20000–29999 的禮物包放行（ADR 0028 §7），21006 一樣適用，中繼不用改。

- **階段一（v0.93）**：`PAIRING_KIND = 21006`，舊值保留為 `LEGACY_PAIRING_KIND = 21003`（標 deprecated）。
  - 兩種 kind 都訂閱；外層與內層（rumor）的 kind 必須一致。
  - 回覆照對方用的 kind 送；對方用過新 kind 就一直用新的。
  - 還不知道對方用哪個 kind 時（掃描方開口、對方還沒回），每次送出**輪流**用新、舊 kind，新的先：舊版顯示方在第一次重送（3 秒）時收到。
    顯示方的每一則都是回覆，所以一定知道對方用哪個。
  - 每則訊息只送一份，事件量和改版前一樣。v0.93.0 原本是「確認對方是新版前兩種各送一份」，
    在每分鐘只收 6 則的限速測試裡（obsidian-cindersync 的容量測試）多出來的副本把 `done` 擠掉、配對卡住，v0.93.1 改成輪流。
  - 新版對舊版、舊版對新版都能配對；新版對舊版顯示方要多等一次重送。
- **階段二（之後的版本，obsidian-cindersync 換到含本版的 SDK 並發行一段時間後）**：停送 21003。
- **階段三**：停聽 21003，刪除 `LEGACY_PAIRING_KIND`。
- Cinderous App 的 21003（ADR-0072）不動。

## Consequences

- 正面：一份拒收分類給所有使用方（Cinderous App、ABeacomm、obsidian-cindersync、IoT）；配對 kind 不再撞號（階段二之後線上就看不到 SDK 的 21003）。
- 負面：
  - 用了 `retryable`／`tryOtherRelays` 的應用，`pow` 不再自動重送同座、`rate-limited` 不再建議換座——是有意的行為改變，寫進 CHANGELOG。
  - 新版掃描方對舊版顯示方，配對要多等一次重送（約 3 秒）；中繼看得到過渡期兩種 kind 的配對流量。
- 後續：Cinderous App 升到含本版的 SDK 並改用兩軸分類（另開 App ADR）；obsidian-cindersync 升 SDK；階段二、三的時間點另行決定。
