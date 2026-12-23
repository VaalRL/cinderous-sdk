# 0148. 發送外送匣 `Outbox` 進 `@cinderous/client/durability`

- 狀態：**已接受（Accepted，2026-12-23）**——使用者 2026-12-23：「剩下討論過還沒開工的都可以依序開工」（App 與 SDK 重複清單的「SDK 要先補」第一項）
- 日期：2026-12-23
- 對應：SDK ADR 0038（拒收詞元）、0041（durability）、0147（拒收分類統一）；Cinderous ADR-0041（外送匣）、0378、0429

## Context

Cinderous App 的 `packages/core/src/outbox.ts`（ADR-0041）是一個純狀態機：排隊、併發上限節流、依中繼的 `OK` 分類確認／退避重試／
改用其他座、重連補送、在途逾時靜默視為送達。ADR-0429 起分類已經改用 SDK 的 `classifyRelayMessage`，
剩下的佇列邏輯和平台無關，ABeacomm、obsidian-cindersync、IoT 也都需要「送出去、看 OK、該重試就重試」。

SDK 的 `RelayPool` 有 `durability`（`minAccepted`、備援座），處理的是「一次發布要幾座收下」；
沒有「多則事件排隊、節流、跨重連補送」這一層。

## Decision

- 把 App 的外送匣原樣搬進 `@cinderous/client/durability`：`Outbox`、`classifyOk`、`okRetryElsewhere`、`okBorrowed`、
  型別 `OkVerdict`、`OutboxOptions`、`OutboxSendOptions`。
- 事件型別泛型化：`Outbox<E extends { id: string }>`，App 的 `NostrEvent`、nostr-tools 的 `Event` 都能用。
- 行為與 Cinderous ADR-0429 完全相同（測試照搬）：`confirmed`／`retry`（`tryOtherRelays` 時帶 `{ elsewhere: true }`）／
  `elsewhere`（這座不收，立刻改用其他座試一次）／`permanent`；`borrowed` 收下並另送一份；在途逾時不回報失敗。
- 路由（`elsewhere` 送到哪幾座）仍由呼叫端的 `send` 決定；`Outbox` 不碰連線。
- 不接進 `RelayPool`：兩者是不同層，應用自己組合（App 的路由與「冗餘座的拒收不算數」都在 App）。
- Cinderous App 的 `outbox.ts` 改成轉出 SDK 的這一份。

## Consequences

- 正面：外送匣只有一份；其他應用不必重寫。
- 負面：`durability` 子路徑多一個模組（純狀態機，無 Node 內建模組；子路徑測試照舊守著）。
- 後續：重複清單的下一項是路由（`okRoute`，「冗餘座的拒收不算數」），要先決定它屬於 App 還是 SDK。
