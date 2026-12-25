# SPDX-License-Identifier: GPL-3.0-or-later
"""The server ends some time after its last page closed, and never under unfinished work."""
import socket
import threading
import time

import pytest

import legacy_equivalence as harness
from test_engine_executor import client, free_port
from tools import mia_http
from tools.unattended import UnattendedStop, commands_in_container


class Use:
    """What the countdown looks at, set by hand."""

    def __init__(self):
        self.pages, self.requests, self.busy, self.stops = 0, 0, False, 0

    def countdown(self):
        def stop():
            self.stops += 1
        return UnattendedStop(pages=lambda: self.pages, requests=lambda: self.requests, busy=lambda: self.busy,
                              stop=stop, grace=15, interval=5)


def checks(countdown, count):
    return [countdown.check() for _ in range(count)]


def opened_and_closed():
    use = Use()
    countdown = use.countdown()
    use.pages = 1
    countdown.check()
    use.pages = 0
    return use, countdown


def test_it_stops_once_the_grace_period_after_the_last_page_has_passed():
    use, countdown = opened_and_closed()
    assert checks(countdown, 3) == [False, False, True] and use.stops == 1


def test_a_server_without_a_first_page_keeps_running():
    use = Use()
    assert not any(checks(use.countdown(), 50)) and use.stops == 0


def test_an_open_page_or_one_that_comes_back_keeps_it_running():
    use, countdown = opened_and_closed()
    checks(countdown, 2)
    use.pages = 1
    assert not any(checks(countdown, 50))
    use.pages = 0
    assert checks(countdown, 3) == [False, False, True]


@pytest.mark.parametrize("work", ["busy", "requests"])
def test_unfinished_work_and_new_requests_start_the_period_again(work):
    use, countdown = opened_and_closed()
    checks(countdown, 2)
    setattr(use, work, 1)
    assert countdown.check() is False
    use.busy = False
    assert checks(countdown, 3) == [False, False, True]


def test_a_command_started_in_the_container_is_seen(tmp_path):
    def process(pid, parent, name="music"):
        (tmp_path / str(pid)).mkdir()
        (tmp_path / str(pid) / "stat").write_text(f"{pid} ({name}) S {parent} 1 1 0")
    process(1, 0)
    process(7, 1, "worker) S 0 (")
    (tmp_path / "meminfo").write_text("")
    assert not commands_in_container(tmp_path)
    process(40, 0)
    assert commands_in_container(tmp_path)


def test_the_server_ends_after_its_event_stream_closed(tmp_path, monkeypatch):
    port = free_port()
    server = mia_http.make_server(port)
    harness.install(tmp_path, monkeypatch)
    monkeypatch.setattr(mia_http, "EVENT_KEEPALIVE", 0.05)
    monkeypatch.setattr("tools.unattended.commands_in_container", lambda: False)
    serving = threading.Thread(target=server.serve_forever, daemon=True)
    serving.start()
    mia_http.stop_when_closed(server, grace=0.5, interval=0.1).start()
    try:
        assert client(port)("jobs", {})[0] == 200
        time.sleep(1)
        assert serving.is_alive(), "no page was opened yet"
        page = socket.create_connection(("127.0.0.1", port))
        page.sendall(f"GET /api/events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n".encode())
        assert b"text/event-stream" in page.recv(4096)
        time.sleep(1.5)
        assert serving.is_alive(), "the page is open"
        page.close()
        serving.join(10)
        assert not serving.is_alive()
    finally:
        server.shutdown()
        server.server_close()
