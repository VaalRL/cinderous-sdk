// 發送外送匣（Outbox）：節流＋依 OK 分類重試＋重連補送（SDK ADR 0148；源自 Cinderous ADR-0041、0378、0429）。
//
// 群組扇出會對每位成員各發一個 Gift Wrap（ADR-0027），原本是同步 for 迴圈即發即忘。
// 本模組把發送改為排隊：以 maxInflight 控制併發（節流，避免對第三方 relay 突發），
// 依 relay 的 OK 回覆確認/分類重試，重連時補送未確認者。純狀態機，時鐘可注入以利測試。
//
// 設計原則：絕不「誤判失敗」。觀察不到 OK 的路徑（例如未接 OK 的座）在 inflightTtl 後
// 靜默視為已送達（不回報失敗）；只有 relay 明確拒收（或超過重試上限）才回報 onDrop。
import { classifyRelayMessage } from "../protocol/relay-reject.js";
/**
 * 依 NIP-01 OK 機器可讀前綴與 Cinderous 中繼的詞元分類，判斷用 `classifyRelayMessage`（SDK ADR 0038／0147）。
 *
 * 🔴 沒有詞元的舊中繼與第三方中繼照 NIP-01 前綴分類，契約測試固定了對照表。
 */
export function classifyOk(accepted, message) {
    if (accepted)
        return "confirmed";
    const c = classifyRelayMessage(message);
    if (c.kind === "duplicate")
        return "confirmed";
    if (c.retryable)
        return "retry";
    return c.tryOtherRelays ? "elsewhere" : "permanent";
}
/**
 * 這個拒收重送時要不要**同時改用其他座**（ADR-0378、ADR-0429）：照 SDK 的 `tryOtherRelays`。
 * `rate-limited` 不換座：限速是對寄件人的，把量平移到別座只會連別座一起撞上限。
 */
export function okRetryElsewhere(message) {
    return classifyRelayMessage(message).tryOtherRelays;
}
/**
 * 收下了，但只是**借用**（`warning: borrowed: …`，SDK ADR 0039）：中繼把它放在溢位區、最先被清掉。
 * 要耐久就另外送一份到其他座（ADR-0429）。
 */
export function okBorrowed(accepted, message) {
    return accepted && classifyRelayMessage(message).kind === "borrowed";
}
/** 發送外送匣：enqueue → pump（節流送出）→ onOk（確認/重試）→ onReconnect（補送）。 */
export class Outbox {
    entries = new Map();
    opts;
    constructor(options) {
        this.opts = {
            send: options.send,
            onDrop: options.onDrop,
            maxInflight: options.maxInflight ?? 4,
            maxRetries: options.maxRetries ?? 4,
            backoffBaseMs: options.backoffBaseMs ?? 800,
            inflightTtlMs: options.inflightTtlMs ?? 30_000,
            now: options.now ?? Date.now,
        };
    }
    /** 排入一個事件（重複 id 忽略，避免同一事件被重排）。 */
    enqueue(event) {
        if (this.entries.has(event.id))
            return;
        this.entries.set(event.id, { event, attempts: 0, status: "queued", at: 0 });
    }
    /** 待處理（queued + inflight）數量。 */
    get size() {
        return this.entries.size;
    }
    /** 目前在途（已送、未確認）數量。 */
    get inflight() {
        let n = 0;
        for (const e of this.entries.values())
            if (e.status === "inflight")
                n++;
        return n;
    }
    /** 節流送出：丟棄逾時在途、在併發上限內把到期的 queued 送出。 */
    pump() {
        const now = this.opts.now();
        // 1) 在途逾時：靜默丟棄（假設已送達，不回報失敗）。
        for (const [id, e] of this.entries) {
            if (e.status === "inflight" && now - e.at >= this.opts.inflightTtlMs)
                this.entries.delete(id);
        }
        // 2) 在併發上限內送出到期的 queued（插入序即優先序）。
        let inflight = this.inflight;
        for (const e of this.entries.values()) {
            if (inflight >= this.opts.maxInflight)
                break;
            if (e.status !== "queued" || e.at > now)
                continue;
            e.status = "inflight";
            e.at = now;
            inflight++;
            if (e.elsewhere)
                this.opts.send(e.event, { elsewhere: true });
            else
                this.opts.send(e.event);
        }
    }
    /** 處理 relay 的 OK 回覆。 */
    onOk(eventId, accepted, message) {
        const e = this.entries.get(eventId);
        if (!e)
            return;
        const verdict = classifyOk(accepted, message);
        if (verdict === "confirmed") {
            this.entries.delete(eventId);
            // 借用（ADR-0429）：收下了但不耐久，另外送一份到其他座；不再追蹤（第一份已經算送達）
            if (okBorrowed(accepted, message))
                this.opts.send(e.event, { elsewhere: true });
            return;
        }
        if (verdict === "elsewhere") {
            // 這一座不會收，別座可能收：改用其他座試一次；已經試過就判失敗（ADR-0429）
            if (e.triedElsewhere) {
                this.entries.delete(eventId);
                this.opts.onDrop?.(e.event, message || "rejected");
                return;
            }
            e.triedElsewhere = true;
            e.attempts++;
            e.status = "queued";
            e.elsewhere = true;
            e.at = this.opts.now();
            this.pump(); // 不是暫時性的錯，不必退避：立刻改送
            return;
        }
        if (verdict === "permanent") {
            this.entries.delete(eventId);
            this.opts.onDrop?.(e.event, message || "rejected");
            return;
        }
        // retry：退避重排；超過上限即放棄回報。
        e.attempts++;
        if (e.attempts > this.opts.maxRetries) {
            this.entries.delete(eventId);
            this.opts.onDrop?.(e.event, message || "max-retries");
            return;
        }
        e.status = "queued";
        e.elsewhere = okRetryElsewhere(message);
        e.at = this.opts.now() + this.opts.backoffBaseMs * 2 ** (e.attempts - 1);
    }
    /** 重連後：把所有未確認的在途事件改回 queued，下次 pump 立即補送。 */
    onReconnect() {
        const now = this.opts.now();
        for (const e of this.entries.values()) {
            if (e.status === "inflight") {
                e.status = "queued";
                e.at = now;
            }
        }
    }
    /** 清空（停用時呼叫）。 */
    clear() {
        this.entries.clear();
    }
}
//# sourceMappingURL=outbox.js.map