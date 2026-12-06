"""Conversation history per runtime session.

AgentCore Runtime gives each session id its own microVM, so one container normally holds one session. The
store still caps the count and drops idle sessions, so a container that sees several ids does not grow.
The bot keeps one session id per sender and chat, as it does for the Classic agent, and the Classic
agent forgets a conversation after 30 minutes idle: the idle time is the same.
"""
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from typing import Any


class SessionStore:
    def __init__(self, factory: Callable[[str], Any], idle_seconds: int, max_sessions: int, clock: Callable[[], float] = time.monotonic):
        self._factory = factory
        self._idle_seconds = idle_seconds
        self._max_sessions = max_sessions
        self._clock = clock
        self._sessions: OrderedDict[str, tuple[Any, float]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, session_id: str) -> Any:
        """The session for this id: new when unknown or idle for too long, and it is the most recently used."""
        now = self._clock()
        with self._lock:
            self._drop_idle(now)
            entry = self._sessions.pop(session_id, None)
            session = entry[0] if entry else self._factory(session_id)
            self._sessions[session_id] = (session, now)
            while len(self._sessions) > self._max_sessions:
                self._sessions.popitem(last=False)
            return session

    def _drop_idle(self, now: float) -> None:
        for key in [key for key, (_, last) in self._sessions.items() if now - last > self._idle_seconds]:
            del self._sessions[key]

    def __len__(self) -> int:
        return len(self._sessions)
