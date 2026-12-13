# Service front

The service front (`mia-front`, [issue #114](https://github.com/ApeDevil/mia/issues/114), roadmap piece S4 of program #71) is the process the browser, the command line and local clients talk to. It is a small Rust executable in the engine workspace (`.studio/engine/crates/mia-front`), built by the image's engine stage into `/opt/mia/engine/mia-front`. The Python server (`tools/mia_http.py`) runs behind it as its **operation worker**: operations, per-project locks, the job queue and the event stream stay in Python until they are ported, so results and refusals are the Python server's, byte for byte.

Whether the front replaces the Python HTTP server as the process the browser talks to is owner decision **D5**, taken on this piece's pull request. `MIA_SERVICE_FRONT=0` in the machine settings runs the Python server directly, exactly as before.

## Processes

`music ui --port PORT` (what `mia start` runs in the container) starts the front when the image has one:

```
mia-front --port PORT [--socket $MIA_SOCKET] -- music ui      # the front
  music ui --port WORKER  with MIA_FRONT=1, MIA_PUBLIC_PORT=PORT, MIA_BIND_ADDRESS=127.0.0.1   # its worker
```

- The front binds the public port first (a port conflict is reported at once), then picks a free private loopback port for the worker and starts it. The worker listens on 127.0.0.1 only and answers for the public address: its Host and Origin checks name `127.0.0.1:PORT`.
- The front is ready when the worker answers its session and its route table (`GET /api/front`, with the session token): the interface files with their content types, the content security policy, the scope of every operation and the client registry's path. Until then every request gets the pool's `503 busy` answer, so `mia start` keeps polling as before.
- The worker's standard input is a pipe from the front: when the front ends for any reason, the worker ends too. When the worker ends, the front ends with its status, and the container stops. SIGTERM and SIGINT pass to the worker.
- Bind addresses are as before: loopback, or inside the container its own interface (`MIA_BIND_ADDRESS=0.0.0.0` in published network mode), which the launcher publishes only on the host's loopback. Any other address is refused. Remote access is decision D4 (X4).

## Loopback port

The browser and the command line use the loopback port exactly as before, with the per-launch session token.

- The front checks the Host header (403 `Use the printed loopback address`), serves `GET /api/session` from the session it read at startup, and serves the interface files (`/`, the scripts and styles, `/live-graph.wasm`, `/mia-logo.svg`) with the Python server's headers, including single byte ranges. A Range it does not satisfy, or a file it cannot open, goes to the worker, which answers as it always has.
- Everything else (`/api/operation`, `/api/audio-import`, `/api/events`, `/audio`, `/review`, `/evidence`, unknown routes) passes to the worker unchanged: the request head as received, exactly Content-Length body bytes, and the worker's answer streamed back until it closes (event streams included). The worker checks Host, Origin and the token itself.
- Admission: at most 96 connections are served at once; past that a connection gets the same immediate `503 busy` the Python pool sends. The worker keeps its own pool of 24 threads and queue of 48 behind the front.

## Client socket

Local clients (Densho, Pren, scripts) use a Unix socket instead of the session token: `$XDG_RUNTIME_DIR/mia/mia.sock`, in a folder of mode 0700, the socket itself 0600. The launcher mounts the host's `$XDG_RUNTIME_DIR/mia` into the container at the same path and names the socket in `MIA_SOCKET`; without `XDG_RUNTIME_DIR` there is no socket and the loopback port works as before.

- Every request carries `Authorization: Bearer TOKEN` of a client in the registry, else `401` with `refusal: "unauthorized"`.
- Clients are managed on the host: `mia client add NAME SCOPES` (scopes `read`, `edit`, `render`, comma-separated; the token is printed once), `mia client remove NAME`, `mia client list`. The registry is `front-clients.json` in machine state (mode 0600, `tools/front_clients.py`) and holds only the SHA-256 of each token. The front reads it again whenever it changes, so no restart is needed.
- An operation needs the scope of its declared effect: `read` and `derive` need `read`, `render` needs `render`, and every effect that changes state (`mutate`, `create`, `cache`, `presentation`) needs `edit`. An unknown operation needs `edit` (the worker refuses it anyway). A body the front cannot read needs every scope, so nothing runs that the client was not granted. A missing scope is `403` with `refusal: "scope"`, naming the operation and the scope.
- An allowed operation goes to the worker as a command-line request (`X-Mia-Transport: cli`) with the session token, which socket clients never see: their `GET /api/session` returns the session without `token`, plus `client` with their name and scopes. The worker records the `cli` transport, takes the same locks and answers with the same result or refusal.
- `GET` of media, review, evidence and events needs `read`. Recording uploads (`/api/audio-import`) are refused on the socket; they stay a page action.

## Measured

Cloud container (4 vCPU, image env-c908903b656d, synthetic workspace), front against the Python server alone (`MIA_SERVICE_FRONT=0`):

| | Python server alone | Front + worker |
|---|---|---|
| `mia start` until ready (podman run included), 3 runs | 0.75–0.90 s | 0.87–0.89 s |
| front process start to ready (front log) | | 0.28–0.34 s |
| idle CPU over 60 s after a session | | 0.017 % (both processes) |
| resident memory after a session | 44–46 MiB | 3.1 MiB front + 44–46 MiB worker |
| read operations through the port, medians of 60 (`jobs`, `projects`, `composition_inspect`, `time_describe`) | 0.4–2.1 ms | 0.6–2.7 ms |
| `./music mia jobs` on the host, 5 runs | 44–48 ms (149 ms first) | 42–56 ms |

The front's own overhead on a read is 0.1–0.6 ms; `GET /api/session` is answered by the front in 0.12–0.17 ms against 0.18–0.21 ms.

## Next

The front does not yet answer anything that needs Python's operations. The native project model of #104 is the basis for reads answered in Rust (project inspection, validation), then for moving the job queue and the event watcher into the front; each port keeps the Python path as the test oracle until its parity gate passes.
