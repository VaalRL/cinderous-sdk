# 0150. `cinderous-core`（Rust）第一批：金鑰、事件簽章、NIP-44 v2、NIP-59 禮物包

- 狀態：**已接受（Accepted，2026-12-23）**——使用者 2026-12-23：「剩下討論過還沒開工的都可以依序開工」、「好 繼續」
- 日期：2026-12-23
- 對應：SDK ADR 0146（Rust 用於常駐元件）、0140（跨語言向量的做法）、0010（後量子混合式）

## Context

ADR 0146 決定在本 repo 的 `rust/` 建 `cinderous-core`（sans-IO），第一個用戶是 Cinderous ABeacomm 的常駐程式；
secp256k1 用哪個實作留到實作時決定。

## Decision

1. **位置與結構**：`rust/` 是 cargo workspace，目前只有 `cinderous-core` 一個 crate（edition 2024、AGPL-3.0-only、`publish = false`）。
   `rust/target/` 不進版控；`rust/` 隨匯出進公開 repo（ABeacomm 以公開 repo 的 git tag 相依）。
2. **secp256k1 用純 Rust 的 `k256`**（RustCrypto），不綁 libsecp256k1：
   - 不用 C 編譯器，Windows、交叉編譯、WASM 都簡單。
   - 速度比 libsecp256k1 慢，但常駐程式一秒驗不到幾則事件，用不到那個差距。真的成為瓶頸再換，介面不外露 `k256` 型別。
3. **第一批範圍**：
   - `keys`：`SecretKey`（`Debug` 不印內容）、x-only `PublicKey`、`nsec`／`npub`。
   - `event`：`UnsignedEvent::id()`（NIP-01 序列化，serde_json 與 `JSON.stringify` 跳脫規則相同）、`sign`／`sign_with_aux`、`Event::verify`。
   - `nip44`：對話金鑰、訊息金鑰、補齊、加解密（常數時間比對 MAC）。
   - `nip59`：`seal_and_wrap`／`open_wrap`，檢查與 TypeScript 相同（seal 簽章、seal kind 13、rumor 作者＝seal 簽章者、rumor id 相符）。
   - **後量子混合式還沒做**：外層帶 `pqct` 一律拒絕，不退回古典（同 TypeScript 的 fail-closed）。
     對方對 ABeacomm 用混合式時拆不開——ABeacomm 不公告 PQ 金鑰，對方就不會用；要支援時另開 ADR（ML-KEM-768 用 RustCrypto 的 `ml-kem`）。
   - 核准協定（ADR 0145 的短碼與 `yes 1234 3h`）等 ABeacomm 實作到那裡再加，連同向量。
4. **向量**：
   - NIP-44：官方 `tests/fixtures/nip44.vectors.json`（全部 valid／invalid）。
   - 新增 `tests/fixtures/core-v1.vectors.json`，由 `tests/rust-core/core-vectors.test.ts` 產生：金鑰與 NIP-19、
     7 種內容（空字串、中文、emoji、控制字元、U+2028）的事件 id 與固定輔助亂數的簽章（逐位元組比對）、TypeScript 封的 3 個禮物包。
     TypeScript 測試每次重新比對決定性的部分，禮物包每次重新拆開驗證；有意改協定時 `UPDATE_CORE_VECTORS=1`。
   - 方向：TypeScript 產生、Rust 驗證。Rust 封的禮物包目前只在 Rust 裡來回測；ABeacomm 與 TypeScript 端互通測試時補反方向的向量。
5. **CI**：`ci.yml` 加 `rust` job（`cargo fmt --check`、`clippy -D warnings`、`cargo test --locked`）。

## Consequences

- 正面：ABeacomm 可以開始用 Rust 收發 Cinderous 的禮物包；之後 Rust 中繼、系統匣常駐程式共用同一份核心。
- 負面：協定有兩份實作，改協定時要兩邊一起改（向量會擋住漏改的那邊）。
- 未做：後量子混合式、Cinder EK、核准協定、中繼連線（sans-IO，連線由用戶自己做或之後另開 crate）。
