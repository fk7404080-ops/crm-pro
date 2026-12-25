from __future__ import annotations

import base64
import hashlib
import json
import logging
import secrets
import urllib.error
import urllib.parse
import urllib.request
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Callable, Optional

from .errors import IdentityError

log = logging.getLogger("crm_pro.identity")
Transport = Callable[[urllib.request.Request, int], dict]

@dataclass(frozen=True)
class PkcePair:
    verifier: str
    challenge: str

    @classmethod
    def create(cls) -> PkcePair:
        verifier = secrets.token_urlsafe(64)
        digest = hashlib.sha256(verifier.encode("ascii")).digest()
        challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
        return cls(verifier, challenge)

@dataclass(frozen=True)
class Profile:
    email: str
    name: str

class IdentityProvider(ABC):
    @property
    @abstractmethod
    def is_configured(self) -> bool: ...

    @abstractmethod
    def authorization_url(self, redirect_uri: str, state: str, code_challenge: str) -> str: ...

    @abstractmethod
    def profile_from_code(self, code: str, redirect_uri: str, code_verifier: str) -> Profile: ...

def _http_json(request: urllib.request.Request, timeout: int) -> dict:
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode())
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        log.warning("Identity provider request failed: %s", exc)
        raise IdentityError("Could not reach Google. Please try again.") from exc

class GoogleIdentityProvider(IdentityProvider):
    AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
    TOKEN_URL = "https://oauth2.googleapis.com/token"
    USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"

    def __init__(
        self, client_id: str, client_secret: str, transport: Optional[Transport] = None, timeout: int = 10
    ) -> None:
        self._client_id = client_id
        self._client_secret = client_secret
        self._transport = transport or _http_json
        self._timeout = timeout

    @property
    def is_configured(self) -> bool:
        return bool(self._client_id and self._client_secret)

    def authorization_url(self, redirect_uri: str, state: str, code_challenge: str) -> str:
        query = urllib.parse.urlencode(
            {
                "client_id": self._client_id,
                "redirect_uri": redirect_uri,
                "response_type": "code",
                "scope": "openid email profile",
                "state": state,
                "code_challenge": code_challenge,
                "code_challenge_method": "S256",
                "prompt": "select_account",
            }
        )
        return f"{self.AUTH_URL}?{query}"

    def profile_from_code(self, code: str, redirect_uri: str, code_verifier: str) -> Profile:
        form = urllib.parse.urlencode(
            {
                "code": code,
                "client_id": self._client_id,
                "client_secret": self._client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
                "code_verifier": code_verifier,
            }
        ).encode()
        token = self._transport(urllib.request.Request(self.TOKEN_URL, data=form, method="POST"), self._timeout)
        access_token = token.get("access_token")
        if not access_token:
            raise IdentityError("Google did not return an access token.")
        info = self._transport(
            urllib.request.Request(self.USERINFO_URL, headers={"Authorization": f"Bearer {access_token}"}),
            self._timeout,
        )
        email = str(info.get("email", "")).strip().lower()
        if not email or info.get("email_verified") is not True:
            raise IdentityError("Your Google email is missing or not verified.")
        return Profile(email=email, name=str(info.get("name", "")).strip())
