# 0152. `CinderEkKeyring.rotate()` 與 `prune()`

- 狀態：**已接受（Accepted，2026-12-23）**——Cinderous ADR-0434（使用者 2026-12-23 同意）實作時發現的缺口
- 日期：2026-12-23
- 對應：SDK ADR 0151；Cinderous ADR-0245（手動換鑰、grace 修剪）、0313（自動輪替）、0314（停用後重新啟用）、0434

## Context

ADR 0151 補了 App 轉接要的五件事，但實作 App 那一端時發現還少兩件：

- App 有「手動更換加密金鑰」：不管到期沒都換一把。金鑰環只有 `rotateIfDue()`（到期才換）。
- App 開機時只修剪過了寬限期的舊 EK、不換新的。金鑰環只能在 `rotateIfDue()` 裡順帶修剪。
- App 停用後再啟用要生一把新的；金鑰環的空狀態（ADR 0151）沒有辦法生第一把。

## Decision

- `rotate()`：立刻加一把新的 EK，接著修剪。空金鑰環呼叫它＝生第一把（重新啟用）。
- `prune(): boolean`：只修剪，回傳有沒有刪掉。刪掉的 EK 展開過的 ML-KEM 私鑰照樣從快取清掉、清零。
- `rotateIfDue()` 改成內部呼叫 `prune()`，行為不變。

## Consequences

- 正面：App 的換鑰、修剪、重新啟用都能交給金鑰環。
- 負面：無破壞性變更。
