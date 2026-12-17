# Venus Live (your cloud GPU)

Venus Live runs Realtime-Venus-Omni (MiniCPM-o 4.5) on a GPU you control
instead of on this computer. It is the cloud counterpart of MiniCPM Live:
while listening, Opensky streams microphone audio and one screen image per
second to your endpoint, even in silence. Replies appear as text in the bar.

Unlike MiniCPM Live, a finished spoken reply can trigger a desktop action.
Venus has no GUI action training and no tool channel, so Opensky parses the
reply conservatively (`app/venus-actions.js`): explicit tags such as
`[[scroll:down]]`, `[[open:calculator]]`, `[[click:512,340]]`, plus a small
set of unambiguous spoken commitments for scroll/open. Coordinates are never
guessed from prose. Every step still passes `commands.validate()` and the
normal review guard before any input is sent.

## Setup

1. Deploy Realtime-Venus-Omni somewhere reachable over HTTPS/WSS (the
   reference deployment is Modal; any host serving the Venus demo-server
   `/ws?mode=omni&source=live` protocol works).
2. Set the endpoint in the environment before starting Opensky. The URL is
   a credential if your deployment has no auth: never commit it.

   ```powershell
   $env:OPENSKY_VENUS_URL = "https://your-venus-endpoint"
   npm start
   ```

3. In Opensky choose **Settings → Connection → Venus Live · Your cloud
   GPU**, save, then start voice. A cold GPU can take ~40 s to answer;
   Opensky waits up to 150 s for `ready`.

## Cost guards

Cloud GPUs bill by the hour, so the client enforces:

- no `OPENSKY_VENUS_URL` → refuses to connect, nothing is woken up;
- 90 s without microphone audio → session closes;
- 15 minutes → session closes;
- Stop/close sends `stop_session` and stops all forwarding immediately.

Your deployment should also scale to zero when idle (for example Modal
`min_containers=0` with a short scaledown window).

## Limits

- One session at a time (upstream Venus limit).
- Screen frames over 190 KB are dropped, not sent; very busy screens may
  lose some frames.
- Typed input still uses built-in local commands; Venus has no text input
  channel.
- Action parsing from speech is best-effort. For precise clicking, use a
  vision-model connection; Venus is for fast streaming perception.
