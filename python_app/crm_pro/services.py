from __future__ import annotations

import secrets
import time
from dataclasses import dataclass
from typing import Callable, Optional

from .activity import ActivityLog
from .data_structures import FifoQueue, PriorityQueue, UndoStack
from .errors import ConflictError, ForbiddenError, ValidationError
from .identity import Profile
from .models import (
    DEFAULT_EMPLOYEE_PERMISSIONS,
    Complaint,
    Invitation,
    Role,
    Survey,
    User,
)
from .repositories import Repository, UserRepository
from .security import PasswordHasher, PasswordPolicy

@dataclass(frozen=True)
class UndoAction:
    restore: Callable[[], str]
    owner_only: bool = False

class ComplaintRepository(Repository[Complaint]):
    entity_name = "Complaint"

    def __init__(self) -> None:
        super().__init__()
        self.fifo = FifoQueue[Complaint](still_valid=lambda c: c.is_open)
        self.most_severe = PriorityQueue[Complaint](priority=lambda c: c.severity, still_valid=lambda c: c.is_open)

    def _on_add(self, complaint: Complaint) -> None:
        if complaint.is_open:
            self.fifo.enqueue(complaint)
            self.most_severe.push(complaint)

class SurveyRepository(Repository[Survey]):
    entity_name = "Survey"

class CRMService:
    def __init__(self, business_id: int = 0, directory=None) -> None:
        self.business_id = business_id
        self.directory = directory
        self.users = UserRepository()
        self.complaints = ComplaintRepository()
        self.surveys = SurveyRepository()
        self.invitations: dict[str, Invitation] = {}
        self.log = ActivityLog()
        self._undo: UndoStack[UndoAction] = UndoStack()

    def register(
        self,
        name: str,
        email: str,
        password: str,
        role: Role = Role.EMPLOYEE,
        permissions: Optional[dict[str, bool]] = None,
        employee_code: str = "",
        username: str = "",
        department: str = "",
        job_title: str = "",
        phone: str = "",
    ) -> User:
        if not name.strip():
            raise ValidationError("Name is required.")
        PasswordPolicy.check(password)
        return self._create_user(
            name,
            email,
            PasswordHasher.hash(password),
            role,
            permissions,
            employee_code=employee_code,
            username=username,
            department=department,
            job_title=job_title,
            phone=phone,
        )

    def add_employee(
        self,
        actor: User,
        name: str,
        email: str,
        password: str,
        permissions: Optional[dict[str, bool]] = None,
        employee_code: str = "",
        username: str = "",
        department: str = "",
        job_title: str = "",
        phone: str = "",
    ) -> User:
        actor.require_owner()
        user = self.register(
            name,
            email,
            password,
            Role.EMPLOYEE,
            permissions,
            employee_code=employee_code,
            username=username,
            department=department,
            job_title=job_title,
            phone=phone,
        )
        self.log.record_audit(
            action="employee.added",
            actor_id=actor.id,
            actor_name=actor.name,
            actor_role=actor.role.value,
            target_type="user",
            target_id=user.id,
            details=f"Added employee {user.name} ({user.email})",
            user_id=user.id,
        )
        return user

    def create_invitation(
        self, actor: User, name: str, email: str, permissions: Optional[dict[str, bool]] = None
    ) -> Invitation:
        actor.require_owner()
        clean_email = email.strip().lower()
        if self.directory is not None and clean_email in self.directory:
            raise ConflictError("This email is already registered.")
        token = secrets.token_urlsafe(24)
        inv = Invitation(
            token=token,
            business_id=self.business_id,
            name=name.strip(),
            email=clean_email,
            permissions={**DEFAULT_EMPLOYEE_PERMISSIONS, **(permissions or {})},
            invited_by=actor.name,
            expires_at=time.time() + 7 * 24 * 3600,
        )
        self.invitations[token] = inv
        self.log.record(
            f"Invitation created for {clean_email}",
            {
                "action": "employee.invited",
                "actor_id": actor.id,
                "actor_name": actor.name,
                "actor_role": actor.role.value,
                "target_type": "invitation",
                "target_id": clean_email,
                "details": f"Invited {name.strip()} ({clean_email})",
            },
        )
        return inv

    def accept_invitation(self, token: str, password: str) -> User:
        from datetime import datetime, timezone

        inv = self.invitations.get(token)
        if inv is None or inv.is_accepted or inv.is_expired:
            raise ValidationError("This invitation link is invalid or expired.")
        PasswordPolicy.check(password)
        user = self._create_user(inv.name, inv.email, PasswordHasher.hash(password), Role.EMPLOYEE, inv.permissions)
        inv.accepted_at = datetime.now(timezone.utc).isoformat()
        self.log.record_audit(
            action="employee.invitation_accepted",
            actor_id=user.id,
            actor_name=user.name,
            actor_role=user.role.value,
            target_type="user",
            target_id=user.id,
            details=f"{user.name} accepted invitation",
            user_id=user.id,
        )
        return user

    def update_employee_permissions(self, actor: User, user_id: int, next_perms: dict[str, bool]) -> User:
        actor.require_owner()
        target = self.users.require(user_id)
        if target.is_owner:
            raise ForbiddenError("Cannot modify owner permissions.")
        target.permissions = {k: bool(next_perms.get(k, False)) for k in DEFAULT_EMPLOYEE_PERMISSIONS}
        self.log.record(
            f"Permissions updated for {target.name}",
            {
                "action": "employee.permissions_updated",
                "actor_id": actor.id,
                "actor_name": actor.name,
                "actor_role": actor.role.value,
                "target_type": "user",
                "target_id": target.id,
                "details": f"Updated permissions for {target.name}",
                "user_id": target.id,
            },
        )
        return target

    def _create_user(
        self,
        name: str,
        email: str,
        password_hash: str,
        role: Role,
        permissions: Optional[dict[str, bool]] = None,
        employee_code: str = "",
        username: str = "",
        department: str = "",
        job_title: str = "",
        phone: str = "",
    ) -> User:
        clean_email = email.strip().lower()
        if self.directory is not None:
            self.directory.claim(clean_email, self.business_id)
        try:
            user = self.users.create(
                name,
                clean_email,
                password_hash,
                self.business_id,
                role,
                permissions,
                employee_code=employee_code,
                username=username,
                department=department,
                job_title=job_title,
                phone=phone,
            )
        except Exception:
            if self.directory is not None:
                self.directory.release(clean_email)
            raise
        self.log.record(f"User added: {user.name}")
        return user

    def login(self, email: str, password: str, ip: str = "", user_agent: str = "") -> User:
        from datetime import datetime, timezone

        user = self.users.by_email(email)
        if user is None or not user.active or not user.check_password(password):
            self.log.record_login(
                email=email.strip().lower(),
                user_id=user.id if user else None,
                user_name=user.name if user else "",
                ip=ip,
                success=False,
                reason="Account disabled" if user and not user.active else "Invalid credentials",
                user_agent=user_agent,
            )
            raise ForbiddenError("Wrong email or password.")
        user.last_login_at = datetime.now(timezone.utc).isoformat()
        self.log.record(f"{user.name} logged in")
        self.log.record_login(
            email=user.email,
            user_id=user.id,
            user_name=user.name,
            ip=ip,
            success=True,
            reason="Signed in",
            user_agent=user_agent,
        )
        return user

    def sign_in_with_identity(self, profile: Profile, role: Role = Role.OWNER) -> User:
        user = self.users.by_email(profile.email)
        if user is None:
            display_name = profile.name or profile.email.split("@")[0]
            user = self._create_user(
                display_name, profile.email, PasswordHasher.hash(secrets.token_urlsafe(32)), role
            )
            self.log.record(f"User added via Google: {user.name}")
        self.log.record(f"{user.name} logged in with Google")
        return user

    def change_own_password(self, user: User, current: str, new: str, confirm: str) -> None:
        if new != confirm:
            raise ValidationError("The new passwords do not match.")
        PasswordPolicy.check(new)
        user.change_password(current, PasswordHasher.hash(new))
        self.log.record(
            f"{user.name} changed password",
            {
                "action": "account.password_changed",
                "actor_id": user.id,
                "actor_name": user.name,
                "actor_role": user.role.value,
                "target_type": "user",
                "target_id": user.id,
                "details": "Changed own password",
                "user_id": user.id,
            },
        )

    def delete_user(self, actor: User, user_id: int) -> User:
        actor.require_owner()
        if user_id == actor.id:
            raise ForbiddenError("You cannot delete yourself.")
        target = self.users.require(user_id)
        if target.is_owner:
            raise ForbiddenError("The business owner cannot be removed.")
        self.users.soft_delete(target.id)
        self._undo.push(UndoAction(lambda: self._restore_user_undo(target), owner_only=True))
        self.log.record(
            f"User deleted: {target.name}",
            {
                "action": "employee.soft_deleted",
                "actor_id": actor.id,
                "actor_name": actor.name,
                "actor_role": actor.role.value,
                "target_type": "user",
                "target_id": target.id,
                "details": f"Soft-deleted employee {target.name}",
                "user_id": target.id,
            },
        )
        return target

    def restore_user(self, actor: User, user_id: int) -> User:
        actor.require_owner()
        restored = self.users.restore_item(user_id)
        self.log.record_audit(
            action="employee.restored",
            actor_id=actor.id,
            actor_name=actor.name,
            actor_role=actor.role.value,
            target_type="user",
            target_id=restored.id,
            details=f"Restored employee {restored.name}",
            user_id=restored.id,
        )
        return restored

    def _restore_user_undo(self, user: User) -> str:
        self.users.restore_item(user.id)
        self.log.record(f"Undo: {user.name} restored")
        return f"{user.name} has been restored."

    def _restore_survey_undo(self, survey: Survey) -> str:
        self.surveys.restore_item(survey.id)
        self.log.record(f"Undo: survey '{survey.title}' restored")
        return "Survey has been restored."

    def undo_last(self, actor: User) -> str:
        action = self._undo.pop()
        if action is None:
            raise ValidationError("Nothing to undo.")
        if action.owner_only and not actor.is_owner:
            self._undo.push(action)
            raise ForbiddenError("Only the business owner can bring back a removed team member.")
        return action.restore()

    def file_complaint(self, user: User, text: str, severity: int) -> Complaint:
        if not text.strip():
            raise ValidationError("Complaint text cannot be empty.")
        if not 1 <= severity <= 5:
            raise ValidationError("Severity must be between 1 and 5.")
        c = self.complaints.add(Complaint(self.complaints.next_id(), user.id, user.name, text.strip(), severity))
        self.log.record(
            f"Complaint #{c.id} filed (severity {severity})",
            {
                "action": "complaint.created",
                "actor_id": user.id,
                "actor_name": user.name,
                "actor_role": user.role.value,
                "target_type": "complaint",
                "target_id": c.id,
                "details": f"Severity {severity} complaint filed",
                "user_id": user.id,
            },
        )
        return c

    def resolve_oldest(self, actor: User) -> Complaint:
        actor.require_owner()
        c = self.complaints.fifo.dequeue()
        if c is None:
            raise ValidationError("No open complaints.")
        c.resolve()
        self.log.record(f"Complaint #{c.id} resolved (oldest first)")
        return c

    def resolve_most_severe(self, actor: User) -> Complaint:
        actor.require_owner()
        c = self.complaints.most_severe.pop()
        if c is None:
            raise ValidationError("No open complaints.")
        c.resolve()
        self.log.record(f"Complaint #{c.id} resolved (most severe)")
        return c

    def create_survey(self, title: str, options: list[str], actor: User) -> Survey:
        actor.require_owner()
        clean_opts = [o.strip() for o in options if o.strip()]
        if not title.strip() or len(clean_opts) < 2:
            raise ValidationError("Give a title and at least 2 options.")
        s = self.surveys.add(Survey(self.surveys.next_id(), title.strip(), clean_opts))
        self.log.record(f"Survey created: {s.title}")
        return s

    def delete_survey(self, survey_id: int, actor: User) -> None:
        actor.require_owner()
        s = self.surveys.soft_delete(survey_id)
        self._undo.push(UndoAction(lambda: self._restore_survey_undo(s), owner_only=True))
        self.log.record(f"Survey deleted: {s.title}")

    def vote(self, user: User, survey_id: int, option_index: int) -> None:
        s = self.surveys.require(survey_id)
        s.cast_vote(user.id, option_index)
        self.log.record(f"{user.name} voted in '{s.title}'")

    def share_text(self, survey_id: int) -> str:
        return self.surveys.require(survey_id).share_text()

    def employee_names_map(self) -> dict[int, str]:
        return {u.id: u.name for u in self.users.all(include_deleted=True)}
