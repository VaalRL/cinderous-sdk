//! NIP-44 v2：對話金鑰、訊息金鑰、補齊長度、加解密（以官方 `nip44.vectors.json` 驗證）。

use base64::{Engine, engine::general_purpose::STANDARD as B64};
use chacha20::ChaCha20;
use chacha20::cipher::{KeyIvInit, StreamCipher};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand_core::{CryptoRng, RngCore};
use sha2::Sha256;
use subtle::ConstantTimeEq;

use crate::{Error, PublicKey, SecretKey};

const SALT: &[u8] = b"nip44-v2";
const MIN_PLAINTEXT: usize = 1;
const MAX_PLAINTEXT: usize = 65_535;

/// 對話金鑰＝`HKDF-extract(salt="nip44-v2", ECDH(sk, pk) 的 x 座標)`。
pub fn conversation_key(sk: &SecretKey, pk: &PublicKey) -> [u8; 32] {
    // x-only 公鑰取偶數 y（BIP-340 慣例）
    let mut sec1 = [0u8; 33];
    sec1[0] = 0x02;
    sec1[1..].copy_from_slice(pk.as_bytes());
    let point = k256::PublicKey::from_sec1_bytes(&sec1).expect("PublicKey 建立時已驗過");
    let shared =
        k256::elliptic_curve::ecdh::diffie_hellman(sk.inner.to_nonzero_scalar(), point.as_affine());
    let (prk, _) = Hkdf::<Sha256>::extract(Some(SALT), shared.raw_secret_bytes());
    let mut out = [0u8; 32];
    out.copy_from_slice(&prk);
    out
}

/// 由對話金鑰與 nonce 導出 (chacha_key, chacha_nonce, hmac_key)。
pub fn message_keys(
    conversation_key: &[u8; 32],
    nonce: &[u8; 32],
) -> ([u8; 32], [u8; 12], [u8; 32]) {
    let hk = Hkdf::<Sha256>::from_prk(conversation_key).expect("32 位元組 PRK");
    let mut okm = [0u8; 76];
    hk.expand(nonce, &mut okm).expect("76 位元組在上限內");
    let mut key = [0u8; 32];
    let mut iv = [0u8; 12];
    let mut mac = [0u8; 32];
    key.copy_from_slice(&okm[0..32]);
    iv.copy_from_slice(&okm[32..44]);
    mac.copy_from_slice(&okm[44..76]);
    (key, iv, mac)
}

/// 補齊後的長度（不含前面 2 位元組的長度欄位）。
pub fn calc_padded_len(len: usize) -> usize {
    if len <= 32 {
        return 32;
    }
    let next_power = 1usize << (usize::BITS - (len - 1).leading_zeros());
    let chunk = if next_power <= 256 {
        32
    } else {
        next_power / 8
    };
    chunk * ((len - 1) / chunk + 1)
}

fn hmac_aad(key: &[u8; 32], nonce: &[u8; 32], ciphertext: &[u8]) -> [u8; 32] {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("任意長度金鑰");
    mac.update(nonce);
    mac.update(ciphertext);
    mac.finalize().into_bytes().into()
}

/// 指定 nonce 加密（測試向量用；平常用 [`encrypt`]）。
pub fn encrypt_with_nonce(
    plaintext: &str,
    conversation_key: &[u8; 32],
    nonce: &[u8; 32],
) -> Result<String, Error> {
    let bytes = plaintext.as_bytes();
    if bytes.len() < MIN_PLAINTEXT || bytes.len() > MAX_PLAINTEXT {
        return Err(Error::Nip44("明文長度不合法"));
    }
    let (key, iv, hmac_key) = message_keys(conversation_key, nonce);
    let mut padded = vec![0u8; 2 + calc_padded_len(bytes.len())];
    padded[0..2].copy_from_slice(&(bytes.len() as u16).to_be_bytes());
    padded[2..2 + bytes.len()].copy_from_slice(bytes);
    ChaCha20::new(&key.into(), &iv.into()).apply_keystream(&mut padded);
    let mac = hmac_aad(&hmac_key, nonce, &padded);
    let mut out = Vec::with_capacity(1 + 32 + padded.len() + 32);
    out.push(2);
    out.extend_from_slice(nonce);
    out.extend_from_slice(&padded);
    out.extend_from_slice(&mac);
    Ok(B64.encode(out))
}

/// 隨機 nonce 加密。
pub fn encrypt<R: RngCore + CryptoRng>(
    plaintext: &str,
    conversation_key: &[u8; 32],
    rng: &mut R,
) -> Result<String, Error> {
    let mut nonce = [0u8; 32];
    rng.fill_bytes(&mut nonce);
    encrypt_with_nonce(plaintext, conversation_key, &nonce)
}

/// 解密；MAC 不符、長度或補齊不合法一律拋。
pub fn decrypt(payload: &str, conversation_key: &[u8; 32]) -> Result<String, Error> {
    if payload.is_empty() || payload.starts_with('#') {
        return Err(Error::Nip44("不支援的版本"));
    }
    if payload.len() < 132 || payload.len() > 87_472 {
        return Err(Error::Nip44("payload 長度不合法"));
    }
    let data = B64
        .decode(payload)
        .map_err(|_| Error::Nip44("base64 不合法"))?;
    if data.len() < 99 || data.len() > 65_603 {
        return Err(Error::Nip44("資料長度不合法"));
    }
    if data[0] != 2 {
        return Err(Error::Nip44("不支援的版本"));
    }
    let mut nonce = [0u8; 32];
    nonce.copy_from_slice(&data[1..33]);
    let (ciphertext, mac) = data[33..].split_at(data.len() - 33 - 32);
    let (key, iv, hmac_key) = message_keys(conversation_key, &nonce);
    let expected = hmac_aad(&hmac_key, &nonce, ciphertext);
    if expected.ct_eq(mac).unwrap_u8() != 1 {
        return Err(Error::Nip44("MAC 驗證失敗"));
    }
    let mut padded = ciphertext.to_vec();
    ChaCha20::new(&key.into(), &iv.into()).apply_keystream(&mut padded);
    let len = u16::from_be_bytes([padded[0], padded[1]]) as usize;
    if len < MIN_PLAINTEXT || padded.len() != 2 + calc_padded_len(len) {
        return Err(Error::Nip44("補齊不合法"));
    }
    String::from_utf8(padded[2..2 + len].to_vec()).map_err(|_| Error::Nip44("明文不是 UTF-8"))
}
