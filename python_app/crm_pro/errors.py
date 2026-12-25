class CRMError(Exception):

    status: int = 400

    def __init__(self, message: str = "", status: int | None = None) -> None:
        super().__init__(message)
        self.message = str(message)
        if status is not None:
            self.status = status

AppError = CRMError

class ValidationError(CRMError):

    status = 400

class NotFoundError(CRMError):

    status = 404

class ConflictError(CRMError):

    status = 409

class ForbiddenError(CRMError):

    status = 403

class IdentityError(CRMError):

    status = 401
