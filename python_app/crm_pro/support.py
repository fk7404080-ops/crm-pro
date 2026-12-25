from __future__ import annotations

from .errors import ForbiddenError, NotFoundError, ValidationError
from .models import Ticket, TicketTarget, User
from .repositories import Repository

PLATFORM_REPLIER = "Platform support"

class Tickets(Repository[Ticket]):
    entity_name = "Ticket"

    def file(self, author: User, subject: str, body: str) -> Ticket:
        subject, body = subject.strip(), body.strip()
        if not subject or not body:
            raise ValidationError("Write a subject and a message.")
        target = TicketTarget.PLATFORM if author.is_owner else TicketTarget.OWNER
        return self.add(
            Ticket(self.next_id(), author.business_id, author.id, author.name, target, subject, body)
        )

    def visible_to(self, user: User) -> list[Ticket]:
        if user.is_owner:
            return [t for t in self.all() if t.target is TicketTarget.OWNER or t.author_id == user.id]
        return [t for t in self.all() if t.author_id == user.id]

    def reply_to_report(self, owner: User, ticket_id: int, text: str) -> Ticket:
        ticket = self._find(ticket_id)
        if not owner.is_owner or ticket.target is not TicketTarget.OWNER:
            raise ForbiddenError("Only the owner can answer an employee report.")
        return self._answer(ticket, owner.name, text)

    def reply_as_platform(self, ticket_id: int, text: str) -> Ticket:
        ticket = self._find(ticket_id)
        if ticket.target is not TicketTarget.PLATFORM:
            raise ForbiddenError("This message is not addressed to the platform.")
        return self._answer(ticket, PLATFORM_REPLIER, text)

    def platform_messages(self) -> list[Ticket]:
        return [t for t in self.all() if t.target is TicketTarget.PLATFORM]

    def open_count(self) -> int:
        return sum(1 for t in self.all() if t.status == "open")

    def _find(self, ticket_id: int) -> Ticket:
        ticket = self.get(ticket_id)
        if ticket is None:
            raise NotFoundError("Ticket not found.")
        return ticket

    @staticmethod
    def _answer(ticket: Ticket, replier: str, text: str) -> Ticket:
        clean = text.strip()
        if not clean:
            raise ValidationError("Write a reply.")
        ticket.reply = clean
        ticket.replied_by = replier
        ticket.status = "answered"
        return ticket
