import { ForbiddenError, NotFoundError, ValidationError } from "./errors.js";
import { Ticket, TicketTarget } from "./models.js";
import { Repository } from "./repositories.js";

export const PLATFORM_REPLIER = "Platform support";

export class Tickets extends Repository {
  constructor() {
    super("Ticket");
  }

  file(author, subject, body) {
    const cleanSub = String(subject || "").trim();
    const cleanBody = String(body || "").trim();
    if (!cleanSub || !cleanBody) throw new ValidationError("Write a subject and a message.");
    const target = author.isOwner ? TicketTarget.PLATFORM : TicketTarget.OWNER;
    return this.add(
      new Ticket(this.nextId(), author.businessId, author.id, author.name, target, cleanSub, cleanBody),
    );
  }

  visibleTo(user) {
    const all = this.all();
    if (user.isOwner) {
      return all.filter((t) => t.target === TicketTarget.OWNER || t.authorId === user.id);
    }
    return all.filter((t) => t.authorId === user.id);
  }

  replyToReport(owner, ticketId, text) {
    const ticket = this._find(ticketId);
    if (!owner.isOwner || ticket.target !== TicketTarget.OWNER) {
      throw new ForbiddenError("Only the owner can answer an employee report.");
    }
    return this._answer(ticket, owner.name, text);
  }

  replyAsPlatform(ticketId, text) {
    const ticket = this._find(ticketId);
    if (ticket.target !== TicketTarget.PLATFORM) {
      throw new ForbiddenError("This message is not addressed to the platform.");
    }
    return this._answer(ticket, PLATFORM_REPLIER, text);
  }

  platformMessages() {
    return this.all().filter((t) => t.target === TicketTarget.PLATFORM);
  }

  openCount() {
    return this.all().filter((t) => t.status === "open").length;
  }

  _find(ticketId) {
    const ticket = this.get(ticketId);
    if (!ticket) throw new NotFoundError("Ticket not found.");
    return ticket;
  }

  _answer(ticket, replier, text) {
    const clean = String(text || "").trim();
    if (!clean) throw new ValidationError("Write a reply.");
    ticket.reply = clean;
    ticket.repliedBy = replier;
    ticket.status = "answered";
    return ticket;
  }
}
