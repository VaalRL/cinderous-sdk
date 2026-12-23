//! NIP-59 禮物包（純古典）：rumor → seal（kind 13，寄件人簽）→ 外層 wrap（一次性金鑰簽）。
//!
//! 與 TypeScript `sealAndWrap`／`openWrap` 相同的檢查：seal 簽章、seal kind 13、rumor 作者＝seal 簽章者、rumor id 與內容相符。
//! 後量子混合式（外層帶 `pqct`，SDK ADR 0010／Cinderous ADR-0365）**還沒做**：遇到一律拒絕（fail-closed，不退回古典）。

use rand_core::{CryptoRng, RngCore};
use serde::{Deserialize, Serialize};

use crate::nip44;
use crate::{Error, Event, PublicKey, SecretKey, UnsignedEvent};

pub const KIND_SEAL: u32 = 13;
/// 外層與 seal 的時間戳隨機提前最多兩天（與 TypeScript `TIMESTAMP_JITTER_SECONDS` 相同）
pub const TIMESTAMP_JITTER_SECONDS: u64 = 2 * 86_400;
/// 混合式封裝的外層標籤名
pub const PQ_CT_TAG: &str = "pqct";

/// 未簽的內層訊息（帶 id）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rumor {
    pub id: String,
    pub pubkey: String,
    pub created_at: u64,
    pub kind: u32,
    pub tags: Vec<Vec<String>>,
    pub content: String,
}

/// 外層的 kind、標籤、時間戳（省略＝隨機提前）。
#[derive(Clone, Debug)]
pub struct WrapSpec {
    pub kind: u32,
    pub tags: Vec<Vec<String>>,
    pub created_at: Option<u64>,
}

/// 拆開的結果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Opened {
    pub sender: String,
    pub rumor: Rumor,
    pub seal_tags: Vec<Vec<String>>,
}

fn jittered<R: RngCore>(now: u64, rng: &mut R) -> u64 {
    now.saturating_sub(rng.next_u64() % TIMESTAMP_JITTER_SECONDS)
}

/// 封裝。`rumor.pubkey` 會換成寄件人的公鑰。
pub fn seal_and_wrap<R: RngCore + CryptoRng>(
    mut rumor: UnsignedEvent,
    sender: &SecretKey,
    recipient: &PublicKey,
    wrap: &WrapSpec,
    seal_tags: Vec<Vec<String>>,
    rng: &mut R,
) -> Result<Event, Error> {
    rumor.pubkey = sender.public_key().to_hex();
    let id = rumor.id();
    let rumor = Rumor {
        id,
        pubkey: rumor.pubkey,
        created_at: rumor.created_at,
        kind: rumor.kind,
        tags: rumor.tags,
        content: rumor.content,
    };
    let rumor_json = serde_json::to_string(&rumor).expect("一定序列化得出來");

    let seal_key = nip44::conversation_key(sender, recipient);
    let seal = UnsignedEvent {
        pubkey: String::new(),
        created_at: jittered(rumor.created_at, rng),
        kind: KIND_SEAL,
        tags: seal_tags,
        content: nip44::encrypt(&rumor_json, &seal_key, rng)?,
    }
    .sign(sender, rng);

    let wrap_sk = SecretKey::generate(rng);
    let wrap_key = nip44::conversation_key(&wrap_sk, recipient);
    Ok(UnsignedEvent {
        pubkey: String::new(),
        created_at: wrap
            .created_at
            .unwrap_or_else(|| jittered(rumor.created_at, rng)),
        kind: wrap.kind,
        tags: wrap.tags.clone(),
        content: nip44::encrypt(&seal.to_json(), &wrap_key, rng)?,
    }
    .sign(&wrap_sk, rng))
}

/// 拆封並驗證寄件人真實性。
pub fn open_wrap(wrap: &Event, recipient: &SecretKey) -> Result<Opened, Error> {
    if wrap
        .tags
        .iter()
        .any(|t| t.first().map(String::as_str) == Some(PQ_CT_TAG))
    {
        return Err(Error::Nip59("混合式封裝（pqct）尚未支援"));
    }
    let wrap_pk = PublicKey::from_hex(&wrap.pubkey)?;
    let seal_json = nip44::decrypt(&wrap.content, &nip44::conversation_key(recipient, &wrap_pk))?;
    let seal = Event::from_json(&seal_json)?;
    seal.verify().map_err(|_| Error::Nip59("seal 簽章無效"))?;
    if seal.kind != KIND_SEAL {
        return Err(Error::Nip59("seal 的 kind 不是 13"));
    }
    let seal_pk = PublicKey::from_hex(&seal.pubkey)?;
    let rumor_json = nip44::decrypt(&seal.content, &nip44::conversation_key(recipient, &seal_pk))?;
    let rumor: Rumor = serde_json::from_str(&rumor_json).map_err(|e| Error::Json(e.to_string()))?;
    if rumor.pubkey != seal.pubkey {
        return Err(Error::Nip59("寄件人不一致，可能為偽造"));
    }
    let unsigned = UnsignedEvent {
        pubkey: rumor.pubkey.clone(),
        created_at: rumor.created_at,
        kind: rumor.kind,
        tags: rumor.tags.clone(),
        content: rumor.content.clone(),
    };
    if unsigned.id() != rumor.id {
        return Err(Error::Nip59("rumor id 與內容不符"));
    }
    Ok(Opened {
        sender: seal.pubkey,
        rumor,
        seal_tags: seal.tags,
    })
}
