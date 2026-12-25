# SPDX-License-Identifier: GPL-3.0-or-later
"""Mia's host launcher: the `mia` command, the Start Mia shortcut and the host side of `./music`.

Mia runs inside its canonical container (.studio/container/Containerfile). This launcher only manages that
container with rootless Podman and stores nothing but its own runtime files; it needs the system Python 3
standard library and Podman, never Mia's Python environment. Every operation it starts or stops belongs to
this application/workspace pair's container (named mia-<instance digest>); it never prunes or touches other
containers, images or volumes.

The application, the artist workspace and machine-local state are resolved by tools/paths.py (the same contract
Core uses). Each is mounted at its own absolute path, so paths, manifests and messages read the same inside and
outside. With a separate workspace: the application's .studio, `music` and Factory Shared read-only, the
workspace and the machine state folder read-write. The legacy combined layout keeps its earlier mounts. Never
mounted: the Git history, the rest of the home directory, credentials. `mia test` and `mia shell` are
development operations and mount the application's .studio read-write.
"""
from collections import deque
from contextlib import contextmanager
from datetime import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import shlex
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
import time

def _load(name):
    """A standard-library tool module of this application, loaded by path (the launcher runs on the host's system
    Python, not in Mia's environment)."""
    import importlib.util
    spec = importlib.util.spec_from_file_location(f"mia_launcher_{name}", Path(__file__).with_name(f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


PATHS = _load("paths")
APP = PATHS.APP
ROOT = APP  # the application root (kept for the shortcut, the shim and older tests)
STUDIO = PATHS.STUDIO
RUNTIME = PATHS.CACHE / "mia/launcher"
LOG = RUNTIME / "server.log"
STATE = PATHS.STATE
SETTINGS = PATHS.SETTINGS
CONTAINERFILE = STUDIO / "container/Containerfile"
WORKSPACE = PATHS.instance_identity()
CONTAINER = f"mia-{WORKSPACE[:12]}"
IMAGE_REPOSITORY = "localhost/mia"
DIGEST_LABEL = "io.mia.environment-digest"
PROFILE_LABEL = "io.mia.profile"
# Image profiles (#105): Containerfile targets that share every layer up to core. studio is the default.
PROFILES = ("core", "studio", "vocal")
DEFAULT_PROFILE = "studio"
WORKSPACE_LABEL = "io.mia.workspace"
MARKER = "Mia workspace launcher v2"
OLD_MARKERS = (b"Mia workspace launcher v1",)
SHORTCUT_MARKER = b"Mia workspace shortcut v1"
STARTUP_SECONDS = 60
# Paths inside the image (see Containerfile).
IMAGE_MODELS = "/opt/mia/models"
LEGACY_MOUNTS = ("Projects", "Shared", "Masters", ".studio")

HELP = """\
Open or manage Mia. Mia runs in its container; the host keeps the application, the workspace and machine state.

  mia                open Mia in the browser, starting it when needed; it stops by itself about a minute after
                     its last tab closed (MIA_STOP_WHEN_CLOSED=0 in the settings keeps it running)
  mia start          start Mia without opening a tab (reuses a running Mia)
  mia stop           stop Mia; the container is removed, the workspace is untouched
  mia restart        stop and start (picks up source and image changes)
  mia status         is Mia running, on which source and environment
  mia logs           the last 100 server log lines
  mia build [--profile core|studio|vocal]
                     build the Mia image for this workspace's dependency definition (profile: MIA_PROFILE,
                     default studio; vocal adds the voice runtimes)
  mia update         build when the definition changed, then restart a running Mia
  mia test [ARGS]    run the test suite (pytest ARGS) inside the container
  mia shell          an interactive shell inside the container
  mia doctor         check Podman, the image, mounts, port and Mia's runtime
  mia info           source, image and container identities, locations and mounts
  mia client add NAME SCOPES | remove NAME | list
                     local clients of Mia's socket ($XDG_RUNTIME_DIR/mia/mia.sock) and their scopes
                     (read, edit, render); a new client's token is shown once
  mia workspace      show the active creative workspace and where it was configured
  mia workspace init DIR
                     create a creative workspace in DIR (outside the application) and make it active
  mia workspace use DIR
                     make an existing workspace active (machine settings; the application is unchanged)
  mia workspace export FILE
                     write the whole workspace to one private archive with every file's
                     SHA-256 (Mia stopped; never inside the application or the workspace)
  mia workspace verify FILE
                     check an export's files against its manifest without writing anything
  mia workspace import FILE DIR
                     unpack a verified export into a new or empty DIR (then: mia workspace use DIR)
  mia record-source --commit SHA --export DIR
                     record the exact export overlaid into this workspace as its source identity
  mia ardour SESSION open an exported Ardour session in Ardour from the image (needs a desktop display)
  mia install-launcher | uninstall-launcher
                     register or remove the `mia` command and the Start Mia shortcut

./music ARGS runs a Mia Core command inside the container. Machine settings: see mia info (settings).
"""


class LauncherError(RuntimeError):
    pass


# --- Settings -------------------------------------------------------------------------------------------

def settings():
    """Machine-local settings (KEY=VALUE lines in the settings file that mia info names), overridden by the
    environment."""
    values = {"MIA_PORT": "8765", "MIA_CONTAINER_NETWORK": "auto", "MIA_PODMAN": "podman", "MIA_PROFILE": DEFAULT_PROFILE,
              "MIA_STOP_WHEN_CLOSED": "1"}
    values.update(PATHS.read_settings(SETTINGS))
    for key in list(values) + ["MIA_DIFFSINGER_BANK", "MIA_PIPER_MODELS", "MIA_BUILD_CA_BUNDLE", "MIA_BUILD_JOBS", "MIA_MEMORY",
                               "MIA_CPUS", "MIA_BROWSER_OPEN", "MIA_SERVICE_FRONT"]:
        if os.environ.get(key):
            values[key] = os.environ[key]
    return values


def port(config):
    value = int(config["MIA_PORT"])
    if not 1024 <= value <= 65535:
        raise LauncherError("MIA_PORT must be between 1024 and 65535")
    return value


def url(config):
    return f"http://127.0.0.1:{port(config)}"


def profile(config):
    """The image profile this machine runs: core (headless), studio (the default, with the browser UI) or vocal
    (studio plus the voice runtimes)."""
    value = config.get("MIA_PROFILE") or DEFAULT_PROFILE
    if value not in PROFILES:
        raise LauncherError(f"MIA_PROFILE must be one of {', '.join(PROFILES)} (see {SETTINGS})")
    return value


def on_macos():
    return platform.system() == "Darwin"


def network_mode(config):
    """`published`: the container's own network with the port published on the host's loopback only.
    `host`: share the host network (for hosts without user-mode networking, e.g. sandboxes without
    /dev/net/tun, or whose outbound proxy listens on the host's loopback); the server then binds the loopback
    itself."""
    mode = config["MIA_CONTAINER_NETWORK"]
    if mode == "auto" and on_macos():
        return "published"
    if mode == "auto":
        proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or ""
        loopback_proxy = any(host in proxy for host in ("127.0.0.1", "localhost", "[::1]"))
        return "published" if os.access("/dev/net/tun", os.R_OK | os.W_OK) and not loopback_proxy else "host"
    if mode not in ("published", "host"):
        raise LauncherError("MIA_CONTAINER_NETWORK must be auto, published or host")
    return mode


# --- Podman ---------------------------------------------------------------------------------------------

def podman_binary(config):
    binary = shutil.which(config["MIA_PODMAN"])
    if not binary:
        raise LauncherError("Podman is not installed. Install the distribution's podman package "
                            "(rootless use needs uidmap and subuid/subgid entries), then run mia build.")
    return binary


def podman(config, *args, check=True, capture=True, **kwargs):
    command = [podman_binary(config), *map(str, args)]
    result = subprocess.run(command, capture_output=capture, text=True, **kwargs)
    if check and result.returncode:
        detail = (result.stderr or "").strip().splitlines()
        raise LauncherError(f"{shlex.join(command[:3])} failed: {detail[-1] if detail else result.returncode}")
    return result


def rootless(config):
    return podman(config, "info", "--format", "{{.Host.Security.Rootless}}").stdout.strip() == "true"


def podman_available(config):
    """Whether Podman can run containers now. On macOS it cannot while its virtual machine is off."""
    if not on_macos() or podman(config, "info", check=False).returncode == 0:
        return True
    if podman(config, "machine", "inspect", "--format", "{{.State}}").stdout.strip() == "running":
        raise LauncherError("Podman's virtual machine is running but Podman did not respond. Run podman info.")
    return False


def ensure_podman_machine(config):
    """Start the virtual machine in which Podman runs containers on macOS."""
    if podman_available(config):
        return
    print("Starting Podman's virtual machine ...", flush=True)
    podman(config, "machine", "start")


def other_podman_work(config):
    """Whether Podman runs any container or image build, Mia's or not. Unknown counts as yes."""
    containers = podman(config, "ps", "--quiet", check=False)
    builds = subprocess.run(["pgrep", "-f", "podman.* build"], capture_output=True)
    return containers.returncode != 0 or bool(containers.stdout.strip()) or builds.returncode != 1


def shut_down_idle_podman_machine(config):
    """macOS: wait until Mia's container has ended, then shut down Podman's virtual machine unless it has other
    work. The launcher leaves this running beside the container, because nothing inside can stop the machine."""
    while True:
        podman(config, "wait", CONTAINER, check=False)
        if not podman_available(config):
            return
        with launcher_lock():
            state = container_state(config)
            if state is None or not state["running"]:
                if not other_podman_work(config):
                    podman(config, "machine", "stop")
                return
        time.sleep(5)


def watch_podman_machine():
    """Run shut_down_idle_podman_machine in its own process, which outlives this command and its terminal."""
    subprocess.Popen([sys.executable, str(Path(__file__).resolve()), MACHINE_WATCH], stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


@contextmanager
def launcher_lock():
    """One launcher command at a time changes this workspace's container or Podman's virtual machine."""
    RUNTIME.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (RUNTIME / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def user_options(config):
    """The container user that owns the mounted folders: the workstation user, never root. A rootful Podman
    virtual machine on macOS shares folders under their macOS owner, whom keep-id would map to root."""
    if on_macos() and not rootless(config):
        return [f"--user={os.getuid()}:{os.getgid()}"]
    return ["--userns=keep-id"] if os.geteuid() != 0 else []


def environment_digest():
    """The digest of the image's dependency definition (container/environment-digest)."""
    result = subprocess.run(["sh", str(STUDIO / "container/environment-digest")], capture_output=True, text=True,
                            check=True)
    return result.stdout.strip()


def environment_digest_cached():
    """environment_digest(), recomputed only when one of its input files changed (tools.mia_client, #94)."""
    return _load("mia_client").environment_digest(STUDIO, RUNTIME / "environment-digest.json")


def image_name(digest, image_profile=DEFAULT_PROFILE):
    """localhost/mia:env-<12 hex> for the default studio profile, env-<12 hex>-<profile> for the others."""
    suffix = "" if image_profile == DEFAULT_PROFILE else f"-{image_profile}"
    return f"{IMAGE_REPOSITORY}:env-{digest[:12]}{suffix}"


def image_exists(config, image):
    return podman(config, "image", "exists", image, check=False).returncode == 0


def container_state(config):
    """None when absent, else {"running": bool, "image_digest": label, "image_id": id}."""
    result = podman(config, "container", "inspect", CONTAINER, check=False)
    if result.returncode:
        return None
    data = json.loads(result.stdout)[0]
    labels = data.get("Config", {}).get("Labels") or {}
    return {"running": data["State"]["Running"], "image_digest": labels.get(DIGEST_LABEL),
            "profile": labels.get(PROFILE_LABEL), "image_id": data.get("Image"), "status": data["State"].get("Status")}


def required_image(config):
    digest = environment_digest()
    image = image_name(digest, profile(config))
    if not image_exists(config, image):
        raise LauncherError(f"The Mia image for this workspace's environment and the {profile(config)} profile ({image}) "
                            f"is not built. Run: mia build (first build downloads and compiles the runtime; it takes a while).")
    return digest, image


# --- Source identity, passed in because the container does not mount Git history ------------------------

def _source_record():
    """tools/source_record.py, loaded by path: the launcher runs on the host's system Python."""
    return _load("source_record")


def source_environment():
    """The running source. An overlaid workspace's installed-source record wins over its Git HEAD, which then
    names a private history rather than the running software."""
    try:
        recorded = _source_record().identity(ROOT)
    except OSError:
        recorded = None
    if recorded:
        return {"MIA_SOURCE_COMMIT": recorded["commit"], "MIA_SOURCE_BRANCH": recorded["branch"] or "",
                "MIA_SOURCE_MODIFIED": "1" if recorded["modified"] else "0", "MIA_SOURCE_KIND": "overlay"}

    def git(*args):
        try:
            result = subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True, timeout=5)
        except (OSError, subprocess.SubprocessError):
            return ""
        return result.stdout.strip() if result.returncode == 0 else ""
    commit = git("rev-parse", "HEAD")
    if not commit:
        return {}
    modified = bool(git("status", "--porcelain", "--untracked-files=no", "--", ".studio", "music"))
    return {"MIA_SOURCE_COMMIT": commit, "MIA_SOURCE_BRANCH": git("branch", "--show-current"),
            "MIA_SOURCE_MODIFIED": "1" if modified else "0"}


# --- The container's mounts and options -----------------------------------------------------------------

def model_mounts(config):
    """Voice models stay in persistent storage and are mounted read-only; the image never contains them."""
    mounts = []
    for key, target in (("MIA_DIFFSINGER_BANK", f"{IMAGE_MODELS}/diffsinger/Chiaki"),
                        ("MIA_PIPER_MODELS", f"{IMAGE_MODELS}/piper")):
        source = config.get(key)
        if source:
            path = Path(source).expanduser()
            if not path.is_dir():
                raise LauncherError(f"{key}={source} is not a directory (see {SETTINGS})")
            mounts.append((path.resolve(), target, "ro"))
    return mounts


TEST_STATE = STUDIO / ".cache/container/test-state"


def mounts(*, development=False):
    """(host path, mode) of every folder the container sees, each at the same absolute path. Ordinary operation
    keeps the application read-only; development (tests, shell) may write the application's .studio. The test
    suite ("test") sees no separate workspace at all: it builds its own disposable workspaces."""
    if development == "test" and PATHS.LAYOUT != "legacy-combined":
        result = [(STUDIO, "rw")]
        if PATHS.FACTORY.is_dir():
            result.append((PATHS.FACTORY, "ro"))
        return result + [(APP / "music", "ro")]
    if PATHS.LAYOUT == "legacy-combined":
        result = [(APP / name, "rw") for name in LEGACY_MOUNTS]
        if PATHS.STATE_ROOT != STUDIO:
            result.append((PATHS.STATE_ROOT, "rw"))
    else:
        result = [(STUDIO, "rw" if development else "ro")]
        if PATHS.FACTORY.is_dir():
            # `mia shell` is also the installation step that restores Factory samples (tools.restore_samples).
            result.append((PATHS.FACTORY, "rw" if development else "ro"))
        if PATHS.WORKSPACE is not None:
            result.append((PATHS.WORKSPACE, "rw"))
        result.append((PATHS.STATE_ROOT, "rw"))
    return result + [(APP / "music", "ro")]


def location_environment(development=False):
    """The same path contract inside the container: the configured workspace and the state folder, explicitly."""
    if development == "test" and PATHS.LAYOUT != "legacy-combined":
        return [("MIA_STATE_ROOT", str(TEST_STATE))]
    variables = [("MIA_STATE_ROOT", str(PATHS.STATE_ROOT))]
    setting = os.environ.get("MIA_WORKSPACE") or PATHS.read_settings(PATHS.STATE_ROOT / PATHS.SETTINGS_NAME).get("MIA_WORKSPACE")
    if PATHS.WORKSPACE is not None:
        variables.append(("MIA_WORKSPACE", str(PATHS.WORKSPACE)))
    elif setting:
        variables.append(("MIA_WORKSPACE", setting))  # the container reports the same problem as the host
    return variables


def container_options(config, digest, *, network, development=False):
    """podman run options shared by the server and one-off commands."""
    isolated = development == "test" and PATHS.LAYOUT != "legacy-combined"
    scratch = (TEST_STATE / "cache" if isolated else PATHS.CACHE) / "container"
    state = TEST_STATE / "state" if isolated else STATE
    tmp = scratch / "tmp"
    for folder in (tmp, scratch / "numba", scratch / "matplotlib", scratch / "pycache", state / "ardour"):
        folder.mkdir(parents=True, exist_ok=True)
    if development == "test":
        TEST_STATE.mkdir(parents=True, exist_ok=True)
    if PATHS.LAYOUT == "legacy-combined":
        for name in ("Projects", "Shared", "Masters"):
            (APP / name).mkdir(exist_ok=True)
    options = [
        # Rootless: files belong to the workstation user, never to root. (A root host user, as in some
        # sandboxes, is already that user; a user namespace there cannot share the host network.)
        *user_options(config),
        "--security-opt=no-new-privileges", "--cap-drop=all",
        "--read-only", "--tmpfs=/tmp:rw,nosuid,nodev,size=512m",
        f"--label={DIGEST_LABEL}={digest}", f"--label={WORKSPACE_LABEL}={PATHS.WORKSPACE or APP}",
        f"--label={PROFILE_LABEL}={profile(config)}",
        "--env=HOME=/tmp/mia-home",
        f"--env=TMPDIR={tmp}",                  # large render scratch on disk, in machine state
        f"--env=NUMBA_CACHE_DIR={scratch / 'numba'}",
        f"--env=MPLCONFIGDIR={scratch / 'matplotlib'}",
        # Compiled Python modules in the machine cache: the application is mounted read-only, and without them
        # every command recompiled Mia's source (#94). An empty value turns the image's no-bytecode default off.
        f"--env=PYTHONPYCACHEPREFIX={scratch / 'pycache'}", "--env=PYTHONDONTWRITEBYTECODE=",
        f"--env=MIA_PORT={port(config)}",       # the command line inside asks the running server first (#94)
        f"--env=MIA_ARDOUR_STATE={state / 'ardour'}",
        f"--env=MIA_ENVIRONMENT_DIGEST={digest}",
        f"--workdir={PATHS.WORKSPACE or APP}",
    ]
    for key, value in location_environment(development):
        options.append(f"--env={key}={value}")
    for path, mode in mounts(development=development):
        options.append(f"--volume={path}:{path}:{mode}")
    if on_macos():
        # virtiofs, macOS's folder sharing, cannot stat an open file after it is unlinked; temporary files need that.
        options.append(f"--mount=type=volume,destination={tmp},U=true")
    for source, target, mode in model_mounts(config):
        options.append(f"--volume={source}:{target}:{mode}")
    if config.get("MIA_MEMORY"):
        options.append(f"--memory={config['MIA_MEMORY']}")
    if config.get("MIA_CPUS"):
        options.append(f"--cpus={config['MIA_CPUS']}")
    if network == "none":
        options.append("--network=none")
    elif network == "host":
        options.append("--network=host")
    for key, value in source_environment().items():
        options.append(f"--env={key}={value}")
    return options


def server_command(config, digest, image):
    mode = network_mode(config)
    options = container_options(config, digest, network="host" if mode == "host" else "published")
    if mode == "published":
        options += [f"--publish=127.0.0.1:{port(config)}:{port(config)}", "--env=MIA_BIND_ADDRESS=0.0.0.0"]
    socket = socket_path()
    if socket is not None:
        # The service front's client socket (#114): the host's per-user runtime folder for Mia, at the same path.
        socket.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        options += [f"--volume={socket.parent}:{socket.parent}:rw", f"--env=MIA_SOCKET={socket}"]
    if config["MIA_STOP_WHEN_CLOSED"] != "0":
        options.append("--env=MIA_STOP_WHEN_CLOSED=1")  # the server ends after its last page closed (tools/unattended.py)
    if config.get("MIA_SERVICE_FRONT") == "0":
        options.append("--env=MIA_SERVICE_FRONT=0")     # the Python server alone, as before the front (#114)
    log = shlex.quote(str(LOG))
    entry = shlex.quote(str(APP / "music"))
    return ["run", "--detach", "--rm", f"--name={CONTAINER}", "--stop-timeout=10", *options, image,
            "sh", "-c", f"exec {entry} ui --port {port(config)} >> {log} 2>&1"]


def socket_path():
    """The service front's client socket on the host (#114), or None without a per-user runtime folder."""
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    return Path(runtime) / "mia/mia.sock" if runtime and Path(runtime).is_dir() else None


# --- Readiness ------------------------------------------------------------------------------------------

def session(config):
    """("ready", data) for this workspace's Mia, ("free", None) or ("occupied", None)."""
    from http.client import HTTPConnection, HTTPException   # imported here: the daemon path avoids it (#94)
    client = HTTPConnection("127.0.0.1", port(config), timeout=.35)
    try:
        client.request("GET", "/api/session")
        response = client.getresponse()
        if response.status == 200:
            data = json.loads(response.read(8192))
            if (isinstance(data, dict) and data.get("workspace") == WORKSPACE
                    and type(data.get("pid")) is int and isinstance(data.get("version"), str) and data.get("token")):
                return "ready", data
    except ConnectionRefusedError:
        return "free", None
    except (OSError, HTTPException, ValueError):
        pass
    finally:
        client.close()
    return "occupied", None


def conflict(config):
    inspect = f"lsof -nP -iTCP:{port(config)} -sTCP:LISTEN" if on_macos() else f"ss -ltnp 'sport = :{port(config)}'"
    return LauncherError(f"Port {port(config)} is in use by another application or workspace. Free it and retry. "
                         f"Inspect it with {inspect}, or set MIA_PORT in {SETTINGS}.")


def describe(data, state):
    build = data.get("build") or {}
    runtime = data.get("runtime") or {}
    source = (build.get("commit") or "source outside Git") + ("*" if build.get("modified") else "")
    environment = runtime.get("environment_digest", "")[:12] or runtime.get("execution", "?")
    stale = state is not None and state.get("image_digest") not in (None, environment_digest())
    return f"source {source}, environment {environment}" + (" (image older than the dependency definition: "
                                                            "run mia update)" if stale else "")


# --- Lifecycle ------------------------------------------------------------------------------------------

def start(config):
    state = container_state(config)
    ready, data = session(config)
    if ready == "ready":
        managed = "in its container" if state and state["running"] else "started outside the launcher"
        print(f"Mia is ready at {url(config)} ({managed}; {describe(data, state)}).")
        return
    if state is not None and state["running"]:
        raise LauncherError("Mia's container is running but Mia did not respond. Run mia logs or mia restart.")
    if state is not None:
        # A stopped leftover (for example after a host crash). It holds nothing persistent: remove it.
        podman(config, "rm", "--force", CONTAINER)
    if ready == "occupied":
        raise conflict(config)
    digest, image = required_image(config)
    RUNTIME.mkdir(mode=0o700, parents=True, exist_ok=True)
    with LOG.open("ab") as log:
        log.write(f"\n--- Mia start {datetime.now().astimezone().isoformat()} image {image} ---\n".encode())
    podman(config, *server_command(config, digest, image))
    deadline = time.monotonic() + STARTUP_SECONDS
    while time.monotonic() < deadline:
        ready, data = session(config)
        if ready == "ready":
            print(f"Mia is ready at {url(config)} ({describe(data, container_state(config))}).")
            if on_macos() and config["MIA_STOP_WHEN_CLOSED"] != "0":
                watch_podman_machine()
            return
        state = container_state(config)
        if state is None or not state["running"]:
            raise LauncherError(f"Mia exited during startup. Run mia logs ({LOG}).")
        time.sleep(.1)
    raise LauncherError(f"Mia did not become ready within {STARTUP_SECONDS} seconds. Run mia logs ({LOG}).")


def stop(config):
    state = container_state(config) if podman_available(config) else None
    if state is None:
        ready, _ = session(config)
        if ready == "ready":
            raise LauncherError("Mia was started outside the launcher. Stop it from its original terminal.")
        print("Mia is stopped.")
        return
    podman(config, "stop", "--time", "10", CONTAINER)
    podman(config, "rm", "--force", "--ignore", CONTAINER)
    print("Mia stopped. The workspace is unchanged.")


def status(config):
    available = podman_available(config)
    state = container_state(config) if available else None
    ready, data = session(config)
    if ready == "ready":
        owner = "in its container" if state and state["running"] else "started outside the launcher"
        print(f"Mia {data['version']} is ready at {url(config)} ({owner}; {describe(data, state)}).")
        return 0
    if state is not None and state["running"]:
        raise LauncherError("Mia's container is running but Mia did not respond. Run mia logs.")
    if ready == "occupied":
        raise conflict(config)
    print("Mia is stopped.")
    if on_macos():
        print("Podman's virtual machine is still running. To shut it down, run podman machine stop." if available
              else "Podman's virtual machine is off.")
    return 1


def build_jobs(config):
    """How many Containerfile stages Podman builds at once. The Python environment, the native engines and the
    DiffSinger runner are independent stages; building them side by side shortens a cold build without changing
    any layer. MIA_BUILD_JOBS=1 restores one stage at a time (for hosts short of memory)."""
    value = int(config.get("MIA_BUILD_JOBS") or 3)
    if not 1 <= value <= 16:
        raise LauncherError("MIA_BUILD_JOBS must be between 1 and 16")
    return value


def build(config, *, quiet=False):
    podman_binary(config)
    digest = environment_digest()
    target = profile(config)
    image = image_name(digest, target)
    if image_exists(config, image):
        if not quiet:
            print(f"{image} is current for this workspace's dependency definition ({target} profile).")
        return image, False
    command = ["build", "--file", CONTAINERFILE, "--target", target, "--tag", image,
               "--label", f"{DIGEST_LABEL}={digest}", "--label", "org.opencontainers.image.title=Mia",
               f"--jobs={build_jobs(config)}"]
    if network_mode(config) == "host":
        command.append("--network=host")
    if config.get("MIA_BUILD_CA_BUNDLE"):
        command.append(f"--volume={Path(config['MIA_BUILD_CA_BUNDLE']).resolve()}:/run/mia-build-ca.pem:ro")
    command.append(STUDIO)
    print(f"Building {image} ({target} profile) from {CONTAINERFILE.relative_to(ROOT)} ...", flush=True)
    started = time.monotonic()
    result = subprocess.run([podman_binary(config), *map(str, command)])
    if result.returncode:
        raise LauncherError("The image build failed; the messages above name the failing step. "
                            "Nothing in the workspace was changed.")
    print(f"Built {image} in {time.monotonic() - started:.0f} s.")
    # Images of the same definition in another profile share its layers; only older definitions are stale.
    current = {image_name(digest, name) for name in PROFILES}
    others = [line for line in podman(config, "images", "--format", "{{.Repository}}:{{.Tag}}",
                                      IMAGE_REPOSITORY).stdout.split() if line not in current]
    if others:
        print("Older Mia images remain (remove them yourself when unused): " + ", ".join(others))
    return image, True


OPERATION_COMMANDS = {"mia", "library", "sound", "experiment"}


def daemon(config, arguments):
    """Daemon-first command line (#94): send an operation command to the running server of this workspace, on the
    current image and source, instead of starting a process in a container. None when it must run in a container."""
    if os.environ.get("MIA_DAEMON", "1") == "0":
        return None
    client = _load("mia_client")
    try:
        return client.run(arguments, port(config), WORKSPACE, environment=environment_digest_cached)
    except client.Fallback as reason:
        if "restart" in str(reason) or "update" in str(reason):
            print(f"Mia: {reason}. Running this command in a new process.", file=sys.stderr)
        return None


def run_in_container(config, arguments, *, interactive=None, workdir=None, environment=(), development=False):
    """Run a command inside the container: in the running server's container when it uses the current
    image (ordinary operation only), otherwise in a one-off container without network access. Returns the exit
    status. Development commands (tests, shell) always use their own container, with .studio writable."""
    digest, image = required_image(config)
    # The native switches (tools/identity.py, tools/native_project.py, tools/faust_host.py, tools/sfizz.py) reach
    # commands and tests when set on the host.
    for switch in ("MIA_NATIVE_IDENTITY", "MIA_NATIVE_PROJECT", "MIA_NATIVE_FAUST", "MIA_NATIVE_SFIZZ"):
        if os.environ.get(switch):
            environment = (*environment, (switch, os.environ[switch]))
    tty = sys.stdin.isatty() and sys.stdout.isatty() if interactive is None else interactive
    flags = ["--interactive"] + (["--tty"] if tty else [])
    cwd = Path(workdir or os.getcwd()).resolve()
    visible = [path for path, _ in mounts(development=development)]
    inside = cwd if any(cwd.is_relative_to(path) for path in visible) else (PATHS.WORKSPACE or APP)
    state = container_state(config)
    shared = state is not None and state["running"] and state["image_digest"] == digest
    if shared and (not development or PATHS.LAYOUT == "legacy-combined"):
        variables = [f"--env={key}={value}" for key, value in (*source_environment().items(), *environment)]
        command = ["exec", *flags, f"--workdir={inside}", *variables, CONTAINER, *arguments]
    else:
        options = [option for option in container_options(config, digest, network="none", development=development)
                   if not option.startswith("--workdir=")]
        variables = [f"--env={key}={value}" for key, value in environment]
        command = ["run", "--rm", *flags, *options, *variables, f"--workdir={inside}", image, *arguments]
    return subprocess.run([podman_binary(config), *command]).returncode


def ardour(config, arguments):
    """Interactive Ardour from the image on an exported session: optional, separate from headless export.
    Only this command passes the desktop's X11 display and the PulseAudio/PipeWire socket into a container."""
    if not arguments:
        raise LauncherError("Usage: mia ardour SESSION_FOLDER (a folder under Projects/*/Sessions)")
    session = Path(arguments[0]).expanduser().resolve()
    if PATHS.WORKSPACE is None or not session.is_dir() or not session.is_relative_to(PATHS.WORKSPACE / "Projects"):
        raise LauncherError(f"{session} is not an exported session folder inside the active workspace's Projects "
                            "(see mia workspace)")
    display = os.environ.get("DISPLAY")
    if not display or not Path("/tmp/.X11-unix").is_dir():
        raise LauncherError("Interactive Ardour needs an X11 or XWayland display (DISPLAY and /tmp/.X11-unix).")
    digest, image = required_image(config)
    options = [option for option in container_options(config, digest, network="none")
               if option not in ("--read-only",) and not option.startswith("--workdir=")]
    options += [f"--env=DISPLAY={display}", "--volume=/tmp/.X11-unix:/tmp/.X11-unix:ro"]
    authority = os.environ.get("XAUTHORITY")
    if authority and Path(authority).is_file():
        options += [f"--volume={authority}:/tmp/mia-xauthority:ro", "--env=XAUTHORITY=/tmp/mia-xauthority"]
    runtime_dir = os.environ.get("XDG_RUNTIME_DIR")
    pulse = Path(runtime_dir or "/nonexistent") / "pulse/native"
    if pulse.exists():
        options += [f"--volume={pulse}:/tmp/mia-pulse:ro", "--env=PULSE_SERVER=unix:/tmp/mia-pulse"]
    else:
        print("No PulseAudio/PipeWire socket found: use Ardour's None (Dummy) audio backend.", file=sys.stderr)
    command = ["run", "--rm", "--interactive", *options, f"--workdir={session}", image,
               str(STUDIO / "tools/ardour-env"), "/opt/mia/runtime/root/usr/lib/ardour9/ardour-9.0.0~ds", str(session)]
    return subprocess.run([podman_binary(config), *command]).returncode


def doctor(config):
    problems = []
    print(f"Application {APP}")
    if PATHS.WORKSPACE is None:
        message = PATHS.CONFIGURATION.get("problem")
        print(f"Workspace   {'invalid: ' + message if message else 'not configured (no projects; run mia workspace init DIR)'}")
        if message:
            problems.append(message)
    else:
        print(f"Workspace   {PATHS.WORKSPACE} ({PATHS.LAYOUT}; {PATHS.CONFIGURATION.get('origin')})")
        if PATHS.LAYOUT == "legacy-combined":
            print("Warning     legacy combined layout: creative work lives inside the application checkout. "
                  "Migrate it to a separate workspace (see .studio/docs/architecture/workspace.md).")
    print(f"State       {PATHS.STATE_ROOT} (settings {SETTINGS}; cache {PATHS.CACHE})")
    try:
        binary = podman_binary(config)
        version = podman(config, "version", "--format", "{{.Client.Version}}").stdout.strip()
        is_rootless = rootless(config)
        print(f"Podman      {version} at {binary}, rootless={str(is_rootless).lower()}")
        if not is_rootless and os.geteuid() != 0 and not on_macos():
            problems.append("Podman is not rootless")
    except LauncherError as error:
        print(f"Podman      missing: {error}")
        return 1
    digest = environment_digest()
    image = image_name(digest, profile(config))
    print(f"Environment {digest[:12]}, {profile(config)} profile "
          f"({'image built' if image_exists(config, image) else 'image not built: run mia build'})")
    print(f"Network     {network_mode(config)}; port {port(config)} on 127.0.0.1")
    for source, target, _ in model_mounts(config):
        print(f"Model       {source} -> {target}")
    if profile(config) != "vocal":
        print("Voices      the vocal add-on is not in the {} profile; set MIA_PROFILE=vocal and run mia update "
              "for eSpeak NG, Piper and DiffSinger".format(profile(config)))
    elif not config.get("MIA_DIFFSINGER_BANK"):
        print("Model       Chiaki not configured (MIA_DIFFSINGER_BANK); sung DiffSinger synthesis reports unavailable")
    if profile(config) == "vocal" and not config.get("MIA_PIPER_MODELS"):
        print("Model       Piper models not configured (MIA_PIPER_MODELS); Piper speech reports unavailable")
    ready, _ = session(config)
    if ready == "occupied":
        problems.append(str(conflict(config)))
    if not image_exists(config, image):
        problems.append("Run mia build.")
    else:
        print("Mia runtime (inside the container):", flush=True)
        if run_in_container(config, [str(APP / "music"), "doctor"], interactive=False):
            problems.append("music doctor failed inside the container")
    for problem in problems:
        print(f"Problem     {problem}")
    return 1 if problems else 0


def info(config):
    digest = environment_digest()
    image = image_name(digest, profile(config))
    available = podman_available(config)
    state = container_state(config) if available else None
    source = source_environment()
    print(json.dumps({
        "workspace": str(PATHS.WORKSPACE) if PATHS.WORKSPACE else None, "locations": PATHS.describe(),
        "container": CONTAINER, "container_state": state,
        "environment_digest": digest, "profile": profile(config), "image": image,
        "image_built": image_exists(config, image) if available else None,
        "network": network_mode(config), "url": url(config),
        "source": {"commit": source.get("MIA_SOURCE_COMMIT"), "branch": source.get("MIA_SOURCE_BRANCH"),
                   "modified": source.get("MIA_SOURCE_MODIFIED") == "1"} if source else None,
        "mounts": [f"{path} ({mode})" for path, mode in mounts()]
                  + [f"{s} -> {t}" for s, t, _ in model_mounts(config)],
    }, indent=1))
    return 0


# --- The creative workspace ----------------------------------------------------------------------------

def set_setting(file, key, value):
    """Set one KEY=VALUE line in the machine settings file, keeping every other line."""
    file.parent.mkdir(parents=True, exist_ok=True)
    lines = file.read_text().splitlines() if file.is_file() else ["# Mia machine settings (KEY=VALUE)."]
    kept = [line for line in lines if line.split("=", 1)[0].strip() != key]
    atomic_write(file, ("\n".join([*kept, f"{key}={value}"]) + "\n").encode(), 0o600)


def workspace_target(text):
    target = Path(text).expanduser()
    if not target.is_absolute():
        target = Path.cwd() / target
    target = Path(os.path.abspath(target))
    resolved = target.resolve() if target.exists() else target
    if resolved == APP or resolved.is_relative_to(APP) or APP.is_relative_to(resolved):
        raise LauncherError(f"{target} overlaps the application at {APP}. Choose a folder outside it, "
                            f"for example {APP.parent / 'mia-workspace'}.")
    state = PATHS.default_state_root() if PATHS.STATE_ROOT == STUDIO else PATHS.STATE_ROOT
    if resolved == state or resolved.is_relative_to(state) or state.is_relative_to(resolved):
        raise LauncherError(f"{target} overlaps the machine state folder {state}. Choose another folder.")
    return resolved


def workspace_command(arguments):
    """Show, create or select the creative workspace. Changes only the machine settings file and, for init, the
    new workspace folder; never moves, copies or deletes creative material."""
    if not arguments:
        print(json.dumps(PATHS.describe(), indent=1))
        return 0 if PATHS.WORKSPACE is not None or not PATHS.CONFIGURATION.get("problem") else 1
    action, rest = arguments[0], arguments[1:]
    if action in ("export", "verify", "import"):
        return workspace_archive_command(action, rest)
    if action not in ("init", "use") or len(rest) != 1:
        raise LauncherError("Usage: mia workspace [init DIR | use DIR | export FILE | verify FILE | import FILE DIR]")
    target = workspace_target(rest[0])
    marker = target / PATHS.MARKER
    if action == "init":
        if target.exists() and any(target.iterdir()) and not marker.is_file():
            raise LauncherError(f"{target} is not empty and not a Mia workspace. Choose an empty or new folder; "
                                "existing creative material is moved only by the documented migration.")
        for name in PATHS.CREATIVE:
            (target / name).mkdir(parents=True, exist_ok=True)
        if not marker.is_file():
            atomic_write(marker, (json.dumps({"format": 1, "kind": "mia-workspace",
                                              "created": datetime.now().astimezone().isoformat(timespec="seconds")},
                                             indent=1) + "\n").encode(), 0o644)
    elif not marker.is_file():
        raise LauncherError(f"{target} is not a Mia workspace (no {PATHS.MARKER}). Create one with mia workspace init.")
    state = PATHS.default_state_root() if PATHS.STATE_ROOT == STUDIO else PATHS.STATE_ROOT
    settings_file = state / PATHS.SETTINGS_NAME
    set_setting(settings_file, "MIA_WORKSPACE", str(target))
    print(f"Active workspace: {target} (recorded in {settings_file}).")
    if os.environ.get("MIA_WORKSPACE") and Path(os.environ["MIA_WORKSPACE"]).expanduser() != target:
        print("Note: MIA_WORKSPACE in this environment overrides the setting.")
    print("Restart Mia (mia restart) to use it. Model and port settings: copy them into that file if needed.")
    return 0


def workspace_archive_command(action, rest):
    """Export, verify or import a portable workspace archive (#122, tools/workspace_archive.py). The archive holds
    private creative material: it is written owner-only, never inside the application or the workspace, and never
    uploaded or built into an image."""
    archive = _load("workspace_archive")
    usage = {"export": "export FILE", "verify": "verify FILE", "import": "import FILE DIR"}[action]
    if len(rest) != (2 if action == "import" else 1):
        raise LauncherError(f"Usage: mia workspace {usage}")
    try:
        if action == "export":
            if PATHS.WORKSPACE is None or PATHS.LAYOUT != "separate":
                raise LauncherError("Export needs a separate creative workspace (see mia workspace); the legacy "
                                    "combined layout is migrated first (see .studio/docs/architecture/workspace.md).")
            try:
                state = container_state(settings())
            except LauncherError:
                state = None   # without Podman, Mia cannot be running in its container
            if state is not None and state["running"]:
                raise LauncherError("Mia is running and may change the workspace during the export. Run mia stop first.")
            result = archive.export(PATHS.WORKSPACE, rest[0], marker=PATHS.MARKER, forbidden=(APP,))
            print(f"Exported {result['files']} files ({result['bytes'] / 2**20:.1f} MiB) from {PATHS.WORKSPACE} to "
                  f"{result['archive']} (owner-only; SHA-256 {result['sha256']}).")
            if result["skipped"]:
                print("Not exported (written again by mia install-launcher): " + ", ".join(result["skipped"]))
            print("It is private creative material: keep it off public storage, Git and images.")
        elif action == "verify":
            result = archive.verify(rest[0])
            print(f"{rest[0]}: {result['files']} files, {result['bytes'] / 2**20:.1f} MiB, every hash matches its "
                  f"manifest (exported {result['created']}; SHA-256 {result['sha256']}).")
        else:
            target = workspace_target(rest[1])
            result = archive.import_(rest[0], target, marker=PATHS.MARKER)
            print(f"Imported {result['files']} files ({result['bytes'] / 2**20:.1f} MiB) into {target}; every hash "
                  "matches the export's manifest.")
            print(f"Make it active with: mia workspace use {target}")
    except archive.ArchiveError as error:
        raise LauncherError(str(error)) from None
    return 0


# --- Browser and desktop integration (unchanged from launcher v1) ----------------------------------------

def atomic_write(path, data, mode):
    with NamedTemporaryFile(dir=path.parent, delete=False) as output:
        staged = Path(output.name)
        try:
            output.write(data)
            output.flush()
            staged.chmod(mode)
            staged.replace(path)
        finally:
            staged.unlink(missing_ok=True)


def open_browser(config):
    target = url(config) + "/"
    if config.get("MIA_BROWSER_OPEN") == "0":
        print(f"Open {target}")
        return
    # Use the desktop session's opener. This also lets a confined terminal
    # ask GNOME to launch a browser which cannot start inside that terminal.
    portal = shutil.which("gdbus")
    if portal and os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        request = [portal, "call", "--session", "--timeout", "3",
                   "--dest", "org.freedesktop.portal.Desktop",
                   "--object-path", "/org/freedesktop/portal/desktop",
                   "--method", "org.freedesktop.portal.OpenURI.OpenURI", "", target, "{}"]
        try:
            result = subprocess.run(request, stdin=subprocess.DEVNULL, capture_output=True, timeout=4)
            if result.returncode == 0:
                return
        except (OSError, subprocess.TimeoutExpired):
            pass
    opener = shutil.which("gio")
    command = ["open", target] if on_macos() else [opener, "open", target] if opener else ["xdg-open", target]
    try:
        result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.PIPE, text=True, timeout=8)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise LauncherError(f"Could not open the default browser. Open {target} manually. {error}") from error
    if result.returncode:
        raise LauncherError(f"Could not open the default browser. Open {target} manually. {result.stderr.strip()}")


def owned(path, markers):
    if not os.path.lexists(path):
        return False
    if path.is_symlink() or not path.is_file() or not any(marker in path.read_bytes() for marker in markers):
        raise LauncherError(f"Refusing to replace an existing file at {path}. Move it aside first.")
    return True


def install(remove=False):
    bin_path = Path.home() / ".local/bin"
    command = bin_path / "mia"
    # The shortcut goes where the artist browses: the separate workspace, else the application checkout.
    shortcut = (PATHS.WORKSPACE if PATHS.LAYOUT == "separate" else APP) / "Start Mia"
    launcher = shlex.quote(str(Path(__file__).resolve()))
    shim = (f"#!/bin/sh\n# {MARKER}\nlauncher={launcher}\n"
            'if [ ! -f "$launcher" ]; then\n'
            '    echo "The Mia application moved or disappeared. Run ./music install-launcher in its new location." >&2\n'
            '    exit 1\nfi\nexec /usr/bin/python3 "$launcher" "$@"\n').encode()
    owned(shortcut, (SHORTCUT_MARKER,))
    registered = owned(command, (MARKER.encode(), *OLD_MARKERS))
    if remove:
        if registered and command.read_bytes() != shim:
            raise LauncherError(f"{command} is registered to a different workspace. Uninstall from that workspace.")
        shortcut.unlink(missing_ok=True)
        command.unlink(missing_ok=True)
        print("Mia launcher removed. Server logs are retained.")
        return
    if on_macos():
        bin_path.mkdir(parents=True, exist_ok=True)
        atomic_write(command, shim, 0o755)
        print(f"Installed {command} for the application at {APP}. Run mia.")
        return
    if platform.machine() != "x86_64" or not all(shutil.which(tool) for tool in ("as", "ld")):
        raise LauncherError("The Nautilus shortcut requires Linux x86-64 and the as and ld commands from binutils.")
    source = Path(__file__).with_name("start-mia-x86_64.S")
    with TemporaryDirectory() as temp:
        obj = Path(temp) / "start.o"
        binary = Path(temp) / "start"
        subprocess.run(["as", "--64", "-o", obj, source], check=True)
        subprocess.run(["ld", "-s", "-o", binary, obj], check=True)
        payload = binary.read_bytes()
    bin_path.mkdir(parents=True, exist_ok=True)
    if not shortcut.exists() or shortcut.read_bytes() != payload:
        atomic_write(shortcut, payload, 0o755)
    shortcut.chmod(0o755)
    atomic_write(command, shim, 0o755)
    if shutil.which("gio"):
        icon = STUDIO / "docs/brand/mia-harmonic-ribbon.svg"
        result = subprocess.run(["gio", "set", shortcut, "metadata::custom-icon", icon.as_uri()],
                                stdin=subprocess.DEVNULL, capture_output=True, text=True)
        if result.returncode:
            print(f"Custom shortcut icon unavailable in this session. {result.stderr.strip()}", file=sys.stderr)
    print(f"Installed {command} for the application at {APP}; Start Mia is in {shortcut.parent}. "
          "Open Start Mia in Files or run mia.")
    if str(bin_path) not in os.get_exec_path():
        print(f"Use {command} directly or add {bin_path} to your PATH.")


# --- Command line ---------------------------------------------------------------------------------------

ACTIONS_WITHOUT_CONTAINER = ("status", "stop", "info")
LOCKED_ACTIONS = ("open", "start", "stop", "restart", "status", "build", "update")
MACHINE_WATCH = "watch-podman-machine"   # started by the launcher itself, so not in HELP
ACTIONS = ("open", "start", "stop", "restart", "status", "logs", "build", "update", "test", "shell", "doctor",
           "info", "help", "music", "ardour", "install-launcher", "uninstall-launcher", "record-source", "workspace", "client",
           MACHINE_WATCH)


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    desktop = "--desktop" in argv
    if desktop:
        argv.remove("--desktop")
    action = argv[0] if argv else "open"
    rest = argv[1:]
    if action in ("-h", "--help"):
        action = "help"
    if action not in ACTIONS:
        print(f"mia: unknown command {action!r}\n\n{HELP}", file=sys.stderr)
        return 2
    try:
        config = settings()
        if action == "help":
            print(HELP)
            return 0
        if action in ("install-launcher", "uninstall-launcher"):
            install(remove=action == "uninstall-launcher")
            return 0
        if action == "record-source":
            import argparse
            parser = argparse.ArgumentParser(prog="mia record-source", description="Record the exact export "
                                             "overlaid into this workspace as its running source identity.")
            parser.add_argument("--commit", required=True, help="full commit the export was made from")
            parser.add_argument("--export", required=True, type=Path, help="the git archive of that commit")
            parser.add_argument("--branch", default="main")
            options = parser.parse_args(rest)
            record, modified = _source_record().write(ROOT, options.commit, options.export, options.branch)
            print(f"Recorded {record['commit'][:10]} ({len(record['files'])} files) in .studio/state/source.json"
                  + ("; this workspace differs from the export (shown as modified)" if modified else ""))
            return 0
        if action == "workspace":
            return workspace_command(rest)
        if action == "client":
            return _load("front_clients").command(STATE, rest, socket_path())
        if action == "logs":
            if LOG.is_file():
                with LOG.open(errors="replace") as stream:
                    sys.stdout.writelines(deque(stream, maxlen=100))
                print(f"Log file: {LOG}")
            else:
                print("No server log yet. Run mia start first.")
            return 0
        if action == MACHINE_WATCH:
            shut_down_idle_podman_machine(config)
            return 0
        if action not in (*ACTIONS_WITHOUT_CONTAINER, *LOCKED_ACTIONS):
            ensure_podman_machine(config)
        if action == "music":
            if rest and rest[0] in OPERATION_COMMANDS:
                answer = daemon(config, rest)   # not `status`: that name is the status command below
                if answer is not None:
                    return answer
            return run_in_container(config, [str(APP / "music"), *rest])
        if action == "test":
            # Test scratch (a full run writes several GiB of disposable renders) goes to one folder that is
            # emptied after the run, unless the caller chose --basetemp to inspect it.
            scratch = STUDIO / ".cache/container/pytest"
            arguments = rest or ["-q"]
            if not any(argument.startswith("--basetemp") for argument in arguments):
                arguments = [f"--basetemp={scratch}", *arguments]
            pytest = ["sh", "-c", 'cd "$1" && scratch="$2" && shift 2 && /opt/mia/venv/bin/python -m pytest "$@"; '
                      'status=$?; rm -rf "$scratch"; exit $status', "mia-test", str(STUDIO), str(scratch), *arguments]
            if _load("source_audit").main([]):
                return 1
            return run_in_container(config, pytest, workdir=STUDIO, development="test",
                                    environment=[("PYTHONPATH", "/opt/mia/test-oracles")])
        if action == "shell":
            return run_in_container(config, rest or ["bash"], development=True)
        if action == "doctor":
            return doctor(config)
        if action == "ardour":
            return ardour(config, rest)
        if action == "info":
            return info(config)
        with launcher_lock():
            if action not in ACTIONS_WITHOUT_CONTAINER:
                ensure_podman_machine(config)   # under the lock: the machine may be shutting down
            if action == "build":
                if rest[:1] == ["--profile"] and len(rest) == 2:
                    config = {**config, "MIA_PROFILE": rest[1]}
                elif rest:
                    raise LauncherError("Usage: mia build [--profile core|studio|vocal]")
                build(config)
                return 0
            if action == "status":
                return status(config)
            if action == "update":
                _, built = build(config)
                state = container_state(config)
                if state is not None and state["running"] and (built or state["image_digest"] != environment_digest()
                                                               or state.get("profile") != profile(config)):
                    stop(config)
                    start(config)
                return 0
            if action in ("stop", "restart"):
                stop(config)
            if action in ("open", "start", "restart"):
                start(config)
        if action == "open":
            open_browser(config)
        return 0
    except (OSError, LauncherError, subprocess.SubprocessError, ValueError) as error:
        print(f"Mia: {error}", file=sys.stderr)
        if desktop and shutil.which("notify-send"):
            subprocess.run(["notify-send", "Mia", str(error)], check=False)
        return 1


if __name__ == "__main__":
    sys.exit(main())
