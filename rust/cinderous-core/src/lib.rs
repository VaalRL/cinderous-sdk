//! Cinderous SDK 的 Rust 核心（SDK ADR 0146、0150）。
//!
//! 不做網路 I/O（sans-IO）：只有金鑰、NIP-19、事件簽章、NIP-44 v2、NIP-59 禮物包。
//! TypeScript SDK 是正式版本；這裡以 `tests/fixtures/*.vectors.json` 逐位元組對齊。

pub mod error;
pub mod event;
pub mod keys;
pub mod nip44;
pub mod nip59;

pub use error::Error;
pub use event::{Event, UnsignedEvent};
pub use keys::{PublicKey, SecretKey};
