from __future__ import annotations

import hashlib
from argon2 import PasswordHasher as Argon2
from argon2.exceptions import Argon2Error, InvalidHashError
import hmac
import re
import secrets
import threading
import time
from dataclasses import dataclass, field

from .errors import ValidationError

_ARGON = Argon2(time_cost=2, memory_cost=19456, parallelism=1)  # argon2id, OWASP minimum

class PasswordHasher:

    @staticmethod
    def hash(password: str) -> str:
        return _ARGON.hash(password)

    @staticmethod
    def verify(stored_hash: str, password: str) -> bool:
        if not isinstance(stored_hash, str) or not isinstance(password, str):
            return False
        if str(stored_hash).startswith("$argon2id$"):
            try:
                return _ARGON.verify(stored_hash, password)
            except (Argon2Error, InvalidHashError):
                return False
        parts = stored_hash.split("$")
        if len(parts) != 3 or parts[0] != "scrypt":
            return False
        _, salt, expected_hex = parts
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt.encode("utf-8"),
            n=16384,
            r=8,
            p=1,
            dklen=64,
        ).hex()
        return hmac.compare_digest(actual, expected_hex)

class PasswordPolicy:
    _PATTERN = re.compile(r"^(?=.*[A-Za-z])(?=.*\d).{10,128}$")

    @classmethod
    def check(cls, password: str) -> str:
        if not cls._PATTERN.fullmatch(password or ""):
            raise ValidationError("Password must be 10-128 characters and contain a letter and a digit.")
        return password

class TokenBucket:
    MAX_KEYS = 10_000

    def __init__(self, capacity: int, refill_per_second: float) -> None:
        self.capacity = capacity
        self.refill_per_second = refill_per_second
        self._state: dict[str, tuple[float, float]] = {}
        self._lock = threading.Lock()

    def peek(self, key: str) -> bool:
        with self._lock:
            now = time.monotonic()
            tokens, last = self._state.get(key, (float(self.capacity), now))
            tokens = min(self.capacity, tokens + (now - last) * self.refill_per_second)
            return tokens >= 1.0

    def consume(self, key: str) -> bool:
        return self.allow(key)

    def reset(self, key: str) -> None:
        with self._lock:
            self._state.pop(key, None)

    def allow(self, key: str) -> bool:
        with self._lock:
            now = time.monotonic()
            tokens, last = self._state.get(key, (float(self.capacity), now))
            tokens = min(self.capacity, tokens + (now - last) * self.refill_per_second)
            allowed = tokens >= 1.0
            self._state[key] = (tokens - 1.0 if allowed else tokens, now)
            if len(self._state) > self.MAX_KEYS:
                for stale in sorted(self._state, key=lambda k: self._state[k][1])[: self.MAX_KEYS // 10]:
                    del self._state[stale]
            return allowed

class TooManyAttempts(Exception):
    pass

class BlockedIpError(Exception):
    pass

@dataclass
class LoginThrottle:
    blocked_ips: set[str] = field(default_factory=set)
    _by_ip: TokenBucket = field(default_factory=lambda: TokenBucket(10, 10 / 300))
    _by_account: TokenBucket = field(default_factory=lambda: TokenBucket(5, 5 / 300))

    def check(self, ip: str, email: str) -> None:
        if ip in self.blocked_ips:
            raise BlockedIpError(ip)
        acct_key = f"account:{email.strip().lower()}"
        if not self._by_ip.peek(f"ip:{ip}") or not self._by_account.peek(acct_key):
            raise TooManyAttempts(ip)

    def record_failure(self, ip: str, email: str) -> None:
        acct_key = f"account:{email.strip().lower()}"
        self._by_ip.consume(f"ip:{ip}")
        self._by_account.consume(acct_key)

    def record_success(self, email: str) -> None:
        acct_key = f"account:{email.strip().lower()}"
        self._by_account.reset(acct_key)

_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")

class InputCleaner:
    @staticmethod
    def text(
        value: str | None, max_length: int = 500, field_name: str = "Field", required: bool = True
    ) -> str:
        if value is None and not required:
            return ""
        if value is None:
            raise ValidationError(f"{field_name} is required.")
        cleaned = _CONTROL_CHARS.sub("", value).strip()
        if not cleaned and not required:
            return ""
        if not cleaned or len(cleaned) > max_length:
            raise ValidationError(f"{field_name} must be 1 to {max_length} characters.")
        return cleaned

    @classmethod
    def email(cls, value: str | None) -> str:
        email = cls.text(value, 254, "Email").lower()
        if not _EMAIL.fullmatch(email):
            raise ValidationError("Enter a valid email address.")
        return email

    @staticmethod
    def integer(value: str | None, low: int, high: int, field_name: str = "Value") -> int:
        try:
            number = int(str(value or "").strip())
        except ValueError:
            raise ValidationError(f"{field_name} must be a number.") from None
        if not low <= number <= high:
            raise ValidationError(f"{field_name} must be between {low} and {high}.")
        return number

def csv_safe(value):
    if isinstance(value, str) and (
        value.startswith(_FORMULA_PREFIXES) or value.lstrip(" \t\r\n").startswith(_FORMULA_PREFIXES)
    ):
        return "'" + value
    return value
