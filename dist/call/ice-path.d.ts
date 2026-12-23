/** 這條連線的位元組實際走哪條路。 */
export type IcePath = 
/** 兩端直連（host/srflx/prflx 配對）——不經任何伺服器，站方零流量成本。 */
'direct'
/** 經 TURN 中繼轉送（任一端為 relay 候選）——**按流量計費**，內容仍為 DTLS 密文。 */
 | 'relay'
/** 尚未探測、瀏覽器未提供 stats、或圖中資訊不足以斷定。**不代表沒連上。** */
 | 'unknown';
/** 單筆 RTCStats 的最小讀取形狀（stats 來自瀏覽器＝外部輸入，一律防禦性讀取）。 */
export interface IceStatsEntry {
    readonly [key: string]: unknown;
}
/** 提供 `getStats()` 的來源（`RTCPeerConnection`；型別放寬以免綁死 lib.dom 版本差異）。 */
export interface IceStatsSource {
    getStats?: () => unknown;
}
/**
 * 從一批 RTCStats 報告判定 ICE 路徑。純函式、無副作用——輸入畸形一律回 `'unknown'`，
 * **不丟例外**（這是顯示與把關用的旁路資訊，絕不該拖垮連線）。
 */
export declare function classifyIcePath(reports: Iterable<IceStatsEntry> | null | undefined): IcePath;
/**
 * 探測一條 `RTCPeerConnection` 目前的 ICE 路徑。
 *
 * **永不拋出**：沒有 `getStats`（舊 webview、測試替身）、呼叫失敗、或圖看不懂，一律 `'unknown'`。
 */
export declare function probeIcePath(pc: IceStatsSource | null | undefined): Promise<IcePath>;
/**
 * ICE 路徑探測排程（毫秒）。
 *
 * 為什麼不是只測一次：ICE 會**先用能通的配對，之後才換到更好的**（典型是先 relay、打洞成功後
 * 升級為直連）。只在連線建立當下測一次，會把那條連線永久標成「經中繼」。
 *
 * 為什麼不是常駐輪詢：`getStats()` 不是免費的，而每位在線聯絡人都有一條連線。**有界**的幾次
 * 補測涵蓋提名塵埃落定的視窗；之後才變動的（罕見：ICE restart／網路切換）由呼叫端在真正
 * 在意時以 `refresh()` 重測——送大檔前的把關正是那個時機。
 */
export declare const PATH_PROBE_DELAYS_MS: readonly [0, 1000, 4000, 15000];
/**
 * 一條連線的 ICE 路徑追蹤器：管好「何時探測、何時作廢、變了才通知」這三件事。
 *
 * 檔案傳輸（每聯絡人一條）與通話（單一通話槽）都需要同一套行為，差別只在誰持有連線
 * ——所以行為住在這裡，持有者只負責在連線建立時 `start()`、結束時 `reset()`。
 *
 * **世代（generation）是關鍵**：探測是非同步的，回來時連線可能已經斷了、甚至已經換成
 * 下一通通話。`reset()` 會把世代推進一格，讓所有在途的探測回來時自我作廢——否則上一條
 * 連線的判定會蓋到下一條身上。
 */
export declare class IcePathTracker {
    private readonly onChange;
    private current;
    private timers;
    private generation;
    /** @param onChange 只在**判定改變**時呼叫（同值不重發，避免 UI 被洗版）。 */
    constructor(onChange: (path: IcePath) => void);
    /** 最近一次探測結果（同步、零成本）。 */
    get path(): IcePath;
    /** 連線建立：歸零並排定有界探測。重複呼叫安全（會先作廢前一輪）。 */
    start(source: IceStatsSource | null | undefined): void;
    /** 立刻重測並回傳（供「正要做一件很貴的事」時確認自己在哪條路上）。 */
    refresh(source: IceStatsSource | null | undefined): Promise<IcePath>;
    /** 連線結束：清計時器、作廢在途探測、路徑歸零。 */
    reset(): void;
    private probe;
}
//# sourceMappingURL=ice-path.d.ts.map