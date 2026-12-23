// CallManager 補齊 Cinderous App 的通話能力（SDK ADR 0149）：只走中繼、應用自己餵信令、換鏡頭、ICE 路徑。
import { afterEach, describe, expect, it } from "vitest";

import {
  CallManager,
  type CallManagerOptions,
} from "../../src/call/call-manager.js";
import type {
  CallRtcFactory,
  GetUserMedia,
  MediaTrackLike,
} from "../../src/call/media.js";
import { Identity } from "../../src/identity.js";
import { generateSecretKey, nsecEncode } from "../../src/protocol/index.js";
import { FakeTransport } from "../fake-transport.js";
import {
  FakeCallNetwork,
  type FakeCallPc,
  FakeStream,
  FakeTrack,
} from "./fake-call-rtc.js";

const managers: CallManager[] = [];
afterEach(() => {
  for (const m of managers.splice(0)) m.close();
});

/** 會回報朝向的鏡頭軌 */
class CameraTrack extends FakeTrack {
  constructor(readonly facing: string | undefined) {
    super("video");
  }
  getSettings() {
    return this.facing ? { facingMode: this.facing } : {};
  }
}

function setup(options: Partial<CallManagerOptions> = {}) {
  const transport = new FakeTransport();
  transport.relay = true;
  const network = new FakeCallNetwork();
  const configs: unknown[] = [];
  let stats: unknown[] | undefined;
  const rtc: CallRtcFactory = (config) => {
    configs.push(config);
    const pc = network.factory(config) as FakeCallPc & {
      getStats?: () => Promise<unknown[]>;
    };
    pc.getStats = async () => stats ?? [];
    return pc;
  };
  /** 開鏡頭的紀錄；`busyWhileOpen`＝已經有一顆開著時再開就丟 NotReadableError（手機常見） */
  const cameras: CameraTrack[] = [];
  let busyWhileOpen = false;
  const getUserMedia: GetUserMedia = async (constraints) => {
    const video = constraints.video as
      false | { facingMode?: { ideal: string } };
    if (video && busyWhileOpen && cameras.some((c) => !c.stopped)) {
      const error = new Error("Could not start video source");
      error.name = "NotReadableError";
      throw error;
    }
    const tracks: FakeTrack[] = constraints.audio
      ? [new FakeTrack("audio")]
      : [];
    if (video) {
      const cam = new CameraTrack(video.facingMode?.ideal);
      cameras.push(cam);
      tracks.push(cam);
    }
    const stream = new FakeStream(tracks);
    network.media.push({ constraints, stream });
    return stream;
  };
  const make = (
    identity: Identity,
    extra: Partial<CallManagerOptions> = {},
  ) => {
    const m = new CallManager({
      identity,
      transport,
      rtc,
      getUserMedia,
      ...options,
      ...extra,
    });
    managers.push(m);
    return m;
  };
  const alice = Identity.fromNsec(nsecEncode(generateSecretKey()));
  const bob = Identity.fromNsec(nsecEncode(generateSecretKey()));
  return {
    transport,
    network,
    configs,
    cameras,
    alice,
    bob,
    make,
    setStats: (s: unknown[]) => (stats = s),
    setBusyWhileOpen: (v: boolean) => (busyWhileOpen = v),
  };
}

async function until(check: () => boolean, ms = 2_000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("等不到條件成立");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function videoCall(
  ctx: ReturnType<typeof setup>,
  extraA: Partial<CallManagerOptions> = {},
) {
  const a = ctx.make(ctx.alice, extraA);
  const b = ctx.make(ctx.bob);
  const ringing = new Promise((resolve) => b.onIncoming(resolve));
  await a.startCall(ctx.bob.pubkey, "video");
  await ringing;
  await b.accept();
  await until(() => a.state === "active" && b.state === "active");
  return { a, b };
}

const relayGraph = [
  { id: "T1", type: "transport", selectedCandidatePairId: "P1" },
  {
    id: "P1",
    type: "candidate-pair",
    state: "succeeded",
    localCandidateId: "L1",
    remoteCandidateId: "R1",
  },
  { id: "L1", type: "local-candidate", candidateType: "relay" },
  { id: "R1", type: "remote-candidate", candidateType: "srflx" },
];

describe("只走中繼（iceTransportPolicy）", () => {
  it("設 'relay' 時建立連線帶 iceTransportPolicy: 'relay'；預設不帶", async () => {
    const ctx = setup();
    await videoCall(ctx, { iceTransportPolicy: "relay" });
    expect(ctx.configs[0]).toMatchObject({ iceTransportPolicy: "relay" });
    expect(ctx.configs[1]).not.toHaveProperty("iceTransportPolicy");
  });
});

describe("應用自己餵信令（subscribe: false ＋ ingest）", () => {
  it("不自己訂閱；應用把收到的 21002 交給 ingest，照樣能響鈴、接通", async () => {
    const ctx = setup();
    const before = ctx.transport.subscriptions.length;
    const b = ctx.make(ctx.bob, { subscribe: false });
    expect(ctx.transport.subscriptions.length).toBe(before);
    // 應用自己的連線層：把轉送給 Bob 的事件交給 ingest
    ctx.transport.subscribe([{ kinds: [21002], "#p": [ctx.bob.pubkey] }], {
      onEvent: (event) => void b.ingest(event as never),
    });
    const a = ctx.make(ctx.alice);
    const ringing = new Promise((resolve) => b.onIncoming(resolve));
    await a.startCall(ctx.bob.pubkey, "audio");
    await ringing;
    await b.accept();
    await until(() => a.state === "active" && b.state === "active");
  });
});

describe("換鏡頭（setCamera）", () => {
  it("視訊中換到後鏡頭：新鏡頭帶 facingMode，舊的關掉，本地串流換新物件，onCamera 回報實際朝向", async () => {
    const ctx = setup();
    const { a } = await videoCall(ctx);
    const facings: (string | null)[] = [];
    const streams: unknown[] = [];
    a.onCamera((f) => facings.push(f));
    a.onLocalStream((s) => streams.push(s));
    const first = ctx.cameras[0]!;
    await a.setCamera({ facingMode: "environment" });
    const last = ctx.cameras.at(-1)!;
    expect(last).not.toBe(first);
    expect(last.facing).toBe("environment");
    expect(first.stopped).toBe(true);
    expect(last.stopped).toBe(false);
    expect(facings.at(-1)).toBe("environment");
    expect((streams.at(-1) as FakeStream).getVideoTracks()).toEqual([last]);
  });

  it("連按兩次：只留最後一顆，中間那顆一定關掉", async () => {
    const ctx = setup();
    const { a } = await videoCall(ctx);
    const opened = ctx.cameras.length;
    await Promise.all([
      a.setCamera({ facingMode: "environment" }),
      a.setCamera({ facingMode: "user" }),
    ]);
    const mine = ctx.cameras.slice(opened);
    expect(mine.length).toBe(2);
    expect(mine[0]!.stopped).toBe(true);
    expect(mine[1]!.stopped).toBe(false);
    expect(mine[1]!.facing).toBe("user");
  });

  it("鏡頭忙碌（手機同時只能開一顆）：先停舊的再開新的", async () => {
    const ctx = setup();
    const { a } = await videoCall(ctx);
    ctx.setBusyWhileOpen(true);
    // Bob 那邊的鏡頭不算（同一台假裝置），先關掉
    for (const c of ctx.cameras.slice(1)) c.stop();
    const first = ctx.cameras[0]!;
    await a.setCamera({ facingMode: "environment" });
    expect(first.stopped).toBe(true);
    expect(ctx.cameras.at(-1)!.facing).toBe("environment");
    expect(ctx.cameras.at(-1)!.stopped).toBe(false);
  });

  it("不在視訊中：只記下來，下一次開鏡頭就用它", async () => {
    const ctx = setup();
    const a = ctx.make(ctx.alice);
    const b = ctx.make(ctx.bob);
    await a.setCamera({ facingMode: "environment" });
    const ringing = new Promise((resolve) => b.onIncoming(resolve));
    await a.startCall(ctx.bob.pubkey, "video");
    await ringing;
    expect(ctx.cameras[0]!.facing).toBe("environment");
  });
});

describe("ICE 路徑", () => {
  it("連上後探測：經 TURN 回報 relay；掛斷後回到 unknown", async () => {
    const ctx = setup();
    ctx.setStats(relayGraph);
    const { a } = await videoCall(ctx);
    const paths: string[] = [];
    a.onIcePath((p) => paths.push(p));
    await until(() => a.icePath() === "relay");
    expect(await a.refreshIcePath()).toBe("relay");
    await a.hangup();
    expect(a.icePath()).toBe("unknown");
  });
});

describe("型別", () => {
  it("鏡頭軌的 getSettings 是選用的", () => {
    const t: MediaTrackLike = new FakeTrack("video");
    expect(t.getSettings).toBeUndefined();
  });
});
