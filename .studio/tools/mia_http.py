# SPDX-License-Identifier: GPL-3.0-or-later
"""Loopback adapter. Explicit routes serve only indexed project and preview media."""
import hashlib
from pathlib import Path
import html
import json
import mimetypes
import os
import re
import secrets
import tomllib
import queue
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Lock, Thread
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit

from . import mia_core as core, mia_sound as sound, mia_review, paths, studio
from .engine_executor import EngineRefusal
from .mia_client import code_stamp

# Microphone takes are auditioned from in-page blob: URLs before anything is kept (recorded-audio.md). Scripts come
# only from this origin; 'wasm-unsafe-eval' lets them compile WebAssembly (the live graph DSP, #92) and allows no
# JavaScript eval.
CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; media-src 'self' blob:; connect-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
# The live graph DSP compiled to WebAssembly by the image's engine stage (docs/architecture/rust-core.md); a fallback
# environment (container/fallback-setup.sh) keeps it in .cache/engine.
LIVE_GRAPH_WASM = Path(os.environ.get("MIA_ENGINE_DIR") or ("/opt/mia/engine" if os.environ.get("MIA_CONTAINER") == "1" else
                       Path(__file__).resolve().parents[1] / ".cache/engine")) / "live-graph.wasm"
mimetypes.add_type("application/wasm", ".wasm")
STATIC = {"/sample-lab.js": "sample-lab.js", "/lab-timeline.js": "lab-timeline.js", "/lab-lanes.js": "lab-lanes.js", "/lab-monitor.js": "lab-monitor.js", "/audio-edit.js": "audio-edit.js", "/take-recorder.js": "take-recorder.js", "/mic-capture.js": "mic-capture.js", "/mic-worklet.js": "mic-worklet.js", "/melody-notes.js": "melody-notes.js", "/melody-plan.js": "melody-plan.js", "/melody-transcriber.js": "melody-transcriber.js", "/melody-worker.js": "melody-worker.js", "/acoustic-evidence.js": "acoustic-evidence.js", "/graph-instrument-ui.js": "graph-instrument-ui.js", "/sound-lab.js": "sound-lab.js", "/": "index.html", "/app.js": "app.js", "/composition.js": "composition.js", "/track-header.js": "track-header.js", "/mixing-model.js": "mixing-model.js", "/review-model.js": "review-model.js", "/review-credits.js": "review-credits.js", "/song-model.js": "song-model.js", "/song-player.js": "song-player.js", "/song-recordings.js": "song-recordings.js", "/song-places.js": "song-places.js", "/arrangement-create.js": "arrangement-create.js", "/studio-model.js": "studio-model.js", "/clip-editing.js": "clip-editing.js", "/clip-movement.js": "clip-movement.js", "/clip-selection.js": "clip-selection.js", "/clip-clipboard.js": "clip-clipboard.js", "/clip-menu.js": "clip-menu.js", "/clip-repetition.js": "clip-repetition.js", "/studio-layout.js": "studio-layout.js", "/studio-resources.js": "studio-resources.js", "/beat-maker.js": "beat-maker.js", "/beat-maker-model.js": "beat-maker-model.js", "/beat-shape.js": "beat-shape.js", "/rhythm-surface.js": "rhythm-surface.js", "/beat-maker-audio.js": "beat-maker-audio.js", "/tool-input.js": "tool-input.js", "/bass-loop.js": "bass-loop.js", "/bass-loop-model.js": "bass-loop-model.js", "/sound-identity.js": "sound-identity.js", "/glyph-select.js": "glyph-select.js", "/understanding.js": "understanding.js", "/performance-ui.js": "performance-ui.js", "/style.css": "style.css", "/tokens.css": "tokens.css", "/theme.js": "theme.js",
          "/ui.js": "ui.js", "/glyphs.js": "glyphs.js", "/actions.js": "actions.js", "/shortcuts.js": "shortcuts.js", "/transport.js": "transport.js", "/workspace.js": "workspace.js", "/musical-edit.js": "musical-edit.js", "/musical-time.js": "musical-time.js", "/studio-gestures.js": "studio-gestures.js", "/vocal-editor.js": "vocal-editor.js", "/stem-monitor.js": "stem-monitor.js", "/production-ui.js": "production-ui.js", "/production-intelligence.js": "production-intelligence.js", "/curve-editor.js": "curve-editor.js", "/playhead.js": "playhead.js", "/scrub.js": "scrub.js", "/new-project.js": "new-project.js",
          "/keyboard-model.js": "keyboard-model.js", "/keyboard-audition.js": "keyboard-audition.js", "/live-instrument.js": "live-instrument.js", "/live-graph-dsp.js": "live-graph-dsp.js", "/live-graph-worklet.js": "live-graph-worklet.js", "/keyboard-capture.js": "keyboard-capture.js", "/keyboard-take.js": "keyboard-take.js", "/keyboard-take-view.js": "keyboard-take-view.js", "/keyboard-panel.js": "keyboard-panel.js", "/keyboard-surface.js": "keyboard-surface.js", "/academy.js": "academy.js", "/academy-model.js": "academy-model.js", "/academy-path.js": "academy-path.js", "/academy-lessons.js": "academy-lessons.js", "/academy-practice.js": "academy-practice.js", "/academy-sound.js": "academy-sound.js", "/academy-loop.js": "academy-loop.js", "/academy-loop-model.js": "academy-loop-model.js", "/academy-rhythm.js": "academy-rhythm.js", "/academy-rhythm-model.js": "academy-rhythm-model.js", "/academy-rhythm-lessons.js": "academy-rhythm-lessons.js", "/rhythm-pictures.js": "rhythm-pictures.js", "/lesson-beat.js": "lesson-beat.js", "/lesson-beat-player.js": "lesson-beat-player.js", "/kept-collection.js": "kept-collection.js", "/kept-beats.js": "kept-beats.js", "/academy-sound-model.js": "academy-sound-model.js", "/academy-sound-lessons.js": "academy-sound-lessons.js", "/sound-sketch-model.js": "sound-sketch-model.js", "/sound-sketch-voice.js": "sound-sketch-voice.js", "/sound-pictures.js": "sound-pictures.js", "/academy-piece.js": "academy-piece.js", "/academy-piece-model.js": "academy-piece-model.js", "/academy-piece-lessons.js": "academy-piece-lessons.js", "/lesson-piece.js": "lesson-piece.js", "/lesson-piece-player.js": "lesson-piece-player.js", "/piece-pictures.js": "piece-pictures.js", "/kept-pieces.js": "kept-pieces.js", "/pitch-shape.js": "pitch-shape.js", "/pitch-shape-pictures.js": "pitch-shape-pictures.js", "/lesson-phrase.js": "lesson-phrase.js", "/kept-phrases.js": "kept-phrases.js", "/phrase-player.js": "phrase-player.js", "/sketch-loop-player.js": "sketch-loop-player.js", "/lesson-playback.js": "lesson-playback.js", "/kept-sounds.js": "kept-sounds.js", "/kept-sounds-view.js": "kept-sounds-view.js", "/tonal-axis.js": "tonal-axis.js", "/docs-mode.js": "docs-mode.js", "/docs-catalog.js": "docs-catalog.js", "/docs-placement.js": "docs-placement.js", "/lynx-v4-layout.js": "lynx-v4-layout.js",
          "/creative-dock.js": "creative-dock.js", "/overdub.js": "overdub.js", "/overdub-model.js": "overdub-model.js", "/overdub-probe-worklet.js": "overdub-probe-worklet.js",
          "/page-audio.js": "page-audio.js", "/click-worklet.js": "click-worklet.js",
          "/capture-placement.js": "capture-placement.js", "/job-events.js": "job-events.js"}
EVIDENCE = {"overview.png", "piano-roll.png", "analysis.json", "rights.json",
            "render.json", "reproducibility.json"}


def project_review(project, run=None):
    folder = mia_review.review_path(project, run)
    page = mia_review.review_file(project, "index.html", run).read_text()
    charts = studio.chart_state(project, run)
    if charts["state"] != "available":
        # Charts are presentation drawn after the render (0.14.1): say where they are instead of broken images.
        message = {"pending": "The charts are being drawn. The audio and measurements above are ready; reload in a moment.",
                   "error": f"The charts could not be drawn ({charts.get('error')}). The audio and measurements are not affected. "
                            "Retry with Draw charts in Review or the production_charts operation.",
                   }.get(charts["state"], "This render has no charts.")
        page = re.sub(r'<div id="charts">.*?</div>', lambda _: f'<div id="charts"><p>{html.escape(message)}</p></div>', page, count=1, flags=re.S)
    files = paths.audio_files(project)
    route = {}
    if run:
        outputs = mia_review.manifest(project, run).get("outputs") or {}
        files = []
        for relative in outputs:
            parts = relative.split("/")
            if len(parts) != 2:
                continue
            try:
                files.append(mia_review.archived_audio(project, run, *parts))
            except (ValueError, FileNotFoundError):
                continue
        route["archive"] = run
    for file in files:
        link = quote(os.path.relpath(file, folder))
        replacement = "/audio?" + urlencode({"project": project.id, "group": file.parent.name, "name": file.name, **route})
        page = page.replace('="' + link + '"', '="' + html.escape(replacement, quote=True) + '"')
    for name in EVIDENCE | {project.id + ".mid"}:
        current = quote(os.path.relpath(paths.midi_dir(project) / name, folder)) if name.endswith(".mid") else name
        replacement = "/evidence?" + urlencode({"project": project.id, "name": name, **route})
        page = page.replace('="' + current + '"', '="' + html.escape(replacement, quote=True) + '"')
    return page.encode()


def media(query):
    if "audio_asset" in query:
        from .audio_assets import owned_project, verified
        project=owned_project(query["project"][0])
        return verified(project,query["audio_asset"][0],permission="use")[1]
    if "proposal_preview" in query:
        from .proposals import preview_audio
        return preview_audio(query["project"][0], query["proposal_preview"][0], query["alternative"][0])
    if "audio_preview" in query:
        from .audio_recipes import preview_file
        return preview_file(query["project"][0],query["audio_preview"][0])
    if "master" in query:
        import pathlib
        identity = query["master"][0]
        matches = [m for m in core.workspace.list_masters()
                   if m["intact"] and pathlib.Path(m["path"]).name == identity]
        if len(matches) != 1:
            raise ValueError("Unknown accepted master")
        directory = pathlib.Path(matches[0]["path"])
        return directory / (core.workspace.title_filename(matches[0]["title"]) + ".mp3")
    if "experiment" in query:
        return core.experiment_audio(query["experiment"][0], int(query["index"][0]))
    if "voice_preview" in query:
        from .voice_library import preview_path

        return preview_path(query["voice_preview"][0])
    if "graph_experiment" in query:
        from .sound_graph_resources import experiment_audio
        return experiment_audio(query["project"][0], query["graph_experiment"][0], int(query["index"][0]))
    if "melody_audition" in query:
        from .melody_audition import audio_file as melody_file
        return melody_file(query["melody_audition"][0])
    if "live_sample" in query:
        from .live_instruments import sample_file
        return sample_file(query)
    if "graph_preview" in query:
        from .sound_graph_render import audio_file
        return audio_file(query["graph_preview"][0])
    if "preview" in query:
        return sound.cache_location(query["preview"][0]) / "audio.wav"
    project = studio.load(query["project"][0])
    if "monitor_stem" in query:
        from .stem_monitor import audio_file
        return audio_file(project, query.get("archive", [None])[0], query["monitor_stem"][0])
    if "take" in query:
        return mia_review.retained_audio(project, query["take"][0], query.get("performance", [None])[0])
    if "archive" in query:
        return mia_review.archived_audio(project, query["archive"][0], query["group"][0], query["name"][0])
    if "audition" in query:
        from .stage_store import passages_root
        job = core.job_status(query["audition"][0])
        file = Path((job.get("audition") or {}).get("file") or "") if job.get("state") == "passed" else None
        if job["project"] != project.id or file is None or not file.resolve().is_relative_to(passages_root().resolve()) or not file.is_file():
            raise ValueError("Unknown completed audition")
        return file
    if "run" in query:
        job = core.job_status(query["run"][0])
        if job["project"] != project.id or job["state"] not in {"passed", "review"}:
            raise ValueError("Unknown completed project job")
        return paths.resolve(f"project:Renders/Runs/{job['id']}/Masters/{job['candidate']}", project)
    name, group = query["name"][0], query["group"][0]
    for file in paths.audio_files(project):
        if file.name == name and file.parent.name == group and file.suffix in {".wav", ".flac", ".mp3"}:
            if file.resolve().is_relative_to(paths.project_dir(project).resolve()):
                return file
    raise ValueError("Unknown project audio")


def source_identity():
    """The running source as a developer sees it; see tools.runtime_identity."""
    from .runtime_identity import source_identity as identity
    return identity()


def serve(port):
    # Heavy operations run in recycled worker processes (#94); MIA_SERVER_WORKERS=0 keeps them in this process.
    # Behind the service front (#114, docs/architecture/service-front.md) this server is the front's operation
    # worker: it listens on a private loopback port, answers for the front's public port (MIA_PUBLIC_PORT) and
    # ends when the front does (its standard input is the front's pipe).
    public = int(os.environ["MIA_PUBLIC_PORT"]) if os.environ.get("MIA_FRONT") == "1" else None
    with make_server(port, workers=os.environ.get("MIA_SERVER_WORKERS", "1") != "0", public_port=public) as server:
        if public is None:
            print(f"Mia · Open http://127.0.0.1:{port}", flush=True)
        else:
            Thread(target=_end_with_front, name="mia-front-pipe", daemon=True).start()
            print(f"Mia · Open http://127.0.0.1:{public} (operation worker on 127.0.0.1:{port})", flush=True)
        if os.environ.get("MIA_STOP_WHEN_CLOSED") == "1":
            stop_when_closed(server).start()
        server.serve_forever()


def stop_when_closed(server, **timing):
    """Ends the server after its last page closed, once no request, job or command in the container is unfinished."""
    from .unattended import UnattendedStop, commands_in_container
    watch = JobWatch()

    def busy():
        _, waiting = watch()
        if waiting:
            core.start_queued()
        return (server.answering() or watch.last is not None and watch.last[2]
                or os.environ.get("MIA_CONTAINER") == "1" and commands_in_container())

    def stop():
        print("Mia stops: its last page was closed.", flush=True)
        server.shutdown()

    return UnattendedStop(pages=server.events.listening, requests=lambda: server.accepted, busy=busy, stop=stop, **timing)


def _end_with_front():
    try:
        while os.read(0, 4096):     # not sys.stdin: a thread waiting in its buffer breaks the interpreter's exit
            pass
    except OSError:
        pass
    os._exit(0)


# The service front's scopes (#114): what a socket client must hold to run an operation of each effect.
SCOPE = {"read": "read", "derive": "read", "render": "render"}   # every other effect changes state: `edit`


def front_table(token):
    """What the service front serves itself and how it admits socket clients: the interface files with their
    content types, the content security policy, the scope of every operation and the client registry. The front
    reads it once, when the worker is ready."""
    from .operations import registry
    from .front_clients import registry_path
    files = {route: {"file": str(paths.resolve("studio:mia-ui/" + name)), "type": _content_type(name)}
             for route, name in STATIC.items()}
    files["/live-graph.wasm"] = {"file": str(LIVE_GRAPH_WASM), "type": _content_type("live-graph.wasm")}
    files["/mia-logo.svg"] = {"file": str(paths.resolve("studio:docs/brand/mia-harmonic-ribbon.svg")),
                              "type": _content_type("mia-harmonic-ribbon.svg")}
    scopes = {name: SCOPE.get(declared.effect.value, "edit") for name, declared in registry().items()}
    return {"static": files, "csp": CSP, "scopes": scopes, "clients": str(registry_path())}


def _content_type(name):
    return mimetypes.guess_type(name)[0] or "application/octet-stream"


def make_server(port, *, workers=False, public_port=None):
    """The loopback server, bound and ready to serve (tests drive it directly and shut it down). With `workers`, the
    operations tools.operations.in_worker names run in recycled worker processes (tools.op_worker). With
    `public_port` it is the service front's worker: it listens on `port` but answers for the front's address."""
    if not 1024 <= port <= 65535:
        raise ValueError("Use a port between 1024 and 65535")
    host = f"127.0.0.1:{public_port or port}"
    origin = f"http://{host}"
    token = secrets.token_urlsafe(32)
    workspace = paths.instance_identity()
    location = paths.describe()
    version = tomllib.loads(paths.resolve("studio:pyproject.toml").read_text())["project"]["version"]
    build = source_identity()
    from .runtime_identity import environment
    runtime = environment()
    code = code_stamp()     # the command line sends work here only while the source on disk is the one loaded
    pool = None
    if workers:
        from .op_worker import WorkerPool
        pool = WorkerPool()

    class Handler(BaseHTTPRequestHandler):
        def response_headers(self, status, kind, length):
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(length))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy",
                             CSP)
            self.end_headers()

        def response(self, status, value):
            data = json.dumps(value, allow_nan=False).encode()
            self.response_headers(status, "application/json", len(data))
            self.wfile.write(data)

        def valid_host(self):
            if self.headers.get("Host") != host:
                self.response(403, {"error": "Use the printed loopback address"})
                return False
            return True

        def file(self, file):
            size = file.stat().st_size
            start, end = 0, size - 1
            requested = self.headers.get("Range")
            kind = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
            if requested:
                match = re.fullmatch(r"bytes=(\d*)-(\d*)", requested)
                if not match or not any(match.groups()):
                    self.send_error(416)
                    return
                lower, upper = match.groups()
                if lower:
                    start = int(lower)
                    end = min(end, int(upper)) if upper else end
                else:
                    start = max(0, size - int(upper))
                if not 0 <= start <= end:
                    self.send_error(416)
                    return
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            else:
                self.send_response(200)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(end - start + 1))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy",
                             CSP)
            self.end_headers()
            with file.open("rb") as stream:
                stream.seek(start)
                remaining = end - start + 1
                while remaining:
                    block = stream.read(min(65536, remaining))
                    if not block:
                        break
                    self.wfile.write(block)
                    remaining -= len(block)

        def events(self):
            """Server-Sent Events: `jobs` with the current job list whenever a job's state changes (#83)."""
            client = self.server.events.subscribe() if hasattr(self.server, "events") else None
            if client is None:
                self.response(503, {"error": "busy: too many event streams are open. Close a Mia tab.", "refusal": "busy"})
                return
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Content-Security-Policy", CSP)
                self.end_headers()
                self.wfile.write(b"retry: 2000\n\n")
                self.wfile.flush()
                while True:
                    try:
                        item = client.get(timeout=EVENT_KEEPALIVE)
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
                        continue
                    if item is None:
                        return
                    sequence, payload = item
                    self.wfile.write(f"id: {sequence}\nevent: jobs\ndata: {payload}\n\n".encode())
                    self.wfile.flush()
            finally:
                self.server.events.unsubscribe(client)

        def do_GET(self):
            if not self.valid_host():
                return
            url = urlsplit(self.path)
            try:
                if url.path in STATIC:
                    self.file(paths.resolve("studio:mia-ui/" + STATIC[url.path]))
                elif url.path == "/live-graph.wasm":
                    self.file(LIVE_GRAPH_WASM)
                elif url.path == "/mia-logo.svg":
                    self.file(paths.resolve("studio:docs/brand/mia-harmonic-ribbon.svg"))
                elif url.path == "/api/session":
                    self.response(200, {"token": token, "version": version, "build": build, "runtime": runtime, "workspace": workspace, "location": location, "pid": os.getpid(), "code": code})
                elif url.path == "/api/front" and secrets.compare_digest(self.headers.get("X-Mia-Token", ""), token):
                    self.response(200, front_table(token))
                elif url.path == "/api/events":
                    self.events()
                elif url.path == "/audio":
                    self.file(media(parse_qs(url.query)))
                elif url.path in {"/review", "/evidence"}:
                    query = parse_qs(url.query)
                    project = studio.load(query["project"][0])
                    run = query.get("archive", [None])[0]
                    if url.path == "/review":
                        data = project_review(project, run)
                        self.response_headers(200, "text/html; charset=utf-8", len(data))
                        self.wfile.write(data)
                    else:
                        name = query["name"][0]
                        if name in EVIDENCE:
                            self.file(mia_review.review_file(project, name, run))
                        elif name == project.id + ".mid":
                            self.file(paths.resolve(f"project:Renders/Runs/{paths.identifier(run)}/MIDI/{name}" if run
                                                    else f"project:Composition/MIDI/{name}", project))
                        else:
                            self.response(404, {"error": "Unknown review evidence"})
                else:
                    self.response(404, {"error": "Unknown route"})
            except (ValueError, KeyError, FileNotFoundError):
                self.response(404, {"error": "Artifact unavailable"})
            except TimeoutError:
                self.response(408, {"error": "Timed out receiving the complete recording"})
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_POST(self):
            if not self.valid_host():
                return
            route=urlsplit(self.path)
            # The page sends its Origin; the command line (#94, tools.mia_client) sends none, which a browser never
            # does, and names itself. Both need the session token, so the loopback trust boundary is unchanged.
            browser = self.headers.get("Origin") == origin
            command_line = ("Origin" not in self.headers and self.headers.get("X-Mia-Transport") == "cli"
                            and route.path == "/api/operation")
            if (route.path not in {"/api/operation","/api/audio-import"} or not (browser or command_line)
                    or not secrets.compare_digest(self.headers.get("X-Mia-Token", ""), token)):
                self.response(403, {"error": "Operation requires the local Mia interface"})
                return
            try:
                count = int(self.headers["Content-Length"])
                if route.path=="/api/audio-import":
                    from .audio_assets import import_recording
                    metadata=self.headers.get("X-Mia-Audio-Metadata","")
                    if self.headers.get_content_type()!="application/octet-stream" or not 0<len(metadata)<=8192:
                        raise ValueError("Expected bounded audio metadata and a local file body")
                    if not upload_lock.acquire(blocking=False):
                        self.response(409,{"error":"Another recording is being imported"})
                        return
                    try:
                        self.connection.settimeout(8)
                        document=json.loads(unquote(metadata))
                        project=parse_qs(route.query)["project"][0]
                        result=import_recording(project,document["filename"],self.rfile,count,
                                                document["rights"],document.get("name"))
                        self.response(200,{"result":result})
                    finally:
                        upload_lock.release()
                    return
                if not 0 < count <= 65536 or self.headers.get_content_type() != "application/json":
                    raise ValueError("Expected a bounded JSON request")
                value = json.loads(self.rfile.read(count))
                from .operations import TRANSPORT
                key = lock_key(value["operation"], value["arguments"])
                lock = locks.get(key) if key else None
                if lock is not None and not lock.acquire(timeout=LOCK_WAIT):
                    self.response(503, {"error": f"busy: another change to {key[1] or 'the workspace'} is still "
                                                 f"running after {LOCK_WAIT:g} s. Try again in a moment.", "refusal": "busy"})
                    return
                name = "browser" if browser else "cli"
                transport = TRANSPORT.set(name)
                try:
                    if pool is not None and in_worker(value["operation"], value["arguments"]):
                        result = pool.call(value["operation"], value["arguments"], name)
                    else:
                        result = core.dispatch(value["operation"], value["arguments"])
                        heavy.check(value["operation"])
                finally:
                    TRANSPORT.reset(transport)
                    if lock is not None:
                        lock.release()
                self.response(200, {"result": result})
            except EngineRefusal as error:
                # The engine owner thread did not take or finish the call; the rest of the API keeps answering.
                self.response(503, {"error": str(error), "refusal": error.reason})
            except (ValueError, TypeError, KeyError, FileNotFoundError, FileExistsError) as error:
                self.response(400, {"error": str(error)})
            except TimeoutError:
                self.response(408, {"error": "Timed out receiving the complete recording"})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as error:
                self.log_error("%s", error)
                self.response(500, {"error": "Operation failed. See the Mia terminal."})

    from .operations import in_worker
    upload_lock = Lock()
    locks = ResourceLocks()
    heavy = HeavyModules(enabled=pool is not None)
    # Requests must still name 127.0.0.1:port (Host and Origin checks above). Inside the container the server
    # listens on the container's own interface, published only to the host's loopback by the launcher.
    bind = "127.0.0.1" if public_port else os.environ.get("MIA_BIND_ADDRESS", "127.0.0.1")
    server = PooledServer((bind, port), Handler)
    server.workers, server.heavy = pool, heavy
    return server


# Modules that must not stay in the long-lived server (#94): an operation that loads one in process is reported once
# in the log, so a missing tools.operations.IN_WORKER entry is visible. numpy and soundfile are allowed.
HEAVY = ("dawdreamer", "librosa", "scipy", "numba", "matplotlib", "pedalboard", "sklearn")


class HeavyModules:
    def __init__(self, enabled):
        import sys
        self.enabled = enabled
        self.modules = sys.modules
        self.seen = {name for name in HEAVY if name in sys.modules}
        self.loaded = []      # (operation, module) in the order they were first seen

    def check(self, operation):
        if not self.enabled or len(self.seen) == len(HEAVY):
            return
        for name in HEAVY:
            if name not in self.seen and name in self.modules:
                self.seen.add(name)
                self.loaded.append((operation, name))
                print(f"Mia: operation {operation} loaded {name} into the server process; it belongs in "
                      "tools.operations.IN_WORKER", flush=True)


# Per-resource locking (#83, replaces the single dispatch lock). Reads (effect `read`) take no lock: they read
# files that every writer replaces atomically, as they always have against the CLI and render workers. Every other
# operation holds the lock of the project it names (`project_id`), or the workspace lock when it names none, so
# edits of one project stay serialized while other projects, reads, media and jobs keep answering. Native engine
# work runs on the engine owner thread (engine_executor.py) whatever lock its operation holds.
LOCK_WAIT = 30.0


def lock_key(operation, arguments):
    from .operations import Effect, registry
    declared = registry().get(operation) if isinstance(operation, str) else None
    if declared is None or declared.effect is Effect.READ:
        return None
    project = arguments.get("project_id") if isinstance(arguments, dict) else None
    return ("project", project) if isinstance(project, str) else ("workspace", None)


class ResourceLocks:
    def __init__(self):
        self._guard = Lock()
        self._locks = {}

    def get(self, key):
        with self._guard:
            return self._locks.setdefault(key, Lock())


# The request pool (#83): a bounded set of reused handler threads and a bounded queue in front of them, with a
# listen backlog of 64. Past the queue a connection gets an immediate 503 `busy` instead of a stall or a reset.
POOL_THREADS = 24
POOL_QUEUE = 48
BACKLOG = 64
BUSY = (b"HTTP/1.0 503 Service Unavailable\r\nContent-Type: application/json\r\nRetry-After: 1\r\n"
        b"Cache-Control: no-store\r\nConnection: close\r\nContent-Length: %d\r\n\r\n%s")


class PooledServer(HTTPServer):
    request_queue_size = BACKLOG
    daemon_threads = True

    def __init__(self, address, handler, threads=POOL_THREADS, queued=POOL_QUEUE):
        self._work = queue.Queue(maxsize=queued)
        self._limit = threads
        self._threads = []
        self._idle = 0
        self._count = Lock()
        self.accepted = 0
        self.events = Events()
        super().__init__(address, handler)

    def _serve(self):
        while True:
            with self._count:
                self._idle += 1
            item = self._work.get()
            with self._count:
                self._idle -= 1
            if item is None:
                return
            request, address = item
            try:
                self.finish_request(request, address)
            except Exception:
                self.handle_error(request, address)
            finally:
                self.shutdown_request(request)

    def answering(self):
        """Whether a request is waiting or being answered (an open event stream is one)."""
        with self._count:
            return self._idle < len(self._threads) or not self._work.empty()

    def process_request(self, request, client_address):
        self.accepted += 1
        try:
            self._work.put_nowait((request, client_address))
        except queue.Full:
            self._refuse(request)
            return
        with self._count:
            grow = self._idle < self._work.qsize() and len(self._threads) < self._limit
            if grow:
                thread = Thread(target=self._serve, name=f"mia-request-{len(self._threads) + 1}", daemon=True)
                self._threads.append(thread)
        if grow:
            thread.start()

    def _refuse(self, request):
        body = json.dumps({"error": "busy: Mia is answering too many requests at once. Try again in a moment.",
                           "refusal": "busy"}).encode()
        try:
            request.settimeout(0.05)
            try:
                request.recv(65536)   # read what has arrived, so closing does not reset the connection
            except OSError:
                pass
            request.sendall(BUSY % (len(body), body))
        except OSError:
            pass
        finally:
            self.shutdown_request(request)

    def server_close(self):
        super().server_close()
        self.events.close()
        if getattr(self, "workers", None) is not None:
            self.workers.close()
        for _ in self._threads:
            try:
                self._work.put_nowait(None)
            except queue.Full:
                break


# The event stream (#83): `GET /api/events` sends Server-Sent Events for job and chart state, so the UI no longer
# polls. One watcher thread runs only while a client listens; it compares a cheap fingerprint of the job folder
# (file times and worker liveness) every EVENT_INTERVAL while a job is unfinished, else every
# EVENT_IDLE_INTERVAL, and sends the `jobs` list only when it changed.
EVENT_INTERVAL = 0.5
EVENT_IDLE_INTERVAL = 2.0   # while no job is unfinished; the page reads jobs itself after it starts one
EVENT_KEEPALIVE = 5.0       # also how a closed page is noticed: writing to it fails
EVENT_CLIENTS = 8


class Events:
    def __init__(self):
        self._lock = Lock()
        self._clients = []
        self._closed = False
        self._watcher = None
        self.latest = None     # (sequence, payload) of the last jobs event

    def listening(self):
        with self._lock:
            return len(self._clients)

    def subscribe(self):
        with self._lock:
            if self._closed or len(self._clients) >= EVENT_CLIENTS:
                return None
            client = queue.Queue(maxsize=8)
            self._clients.append(client)
            if self._watcher is None:
                self._watcher = Thread(target=self._watch, name="mia-events", daemon=True)
                self._watcher.start()
            if self.latest is not None:
                client.put_nowait(self.latest)
            return client

    def unsubscribe(self, client):
        with self._lock:
            if client in self._clients:
                self._clients.remove(client)

    def close(self):
        with self._lock:
            self._closed = True
            for client in self._clients:
                try:
                    client.put_nowait(None)
                except queue.Full:
                    pass

    def _publish(self, payload):
        with self._lock:
            sequence = (self.latest[0] + 1) if self.latest else 1
            self.latest = (sequence, payload)
            for client in list(self._clients):
                try:
                    client.put_nowait(self.latest)
                except queue.Full:   # a client that stopped reading is dropped, never waited for
                    self._clients.remove(client)
                    try:
                        client.get_nowait()
                        client.put_nowait(None)
                    except (queue.Empty, queue.Full):
                        pass

    def _watch(self):
        previous, fingerprint = None, JobWatch()
        while True:
            with self._lock:
                if self._closed or not self._clients:
                    self._watcher = None
                    self.latest = None
                    return
            try:
                current = fingerprint()
                if current != previous:
                    if current[1]:
                        core.start_queued()       # a worker that ended without starting the next job
                        current = fingerprint()
                    previous = current
                    self._publish(json.dumps(core.jobs(), allow_nan=False))
            except Exception as error:   # the stream reports; it never stops the server
                print(f"Mia events: {error}", flush=True)
            busy = fingerprint.last is None or fingerprint.last[2]
            time.sleep(EVENT_INTERVAL if busy else EVENT_IDLE_INTERVAL)


class JobWatch:
    """A cheap fingerprint of the job folder for the event stream: a finished job (result written, worker gone) is
    remembered and only its presence is checked again; unfinished ones are compared by file times and worker
    liveness. `waiting` says whether a job waits for a worker, so the queue may need starting."""

    def __init__(self):
        self.final = set()
        self.last = None    # (folder time, fingerprint, whether any job was unfinished)

    def __call__(self):
        root = core.job_root()
        try:
            folder_time = root.stat().st_mtime_ns
        except OSError:
            return ((), False)
        # Nothing unfinished and no job folder added or removed: nothing can have changed (one stat per check).
        if self.last and self.last[0] == folder_time and not self.last[2]:
            return self.last[1]
        items, waiting, unfinished = [], False, False
        for folder in sorted(root.iterdir()):
            if folder.name in self.final:
                items.append((folder.name, "final"))
                continue
            if not folder.is_dir():
                continue
            stamps = []
            for name in ("job.json", "started.json", "result.json"):
                try:
                    stamps.append((folder / name).stat().st_mtime_ns)
                except OSError:
                    stamps.append(None)
            if stamps[0] is not None:
                try:
                    record = json.loads((folder / "job.json").read_text())
                except (OSError, ValueError):
                    record = {}
                alive = core._alive(record)
                stamps.append(alive)
                if stamps[2] is None:
                    waiting = waiting or not alive
                    unfinished = True
                elif not alive:
                    self.final.add(folder.name)
                else:
                    unfinished = True   # charts may still be drawn
            items.append((folder.name, tuple(stamps)))
        self.last = (folder_time, (tuple(items), waiting), unfinished)
        return self.last[1]
