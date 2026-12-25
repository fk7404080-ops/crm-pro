from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from .data_structures import LinkedList
from .models import User

def _stamp_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

class ActivityLog(LinkedList[str]):
    def __init__(self) -> None:
        super().__init__()
        self.audit: list[dict[str, Any]] = []
        self.logins: list[dict[str, Any]] = []

    def record(self, message: str, meta: Optional[dict[str, Any]] = None) -> None:
        stamp = datetime.now().strftime("%H:%M:%S")
        self.prepend(f"{stamp} - {message}")
        if meta:
            self.record_audit(**meta)

    def record_audit(
        self,
        action: str,
        actor_id: Optional[int] = None,
        actor_name: str = "System",
        actor_role: str = "system",
        target_type: str = "",
        target_id: Any = "",
        details: str = "",
        user_id: Optional[int] = None,
    ) -> None:
        self.audit.insert(
            0,
            {
                "id": len(self.audit) + 1,
                "time": _stamp_now(),
                "actor_id": actor_id,
                "actor_name": actor_name,
                "actor_role": actor_role,
                "action": action,
                "target_type": target_type,
                "target_id": str(target_id or ""),
                "details": details,
                "user_id": user_id,
            },
        )
        if len(self.audit) > 500:
            self.audit.pop()

    def record_login(
        self,
        email: str,
        user_id: Optional[int] = None,
        user_name: str = "",
        ip: str = "",
        success: bool = True,
        reason: str = "",
        user_agent: str = "",
    ) -> None:
        self.logins.insert(
            0,
            {
                "id": len(self.logins) + 1,
                "time": _stamp_now(),
                "user_id": user_id,
                "user_name": user_name,
                "email": email,
                "ip": ip,
                "success": success,
                "reason": reason,
                "user_agent": str(user_agent or "")[:120],
            },
        )
        if len(self.logins) > 300:
            self.logins.pop()

    def visible_audit(self, user: User, limit: int = 100) -> list[dict[str, Any]]:
        if user.is_owner or user.is_platform_owner:
            return self.audit[:limit]
        return [a for a in self.audit if a["actor_id"] == user.id or a["user_id"] == user.id][:limit]

    def visible_logins(self, user: User, limit: int = 50) -> list[dict[str, Any]]:
        if user.is_owner or user.is_platform_owner:
            return self.logins[:limit]
        return [l for l in self.logins if l["user_id"] == user.id or l["email"] == user.email][:limit]
