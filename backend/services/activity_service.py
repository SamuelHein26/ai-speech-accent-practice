from __future__ import annotations

from typing import Optional

from sqlalchemy.ext.asyncio import AsyncSession

from models import ActivityLog


async def log_activity(
    db: AsyncSession,
    *,
    event_type: str,
    user_id: Optional[int] = None,
    path: Optional[str] = None,
    details: Optional[str] = None,
    commit: bool = False,
) -> None:
    """Record a website or account activity event."""
    clean_path = path.strip()[:255] if path else None
    clean_details = details.strip()[:500] if details else None
    db.add(
        ActivityLog(
            user_id=user_id,
            event_type=event_type[:64],
            path=clean_path,
            details=clean_details,
        )
    )
    if commit:
        await db.commit()
