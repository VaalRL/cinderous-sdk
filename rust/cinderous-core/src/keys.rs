//! 金鑰與 NIP-19（`nsec`／`npub`）。

use bech32::{Bech32, Hrp};
use k256::schnorr::{SigningKey, VerifyingKey};
use rand_core::{CryptoRng, RngCore};

use crate::Error;

/// 私鑰（32 位元組，`1..n-1`）。`Debug` 不印出內容。
#[derive(Clone)]
pub struct SecretKey {
    pub(crate) inner: k256::SecretKey,
}

impl std::fmt::Debug for SecretKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SecretKey(…)")
    }
}

/// x-only 公鑰（BIP-340，32 位元組）。
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct PublicKey {
    pub(crate) bytes: [u8; 32],
}

impl std::fmt::Debug for PublicKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "PublicKey({})", self.to_hex())
    }
}

impl SecretKey {
    pub fn generate<R: RngCore + CryptoRng>(rng: &mut R) -> Self {
        Self {
            inner: k256::SecretKey::random(rng),
        }
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Error> {
        if bytes.len() != 32 {
            return Err(Error::InvalidSecretKey);
        }
        k256::SecretKey::from_slice(bytes)
            .map(|inner| Self { inner })
            .map_err(|_| Error::InvalidSecretKey)
    }

    pub fn from_hex(hex_str: &str) -> Result<Self, Error> {
        Self::from_bytes(&hex::decode(hex_str).map_err(|_| Error::InvalidHex)?)
    }

    pub fn to_bytes(&self) -> [u8; 32] {
        self.inner.to_bytes().into()
    }

    pub fn public_key(&self) -> PublicKey {
        let signing = self.signing_key();
        PublicKey {
            bytes: signing.verifying_key().to_bytes().into(),
        }
    }

    pub(crate) fn signing_key(&self) -> SigningKey {
        SigningKey::from_bytes(&self.to_bytes()).expect("合法的私鑰一定能做 BIP-340 金鑰")
    }

    pub fn to_nsec(&self) -> String {
        bech32::encode::<Bech32>(Hrp::parse_unchecked("nsec"), &self.to_bytes())
            .expect("32 位元組一定編得出來")
    }

    pub fn from_nsec(s: &str) -> Result<Self, Error> {
        let (hrp, data) = bech32::decode(s).map_err(|_| Error::InvalidBech32)?;
        if hrp.as_str() != "nsec" {
            return Err(Error::InvalidBech32);
        }
        Self::from_bytes(&data)
    }
}

impl PublicKey {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Error> {
        VerifyingKey::from_bytes(bytes).map_err(|_| Error::InvalidPublicKey)?;
        let mut out = [0u8; 32];
        out.copy_from_slice(bytes);
        Ok(Self { bytes: out })
    }

    pub fn from_hex(hex_str: &str) -> Result<Self, Error> {
        Self::from_bytes(&hex::decode(hex_str).map_err(|_| Error::InvalidHex)?)
    }

    pub fn to_hex(&self) -> String {
        hex::encode(self.bytes)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.bytes
    }

    pub(crate) fn verifying_key(&self) -> VerifyingKey {
        VerifyingKey::from_bytes(&self.bytes).expect("建立時已驗過")
    }

    pub fn to_npub(&self) -> String {
        bech32::encode::<Bech32>(Hrp::parse_unchecked("npub"), &self.bytes)
            .expect("32 位元組一定編得出來")
    }

    pub fn from_npub(s: &str) -> Result<Self, Error> {
        let (hrp, data) = bech32::decode(s).map_err(|_| Error::InvalidBech32)?;
        if hrp.as_str() != "npub" {
            return Err(Error::InvalidBech32);
        }
        Self::from_bytes(&data)
    }
}
