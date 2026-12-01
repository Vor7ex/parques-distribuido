"""Domain exceptions caught centrally by the dispatcher Global Exception Handler."""

from src.domain.enums import ErrorCode


class DomainError(Exception):
    """Business or invariant violation mapped to a unicast server.error event."""

    def __init__(
        self,
        code: ErrorCode,
        message: str,
        related_event: str | None = None,
    ) -> None:
        if not isinstance(code, ErrorCode):
            raise TypeError(f"code must be an ErrorCode instance, got {type(code).__name__}")
        if not isinstance(message, str) or not message.strip():
            raise ValueError("message must be a non-empty string")
        super().__init__(message)
        self.code = code
        self.message = message
        self.related_event = related_event
