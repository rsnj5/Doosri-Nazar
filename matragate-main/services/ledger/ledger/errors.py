"""Domain errors for the MATRAGATE DynamoDB transactional family ledger."""

from __future__ import annotations


class CaregiverRaceConflictError(Exception):
    """Raised when DynamoDB atomically rejects a concurrent or duplicate dose commit."""

    def __init__(self, code: str, message: str, current_version: int) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.current_version = int(current_version)

    def to_dict(self) -> dict[str, object]:
        return {
            "code": self.code,
            "message": self.message,
            "currentVersion": self.current_version,
        }
