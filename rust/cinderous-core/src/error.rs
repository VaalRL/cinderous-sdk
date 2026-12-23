use thiserror::Error;

/// 所有操作的錯誤。訊息只給開發者看，不含金鑰。
#[derive(Debug, Error, PartialEq, Eq)]
pub enum Error {
    #[error("私鑰不合法")]
    InvalidSecretKey,
    #[error("公鑰不合法")]
    InvalidPublicKey,
    #[error("NIP-19 字串不合法")]
    InvalidBech32,
    #[error("十六進位字串不合法")]
    InvalidHex,
    #[error("簽章不合法")]
    InvalidSignature,
    #[error("事件 id 與內容不符")]
    IdMismatch,
    #[error("NIP-44：{0}")]
    Nip44(&'static str),
    #[error("NIP-59：{0}")]
    Nip59(&'static str),
    #[error("JSON：{0}")]
    Json(String),
}
