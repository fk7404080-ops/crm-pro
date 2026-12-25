from __future__ import annotations

import logging
import os
import secrets
import threading
from datetime import datetime, timezone
from typing import Optional

from ..analytics import LeadRiskScorer
from ..config import Settings
from ..identity import GoogleIdentityProvider
from ..security import LoginThrottle, TokenBucket
from ..storage import InMemoryStorage, SqlStorage, StateStorage
from ..tenancy import TenantRegistry

log = logging.getLogger("crm_pro.app_state")


class AppServices:

    def __init__(self, settings: Settings, storage: Optional[StateStorage] = None) -> None:
        self.settings = settings
        self.lock = threading.RLock()
        self.registry = TenantRegistry(operator_email=settings.platform_operator_email)
        self.throttle = LoginThrottle()
        self.signup_limiter = TokenBucket(5, 5 / 300)
        self.reset_limiter = TokenBucket(5, 5 / 300)
        self.reset_action_limiter = TokenBucket(10, 10 / 300)
        self.ai_limiter = TokenBucket(20, 20 / 60)
        self.risk_scorer = LeadRiskScorer()
        self.google = (
            GoogleIdentityProvider(settings.google_client_id, settings.google_client_secret)
            if settings.google_client_id and settings.google_client_secret
            else None
        )
        if storage is not None:
            self.storage: StateStorage = storage
        elif settings.database_url:
            try:
                self.storage = SqlStorage(settings.database_url)
                log.info("Connected to SQL storage (%s).", self.storage.dialect)
            except Exception as exc:
                log.warning("Could not initialize SQL storage (%s); falling back to memory.", exc)
                self.storage = InMemoryStorage()
        else:
            self.storage = InMemoryStorage()

        loaded = False
        try:
            loaded = self.storage.load(self.registry)
        except Exception as exc:
            log.warning("Failed to load persisted state: %s", exc)
            self.registry.log_error(f"Storage load failed: {exc}", "startup")

        admin_password = settings.admin_password
        if not admin_password:
            log.warning("ADMIN_PASSWORD unset; generating an ephemeral runtime password for Platform Admin.")
            admin_password = f"{secrets.token_urlsafe(18)}A1"
        self.registry.ensure_platform_owner(admin_password)

        if settings.seed_demo_users:
            demo_password = (os.environ.get("DEMO_PASSWORD") or "").strip()
            if not demo_password:
                log.warning("DEMO_PASSWORD unset with SEED_DEMO_USERS enabled; generating an ephemeral demo password.")
                demo_password = f"{secrets.token_urlsafe(18)}A1"
            if self.registry.open_demo_businesses(demo_password):
                log.info("Seeded missing demo businesses without modifying existing records.")
                self.persist()

        self.started_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    def persist(self) -> None:
        try:
            self.storage.save(self.registry)
        except Exception as exc:
            log.error("Failed to persist state: %s", exc)
            self.registry.log_error(f"Storage save failed: {exc}", "persist")

    def invalidate_search(self, business_id: Optional[int] = None) -> None:
        if business_id:
            tenant = self.registry.get(business_id)
            if tenant is not None:
                tenant.search_cache.clear()
            return
        for tenant in self.registry.all():
            tenant.search_cache.clear()
