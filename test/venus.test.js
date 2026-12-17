const test = require("node:test");
const assert = require("node:assert");
const Venus = require("../app/venus");
const { parseVenusActions } = require("../app/venus-actions");

test("venus URL normalization", () => {
  assert.equal(
    Venus.venusSocketUrl("https://example.invalid"),
    "wss://example.invalid/ws?mode=omni&source=live",
  );
  assert.equal(Venus.venusSocketUrl(""), "");
  assert.equal(Venus.venusSocketUrl("ftp://x"), "");
});

test("venus action parser is conservative", () => {
  assert.deepEqual(parseVenusActions("好的，我来向下滚动看看"), [
    { action: "scroll", dy: 600 },
  ]);
  assert.deepEqual(parseVenusActions("[[click:512,340]]"), [
    { action: "click", x: 512, y: 340 },
  ]);
  assert.equal(parseVenusActions("[[click:2000,340]]"), null);
  assert.equal(parseVenusActions("屏幕上有一个计算器图标"), null);
});

class FakeSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.bufferedAmount = 0;
    this.sent = [];
    this.handlers = {};
    queueMicrotask(() => {
      this.emit("message", JSON.stringify({ type: "connecting" }));
      this.emit("message", JSON.stringify({ type: "ready" }));
    });
  }
  on(name, fn) {
    this.handlers[name] = fn;
  }
  emit(name, arg) {
    this.handlers[name]?.(arg);
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
}

test("venus session streams audio/frames and acts on playback_end", async () => {
  const actions = [];
  const client = new Venus(
    null,
    {
      venusUrl: "https://example.invalid",
      frame: async () =>
        "data:image/jpeg;base64," +
        Buffer.from([0xff, 0xd8, 0xff]).toString("base64"),
      done() {},
      act: async (steps) => actions.push(steps),
      error(message) {
        throw Error(message);
      },
      cancel() {},
    },
    FakeSocket,
  );
  await client.voiceReady();
  for (let i = 0; i < 10; i++) client.audio(Buffer.alloc(640));
  const audio = client.ws.sent.find((m) => m.type === "audio");
  assert.equal(audio.sample_rate, 16000);
  assert.equal(Buffer.from(audio.data, "base64").length, 6400);
  await client.sendFrame();
  assert.ok(client.ws.sent.some((m) => m.type === "video_frame"));
  client.ws.emit(
    "message",
    JSON.stringify({
      type: "playback",
      utterance_id: "u1",
      text: "好的，我来向下滚动",
      data: "",
    }),
  );
  client.ws.emit(
    "message",
    JSON.stringify({ type: "playback_end", utterance_id: "u1" }),
  );
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(actions, [[{ action: "scroll", dy: 600 }]]);
  client.close();
  assert.ok(client.ws.sent.some((m) => m.type === "stop_session"));
});

test("venus refuses to connect without an endpoint", async () => {
  const client = new Venus(
    null,
    { venusUrl: "", done() {}, error() {} },
    FakeSocket,
  );
  await assert.rejects(() => client.voiceReady(), /OPENSKY_VENUS_URL/);
});
