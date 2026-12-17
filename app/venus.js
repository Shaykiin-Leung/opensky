// Venus Live: Realtime-Venus-Omni (MiniCPM-o 4.5) on the user's own
// cloud GPU (Modal), instead of a local Studio server. Same 1 s omni
// window as MiniCPM Live, but the model runs remotely, so this client
// speaks the Venus demo-server WebSocket protocol:
//   -> {type:"audio", format:"pcm16", sample_rate:16000, data:b64}
//   -> {type:"video_frame", data:b64 jpeg <= 190 KB}   (1 fps)
//   <- {type:"ready"} / {type:"playback", text, data, utterance_id}
//   <- {type:"playback_end", utterance_id} / {type:"text", text}
//   -> {type:"playback_ack", utterance_id, chunks}     (text-only: ack now)
//   -> {type:"stop_session"}
// The endpoint URL is a credential (unauthenticated GPU): it arrives via
// the OPENSKY_VENUS_URL environment variable, is stripped from the child
// environment by providers.takeProviderEnvironment, and is never logged
// or put in an error message.
//
// Cost guards (cloud GPU bills by the hour):
//   - no URL configured -> refuse to connect, nothing is woken up
//   - idle: 90 s without mic audio closes the session
//   - hard cap: one session lasts at most 15 minutes
//   - close()/stop forwards stop_session and stops all forwarding
const { parseVenusActions } = require("./venus-actions");

let DefaultSocket;
try {
  DefaultSocket = require("ws");
} catch {
  DefaultSocket = null;
}

const MAX_JPEG_BYTES = 190 * 1024;
const IDLE_MS = 90 * 1000;
const MAX_SESSION_MS = 15 * 60 * 1000;
const READY_TIMEOUT_MS = 150 * 1000; // Modal cold start is ~36-43 s

function venusSocketUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return "";
  }
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol !== "wss:" && url.protocol !== "ws:") return "";
  if (!url.pathname || url.pathname === "/") url.pathname = "/ws";
  if (!url.searchParams.has("mode")) url.searchParams.set("mode", "omni");
  if (!url.searchParams.has("source")) url.searchParams.set("source", "live");
  return url.toString();
}

class Venus {
  constructor(_, callbacks, Socket = DefaultSocket) {
    Object.assign(this, callbacks);
    this.rate = 16000;
    this.Socket = Socket;
    this.url = venusSocketUrl(this.venusUrl || process.env.OPENSKY_VENUS_URL);
    this.controller = new AbortController();
    this.parts = [];
    this.caption = "";
    this.utterance = null;
    this.droppedFrames = 0;
  }
  async voiceReady() {
    if (!this.url)
      throw Error(
        "Set OPENSKY_VENUS_URL to your Venus endpoint before starting Opensky, then choose Venus Live again.",
      );
    if (!this.Socket) throw Error("WebSocket support is unavailable.");
    const { signal } = this.controller;
    return new Promise((resolve, reject) => {
      const ws = (this.ws = new this.Socket(this.url, {
        perMessageDeflate: false,
        handshakeTimeout: 30000,
        followRedirects: false,
        maxPayload: 4 * 1024 * 1024,
      }));
      let settled = false;
      const end = (message) => {
        if (signal.aborted) return;
        if (!settled) {
          settled = true;
          reject(Error(message));
          this.close();
        } else this.fail(message);
      };
      this.timer = setTimeout(
        () => end("Venus took too long to start (cloud GPU cold start)."),
        READY_TIMEOUT_MS,
      );
      signal.addEventListener("abort", () => resolve(), { once: true });
      ws.on("error", () => end("Venus connection failed. Check the endpoint and network."));
      ws.on("close", () => end("Venus disconnected. Start listening again."));
      ws.on("message", (raw) => {
        if (signal.aborted) return;
        let event;
        try {
          event = JSON.parse(raw);
        } catch {
          return;
        }
        if (!event || typeof event !== "object") return;
        if (event.type === "fatal_error")
          return end(
            event.code === "busy"
              ? "Venus is busy with another session."
              : "Venus session was refused. Check the deployment.",
          );
        if (!this.connected) {
          if (event.type !== "ready") return; // connecting / server_ping
          clearTimeout(this.timer);
          this.connected = true;
          settled = true;
          this.startedAt = Date.now();
          this.armGuards();
          this.frameTimer = setInterval(() => this.sendFrame(), 1000);
          resolve();
          return;
        }
        this.onEvent(event);
      });
    });
  }
  armGuards() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(
      () => this.fail("Venus session closed after 90 s idle (cloud GPU cost guard)."),
      IDLE_MS,
    );
    clearTimeout(this.capTimer);
    const left = MAX_SESSION_MS - (Date.now() - this.startedAt);
    this.capTimer = setTimeout(
      () => this.fail("Venus session reached the 15 minute cap (cloud GPU cost guard)."),
      Math.max(0, left),
    );
  }
  onEvent(event) {
    if (event.type === "playback" || event.type === "text") {
      if (event.utterance_id && event.utterance_id !== this.utterance) {
        this.utterance = event.utterance_id;
        this.caption = "";
      }
      if (event.type === "playback" && event.utterance_id)
        this.send({
          type: "playback_ack",
          utterance_id: event.utterance_id,
          chunks: 1,
        });
      if (typeof event.text === "string" && event.text) {
        this.caption = (this.caption + event.text).slice(-3000);
        this.done(this.caption.trim());
      }
      return;
    }
    if (event.type === "playback_end") {
      const text = this.caption.trim();
      this.caption = "";
      this.utterance = null;
      if (!text) return;
      const steps = parseVenusActions(text);
      if (steps && this.act)
        Promise.resolve(this.act(steps)).catch((e) =>
          this.done("Venus action was not run: " + e.message),
        );
    }
  }
  send(message) {
    if (this.connected && this.ws?.readyState === 1)
      this.ws.send(JSON.stringify(message));
  }
  audio(bytes) {
    if (!this.connected || bytes.byteLength !== 640) return;
    this.armGuardsIdleOnly();
    this.parts.push(Buffer.from(bytes));
    if (this.parts.length !== 10) return; // 200 ms of 16 kHz PCM16
    const samples = Buffer.concat(this.parts);
    this.parts = [];
    if (this.ws.bufferedAmount > 512 * 1024) {
      this.fail("Venus is falling behind. Check the network and try again.");
      return;
    }
    this.send({
      type: "audio",
      format: "pcm16",
      sample_rate: 16000,
      data: samples.toString("base64"),
    });
  }
  armGuardsIdleOnly() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(
      () => this.fail("Venus session closed after 90 s idle (cloud GPU cost guard)."),
      IDLE_MS,
    );
  }
  async sendFrame() {
    if (!this.connected || this.capturing) return;
    this.capturing = true;
    try {
      const frame = await this.frame(true);
      if (!this.connected || !frame?.startsWith("data:image/jpeg;base64,"))
        return;
      const data = frame.split(",")[1];
      // Venus rejects frames over 190 KB; dropping beats a session error.
      if (Buffer.byteLength(data, "base64") > MAX_JPEG_BYTES) {
        this.droppedFrames++;
        return;
      }
      this.send({ type: "video_frame", data });
    } catch {
      // A missed frame is not fatal; the next second retries.
    } finally {
      this.capturing = false;
    }
  }
  async ask() {
    this.done(
      "Ask Venus by voice. You can still type built-in commands like “scroll down”.",
    );
  }
  interrupt() {
    this.cancel?.();
  }
  close() {
    if (this.ws?.readyState === 1) {
      try {
        this.ws.send(JSON.stringify({ type: "stop_session" }));
      } catch {}
    }
    this.controller.abort();
    clearTimeout(this.timer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.capTimer);
    clearInterval(this.frameTimer);
    this.connected = false;
    this.parts = [];
    this.ws?.close();
  }
  fail(message) {
    if (this.controller.signal.aborted) return;
    this.close();
    this.error(message);
  }
}
module.exports = Venus;
module.exports.venusSocketUrl = venusSocketUrl;
