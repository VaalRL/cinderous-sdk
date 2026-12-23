//! 以 TypeScript 產生的向量逐位元組驗證（SDK ADR 0146、0150）。
use cinderous_core::nip44;
use cinderous_core::nip59::{self, WrapSpec};
use cinderous_core::{Error, Event, PublicKey, SecretKey, UnsignedEvent};
use rand_core::OsRng;
use serde_json::Value;

const NIP44: &str = include_str!("../../../tests/fixtures/nip44.vectors.json");
const CORE: &str = include_str!("../../../tests/fixtures/core-v1.vectors.json");

fn hex32(v: &Value) -> [u8; 32] {
    let mut out = [0u8; 32];
    out.copy_from_slice(&hex::decode(v.as_str().unwrap()).unwrap());
    out
}

#[test]
fn nip44_conversation_key() {
    let v: Value = serde_json::from_str(NIP44).unwrap();
    for c in v["v2"]["valid"]["get_conversation_key"].as_array().unwrap() {
        let sk = SecretKey::from_hex(c["sec1"].as_str().unwrap()).unwrap();
        let pk = PublicKey::from_hex(c["pub2"].as_str().unwrap()).unwrap();
        assert_eq!(
            hex::encode(nip44::conversation_key(&sk, &pk)),
            c["conversation_key"].as_str().unwrap()
        );
    }
    for c in v["v2"]["invalid"]["get_conversation_key"]
        .as_array()
        .unwrap()
    {
        let bad = SecretKey::from_hex(c["sec1"].as_str().unwrap()).is_err()
            || PublicKey::from_hex(c["pub2"].as_str().unwrap()).is_err();
        assert!(bad, "{}", c["note"]);
    }
}

#[test]
fn nip44_message_keys_and_padding() {
    let v: Value = serde_json::from_str(NIP44).unwrap();
    let mk = &v["v2"]["valid"]["get_message_keys"];
    let ck = hex32(&mk["conversation_key"]);
    for k in mk["keys"].as_array().unwrap() {
        let (key, iv, mac) = nip44::message_keys(&ck, &hex32(&k["nonce"]));
        assert_eq!(hex::encode(key), k["chacha_key"].as_str().unwrap());
        assert_eq!(hex::encode(iv), k["chacha_nonce"].as_str().unwrap());
        assert_eq!(hex::encode(mac), k["hmac_key"].as_str().unwrap());
    }
    for p in v["v2"]["valid"]["calc_padded_len"].as_array().unwrap() {
        assert_eq!(
            nip44::calc_padded_len(p[0].as_u64().unwrap() as usize),
            p[1].as_u64().unwrap() as usize
        );
    }
}

#[test]
fn nip44_encrypt_decrypt() {
    let v: Value = serde_json::from_str(NIP44).unwrap();
    for c in v["v2"]["valid"]["encrypt_decrypt"].as_array().unwrap() {
        let sk1 = SecretKey::from_hex(c["sec1"].as_str().unwrap()).unwrap();
        let sk2 = SecretKey::from_hex(c["sec2"].as_str().unwrap()).unwrap();
        let ck = nip44::conversation_key(&sk1, &sk2.public_key());
        assert_eq!(hex::encode(ck), c["conversation_key"].as_str().unwrap());
        let pt = c["plaintext"].as_str().unwrap();
        let payload = nip44::encrypt_with_nonce(pt, &ck, &hex32(&c["nonce"])).unwrap();
        assert_eq!(payload, c["payload"].as_str().unwrap());
        assert_eq!(nip44::decrypt(&payload, &ck).unwrap(), pt);
    }
    for c in v["v2"]["valid"]["encrypt_decrypt_long_msg"]
        .as_array()
        .unwrap()
    {
        let ck = hex32(&c["conversation_key"]);
        let pt = c["pattern"]
            .as_str()
            .unwrap()
            .repeat(c["repeat"].as_u64().unwrap() as usize);
        let payload = nip44::encrypt_with_nonce(&pt, &ck, &hex32(&c["nonce"])).unwrap();
        use sha2::Digest;
        assert_eq!(
            hex::encode(sha2::Sha256::digest(payload.as_bytes())),
            c["payload_sha256"].as_str().unwrap()
        );
        assert_eq!(nip44::decrypt(&payload, &ck).unwrap(), pt);
    }
    for c in v["v2"]["invalid"]["decrypt"].as_array().unwrap() {
        let ck = hex32(&c["conversation_key"]);
        assert!(
            nip44::decrypt(c["payload"].as_str().unwrap(), &ck).is_err(),
            "{}",
            c["note"]
        );
    }
    for len in v["v2"]["invalid"]["encrypt_msg_lengths"]
        .as_array()
        .unwrap()
    {
        let pt = "a".repeat(len.as_u64().unwrap() as usize);
        assert!(nip44::encrypt_with_nonce(&pt, &[1u8; 32], &[2u8; 32]).is_err());
    }
}

#[test]
fn keys_match_typescript() {
    let v: Value = serde_json::from_str(CORE).unwrap();
    for k in v["keys"].as_array().unwrap() {
        let sk = SecretKey::from_hex(k["sk"].as_str().unwrap()).unwrap();
        let pk = sk.public_key();
        assert_eq!(pk.to_hex(), k["pubkey"].as_str().unwrap());
        assert_eq!(sk.to_nsec(), k["nsec"].as_str().unwrap());
        assert_eq!(pk.to_npub(), k["npub"].as_str().unwrap());
        assert_eq!(
            SecretKey::from_nsec(&sk.to_nsec()).unwrap().to_bytes(),
            sk.to_bytes()
        );
        assert_eq!(PublicKey::from_npub(&pk.to_npub()).unwrap(), pk);
    }
    assert!(
        SecretKey::from_nsec(
            &SecretKey::from_hex(v["keys"][0]["sk"].as_str().unwrap())
                .unwrap()
                .public_key()
                .to_npub()
        )
        .is_err()
    );
    assert!(SecretKey::from_hex(&"00".repeat(32)).is_err());
}

#[test]
fn event_id_and_signature_match_typescript() {
    let v: Value = serde_json::from_str(CORE).unwrap();
    for e in v["events"].as_array().unwrap() {
        let sk = SecretKey::from_hex(e["sk"].as_str().unwrap()).unwrap();
        let unsigned: UnsignedEvent = serde_json::from_value(e["unsigned"].clone()).unwrap();
        assert_eq!(
            unsigned.id(),
            e["id"].as_str().unwrap(),
            "content {:?}",
            unsigned.content
        );
        let signed = unsigned.sign_with_aux(&sk, &[0u8; 32]);
        assert_eq!(signed.sig, e["sigAuxZero"].as_str().unwrap());
        signed.verify().unwrap();
        let mut tampered = signed.clone();
        tampered.content.push('!');
        assert_eq!(tampered.verify(), Err(Error::IdMismatch));
    }
}

#[test]
fn opens_typescript_gift_wraps() {
    let v: Value = serde_json::from_str(CORE).unwrap();
    for w in v["nip59"].as_array().unwrap() {
        let sk = SecretKey::from_hex(w["recipientSk"].as_str().unwrap()).unwrap();
        let wrap: Event = serde_json::from_value(w["wrap"].clone()).unwrap();
        wrap.verify().unwrap();
        let opened = nip59::open_wrap(&wrap, &sk).unwrap();
        assert_eq!(opened.sender, w["sender"].as_str().unwrap());
        assert_eq!(serde_json::to_value(&opened.rumor).unwrap(), w["rumor"]);
        assert_eq!(
            serde_json::to_value(&opened.seal_tags).unwrap(),
            w["sealTags"]
        );
        // 別人的私鑰拆不開
        assert!(nip59::open_wrap(&wrap, &SecretKey::generate(&mut OsRng)).is_err());
        // 混合式一律拒絕（fail-closed）
        let mut pq = wrap.clone();
        pq.tags.push(vec!["pqct".into(), "AAAA".into()]);
        assert!(nip59::open_wrap(&pq, &sk).is_err());
    }
}

#[test]
fn gift_wrap_round_trip() {
    let sender = SecretKey::generate(&mut OsRng);
    let recipient = SecretKey::generate(&mut OsRng);
    let rumor = UnsignedEvent {
        pubkey: String::new(),
        created_at: 1_800_000_000,
        kind: 14,
        tags: vec![],
        content: "嗨 🔥".into(),
    };
    let spec = WrapSpec {
        kind: 1059,
        tags: vec![vec!["p".into(), recipient.public_key().to_hex()]],
        created_at: None,
    };
    let wrap = nip59::seal_and_wrap(
        rumor,
        &sender,
        &recipient.public_key(),
        &spec,
        vec![],
        &mut OsRng,
    )
    .unwrap();
    assert!(
        wrap.created_at <= 1_800_000_000
            && wrap.created_at > 1_800_000_000 - nip59::TIMESTAMP_JITTER_SECONDS
    );
    assert_ne!(wrap.pubkey, sender.public_key().to_hex());
    let opened = nip59::open_wrap(&wrap, &recipient).unwrap();
    assert_eq!(opened.sender, sender.public_key().to_hex());
    assert_eq!(opened.rumor.content, "嗨 🔥");
}
