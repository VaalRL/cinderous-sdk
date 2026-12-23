/** 外送匣只需要事件的 id（任何 Nostr 事件型別都符合） */
export interface OutboxEvent {
    readonly id: string;
}
/**
 * relay OK 回覆的分類（SDK ADR 0147、0148：以 `classifyRelayMessage` 的兩軸為準）。
 * - `confirmed`：收下（含 `duplicate`）。
 * - `retry`：同一座稍後再送有機會（`retryable`）；要不要同時改用其他座看 {@link okRetryElsewhere}。
 * - `elsewhere`：這一座不會收（政策、`pow`、`restricted`、`too-large`、`mute`），但別座可能收——改用其他座**試一次**。
 * - `permanent`：哪一座都不會收（`invalid`、`stale`），放棄並回報。
 */
export type OkVerdict = "confirmed" | "retry" | "elsewhere" | "permanent";
/**
 * 依 NIP-01 OK 機器可讀前綴與 Cinderous 中繼的詞元分類，判斷用 `classifyRelayMessage`（SDK ADR 0038／0147）。
 *
 * 🔴 沒有詞元的舊中繼與第三方中繼照 NIP-01 前綴分類，契約測試固定了對照表。
 */
export declare function classifyOk(accepted: boolean, message: string): OkVerdict;
/**
 * 這個拒收重送時要不要**同時改用其他座**（ADR-0378、ADR-0429）：照 SDK 的 `tryOtherRelays`。
 * `rate-limited` 不換座：限速是對寄件人的，把量平移到別座只會連別座一起撞上限。
 */
export declare function okRetryElsewhere(message: string): boolean;
/**
 * 收下了，但只是**借用**（`warning: borrowed: …`，SDK ADR 0039）：中繼把它放在溢位區、最先被清掉。
 * 要耐久就另外送一份到其他座（ADR-0429）。
 */
export declare function okBorrowed(accepted: boolean, message: string): boolean;
/** {@link OutboxOptions.send} 的第二個參數：重送時的路由提示。 */
export interface OutboxSendOptions {
    /** 上一次被回「中繼滿了」：除了原本的目標，也送到其他健康的座（ADR-0378） */
    elsewhere: true;
}
export interface OutboxOptions<E extends OutboxEvent = OutboxEvent> {
    /**
     * 實際送出（路由/多座發布由呼叫端封裝於此）。上一次被回「中繼滿了」的重送會帶 `{ elsewhere: true }`，
     * 其他情況只有一個參數（與 ADR-0041 相同）。
     */
    send: (event: E, options?: OutboxSendOptions) => void;
    /** 永久失敗或超過重試上限時回報（供 UI 呈現「未送達」）。 */
    onDrop?: (event: E, reason: string) => void;
    /** 同時在途（未確認）上限；節流的主要旋鈕。預設 4。 */
    maxInflight?: number;
    /** 單一事件的重試上限；超過即 onDrop。預設 4。 */
    maxRetries?: number;
    /** 退避基數（毫秒），退避＝base × 2^(attempts-1)。預設 800。 */
    backoffBaseMs?: number;
    /** 在途未收到 OK 超過此時間即靜默丟棄（假設已送達，不回報失敗）。預設 30000。 */
    inflightTtlMs?: number;
    /** 可注入時鐘（測試用）。預設 Date.now。 */
    now?: () => number;
}
/** 發送外送匣：enqueue → pump（節流送出）→ onOk（確認/重試）→ onReconnect（補送）。 */
export declare class Outbox<E extends OutboxEvent = OutboxEvent> {
    private readonly entries;
    private readonly opts;
    constructor(options: OutboxOptions<E>);
    /** 排入一個事件（重複 id 忽略，避免同一事件被重排）。 */
    enqueue(event: E): void;
    /** 待處理（queued + inflight）數量。 */
    get size(): number;
    /** 目前在途（已送、未確認）數量。 */
    get inflight(): number;
    /** 節流送出：丟棄逾時在途、在併發上限內把到期的 queued 送出。 */
    pump(): void;
    /** 處理 relay 的 OK 回覆。 */
    onOk(eventId: string, accepted: boolean, message: string): void;
    /** 重連後：把所有未確認的在途事件改回 queued，下次 pump 立即補送。 */
    onReconnect(): void;
    /** 清空（停用時呼叫）。 */
    clear(): void;
}
//# sourceMappingURL=outbox.d.ts.map