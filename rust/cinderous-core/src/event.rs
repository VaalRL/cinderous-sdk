//! NIP-01 事件：id（序列化後的 SHA-256）、BIP-340 簽章與驗證。

use k256::schnorr::Signature;
use rand_core::{CryptoRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{Error, PublicKey, SecretKey};

/// 還沒簽的事件（也是 NIP-59 rumor 去掉 id 的樣子）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnsignedEvent {
    pub pubkey: String,
    pub created_at: u64,
    pub kind: u32,
    pub tags: Vec<Vec<String>>,
    pub content: String,
}

/// 簽好的事件。欄位順序與 TypeScript 版的 JSON 相同。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Event {
    pub id: String,
    pub pubkey: String,
    pub created_at: u64,
    pub kind: u32,
    pub tags: Vec<Vec<String>>,
    pub content: String,
    pub sig: String,
}

impl UnsignedEvent {
    /// NIP-01：`sha256(JSON([0, pubkey, created_at, kind, tags, content]))`。
    /// serde_json 的跳脫規則與 `JSON.stringify` 相同（控制字元 `\uXXXX` 小寫、`/` 不跳脫）。
    pub fn id(&self) -> String {
        let serialized = serde_json::to_string(&(
            0,
            &self.pubkey,
            self.created_at,
            self.kind,
            &self.tags,
            &self.content,
        ))
        .expect("一定序列化得出來");
        hex::encode(Sha256::digest(serialized.as_bytes()))
    }

    /// 用 `sk` 簽；`pubkey` 會換成 `sk` 的公鑰。
    pub fn sign<R: RngCore + CryptoRng>(self, sk: &SecretKey, rng: &mut R) -> Event {
        let mut aux = [0u8; 32];
        rng.fill_bytes(&mut aux);
        self.sign_with_aux(sk, &aux)
    }

    /// 指定 BIP-340 輔助亂數簽（測試向量用；平常用 [`UnsignedEvent::sign`]）。
    pub fn sign_with_aux(mut self, sk: &SecretKey, aux: &[u8; 32]) -> Event {
        self.pubkey = sk.public_key().to_hex();
        let id = self.id();
        let id_bytes = hex::decode(&id).expect("自己算的 id");
        let sig: Signature = sk
            .signing_key()
            .sign_raw(&id_bytes, aux)
            .expect("32 位元組訊息一定簽得出來");
        Event {
            id,
            pubkey: self.pubkey,
            created_at: self.created_at,
            kind: self.kind,
            tags: self.tags,
            content: self.content,
            sig: hex::encode(sig.to_bytes()),
        }
    }
}

impl Event {
    pub fn unsigned(&self) -> UnsignedEvent {
        UnsignedEvent {
            pubkey: self.pubkey.clone(),
            created_at: self.created_at,
            kind: self.kind,
            tags: self.tags.clone(),
            content: self.content.clone(),
        }
    }

    /// id 與內容相符、簽章由 `pubkey` 簽。
    pub fn verify(&self) -> Result<(), Error> {
        if self.unsigned().id() != self.id {
            return Err(Error::IdMismatch);
        }
        let pk = PublicKey::from_hex(&self.pubkey)?;
        let sig_bytes = hex::decode(&self.sig).map_err(|_| Error::InvalidSignature)?;
        let sig = Signature::try_from(sig_bytes.as_slice()).map_err(|_| Error::InvalidSignature)?;
        let id_bytes = hex::decode(&self.id).map_err(|_| Error::InvalidHex)?;
        pk.verifying_key()
            .verify_raw(&id_bytes, &sig)
            .map_err(|_| Error::InvalidSignature)
    }

    pub fn from_json(s: &str) -> Result<Self, Error> {
        serde_json::from_str(s).map_err(|e| Error::Json(e.to_string()))
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("一定序列化得出來")
    }
}
