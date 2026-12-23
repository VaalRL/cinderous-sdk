import { CALL_SIGNAL_KIND, CallSession, parseCallSignal, } from "../protocol/call.js";
import { DEFAULT_VIDEO_QUALITY, videoConstraints, videoProfile, } from "../protocol/video-quality.js";
import { defaultCallRtc, defaultCreateMediaStream, defaultGetUserMedia, isCameraBusy, isNegotiated, } from "./media.js";
import { IcePathTracker } from "./ice-path.js";
const SEEN_MEMORY = 4_096;
function isVideoTransceiver(t) {
    return (t.receiver?.track?.kind === "video" || t.sender?.track?.kind === "video");
}
export class CallManager {
    #identity;
    #transport;
    #rtc;
    #getUserMedia;
    #iceServers;
    #isBlocked;
    #isBusyElsewhere;
    #createStream;
    #remoteTracks = [];
    #subscription;
    #iceTransportPolicy;
    #camera;
    #cameraChain = Promise.resolve();
    #pathTracker;
    #seen = new Set();
    #session = new CallSession();
    #pc = null;
    #peer = null;
    #media = null;
    #localStream = null;
    #hasRemote = false;
    #pendingCandidates = [];
    #everConnected = false;
    #videoQuality;
    #closed = false;
    #listeners = {
        incoming: new Set(),
        state: new Set(),
        localStream: new Set(),
        remoteStream: new Set(),
        media: new Set(),
        ended: new Set(),
        failed: new Set(),
        error: new Set(),
        camera: new Set(),
        icePath: new Set(),
    };
    constructor(opts) {
        const rtc = opts.rtc ?? defaultCallRtc();
        const getUserMedia = opts.getUserMedia ?? defaultGetUserMedia();
        if (!rtc || !getUserMedia)
            throw new Error("這個環境沒有 WebRTC 或 getUserMedia，請注入 rtc 與 getUserMedia");
        this.#identity = opts.identity;
        this.#transport = opts.transport;
        this.#rtc = rtc;
        this.#getUserMedia = getUserMedia;
        this.#iceServers = opts.iceServers;
        this.#isBlocked = opts.isBlocked ?? (() => false);
        this.#isBusyElsewhere = opts.isBusy ?? (() => false);
        this.#createStream = opts.createStream ?? defaultCreateMediaStream();
        this.#videoQuality = opts.videoQuality ?? DEFAULT_VIDEO_QUALITY;
        this.#iceTransportPolicy = opts.iceTransportPolicy ?? "all";
        this.#camera = opts.camera;
        this.#pathTracker = new IcePathTracker((path) => this.#fire("icePath", path));
        this.#subscription =
            opts.subscribe === false
                ? null
                : this.#transport.subscribe([{ kinds: [CALL_SIGNAL_KIND], "#p": [this.#identity.pubkey] }], {
                    onEvent: (event) => void this.#onEvent(event),
                });
    }
    /** 交給 CallManager 一則通話信令（kind 21002 禮物包）；`subscribe: false` 時由應用自己收來呼叫（SDK ADR 0149） */
    ingest(event) {
        return this.#onEvent(event);
    }
    // ── 事件 ─────────────────────────────────────────────────────────────────
    onIncoming(listener) {
        return this.#add("incoming", listener);
    }
    onState(listener) {
        return this.#add("state", listener);
    }
    onLocalStream(listener) {
        return this.#add("localStream", listener);
    }
    onRemoteStream(listener) {
        return this.#add("remoteStream", listener);
    }
    /** 我在送什麼、對方在送什麼：兩者各自獨立（「我送視訊、他只送語音」是合法狀態） */
    onMedia(listener) {
        return this.#add("media", listener);
    }
    onEnded(listener) {
        return this.#add("ended", listener);
    }
    /** P2P 連不通（unreachable：多為限制網路、需要 TURN）或斷線（lost） */
    onFailed(listener) {
        return this.#add("failed", listener);
    }
    /** 鏡頭的**實際**朝向（`getSettings().facingMode`；裝置不回報時是 null）——UI 的鏡像跟著這個走 */
    onCamera(listener) {
        return this.#add("camera", listener);
    }
    /** 這通的位元組走直連還是經 TURN（連上後探測幾次，變了才通知；SDK ADR 0149） */
    onIcePath(listener) {
        return this.#add("icePath", listener);
    }
    onError(listener) {
        return this.#add("error", listener);
    }
    get state() {
        return this.#session.state;
    }
    get peer() {
        return this.#peer;
    }
    get localMedia() {
        return this.#session.localMedia;
    }
    get remoteMedia() {
        return this.#session.remoteMedia;
    }
    // ── 操作 ─────────────────────────────────────────────────────────────────
    async startCall(peer, media) {
        if (this.#closed || this.#busy() || this.#isBusyElsewhere())
            return;
        this.#session = new CallSession();
        this.#peer = peer;
        this.#media = media;
        this.#ensurePc();
        const callId = `sdk-call-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        await this.#run(this.#session.startCall(callId, media));
    }
    async accept() {
        await this.#run(this.#session.accept());
    }
    async reject() {
        await this.#run(this.#session.reject());
    }
    async hangup() {
        await this.#run(this.#session.hangup());
    }
    /** 這通能不能在通話中切換語音／視訊（對方的 offer 沒有視訊 m-line 就不行；UI 據此不顯示按鈕） */
    canChangeMedia() {
        return this.#videoSender() !== null;
    }
    /** 通話中改變自己這一方的型態：先把相機換好，成功了才通知對方；失敗就改回去。 */
    async setLocalMedia(media) {
        const previous = this.#session.localMedia;
        const actions = this.#session.setLocalMedia(media);
        if (actions.length === 0)
            return;
        try {
            if (media === "video") {
                // 鏡頭開好時已經不需要了（又按了關、或通話結束）：不送「我開視訊了」
                if (!(await this.#attachVideo()))
                    return;
            }
            else
                this.#detachVideo();
        }
        catch (error) {
            if (previous)
                this.#session.setLocalMedia(previous); // 回滾，而且不送任何信令
            this.#fire("error", `無法開啟視訊：${String(error)}`);
            this.#emitMedia();
            return;
        }
        for (const action of actions)
            if (action.type === "send")
                await this.#exec(action);
        this.#emitMedia();
    }
    /** 目前判斷的 ICE 路徑（沒通話或判不出來是 `unknown`） */
    icePath() {
        return this.#pathTracker.path;
    }
    /** 立刻重新探測一次 ICE 路徑 */
    refreshIcePath() {
        return this.#pathTracker.refresh(this.#pc);
    }
    /**
     * 換鏡頭。沒在視訊中只記下來，下次開鏡頭用。先試著直接開新的；遇到「鏡頭忙碌」（多數手機同時只能開一顆）就先停舊的再開；
     * 新的開不了就重開原本那顆；連原本的都開不了就降成語音並通知對方（Cinderous ADR-0424）。
     * 🔴 一次只換一個：連按兩次時，第二次以第一次換好的那顆為「舊的」，不會漏關（Cinderous ADR-0425）。
     */
    setCamera(selection) {
        const run = this.#cameraChain.then(() => this.#swapCamera(selection));
        this.#cameraChain = run.catch(() => { });
        return run;
    }
    /** 畫質檔位：通話中呼叫立即生效（改編碼上限與擷取解析度） */
    setVideoQuality(quality) {
        this.#videoQuality = quality;
        this.#applyVideoQuality();
    }
    close() {
        if (this.#closed)
            return;
        this.#closed = true;
        this.#subscription?.close();
        this.#teardown();
    }
    // ── 內部 ─────────────────────────────────────────────────────────────────
    #add(name, listener) {
        const set = this.#listeners[name];
        set.add(listener);
        return () => set.delete(listener);
    }
    #fire(name, ...args) {
        for (const listener of this.#listeners[name]) {
            try {
                listener(...args);
            }
            catch {
                // App 的監聽出錯不影響通話
            }
        }
    }
    #busy() {
        return this.#session.state !== "idle" && this.#session.state !== "ended";
    }
    async #publish(signal, peer) {
        const event = this.#identity.sealAndWrap({
            kind: CALL_SIGNAL_KIND,
            created_at: Math.floor(Date.now() / 1000),
            tags: [],
            content: JSON.stringify(signal),
        }, peer, { kind: CALL_SIGNAL_KIND, tags: [["p", peer]] });
        await this.#transport.publish(event);
    }
    async #onEvent(event) {
        if (this.#closed ||
            event.kind !== CALL_SIGNAL_KIND ||
            this.#seen.has(event.id))
            return;
        this.#seen.add(event.id);
        if (this.#seen.size > SEEN_MEMORY) {
            const oldest = this.#seen.values().next().value;
            if (oldest !== undefined)
                this.#seen.delete(oldest);
        }
        let sender;
        let signal;
        try {
            const opened = this.#identity.openWrap(event);
            if (opened.rumor.kind !== CALL_SIGNAL_KIND)
                return;
            sender = opened.sender;
            signal = parseCallSignal(opened.rumor.content);
        }
        catch {
            return;
        }
        if (sender === this.#identity.pubkey || this.#isBlocked(sender))
            return;
        if (signal.type === "call-candidate") {
            if (this.#peer !== sender || this.#session.activeCallId !== signal.callId)
                return;
            const candidate = {
                candidate: signal.candidate,
                sdpMid: signal.sdpMid ?? null,
                sdpMLineIndex: signal.sdpMLineIndex ?? null,
            };
            if (this.#hasRemote)
                await this.#pc?.addIceCandidate(candidate).catch(() => { });
            else
                this.#pendingCandidates.push(candidate);
            return;
        }
        if (signal.type === "call-invite") {
            if (this.#busy() || this.#isBusyElsewhere()) {
                await this.#publish({ type: "call-reject", callId: signal.callId, reason: "busy" }, sender).catch(() => { });
                return;
            }
            this.#session = new CallSession();
            this.#peer = sender;
            this.#media = signal.media;
            this.#ensurePc();
            await this.#run(this.#session.onSignal(signal));
            this.#fire("incoming", { peer: sender, media: signal.media });
            return;
        }
        if (this.#peer !== sender)
            return;
        await this.#run(this.#session.onSignal(signal));
        if (signal.type === "call-media")
            this.#emitMedia();
    }
    #ensurePc() {
        this.#everConnected = false;
        this.#remoteTracks = [];
        const servers = typeof this.#iceServers === "function"
            ? this.#iceServers()
            : this.#iceServers;
        const pc = this.#rtc({
            ...(servers ? { iceServers: servers } : {}),
            ...(this.#iceTransportPolicy === "relay"
                ? { iceTransportPolicy: "relay" }
                : {}),
        });
        pc.onicecandidate = (event) => {
            const c = event.candidate;
            const callId = this.#session.activeCallId;
            if (!c || !this.#peer || !callId)
                return;
            const signal = {
                type: "call-candidate",
                callId,
                candidate: c.candidate,
                ...(c.sdpMid != null ? { sdpMid: c.sdpMid } : {}),
                ...(c.sdpMLineIndex != null ? { sdpMLineIndex: c.sdpMLineIndex } : {}),
            };
            void this.#publish(signal, this.#peer).catch(() => { });
        };
        pc.ontrack = (event) => {
            // 🔴 ADR-0424：對方的 transceiver 沒綁 stream 時 `streams` 是空的——只看 streams[0] 會把視訊丟掉。
            // 每條軌都併進這一通的遠端串流，並送新物件。
            const incoming = [
                ...(event.streams[0]?.getTracks() ?? []),
                ...(event.track ? [event.track] : []),
            ];
            let changed = false;
            for (const track of incoming) {
                if (!this.#remoteTracks.includes(track)) {
                    this.#remoteTracks.push(track);
                    changed = true;
                }
            }
            if (changed)
                this.#fire("remoteStream", this.#createStream(this.#remoteTracks));
        };
        pc.onconnectionstatechange = () => {
            if (this.#pc !== pc)
                return;
            if (pc.connectionState === "connected") {
                if (!this.#everConnected)
                    this.#pathTracker.start(pc);
                this.#everConnected = true;
                void this.#run(this.#session.onConnected());
            }
            else if (pc.connectionState === "failed") {
                const peer = this.#peer;
                const reason = this.#everConnected
                    ? "lost"
                    : "unreachable";
                if (peer)
                    this.#fire("failed", peer, reason);
                // 走正常掛斷：送 hangup 給對方（經中繼，與失敗的 P2P 不同路，對方也能乾淨結束）
                void this.#run(this.#session.hangup());
            }
        };
        // 一律預先協商視訊 transceiver（ADR-0338）：語音通話也有，之後升級只要 replaceTrack
        try {
            pc.addTransceiver("video", { direction: "sendrecv" });
        }
        catch {
            // 舊環境沒有 addTransceiver：這通不能切換型態（canChangeMedia 回 false）
        }
        this.#pc = pc;
    }
    #videoSender() {
        const pc = this.#pc;
        if (!pc)
            return null;
        const videos = (pc.getTransceivers?.() ?? []).filter((t) => isVideoTransceiver(t) && t.direction !== "stopped");
        // ADR-0424：答方自己鋪的那條 mid=null、不在 SDP 裡，從它送的畫格對方收不到——先挑協商過的
        const transceiver = videos.find(isNegotiated) ?? videos[0];
        if (transceiver)
            return transceiver.sender;
        return pc.getSenders().find((s) => s.track?.kind === "video") ?? null;
    }
    /**
     * 開鏡頭放上視訊 sender。回 false＝開好時已經不需要了（這一通結束、或使用者又改回語音）：鏡頭已關，不要通知對方。
     * 🔴 程式碼審查 2026-11-18：等鏡頭的期間通話結束或改回語音，原本會把鏡頭放上去、一直亮著。
     */
    async #attachVideo() {
        const pc = this.#pc;
        const sender = this.#videoSender();
        if (!sender)
            throw new Error("這通沒有可用的視訊軌道");
        const track = await this.#openCamera();
        const stale = () => this.#pc !== pc || this.#session.localMedia !== "video";
        if (stale()) {
            track.stop();
            return false;
        }
        try {
            await sender.replaceTrack(track);
        }
        catch (error) {
            track.stop(); // 取到之後失敗一定要停掉：不然相機一直亮著
            throw error;
        }
        if (stale()) {
            track.stop();
            void sender.replaceTrack(null).catch(() => { });
            return false;
        }
        this.#replaceLocalTrack(track, null);
        this.#applyVideoQuality();
        this.#emitCamera(track);
        return true;
    }
    async #openCamera() {
        const stream = await this.#getUserMedia({
            audio: false,
            video: videoConstraints(this.#videoQuality, this.#camera),
        });
        const track = stream.getVideoTracks()[0];
        if (!track)
            throw new Error("取不到視訊軌");
        return track;
    }
    #emitCamera(track) {
        const facing = track.getSettings?.().facingMode;
        this.#fire("camera", facing === "user" || facing === "environment" ? facing : null);
    }
    async #swapCamera(selection) {
        const previous = this.#camera;
        this.#camera = selection;
        const pc = this.#pc;
        // 正在送視訊的那個 sender：撥號方的鏡頭是 addTrack 放上去的（不一定在預先協商的 transceiver 上）
        const sender = pc?.getSenders().find((s) => s.track?.kind === "video") ?? null;
        const old = sender?.track ?? null;
        if (!pc || !sender || !old || this.#session.localMedia !== "video")
            return;
        // 開好時這一通已結束、改回語音、或視訊軌已被換掉 ⇒ 這顆不要了
        const stale = () => this.#pc !== pc ||
            this.#session.localMedia !== "video" ||
            sender.track !== old;
        let track;
        try {
            track = await this.#openCamera();
        }
        catch (error) {
            if (stale())
                return;
            if (!isCameraBusy(error)) {
                this.#camera = previous;
                this.#fire("error", `無法切換鏡頭：${String(error)}`);
                return;
            }
            old.stop();
            try {
                track = await this.#openCamera();
            }
            catch (retryError) {
                if (stale())
                    return;
                this.#fire("error", `無法切換鏡頭：${String(retryError)}`);
                this.#camera = previous;
                try {
                    track = await this.#openCamera();
                }
                catch {
                    if (stale())
                        return;
                    // 連原本那顆都開不了：降成語音並通知對方，不送一條死掉的軌
                    await this.setLocalMedia("audio");
                    return;
                }
            }
        }
        if (stale()) {
            track.stop();
            return;
        }
        try {
            await sender.replaceTrack(track);
        }
        catch (error) {
            track.stop();
            this.#camera = previous;
            this.#fire("error", `無法切換鏡頭：${String(error)}`);
            return;
        }
        if (this.#pc !== pc) {
            track.stop();
            return;
        }
        this.#replaceLocalTrack(track, old);
        old.stop();
        this.#applyVideoQuality();
        this.#emitCamera(track);
    }
    #detachVideo() {
        const sender = this.#videoSender();
        const track = sender?.track ?? null;
        void sender?.replaceTrack(null).catch(() => { }); // 連線已關時會 reject：不留未處理的 rejection
        if (track)
            track.stop(); // 真的關相機，不只是送黑畫面
        this.#replaceLocalTrack(null, track);
    }
    /** 本地串流換一條軌：送**新的**串流物件（UI 只在物件變了才重綁 srcObject；ADR-0424） */
    #replaceLocalTrack(add, remove) {
        const kept = (this.#localStream?.getTracks() ?? []).filter((t) => t !== remove && t !== add);
        this.#localStream = this.#createStream(add ? [...kept, add] : kept);
        this.#fire("localStream", this.#localStream);
    }
    async #run(actions) {
        for (const action of actions) {
            try {
                await this.#exec(action);
            }
            catch (error) {
                this.#fire("error", `通話處理失敗：${String(error)}`);
            }
        }
        this.#fire("state", this.#peer, this.#session.state, this.#session.effectiveMedia ?? this.#media);
    }
    async #exec(action) {
        const pc = this.#pc;
        switch (action.type) {
            case "acquire-media":
                await this.#acquireMedia(action.media);
                return;
            case "create-offer": {
                if (!pc)
                    return;
                const offer = await pc.createOffer();
                await pc.setLocalDescription(offer);
                await this.#run(this.#session.localDescription(offer.sdp ?? ""));
                return;
            }
            case "create-answer": {
                if (!pc)
                    return;
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                await this.#run(this.#session.localDescription(answer.sdp ?? ""));
                return;
            }
            case "set-remote": {
                if (!pc)
                    return;
                await pc.setRemoteDescription({ type: action.kind, sdp: action.sdp });
                // 🔴 ADR-0338 §3：答方為對方視訊 m-line 自動建立的 transceiver 是 recvonly，不改就永遠送不出視訊
                if (action.kind === "offer") {
                    const videos = (pc.getTransceivers?.() ?? []).filter(isVideoTransceiver);
                    const negotiated = videos.some(isNegotiated);
                    for (const t of videos) {
                        if (t.mid === null) {
                            // ADR-0424：自己鋪的那條沒被 offer 採用。不能停（Chrome 的 addTrack 會挑到已停的並丟例外）；
                            // 只有 offer 根本沒有視訊（舊版）時才停，canChangeMedia 才會照實回 false。
                            if (!negotiated)
                                t.stop?.();
                        }
                        else if (t.direction === "recvonly") {
                            t.direction = "sendrecv";
                        }
                    }
                }
                this.#hasRemote = true;
                for (const candidate of this.#pendingCandidates.splice(0))
                    await pc.addIceCandidate(candidate).catch(() => { });
                return;
            }
            case "send":
                if (this.#peer)
                    await this.#publish(action.signal, this.#peer);
                return;
            case "ended":
                this.#fire("ended", action.reason);
                return;
            case "close":
                this.#teardown();
                return;
        }
    }
    async #acquireMedia(media) {
        const pc = this.#pc;
        if (!pc)
            return;
        const stream = await this.#getUserMedia({
            audio: true,
            // 不是裸 true（ADR-0337）：裸 true 拿相機預設，使用者付行動數據、站方付 TURN 流量，兩邊都不知道
            video: media === "video"
                ? videoConstraints(this.#videoQuality, this.#camera)
                : false,
        });
        // 🔴 程式碼審查 2026-11-18：等權限的期間對方掛斷或我拒接（teardown 已跑過）⇒ 這些裝置沒人會關，現在關
        if (this.#pc !== pc) {
            for (const track of stream.getTracks())
                track.stop();
            return;
        }
        this.#localStream = stream;
        let local = stream;
        for (const track of stream.getTracks()) {
            // 🔴 ADR-0424：答方（已套用 offer）有協商過、還沒上軌的視訊 transceiver 就直接放上去；
            // 交給 addTrack 會重用自己鋪、沒進 SDP 的那條 ⇒ 鏡頭開了、對方看不到。setStreams 補上 msid。
            const target = track.kind === "video" ? this.#unusedNegotiatedVideoSender() : null;
            if (target) {
                try {
                    await target.replaceTrack(track);
                    target.setStreams?.(stream);
                }
                catch (error) {
                    // 放不上去：關掉鏡頭（指示燈要誠實），這一通先用語音
                    track.stop();
                    local = this.#createStream(local.getTracks().filter((t) => t !== track));
                    this.#fire("error", `無法開啟視訊：${String(error)}`);
                }
            }
            else {
                pc.addTrack(track, stream);
            }
            if (this.#pc !== pc) {
                for (const t of stream.getTracks())
                    t.stop();
                return;
            }
        }
        this.#localStream = local;
        this.#applyVideoQuality();
        this.#fire("localStream", local);
        const video = local.getVideoTracks()[0];
        if (video)
            this.#emitCamera(video);
    }
    #unusedNegotiatedVideoSender() {
        const tr = this.#pc
            ?.getTransceivers?.()
            .find((t) => isVideoTransceiver(t) &&
            t.mid != null &&
            t.direction !== "stopped" &&
            !t.sender.track);
        return tr?.sender ?? null;
    }
    #applyVideoQuality() {
        const pc = this.#pc;
        if (!pc)
            return;
        const profile = videoProfile(this.#videoQuality);
        void (async () => {
            try {
                for (const sender of pc.getSenders()) {
                    if (sender.track?.kind !== "video" ||
                        !sender.getParameters ||
                        !sender.setParameters)
                        continue;
                    const params = sender.getParameters();
                    const encodings = params.encodings?.length ? params.encodings : [{}];
                    encodings[0].maxBitrate = profile.maxBitrate;
                    await sender.setParameters({
                        ...params,
                        encodings,
                        degradationPreference: "maintain-framerate",
                    });
                }
                for (const track of this.#localStream?.getVideoTracks() ?? [])
                    await track.applyConstraints?.(videoConstraints(this.#videoQuality, this.#camera));
            }
            catch {
                // 畫質是加分項，不是通話前提
            }
        })();
    }
    #emitMedia() {
        const local = this.#session.localMedia;
        const remote = this.#session.remoteMedia;
        if (local && remote)
            this.#fire("media", local, remote);
    }
    #teardown() {
        if (this.#localStream)
            for (const track of this.#localStream.getTracks())
                track.stop();
        const pc = this.#pc;
        if (pc) {
            // 換上來的視訊軌不在 localStream 裡時也要停
            for (const sender of pc.getSenders())
                sender.track?.stop();
            try {
                pc.close();
            }
            catch {
                // 已關閉
            }
        }
        this.#pc = null;
        this.#pathTracker.reset();
        this.#localStream = null;
        this.#remoteTracks = [];
        this.#hasRemote = false;
        this.#pendingCandidates = [];
        this.#fire("localStream", null);
        this.#fire("remoteStream", null);
        this.#peer = null;
    }
}
//# sourceMappingURL=call-manager.js.map