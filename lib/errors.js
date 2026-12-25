export class CRMError extends Error {
  constructor(message) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class ValidationError extends CRMError {}
export class NotFoundError extends CRMError {}
export class ConflictError extends CRMError {}
export class ForbiddenError extends CRMError {}
export class IdentityError extends CRMError {}
