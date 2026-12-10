"""Cross-thread and cross-process file lock for Traefik config files."""

from contextlib import contextmanager
from pathlib import Path
import threading
from typing import Iterator

try:
    import fcntl
except ImportError:  # Windows dev/test environment
    fcntl = None  # type: ignore[assignment]

_THREAD_LOCK = threading.RLock()


@contextmanager
def config_lock(lock_path: Path | None = None) -> Iterator[None]:
    """Acquire an in-process RLock and POSIX flock when available."""
    with _THREAD_LOCK:
        if fcntl is None or lock_path is None:
            yield
            return

        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with open(lock_path, "a+", encoding="utf-8") as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
