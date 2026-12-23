# cinderous-core（Rust）

Cinderous SDK 的 Rust 核心，不做網路 I/O（sans-IO）。SDK ADR 0146 定方向、ADR 0150 記第一批範圍。

- 第一批：金鑰與 NIP-19（`nsec`／`npub`）、NIP-01 事件 id 與 BIP-340 簽章、NIP-44 v2、NIP-59 禮物包（純古典；混合式 `pqct` 一律拒絕）。
- TypeScript SDK 是正式版本。對齊方式：
  - NIP-44：官方向量 `tests/fixtures/nip44.vectors.json`。
  - 其餘：`tests/fixtures/core-v1.vectors.json`，由 `tests/rust-core/core-vectors.test.ts`（TypeScript）產生。
- 有意改協定時，先改 TypeScript 與向量（`UPDATE_CORE_VECTORS=1`），再改 Rust。

```sh
cd rust
cargo test
cargo clippy --all-targets -- -D warnings
```

授權：AGPL-3.0-only（同 SDK）。
