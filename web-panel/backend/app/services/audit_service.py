"""Audit trail recording and querying service."""

import json
from typing import Any
from sqlalchemy.orm import Session

from app.models import AuditLog, User


def log_action(
    db: Session,
    user: User | None,
    action: str,
    target: str = "",
    details: dict[str, Any] | None = None,
    backup_file: str | None = None,
) -> AuditLog:
    """Persist an audit log entry in the current database session."""
    entry = AuditLog(
        user_id=user.id if user else None,
        username=user.username if user else "system",
        action=action,
        target=target,
        details=json.dumps(details or {}, ensure_ascii=False),
        backup_file=backup_file,
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return entry


def list_audit_logs(
    db: Session,
    user_id: int | None = None,
    action: str | None = None,
    target: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> tuple[list[dict[str, Any]], int]:
    """Return paginated audit log entries ordered newest first."""
    query = db.query(AuditLog)
    if user_id is not None:
        query = query.filter(AuditLog.user_id == user_id)
    if action:
        query = query.filter(AuditLog.action == action)
    if target:
        query = query.filter(AuditLog.target.ilike(f"%{target}%"))

    total = query.count()
    rows = (
        query.order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    items = []
    for row in rows:
        try:
            parsed_details = json.loads(row.details) if row.details else {}
        except json.JSONDecodeError:
            parsed_details = {"raw": row.details}
        items.append(
            {
                "id": row.id,
                "user_id": row.user_id,
                "username": row.username,
                "action": row.action,
                "target": row.target,
                "details": parsed_details,
                "backup_file": row.backup_file,
                "created_at": row.created_at,
            }
        )
    return items, total
