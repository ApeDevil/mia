# SPDX-License-Identifier: GPL-3.0-or-later
"""Stop the server some time after its last page closed (docs/architecture/container.md, Lifecycle)."""
from pathlib import Path
from threading import Thread
import time

GRACE = 60.0       # a reload, or a tab reopened by mistake, comes back well within this
INTERVAL = 5.0


def commands_in_container(processes=Path("/proc")):
    """Whether a command that `podman exec` started is running beside the server. Such a process has no parent
    inside the container; the server is process 1."""
    for folder in processes.iterdir():
        if not folder.name.isdigit() or folder.name == "1":
            continue
        try:
            parent = (folder / "stat").read_text().rpartition(")")[2].split()[1]
        except (OSError, IndexError):
            continue
        if parent == "0":
            return True
    return False


class UnattendedStop:
    """Counts down while nobody uses the server and calls `stop` once. It waits for the first page, so a server
    started without one keeps running. The countdown adds up checks instead of reading a clock, so the time a
    laptop sleeps does not count."""

    def __init__(self, *, pages, requests, busy, stop, grace=GRACE, interval=INTERVAL):
        self.pages, self.requests, self.busy, self.stop = pages, requests, busy, stop
        self.grace, self.interval = grace, interval
        self.opened, self.unused, self.seen = False, 0.0, None

    def check(self):
        """One check; True when the server was stopped."""
        requests = self.requests()
        used = self.pages() > 0
        self.opened = self.opened or used
        if used or requests != self.seen or not self.opened or self.busy():
            self.unused, self.seen = 0.0, requests
            return False
        self.unused += self.interval
        if self.unused < self.grace:
            return False
        self.stop()
        return True

    def _watch(self):
        while True:
            time.sleep(self.interval)
            try:
                if self.check():
                    return
            except Exception as error:
                self.unused = 0.0
                print(f"Mia unattended stop: {error}", flush=True)

    def start(self):
        Thread(target=self._watch, name="mia-unattended", daemon=True).start()
