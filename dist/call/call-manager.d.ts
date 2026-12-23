import type { Identity } from '../identity.js';
import type { NostrEvent } from '../protocol/event.js';
import { type CallEndReason, type CallFailureReason, type CallMedia, type CallState } from '../protocol/call.js';
import { type CameraFacing, type CameraSelection, type VideoQuality } from '../protocol/video-quality.js';
import type { RelayTransport } from '../relay-pool.js';
import { type CallRtcFactory, type CreateMediaStream, type GetUserMedia, type MediaStreamLike } from './media.js';
import { type IcePath } from './ice-path.js';
export interface CallManagerOptions {
    identity: Identity;
    transport: RelayTransport;
    rtc?: CallRtcFactory;
    getUserMedia?: GetUserMedia;
    /** STUN／TURN；可為函式，每通電話建立連線時取當下的值 */
    iceServers?: unknown[] | (() => unknown[] | undefined);
    /** 封鎖的人打來：不響鈴、不回應 */
    isBlocked?: (pubkey: string) => boolean;
    videoQuality?: VideoQuality;
    /** 建新的串流物件（預設 `new MediaStream(tracks)`）；串流內容變了一律送新物件，UI 才會重綁 */
    createStream?: CreateMediaStream;
    /** 另一個通話（例如 `GroupCallManager`）進行中：來電一律回忙線（SDK ADR 0141） */
    isBusy?: () => boolean;
    /** `'relay'`＝只走 TURN（不洩漏自己的 IP；SDK ADR 0149）。預設 `'all'` */
    iceTransportPolicy?: 'all' | 'relay';
    /**
     * 要不要自己訂閱通話信令（預設 true）。應用已經自己收 kind 21002（例如有自己的連線層）時設 false，
     * 收到的事件交給 {@link CallManager.ingest}（SDK ADR 0149）。
     */
    subscribe?: boolean;
    /** 一開始用哪顆鏡頭（之後用 {@link CallManager.setCamera} 換） */
    camera?: CameraSelection;
}
export declare class CallManager {
    #private;
    constructor(opts: CallManagerOptions);
    /** 交給 CallManager 一則通話信令（kind 21002 禮物包）；`subscribe: false` 時由應用自己收來呼叫（SDK ADR 0149） */
    ingest(event: NostrEvent): Promise<void>;
    onIncoming(listener: (call: {
        peer: string;
        media: CallMedia;
    }) => void): () => void;
    onState(listener: (peer: string | null, state: CallState, media: CallMedia | null) => void): () => void;
    onLocalStream(listener: (stream: MediaStreamLike | null) => void): () => void;
    onRemoteStream(listener: (stream: MediaStreamLike | null) => void): () => void;
    /** 我在送什麼、對方在送什麼：兩者各自獨立（「我送視訊、他只送語音」是合法狀態） */
    onMedia(listener: (local: CallMedia, remote: CallMedia) => void): () => void;
    onEnded(listener: (reason: CallEndReason) => void): () => void;
    /** P2P 連不通（unreachable：多為限制網路、需要 TURN）或斷線（lost） */
    onFailed(listener: (peer: string, reason: CallFailureReason) => void): () => void;
    /** 鏡頭的**實際**朝向（`getSettings().facingMode`；裝置不回報時是 null）——UI 的鏡像跟著這個走 */
    onCamera(listener: (facing: CameraFacing | null) => void): () => void;
    /** 這通的位元組走直連還是經 TURN（連上後探測幾次，變了才通知；SDK ADR 0149） */
    onIcePath(listener: (path: IcePath) => void): () => void;
    onError(listener: (message: string) => void): () => void;
    get state(): CallState;
    get peer(): string | null;
    get localMedia(): CallMedia | null;
    get remoteMedia(): CallMedia | null;
    startCall(peer: string, media: CallMedia): Promise<void>;
    accept(): Promise<void>;
    reject(): Promise<void>;
    hangup(): Promise<void>;
    /** 這通能不能在通話中切換語音／視訊（對方的 offer 沒有視訊 m-line 就不行；UI 據此不顯示按鈕） */
    canChangeMedia(): boolean;
    /** 通話中改變自己這一方的型態：先把相機換好，成功了才通知對方；失敗就改回去。 */
    setLocalMedia(media: CallMedia): Promise<void>;
    /** 目前判斷的 ICE 路徑（沒通話或判不出來是 `unknown`） */
    icePath(): IcePath;
    /** 立刻重新探測一次 ICE 路徑 */
    refreshIcePath(): Promise<IcePath>;
    /**
     * 換鏡頭。沒在視訊中只記下來，下次開鏡頭用。先試著直接開新的；遇到「鏡頭忙碌」（多數手機同時只能開一顆）就先停舊的再開；
     * 新的開不了就重開原本那顆；連原本的都開不了就降成語音並通知對方（Cinderous ADR-0424）。
     * 🔴 一次只換一個：連按兩次時，第二次以第一次換好的那顆為「舊的」，不會漏關（Cinderous ADR-0425）。
     */
    setCamera(selection: CameraSelection): Promise<void>;
    /** 畫質檔位：通話中呼叫立即生效（改編碼上限與擷取解析度） */
    setVideoQuality(quality: VideoQuality): void;
    close(): void;
}
//# sourceMappingURL=call-manager.d.ts.map