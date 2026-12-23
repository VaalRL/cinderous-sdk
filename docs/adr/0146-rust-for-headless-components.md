# 0146. 長時間在背景跑的元件改用 Rust：TypeScript 仍是正式版本，Rust 核心以跨語言測試向量對齊

- 狀態：**已接受（Accepted，2026-12-23）**——使用者 2026-12-23：「若整套都用 rust 重寫 可以大幅降低系統需求 我也不缺時間」→
  看過量測後選擇「把背景程式改用 Rust 的路線寫成 ADR，並把 ABeacomm 改成 Rust」
- 日期：2026-12-23
- 對應：SDK ADR 0110（公開 repo 與匯出）、0140（Python 參考設備與跨語言測試向量）、0145（Cinderous ABeacomm）；
  ABeacomm ADR 0001

## Context

使用者想降低系統需求，而且不缺時間，問是否整套改用 Rust 重寫。SDK 目前約 6 萬行原始碼、5.7 萬行測試（262 個測試檔），
最大的是 `sync`（13,190 行）、`relay`（10,614）、`deploy`（8,281）、`iot`（6,542）；`protocol`＋`crypto` 約 5,600 行。

### 量測（2026-12-23，本機 Windows、Node v27.0.0-alpha，只連本機）

SDK 的 Node 中繼（純記憶體）與 Cinderous 的 `cinder listen`（一次性測試金鑰、沒有狀態目錄），灌 NIP-17 私訊：
600 則（每秒 15 則）＋3000 則（每秒 100 則）。中繼預設每把公鑰每分鐘 120 則，第一次量測被擋，第二次以環境變數放寬後 3600 則全數送達。

| 程式 | 閒置（私有） | 閒置（工作集） | 3600 則後（私有） | CPU 時間 |
|---|---|---|---|---|
| 空的 Node 程序 | 19 MB | 55 MB | — | — |
| SDK Node 中繼 | 49 MB | 85 MB | 115 MB | 34 秒 |
| `cinder listen` | 78 MB | 83 MB | 155 MB | 37 秒 |

- **固定開銷**：一個 Node 程式光啟動就 55～85 MB 工作集。同類 Rust 程式一般在 10 MB 上下（**估計，未實測**）。
- **CPU 是最大的瓶頸**：每則私訊，中繼約 9.5 ms、接收端約 10 ms，主要是 JavaScript 的簽章驗證、拆兩層禮物包與解密。
  這台電腦每核心每秒約 100 則；樹莓派會慢好幾倍。原生 secp256k1 一般快 10 倍以上（**估計，未實測**）。
- 記憶體隨訊息量成長：中繼是因為純記憶體模式把離線訊息放在記憶體；`cinder listen` 是因為沒有狀態目錄。改 Rust 一樣會長，只是額外開銷較少。
- 沒有量的：Cinderous App（瀏覽器與 React 介面），以及 Cloudflare 上的正式中繼（雲端計費，主要在等網路）。

## Decision

1. **依資源實際花在哪裡決定，不整套重寫。**
   - **改用 Rust**：長時間在背景跑的元件——Cinderous ABeacomm 的常駐程式（第一個）、自架中繼的 Rust 版（之後）。
   - **不改**：Cinderous App 用的 TypeScript SDK（App 的資源花在瀏覽器與介面，SDK 改 WASM 不會省多少，下載還可能變大）、
     Cloudflare Worker 中繼（已上線、計費以等網路為主）、部署工具（主要是呼叫外部 API）。
2. **TypeScript SDK 仍是正式版本（reference implementation）。** Rust 只實作需要的子集，照 ADR 0140 的做法對齊：
   測試向量由 TypeScript 的測試產生並逐欄比對，Rust 必須逐位元組通過同一份向量。有意改協定時，先改 TypeScript 與向量，再改 Rust。
3. **Rust 核心放在本 repo 的 `rust/`（cargo workspace），crate 名 `cinderous-core`，不做網路 I/O（sans-IO）。** 範圍依實際用戶逐步加：
   金鑰與 NIP-19、NIP-44 v2（已有官方向量 `nip44.vectors.json`）、NIP-59／NIP-17 禮物包封裝與拆封、
   Cinderous 的核准協定（`ask --approve` 的短碼與 `yes 1234 3h` 格式，SDK ADR 0145 第 2 節），以及用戶需要的 Cinderous 事件格式。
   - secp256k1 用哪個實作（`secp256k1` 綁 libsecp256k1，或純 Rust 的 `k256`）、中繼連線用現成套件（例如 rust-nostr）或自寫，
     在實作時各開 ADR 決定。
4. **公開與授權**：`rust/` 隨匯出進公開 repo（不加進 `scripts/public-exclude.json`），授權同 SDK（AGPL-3.0-only），
   讓 ABeacomm 能以公開 repo 的 git tag 相依。`rust/target/` 不進版控。
5. **順序**：
   1. `cinderous-core` 的骨架與第一批向量（NIP-44、禮物包、核准協定）。
   2. ABeacomm 以 Rust 實作（ABeacomm ADR 0001）。
   3. 自架中繼的 Rust 版：以本 repo 現有的中繼測試當行為規格（拒絕原因與 `NOTICE` 文字要和 TypeScript 版一致，已發行的 App 會比對）；
      開始前另開 ADR。
6. **另列小題目（不在本決定內）**：TypeScript SDK 的驗簽改用原生或 WASM 的 secp256k1，App 也能受益；量過再決定。

## Consequences

- 正面：背景元件的記憶體與 CPU 可望大幅降低（上述 Rust 數字待第一個 Rust 元件實測確認）；App 與正式中繼不受牽動。
- 負面：協定的子集有兩份實作，靠向量對齊；每次改協定要多改一份。私人 repo 的 GitHub Actions 目前跑不了，
  `cargo test` 與向量比對只能在本機跑，發版前要確認。
- 匯出腳本要確認會帶上 `rust/`、略過 `rust/target/`。
