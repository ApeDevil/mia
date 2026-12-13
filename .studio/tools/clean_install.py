# SPDX-License-Identifier: GPL-3.0-or-later
"""Clean-install acceptance (#122): clone → mia build → mia start → synthetic render and analysis → mia test, for
each image profile, with time, image size, footprint and the laptop resource budgets
(docs/architecture/container.md#laptop-resource-budgets).

Everything happens in a fresh scratch folder: a clone of the source at one commit (committed material only), a
new machine state folder per profile, a new runtime folder for the client socket, a free port, and one new workspace per
profile that holds only the synthetic PB-8X5 workload. The user's own settings, workspace and running Mia are never
read or touched. After the build, every Mia step runs in a container without a network (Podman --network=none),
and the workload first proves that the namespace reaches nothing: the offline check.

Images are kept (they are this source's images; remove them yourself with podman rmi when unused). The scratch
folder is removed unless --keep. The report holds measurements of synthetic material only.

    python3 .studio/tools/clean_install.py --out /var/tmp/mia-acceptance.json [--profiles core,studio,vocal]
        [--source PATH_OR_URL] [--ref COMMIT] [--skip-tests] [--keep]

Build settings that the host needs (MIA_BUILD_CA_BUNDLE, MIA_CONTAINER_NETWORK, MIA_BUILD_JOBS, MIA_PODMAN) are
taken from the environment. Standard library only: it runs on the host's system Python.
"""
import argparse
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import sys
import tempfile
import time

APP = Path(__file__).resolve().parents[2]
PROFILES = ("core", "studio", "vocal")
# The laptop budgets (#122). Sizes in bytes as Podman reports them (decimal GB for images).
BUDGETS = {"idle_rss_mib": 80, "idle_cpu_percent_of_one_core": 0.1, "render_peak_mib": 1024,
           "core_image_bytes": 1.8e9, "render_jobs_at_or_below_4_cores": 1}
PASSTHROUGH = ("PATH", "HOME", "LANG", "LC_ALL", "TERM", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy",
               "NO_PROXY", "no_proxy", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "MIA_BUILD_CA_BUNDLE",
               "MIA_CONTAINER_NETWORK", "MIA_BUILD_JOBS", "MIA_PODMAN", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
               "CONTAINERS_CONF", "CONTAINERS_STORAGE_CONF", "DBUS_SESSION_BUS_ADDRESS")


def _workload_module():
    spec = importlib.util.spec_from_file_location("mia_acceptance_workload",
                                                  APP / ".studio/tests/acceptance_workload.py")
    module = importlib.util.module_from_spec(spec)
    saved = list(sys.path)
    spec.loader.exec_module(module)
    sys.path[:] = saved
    return module


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def size(path):
    total = 0
    for folder, _, files in os.walk(path):
        for name in files:
            try:
                total += os.lstat(os.path.join(folder, name)).st_size
            except OSError:
                pass
    return total


class Acceptance:
    def __init__(self, options):
        self.options = options
        self.scratch = Path(options.scratch or tempfile.mkdtemp(prefix="mia-acceptance-", dir="/var/tmp")).resolve()
        self.scratch.mkdir(parents=True, exist_ok=True)
        self.app = self.scratch / "mia"
        self.launcher = self.app / ".studio/tools/launcher.py"
        self.steps = []
        runtime = self.scratch / "run"
        runtime.mkdir(mode=0o700, exist_ok=True)
        self.environment = {key: os.environ[key] for key in PASSTHROUGH if key in os.environ}
        self.environment.update(XDG_RUNTIME_DIR=str(runtime),
                                MIA_PORT=str(free_port()), MIA_BROWSER_OPEN="0", MIA_DAEMON="0")
        self.podman = shutil.which(os.environ.get("MIA_PODMAN", "podman")) or "podman"

    def run(self, label, command, *, environment=None, check=True, timeout=None):
        started = time.monotonic()
        result = subprocess.run(command, capture_output=True, text=True, timeout=timeout,
                                env={**self.environment, **(environment or {})})
        seconds = round(time.monotonic() - started, 1)
        tail = (result.stdout + result.stderr).strip().splitlines()[-12:]
        self.steps.append({"step": label, "seconds": seconds, "status": result.returncode, "tail": tail})
        print(f"[{seconds:7.1f} s] {label}: exit {result.returncode}", flush=True)
        if check and result.returncode:
            raise RuntimeError(f"{label} failed:\n" + "\n".join(tail))
        return result, seconds

    def mia(self, label, *arguments, profile, **options):
        # Each profile has its own machine state, so no stage or evidence cache carries a render from one profile
        # to the next: every profile renders PB-8X5 cold, and identical masters mean identical computation.
        return self.run(label, [sys.executable, str(self.launcher), *arguments],
                        environment={"MIA_PROFILE": profile, "MIA_STATE_ROOT": str(self.scratch / f"state-{profile}")},
                        **options)

    def clone(self):
        source = self.options.source or str(APP)
        reference = self.options.ref
        if reference is None and Path(source).is_dir():
            reference = subprocess.run(["git", "-C", source, "rev-parse", "HEAD"], capture_output=True, text=True,
                                       check=True).stdout.strip()
        _, seconds = self.run("clone", ["git", "clone", "--quiet", "--no-hardlinks", source, str(self.app)])
        if reference:
            self.run("checkout", ["git", "-C", str(self.app), "checkout", "--quiet", "--detach", reference])
        commit = subprocess.run(["git", "-C", str(self.app), "rev-parse", "HEAD"], capture_output=True, text=True,
                                check=True).stdout.strip()
        return {"commit": commit, "clone_seconds": seconds, "checkout_bytes": size(self.app),
                "git_bytes": size(self.app / ".git")}

    def image(self, profile):
        info, _ = self.mia(f"{profile}: info", "info", profile=profile)
        data = json.loads(info.stdout)
        inspect = subprocess.run([self.podman, "image", "inspect", "--format", "{{.Size}} {{.Id}}", data["image"]],
                                 capture_output=True, text=True)
        size_bytes, identifier = inspect.stdout.split() if inspect.returncode == 0 else (0, None)
        return {"image": data["image"], "image_bytes": int(size_bytes), "image_id": identifier,
                "environment_digest": data["environment_digest"]}

    def idle_on_host(self, profile, workload, settle=10.0, window=30.0):
        """Idle memory and CPU of the started server's container, read from the host's /proc."""
        container = json.loads(self.mia(f"{profile}: info (started)", "info", profile=profile)[0].stdout)["container"]
        pid = int(subprocess.run([self.podman, "inspect", "--format", "{{.State.Pid}}", container],
                                 capture_output=True, text=True, check=True).stdout.strip())
        time.sleep(settle)
        rss0, cpu0 = workload._usage(workload._tree(pid))
        started = time.monotonic()
        time.sleep(window)
        pids = workload._tree(pid)
        rss1, cpu1 = workload._usage(pids)
        elapsed = time.monotonic() - started
        return {"processes": len(pids), "idle_rss_mib": round(max(rss0, rss1) / 2**20, 1),
                "idle_cpu_percent_of_one_core": round(100 * (cpu1 - cpu0) / elapsed, 3),
                "idle_window_seconds": round(elapsed, 1)}

    def in_container(self, label, profile, *arguments, timeout=None):
        """The workload in a one-off development container: `mia shell` always runs without a network."""
        python = "/opt/mia/venv/bin/python"
        result, seconds = self.mia(label, "shell", python, str(self.app / ".studio/tests/acceptance_workload.py"),
                                   *arguments, profile=profile, timeout=timeout)
        return {**json.loads(result.stdout.strip().splitlines()[-1]), "step_seconds": seconds}

    def profile(self, profile, workload):
        row = {"profile": profile}
        workspace = self.scratch / f"workspace-{profile}"
        self.mia(f"{profile}: workspace init", "workspace", "init", str(workspace), profile=profile)
        before = self.image(profile)
        row["image_existed_before"] = bool(before["image_bytes"])
        _, row["build_seconds"] = self.mia(f"{profile}: mia build", "build", profile=profile, timeout=7200)
        row.update(self.image(profile))
        _, row["start_seconds"] = self.mia(f"{profile}: mia start", "start", profile=profile, timeout=120)
        try:
            self.mia(f"{profile}: mia status", "status", profile=profile)
            row["server_idle"] = self.idle_on_host(profile, workload)
        finally:
            self.mia(f"{profile}: mia stop", "stop", profile=profile, check=False)
        # Offline from here: one-off containers with --network=none.
        row["offline"] = self.in_container(f"{profile}: offline check", profile, "offline")
        row["offline_server"] = self.in_container(f"{profile}: offline server", profile, "serve",
                                                  str(free_port()), timeout=180)
        row["render"] = self.in_container(f"{profile}: synthetic render and analysis", profile, "render",
                                          timeout=1800)
        if not self.options.skip_tests:
            result, seconds = self.mia(f"{profile}: mia test", "test", "-q", "-p", "no:cacheprovider",
                                       profile=profile, check=False, timeout=7200)
            lines = [line for line in (result.stdout + result.stderr).splitlines() if line.strip()]
            row["tests"] = {"status": result.returncode, "seconds": seconds,
                            "summary": next((line for line in reversed(lines) if " passed" in line or " failed" in line
                                             or " error" in line), lines[-1] if lines else "")}
        row["workspace_bytes"] = size(workspace)
        return row

    def budgets(self, rows):
        checks = []
        for row in rows:
            name = row["profile"]
            idle = row.get("server_idle") or {}
            render = row.get("render") or {}
            checks += [
                {"budget": "server idle memory ≤ 80 MiB", "profile": name, "value": idle.get("idle_rss_mib"),
                 "pass": idle.get("idle_rss_mib") is not None and idle["idle_rss_mib"] <= BUDGETS["idle_rss_mib"]},
                {"budget": "server idle CPU ≤ 0.1 % of one core", "profile": name,
                 "value": idle.get("idle_cpu_percent_of_one_core"),
                 "pass": idle.get("idle_cpu_percent_of_one_core") is not None
                 and idle["idle_cpu_percent_of_one_core"] <= BUDGETS["idle_cpu_percent_of_one_core"]},
                {"budget": "render peak ≤ 1.0 GiB (PB-8X5, summed over the job's processes)", "profile": name,
                 "value": render.get("peak_sum_mib"),
                 "pass": render.get("peak_sum_mib") is not None and render["peak_sum_mib"] <= BUDGETS["render_peak_mib"]},
                {"budget": "MIA_RENDER_JOBS = 1 by default at ≤ 4 cores", "profile": name,
                 "value": render.get("render_jobs"),
                 "pass": render.get("cores", 99) > 4 or render.get("render_jobs") == 1},
                {"budget": "offline after the build", "profile": name,
                 "value": (row.get("offline") or {}).get("attempts"),
                 "pass": bool((row.get("offline") or {}).get("offline")) and bool((row.get("offline_server") or {}).get("ready"))
                 and bool(render.get("ok"))}]
            if name == "core":
                checks.append({"budget": "core image < 1.8 GB", "profile": name, "value": row.get("image_bytes"),
                               "pass": 0 < row.get("image_bytes", 0) < BUDGETS["core_image_bytes"]})
            if "tests" in row:
                checks.append({"budget": "mia test passes", "profile": name, "value": row["tests"]["summary"],
                               "pass": row["tests"]["status"] == 0})
        masters = {row["profile"]: (row.get("render") or {}).get("master_pcm") for row in rows}
        distinct = {json.dumps(value, sort_keys=True) for value in masters.values() if value}
        checks.append({"budget": "synthetic render identical across profiles", "profile": ",".join(masters),
                       "value": len(distinct), "pass": len(distinct) == 1 and all(masters.values())})
        return checks


def host():
    memory = next((int(line.split()[1]) * 1024 for line in Path("/proc/meminfo").read_text().splitlines()
                   if line.startswith("MemTotal:")), None) if Path("/proc/meminfo").is_file() else None
    podman = subprocess.run([shutil.which(os.environ.get("MIA_PODMAN", "podman")) or "podman", "--version"],
                            capture_output=True, text=True)
    return {"machine": platform.machine(), "kernel": platform.release(), "cpus": os.cpu_count(),
            "usable_cpus": len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else None,
            "memory_bytes": memory, "podman": podman.stdout.strip(), "python": platform.python_version()}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", required=True, type=Path, help="the JSON report (never overwritten)")
    parser.add_argument("--profiles", default=",".join(PROFILES))
    parser.add_argument("--source", help="Git URL or folder to clone (default: this checkout's committed HEAD)")
    parser.add_argument("--ref", help="commit to check out (default: the source folder's HEAD)")
    parser.add_argument("--scratch", help="empty folder for the run (default: a new folder in /var/tmp)")
    parser.add_argument("--skip-tests", action="store_true", help="leave out mia test (about 10 minutes a profile)")
    parser.add_argument("--keep", action="store_true", help="keep the scratch folder")
    options = parser.parse_args(argv)
    if options.out.exists():
        parser.error(f"{options.out} exists; reports are never overwritten")
    profiles = [p for p in options.profiles.split(",") if p]
    if any(p not in PROFILES for p in profiles):
        parser.error(f"profiles are {', '.join(PROFILES)}")
    acceptance = Acceptance(options)
    workload = _workload_module()
    report = {"kind": "mia-clean-install-acceptance", "format": 1,
              "started": datetime.now(timezone.utc).isoformat(timespec="seconds"), "host": host(),
              "budgets": BUDGETS, "profiles": []}
    status = 1
    try:
        report["source"] = acceptance.clone()
        for profile in profiles:
            try:
                report["profiles"].append(acceptance.profile(profile, workload))
            except (RuntimeError, subprocess.SubprocessError, ValueError, OSError) as error:
                report["profiles"].append({"profile": profile, "error": str(error)})
            options.out.write_text(json.dumps(report, indent=1) + "\n")
        report["checks"] = acceptance.budgets([row for row in report["profiles"] if "error" not in row])
        report["passed"] = (all(check["pass"] for check in report["checks"])
                            and not any("error" in row for row in report["profiles"]))
        status = 0 if report["passed"] else 1
    finally:
        report["steps"] = acceptance.steps
        report["finished"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        report["scratch_bytes"] = size(acceptance.scratch)
        if not options.keep:
            subprocess.run(["chmod", "-R", "u+w", str(acceptance.scratch)], capture_output=True)
            shutil.rmtree(acceptance.scratch, ignore_errors=True)
        else:
            report["scratch"] = str(acceptance.scratch)
        options.out.write_text(json.dumps(report, indent=1) + "\n")
    for check in report.get("checks", []):
        print(f"{'pass' if check['pass'] else 'FAIL'}  {check['profile']:>18}  {check['budget']}: {check['value']}")
    print(f"Report: {options.out}")
    return status


if __name__ == "__main__":
    sys.exit(main())
