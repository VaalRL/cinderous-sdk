// Cinder EK 金鑰環（SDK ADR 0010 §1）：Cinderous 的 EK 純函式（`protocol/subkey`）之上，
// 補「持有金鑰、到期輪替、刪掉過期私鑰、封裝給對方的 EK、防降級」這一層。
//
// - EK 是**傳輸金鑰**：隨機生成、不從 nsec 導出；舊 EK 過了寬限期就刪 ⇒ 事後 nsec 失竊也解不開側錄的密文。
// - 狀態（EK 私鑰、後量子種子、對方的釘選）由 `exportState` 交給 App 自己加密保存；這裡不碰儲存。
// - 🔴 後量子只保護加密，簽章仍是 secp256k1：不得對外稱「量子安全」（Cinderous ADR-0306 D2.2）。
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

import type { Identity } from '../identity.js';
import { engineCapabilityTag, SUPPORTED_ENGINES } from './presets.js';
import type { CryptoEngineType } from './types.js';
import type { EkKey } from '../protocol/ek-envelope.js';
import type { NostrEvent } from '../protocol/event.js';
import {
  decodePqPublicKey,
  encodePqPublicKey,
  encodePqSeed,
  generatePqSeed,
  pqKeyFromStored,
  type PqKeyPair,
} from '../protocol/hybrid-kem.js';
import { getPublicKey, nsecDecode, nsecEncode } from '../protocol/keys.js';
import type { Opened, Recipient, RecipientKey, RumorInput, WrapSpec } from '../protocol/nip59.js';
import {
  EK_ANNOUNCE_KIND,
  ekAnnounceContent,
  FS_CAPABILITY,
  FS_CAPABILITY_PQ,
  FS_GRACE_MS,
  FS_ROTATE_INTERVAL_MS,
  type FsPin,
  generateEncryptionKey,
  openWrapWithEks,
  pinAfterDeclare,
  pinIsDowngraded,
  pruneFsKeys,
  readEkAnnounce,
  readPin,
  type StoredFsPin,
  shouldRotateFs,
  withEkHint,
} from '../protocol/subkey.js';

/** 對方的加密等級比先前釘選的弱（或公告不見了）：可能有人在中間把它剝掉（PRD 3.4）。 */
export class SecurityDowngradeError extends Error {
  override readonly name = 'SecurityDowngradeError';

  constructor(
    readonly peer: string,
    /** 先前見過的最強機制 */
    readonly pinned: string,
    /** 這次看到的機制；`undefined`＝公告不見了 */
    readonly declared: string | undefined,
  ) {
    super(`對方的加密等級從 ${pinned} 變成 ${declared ?? '沒有公告'}：可能遭遇降級攻擊，已拒絕送出`);
  }
}

/**
 * 釘選過的對方改發了我們不認得的新版 EK 公告（ADR 0010 §5，安全審查 #9）。
 * 對方是升級不是被攻擊，但我們讀不懂，只能退回身分金鑰、失去前向保密 ⇒ 不默默退回，請 App 提示更新 SDK。
 */
export class PeerUpgradedError extends Error {
  override readonly name = 'PeerUpgradedError';

  constructor(
    readonly peer: string,
    readonly version: number,
  ) {
    super(`對方的 EK 公告是新版（v${version}），這個版本的 SDK 讀不懂：請更新後再送，以免退回沒有前向保密的身分金鑰`);
  }
}

interface StoredEk {
  /** EK 私鑰（hex） */
  sk: string;
  /** 生成時間（毫秒） */
  at: number;
  /** 後量子種子（base64）；沒有＝這把只有古典 */
  pq?: string;
}

interface KeyringState {
  v: 1;
  keys: StoredEk[];
  pins: Record<string, FsPin>;
  /** 每個對方看過最新一份公告的時間（秒）：更舊的公告是重放，拒絕 */
  seen: Record<string, number>;
}

export interface CinderEkOptions {
  /** 發後量子公告、收後量子封裝；預設 true（同 Cinderous `EK_PQ_ANNOUNCE`） */
  postQuantum?: boolean;
  rotateIntervalMs?: number;
  graceMs?: number;
  now?: () => number;
  /**
   * 公告 `crypto_engines` 標籤宣告哪些引擎（SDK ADR 0151）。預設 `SUPPORTED_ENGINES`（含 `double-ratchet`）；
   * 沒有雙棘輪的應用（例如 Cinderous App）要設 `['cinder-ek']`，否則對方可能選雙棘輪來談。
   */
  engines?: readonly CryptoEngineType[];
}

export type OpenedWith = Opened & {
  /** `ek`＝用 EK 解開（前向保密）；`identity`＝對方封給身分金鑰（對方沒開 FS 或還不知道我的 EK） */
  via: 'ek' | 'identity';
  /**
   * 寄件人是我們釘選過的 FS 聯絡人（安全審查 #10）。`via === 'identity'` 而這裡是 true，
   * 表示對方這次沒用我的 EK——可能只是對方還沒拿到我的公告，也可能有人擋掉了；要不要警告由 App 決定。
   */
  senderPinned: boolean;
};

export class CinderEkKeyring {
  readonly #identity: Identity;
  readonly #postQuantum: boolean;
  readonly #rotateIntervalMs: number;
  readonly #graceMs: number;
  readonly #now: () => number;
  readonly #engines: readonly CryptoEngineType[];
  #keys: StoredEk[];
  readonly #pins: Record<string, FsPin>;
  readonly #seen: Record<string, number>;
  /** 展開後的 ML-KEM 金鑰（種子 → 金鑰對很貴，只算一次） */
  readonly #pqCache = new Map<string, PqKeyPair | undefined>();

  private constructor(identity: Identity, state: KeyringState, opts: CinderEkOptions) {
    this.#identity = identity;
    this.#postQuantum = opts.postQuantum ?? true;
    this.#rotateIntervalMs = opts.rotateIntervalMs ?? FS_ROTATE_INTERVAL_MS;
    this.#graceMs = opts.graceMs ?? FS_GRACE_MS;
    this.#now = opts.now ?? Date.now;
    this.#engines = opts.engines ?? SUPPORTED_ENGINES;
    this.#keys = state.keys;
    this.#pins = state.pins;
    this.#seen = state.seen;
  }

  /** 新的金鑰環：生成第一把 EK。 */
  static create(identity: Identity, opts: CinderEkOptions = {}): CinderEkKeyring {
    const ring = new CinderEkKeyring(identity, { v: 1, keys: [], pins: {}, seen: {} }, opts);
    ring.#keys.push(ring.#newKey());
    return ring;
  }

  /**
   * 從 `exportState` 的內容還原。格式不對就丟例外，不會默默變成空的金鑰環。
   * `keys: []`＝沒有 EK（未啟用或已退場，釘選仍要保留；SDK ADR 0151）；舊的布林釘選 `true` 讀成 `{ scheme: 'ek-v1', at: 0 }`。
   */
  static fromState(identity: Identity, json: string, opts: CinderEkOptions = {}): CinderEkKeyring {
    const state = JSON.parse(json) as Partial<KeyringState>;
    const bad = (): never => {
      throw new Error('Cinder EK 金鑰環狀態格式不正確');
    };
    const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
    const validKey = (k: StoredEk) =>
      isObject(k) &&
      typeof k.sk === 'string' &&
      /^[0-9a-f]{64}$/.test(k.sk) &&
      Number.isFinite(k.at) &&
      // 壞掉的種子會讓這把默默變成純古典 ⇒ 我的公告退回古典 ⇒ 釘選過我的人全部報降級（安全審查 #12）
      (k.pq === undefined || pqKeyFromStored(k.pq) !== undefined);
    if (state.v !== 1 || !Array.isArray(state.keys) || !state.keys.every(validKey)) bad();
    const rawPins = (state.pins ?? {}) as Record<string, StoredFsPin>;
    if (!isObject(rawPins)) bad();
    const pins: Record<string, FsPin> = {};
    for (const [peer, raw] of Object.entries(rawPins)) {
      const pin = raw === true ? readPin(raw) : raw;
      if (!isObject(pin) || typeof pin.scheme !== 'string' || !Number.isFinite(pin.at)) bad();
      pins[peer] = pin as FsPin;
    }
    const seen = state.seen ?? {};
    if (!isObject(seen) || !Object.values(seen).every((at) => Number.isFinite(at))) bad();
    return new CinderEkKeyring(identity, { v: 1, keys: state.keys!, pins, seen }, opts);
  }

  /** 匯出狀態（含 EK 私鑰）：App 必須加密後再保存。不含身分私鑰。 */
  exportState(): string {
    const state: KeyringState = { v: 1, keys: this.#keys, pins: this.#pins, seen: this.#seen };
    return JSON.stringify(state);
  }

  /** 有沒有任何 EK（`false`＝未啟用或已退場：`buildAnnounce`、`currentPublicKey` 會丟例外，`seal` 不夾 EK） */
  get hasKeys(): boolean {
    return this.#keys.length > 0;
  }

  /** 所有 EK（目前＋寬限期內），分發給自己的其他裝置用（`buildEkEnvelope`）。含私鑰。 */
  exportEkKeys(): EkKey[] {
    return this.#keys.map((k) => ({ nsec: nsecEncode(hexToBytes(k.sk)), pk: getPublicKey(hexToBytes(k.sk)), at: k.at, ...(k.pq ? { pq: k.pq } : {}) }));
  }

  /**
   * 加入自己其他裝置分發來的 EK（`openEkEnvelope` 的結果；SDK ADR 0151）。回傳有沒有變動。
   * - 每把都驗：`nsec` 解得開、算出的公鑰等於 `pk`、種子展得開；任何一把不對就整批丟例外，什麼都不改。
   * - 已經有同一把時，只在**補得上種子**時才動（Cinderous ADR-0403：沒種子的那份不能把有種子的洗掉）。
   * - 合併後照寬限期修剪。
   */
  addKeys(keys: readonly EkKey[]): boolean {
    const incoming: StoredEk[] = keys.map((k) => {
      let sk: Uint8Array;
      try {
        sk = nsecDecode(k.nsec);
      } catch {
        throw new Error('Cinder EK：分發來的私鑰格式不正確');
      }
      if (getPublicKey(sk) !== k.pk) throw new Error('Cinder EK：分發來的私鑰與公鑰不符');
      if (!Number.isFinite(k.at)) throw new Error('Cinder EK：分發來的金鑰時間不正確');
      if (k.pq !== undefined && pqKeyFromStored(k.pq) === undefined) throw new Error('Cinder EK：分發來的後量子種子不正確');
      return { sk: bytesToHex(sk), at: k.at, ...(k.pq ? { pq: k.pq } : {}) };
    });
    const bySk = new Map(this.#keys.map((k) => [k.sk, k]));
    let changed = false;
    for (const k of incoming) {
      const had = bySk.get(k.sk);
      if (had && (had.pq || !k.pq)) continue;
      bySk.set(k.sk, had ? { ...had, pq: k.pq! } : k);
      changed = true;
    }
    if (!changed) return false;
    this.#keys = pruneFsKeys([...bySk.values()], this.#now(), this.#graceMs);
    return true;
  }

  /** 目前的 EK 公鑰 */
  get currentPublicKey(): string {
    return getPublicKey(hexToBytes(this.#current().sk));
  }

  /** 滿輪替週期（預設 7 天）就換一把新的，並刪掉過了寬限期的舊私鑰。回傳是否換了。 */
  rotateIfDue(): boolean {
    // 沒有 EK＝未啟用或已退場：不自己生一把出來（要啟用請用 `create`）
    if (this.#keys.length === 0) return false;
    const now = this.#now();
    const due = shouldRotateFs(this.#keys, now, this.#rotateIntervalMs);
    if (due) this.#keys.push(this.#newKey());
    this.prune();
    return due;
  }

  /**
   * 不管到期沒，立刻換一把新的 EK（手動換鑰；空金鑰環＝重新啟用，生第一把），並修剪過了寬限期的舊私鑰（SDK ADR 0152）。
   * 舊的那把留到寬限期滿，還在路上的訊息照樣解得開。
   */
  rotate(): void {
    this.#keys.push(this.#newKey());
    this.prune();
  }

  /** 只修剪過了寬限期的舊私鑰，不換新的。回傳有沒有刪掉任何一把（SDK ADR 0152）。 */
  prune(): boolean {
    const kept = pruneFsKeys(this.#keys, this.#now(), this.#graceMs);
    if (kept.length === this.#keys.length) return false;
    // 刪掉的 EK：展開過的 ML-KEM 私鑰也從快取清掉、清零（安全審查 #11）
    for (const removed of this.#keys.filter((k) => !kept.includes(k))) {
      if (removed.pq) {
        this.#pqCache.get(removed.pq)?.sk.fill(0);
        this.#pqCache.delete(removed.pq);
      }
    }
    this.#keys = kept;
    return true;
  }

  /** 我的 kind 10040 公告（身分簽章）：輪替後要重新發布。 */
  buildAnnounce(): NostrEvent {
    const current = this.#current();
    const pq = current.pq ? this.#pqOf(current.pq) : undefined;
    return this.#identity.sign({
      kind: EK_ANNOUNCE_KIND,
      created_at: Math.floor(this.#now() / 1000),
      // 能力宣告（PRD 3.5.3；SDK ADR 0014）：放在 tags，舊版讀者（今天的 Cinderous App）直接忽略
      tags: [engineCapabilityTag(this.#engines)],
      content: ekAnnounceContent(this.currentPublicKey, pq ? { pq: encodePqPublicKey(pq.pk) } : {}),
    });
  }

  /**
   * 封給對方：有公告就封給對方目前的 EK（對方有後量子就走混合式），沒有就封給身分金鑰。
   * rumor 裡順便夾上我目前的 EK，對方解開就學到。
   * 對方的加密等級比先前釘選的弱 → 丟 `SecurityDowngradeError`，不送。
   */
  seal(rumor: RumorInput, peer: string, announce: NostrEvent | undefined, wrap: WrapSpec): NostrEvent {
    const recipient = this.#recipientFor(peer, announce);
    const tags = this.hasKeys ? withEkHint(rumor.tags, this.currentPublicKey) : rumor.tags;
    return this.#identity.sealAndWrap({ ...rumor, tags }, recipient, wrap);
  }

  /** 解封：依序試目前的 EK、寬限期內的舊 EK，最後退回身分金鑰。 */
  open(event: NostrEvent): OpenedWith {
    const candidates: RecipientKey[] = [...this.#keys]
      .sort((a, b) => b.at - a.at)
      .map((k) => {
        const pq = k.pq ? this.#pqOf(k.pq) : undefined;
        return pq ? { sk: hexToBytes(k.sk), pqSk: pq.sk } : { sk: hexToBytes(k.sk) };
      });
    let opened: Opened;
    let via: 'ek' | 'identity';
    try {
      opened = openWrapWithEks(event, candidates);
      via = 'ek';
    } catch {
      opened = this.#identity.openWrap(event);
      via = 'identity';
    }
    return { ...opened, via, senderPinned: this.#pins[opened.sender] !== undefined };
  }

  #recipientFor(peer: string, announce: NostrEvent | undefined): Recipient | string {
    const pinned = this.#pins[peer];
    const parsed = announce ? readEkAnnounce(announce) : null;
    if (parsed && parsed.ik !== peer) throw new Error('這份 EK 公告不是對方簽的');
    if (announce && parsed) {
      // 比先前看過的還舊 ⇒ 中繼在重放舊公告，照做會把訊息封給對方已經刪掉的 EK（安全審查 #12）
      const last = this.#seen[peer];
      if (last !== undefined && announce.created_at < last) throw new Error('這份 EK 公告比先前看過的舊：可能是中繼在重放舊公告');
      this.#seen[peer] = announce.created_at;
    }
    if (!parsed || parsed.kind !== 'ok') {
      // 沒有公告：退回身分金鑰。但先前見過對方的 FS 公告而這次沒有 ⇒ 可能被中繼藏起來了，不能默默退回。
      if (pinned && !parsed) throw new SecurityDowngradeError(peer, pinned.scheme, undefined);
      // 對方升級到我們讀不懂的版本：沒釘選過就照舊退回身分金鑰；釘選過就不默默失去前向保密（#9）
      if (pinned && parsed?.kind === 'newer') throw new PeerUpgradedError(peer, parsed.v);
      return peer;
    }
    const pq = parsed.pq ? decodePqPublicKey(parsed.pq) : undefined;
    const scheme = pq ? FS_CAPABILITY_PQ : FS_CAPABILITY;
    const pin = pinAfterDeclare(pinned, scheme, this.#now());
    this.#pins[peer] = pin;
    if (pinIsDowngraded(pin)) throw new SecurityDowngradeError(peer, pin.scheme, scheme);
    return pq ? { pk: parsed.ek, pq } : { pk: parsed.ek };
  }

  #current(): StoredEk {
    if (this.#keys.length === 0) throw new Error('Cinder EK：沒有 EK（未啟用或已退場）');
    return this.#keys.reduce((newest, k) => (k.at > newest.at ? k : newest));
  }

  #newKey(): StoredEk {
    const ek = generateEncryptionKey();
    const key: StoredEk = { sk: bytesToHex(ek.sk), at: this.#now() };
    if (this.#postQuantum) key.pq = encodePqSeed(generatePqSeed());
    return key;
  }

  #pqOf(seed: string): PqKeyPair | undefined {
    if (!this.#pqCache.has(seed)) this.#pqCache.set(seed, pqKeyFromStored(seed));
    return this.#pqCache.get(seed);
  }
}
