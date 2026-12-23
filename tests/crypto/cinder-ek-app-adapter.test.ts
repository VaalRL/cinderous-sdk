// CinderEkKeyring 給 Cinderous App 轉接用的補強（SDK ADR 0151；Cinderous ADR-0434）。
import { describe, expect, it } from 'vitest';

import { CinderEkKeyring } from '../../src/crypto/cinder-ek.js';
import { CRYPTO_ENGINES_TAG } from '../../src/crypto/presets.js';
import { Identity } from '../../src/identity.js';
import { ekHintOf, getPublicKey, nsecEncode, generateSecretKey } from '../../src/protocol/index.js';

const DAY = 86_400_000;

function clock(start = 1_800_000_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

const rumor = (content: string) => ({
  kind: 14,
  created_at: 1_800_000_000,
  tags: [],
  content,
});

describe('指定宣告的引擎', () => {
  it("預設宣告 cinder-ek 與 double-ratchet；engines: ['cinder-ek'] 只宣告 cinder-ek", () => {
    const id = Identity.generate();
    const tagOf = (ring: CinderEkKeyring) => ring.buildAnnounce().tags.find((t) => t[0] === CRYPTO_ENGINES_TAG);
    expect(tagOf(CinderEkKeyring.create(id))).toEqual([CRYPTO_ENGINES_TAG, 'cinder-ek', 'double-ratchet']);
    expect(tagOf(CinderEkKeyring.create(id, { engines: ['cinder-ek'] }))).toEqual([CRYPTO_ENGINES_TAG, 'cinder-ek']);
  });

  it('從狀態還原也照選項宣告', () => {
    const id = Identity.generate();
    const state = CinderEkKeyring.create(id).exportState();
    const ring = CinderEkKeyring.fromState(id, state, {
      engines: ['cinder-ek'],
    });
    expect(ring.buildAnnounce().tags).toEqual([[CRYPTO_ENGINES_TAG, 'cinder-ek']]);
  });
});

describe('匯出與加入 EK（自己的其他裝置）', () => {
  it('exportEkKeys 匯出 nsec／pk／at／pq；另一台 addKeys 後解得開封給這把 EK 的訊息', () => {
    const time = clock();
    const bob = Identity.generate();
    const phone = CinderEkKeyring.create(bob, { now: time.now });
    const laptop = CinderEkKeyring.create(bob, { now: time.now });
    const alice = CinderEkKeyring.create(Identity.generate(), {
      now: time.now,
    });
    const keys = phone.exportEkKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0]!.pk).toBe(phone.currentPublicKey);
    expect(keys[0]!.nsec.startsWith('nsec1')).toBe(true);
    expect(keys[0]!.pq).toBeTruthy();
    const wrap = alice.seal(rumor('給手機的 EK'), bob.pubkey, phone.buildAnnounce(), { kind: 1059, tags: [] });
    expect(() => laptop.open(wrap)).toThrow();
    expect(laptop.addKeys(keys)).toBe(true);
    expect(laptop.open(wrap)).toMatchObject({ via: 'ek' });
    // 再加一次：沒有變動
    expect(laptop.addKeys(keys)).toBe(false);
  });

  it('ADR-0403：已有同一把但沒種子時補上種子；沒種子的那份不會把有種子的洗掉', () => {
    const time = clock();
    const bob = Identity.generate();
    const source = CinderEkKeyring.create(bob, { now: time.now });
    const [withSeed] = source.exportEkKeys();
    const { pq: _pq, ...noSeed } = withSeed!;
    const ring = CinderEkKeyring.create(bob, {
      now: time.now,
      postQuantum: false,
    });
    expect(ring.addKeys([noSeed])).toBe(true);
    expect(ring.exportEkKeys().find((k) => k.pk === withSeed!.pk)!.pq).toBeUndefined();
    expect(ring.addKeys([withSeed!])).toBe(true);
    expect(ring.exportEkKeys().find((k) => k.pk === withSeed!.pk)!.pq).toBe(withSeed!.pq);
    expect(ring.addKeys([noSeed])).toBe(false);
    expect(ring.exportEkKeys().find((k) => k.pk === withSeed!.pk)!.pq).toBe(withSeed!.pq);
  });

  it('壞資料整批拒絕、什麼都不改：公鑰不符、nsec 亂碼、種子壞掉', () => {
    const bob = Identity.generate();
    const ring = CinderEkKeyring.create(bob);
    const before = ring.exportState();
    const sk = generateSecretKey();
    const good = { nsec: nsecEncode(sk), pk: getPublicKey(sk), at: Date.now() };
    expect(() => ring.addKeys([good, { ...good, pk: getPublicKey(generateSecretKey()) }])).toThrow();
    expect(() => ring.addKeys([good, { ...good, nsec: 'nsec1garbage' }])).toThrow();
    expect(() => ring.addKeys([good, { ...good, pq: 'AAAA' }])).toThrow();
    expect(ring.exportState()).toBe(before);
  });

  it('加入後照寬限期修剪：被取代超過寬限期（7 天）的舊把不會被加回來', () => {
    const time = clock();
    const bob = Identity.generate();
    const other = CinderEkKeyring.create(bob, {
      now: time.now,
      postQuantum: false,
    });
    time.advance(8 * DAY);
    other.rotateIfDue(); // 第二把在第 8 天生成，第一把從這時起算寬限期
    const [k0, k1] = other.exportEkKeys().sort((a, b) => a.at - b.at);
    time.advance(10 * DAY);
    const ring = CinderEkKeyring.create(bob, {
      now: time.now,
      postQuantum: false,
    });
    expect(ring.addKeys([k0!, k1!])).toBe(true);
    // k0 被 k1 取代已 10 天 ⇒ 修剪；k1 剛被本機這把取代 ⇒ 保留
    expect(
      ring
        .exportEkKeys()
        .map((k) => k.pk)
        .sort(),
    ).toEqual([k1!.pk, ring.currentPublicKey].sort());
  });
});

describe('空金鑰環與舊釘選', () => {
  it('keys: [] 可以還原：沒有 EK、不輪替出新的、seal 不夾 EK hint、open 退回身分金鑰；釘選照樣保留', () => {
    const time = clock();
    const bob = Identity.generate();
    const alice = Identity.generate();
    const aliceRing = CinderEkKeyring.create(alice, { now: time.now });
    const peer = Identity.generate().pubkey;
    const ring = CinderEkKeyring.fromState(
      bob,
      JSON.stringify({
        v: 1,
        keys: [],
        pins: { [peer]: { scheme: 'ek-v1', at: 5 } },
        seen: {},
      }),
      { now: time.now },
    );
    expect(ring.hasKeys).toBe(false);
    expect(ring.exportEkKeys()).toEqual([]);
    time.advance(30 * DAY);
    expect(ring.rotateIfDue()).toBe(false);
    expect(ring.hasKeys).toBe(false);
    expect(() => ring.buildAnnounce()).toThrow();
    expect(() => ring.currentPublicKey).toThrow();
    const wrap = ring.seal(rumor('退場後'), alice.pubkey, aliceRing.buildAnnounce(), { kind: 1059, tags: [] });
    const opened = aliceRing.open(wrap);
    expect(opened.rumor.content).toBe('退場後');
    expect(ekHintOf(opened.rumor.tags)).toBeUndefined();
    const fromAlice = aliceRing.seal(rumor('嗨'), bob.pubkey, undefined, {
      kind: 1059,
      tags: [],
    });
    expect(ring.open(fromAlice)).toMatchObject({ via: 'identity' });
    expect(JSON.parse(ring.exportState()).pins[peer]).toEqual({
      scheme: 'ek-v1',
      at: 5,
    });
  });

  it('舊的布林釘選 true 讀成 { scheme: ek-v1, at: 0 }（Cinderous ADR-0302）', () => {
    const bob = Identity.generate();
    const base = JSON.parse(CinderEkKeyring.create(bob).exportState());
    const peer = Identity.generate().pubkey;
    const ring = CinderEkKeyring.fromState(bob, JSON.stringify({ ...base, pins: { [peer]: true } }));
    expect(JSON.parse(ring.exportState()).pins[peer]).toEqual({
      scheme: 'ek-v1',
      at: 0,
    });
    expect(() => CinderEkKeyring.fromState(bob, JSON.stringify({ ...base, pins: { [peer]: false } }))).toThrow();
  });
});

describe('手動換鑰與只修剪（SDK ADR 0152）', () => {
  it('rotate() 不管到期沒都換一把；舊的留到寬限期滿仍解得開', () => {
    const time = clock();
    const bob = Identity.generate();
    const alice = CinderEkKeyring.create(Identity.generate(), { now: time.now });
    const ring = CinderEkKeyring.create(bob, { now: time.now });
    const first = ring.currentPublicKey;
    const wrap = alice.seal(rumor('舊 EK'), bob.pubkey, ring.buildAnnounce(), { kind: 1059, tags: [] });
    time.advance(DAY);
    ring.rotate();
    expect(ring.currentPublicKey).not.toBe(first);
    expect(ring.exportEkKeys()).toHaveLength(2);
    expect(ring.open(wrap)).toMatchObject({ via: 'ek' });
    time.advance(8 * DAY);
    expect(ring.prune()).toBe(true);
    expect(ring.exportEkKeys().map((k) => k.pk)).toEqual([ring.currentPublicKey]);
    expect(ring.prune()).toBe(false);
  });

  it('空金鑰環 rotate() ＝重新啟用：生第一把', () => {
    const bob = Identity.generate();
    const ring = CinderEkKeyring.fromState(bob, JSON.stringify({ v: 1, keys: [], pins: {}, seen: {} }));
    ring.rotate();
    expect(ring.hasKeys).toBe(true);
    expect(ring.buildAnnounce().pubkey).toBe(bob.pubkey);
  });
});
