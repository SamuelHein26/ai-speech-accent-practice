from typing import Optional

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import User
from schemas import ActivityTrackRequest
from services.activity_service import log_activity
from services.auth_service import get_current_user

router = APIRouter(prefix="/activity", tags=["Activity"])


@router.post("/track", status_code=204)
async def track_activity(
    payload: ActivityTrackRequest,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    raw_path = (payload.path or "").strip()
    if not raw_path.startswith("/") or raw_path.startswith("/admin"):
        return Response(status_code=204)

    await log_activity(
        db,
        event_type=payload.event_type,
        user_id=current_user.id if current_user else None,
        path=raw_path.split("?")[0][:255],
        commit=True,
    )
    return Response(status_code=204)
