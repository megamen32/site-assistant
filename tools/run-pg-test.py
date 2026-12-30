#!/usr/bin/env python3
"""Run pg_virtualenv with cleanup that survives an abruptly killed runner."""

from __future__ import annotations

import ctypes
import os
import signal
import subprocess
import sys
import time
from typing import NoReturn

_PARENT_DEATH_SIGNAL = 1  # Linux PR_SET_PDEATHSIG
_DEFAULT_MAX_AGE_SECONDS = 2 * 60 * 60
_GRACE_SECONDS = 15


def _set_parent_death_signal(parent_pid: int) -> None:
    """Ask the kernel to signal this process when its parent disappears."""
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(_PARENT_DEATH_SIGNAL, signal.SIGTERM, 0, 0, 0) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
    # Do not miss the small race between reading the parent and prctl().
    if os.getppid() != parent_pid:
        os.kill(os.getpid(), signal.SIGTERM)


def _max_age_seconds() -> float:
    value = os.environ.get("SITE_ASSISTANT_PG_MAX_AGE_SECONDS")
    if value is None:
        return float(_DEFAULT_MAX_AGE_SECONDS)
    try:
        result = float(value)
    except ValueError as exc:
        raise SystemExit("SITE_ASSISTANT_PG_MAX_AGE_SECONDS must be a positive number") from exc
    if result <= 0:
        raise SystemExit("SITE_ASSISTANT_PG_MAX_AGE_SECONDS must be a positive number")
    return result


def _terminate(child: subprocess.Popen[bytes], reason: str) -> int:
    print(f"test-pg: stopping pg_virtualenv ({reason})", file=sys.stderr)
    try:
        os.killpg(child.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass

    try:
        child.wait(timeout=_GRACE_SECONDS)
    except subprocess.TimeoutExpired:
        print("test-pg: cleanup did not finish; forcing pg_virtualenv", file=sys.stderr)
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        child.wait()

    return child.returncode if child.returncode is not None else 1


def main() -> int:
    if len(sys.argv) < 2:
        raise SystemExit("usage: run-pg-test.py COMMAND [ARG...]")

    parent_pid = os.getppid()
    _set_parent_death_signal(parent_pid)
    max_age = _max_age_seconds()

    def child_preexec() -> NoReturn:
        _set_parent_death_signal(os.getppid())
        os.setsid()

    child_wrapper = os.path.join(os.path.dirname(__file__), "pg-child-supervisor.sh")
    child = subprocess.Popen(
        ["bash", child_wrapper, *sys.argv[1:]],
        preexec_fn=child_preexec,
    )
    started = time.monotonic()

    while child.poll() is None:
        if time.monotonic() - started >= max_age:
            return _terminate(child, f"age limit {max_age:g}s exceeded")
        time.sleep(0.25)

    return child.returncode


if __name__ == "__main__":
    raise SystemExit(main())
