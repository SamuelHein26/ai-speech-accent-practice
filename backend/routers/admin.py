from __future__ import annotations

import os
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import ActivityLog, Session, ShadowingAttempt, User
from schemas import (
    AdminActivityItem,
    AdminActivityListResponse,
    AdminDailyPoint,
    AdminOverview,
    AdminRoleUpdate,
    AdminSessionItem,
    AdminSessionListResponse,
    AdminShadowingAttemptItem,
    AdminShadowingAttemptListResponse,
    AdminTopPageItem,
    AdminUserDetailResponse,
    AdminUserItem,
    AdminUserListResponse,
    SessionSummary,
    ShadowingAttemptSummary,
)
from services.activity_service import log_activity
from services.audio_storage import AudioStorage, StorageError, media_type_from_path
from services.auth_service import require_admin, require_primary_admin

router = APIRouter(prefix="/admin", tags=["Admin"])

session_storage = AudioStorage()
shadowing_storage = AudioStorage(
    prefix="shadowing",
    local_dir=os.getenv("SHADOWING_LOCAL_STORAGE", "shadowing_attempts"),
)


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("/overview", response_model=AdminOverview)
async def get_overview(
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    now = datetime.now(timezone.utc)
    seven_days_ago = now - timedelta(days=7)
    fourteen_days_start = (now - timedelta(days=13)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )

    stats = await db.execute(
        select(
            select(func.count()).select_from(User).scalar_subquery(),
            select(func.count())
            .select_from(User)
            .where(User.role.in_(("admin", "primary_admin")))
            .scalar_subquery(),
            select(func.count())
            .select_from(User)
            .where(User.created_at >= seven_days_ago)
            .scalar_subquery(),
            select(func.count()).select_from(Session).scalar_subquery(),
            select(func.count())
            .select_from(Session)
            .where(Session.created_at >= seven_days_ago)
            .scalar_subquery(),
            select(func.coalesce(func.sum(Session.duration_seconds), 0)).scalar_subquery(),
            select(func.avg(Session.filler_word_count)).scalar_subquery(),
            select(func.count())
            .select_from(Session)
            .where(Session.audio_path.isnot(None), Session.audio_path != "")
            .scalar_subquery(),
            select(func.count()).select_from(ShadowingAttempt).scalar_subquery(),
            select(func.count())
            .select_from(ShadowingAttempt)
            .where(ShadowingAttempt.created_at >= seven_days_ago)
            .scalar_subquery(),
            select(func.avg(ShadowingAttempt.overall_score)).scalar_subquery(),
            select(func.avg(ShadowingAttempt.pacing_score)).scalar_subquery(),
            select(func.count())
            .select_from(ShadowingAttempt)
            .where(
                ShadowingAttempt.user_audio_path.isnot(None),
                ShadowingAttempt.user_audio_path != "",
            )
            .scalar_subquery(),
        )
    )
    (
        users,
        admins,
        new_users_7d,
        monologue_sessions,
        monologue_sessions_7d,
        total_speaking_seconds,
        avg_filler_words,
        archived_monologue_audio,
        shadowing_attempts,
        shadowing_attempts_7d,
        avg_shadowing_score,
        avg_pacing_score,
        archived_shadowing_audio,
    ) = stats.one()

    day_buckets: dict[str, dict[str, int]] = {}
    for offset in range(14):
        day_str = (fourteen_days_start + timedelta(days=offset)).strftime("%Y-%m-%d")
        day_buckets[day_str] = {"monologues": 0, "shadowings": 0, "users": 0, "page_views": 0}

    sess_day_col = func.date_trunc("day", Session.created_at)
    for day_dt, count in (
        await db.execute(
            select(sess_day_col.label("day"), func.count(Session.id))
            .where(Session.created_at >= fourteen_days_start)
            .group_by(sess_day_col)
        )
    ).all():
        if day_dt is not None:
            key = day_dt.strftime("%Y-%m-%d")
            if key in day_buckets:
                day_buckets[key]["monologues"] = int(count)

    att_day_col = func.date_trunc("day", ShadowingAttempt.created_at)
    for day_dt, count in (
        await db.execute(
            select(att_day_col.label("day"), func.count(ShadowingAttempt.attempt_id))
            .where(ShadowingAttempt.created_at >= fourteen_days_start)
            .group_by(att_day_col)
        )
    ).all():
        if day_dt is not None:
            key = day_dt.strftime("%Y-%m-%d")
            if key in day_buckets:
                day_buckets[key]["shadowings"] = int(count)

    user_day_col = func.date_trunc("day", User.created_at)
    for day_dt, count in (
        await db.execute(
            select(user_day_col.label("day"), func.count(User.id))
            .where(User.created_at >= fourteen_days_start)
            .group_by(user_day_col)
        )
    ).all():
        if day_dt is not None:
            key = day_dt.strftime("%Y-%m-%d")
            if key in day_buckets:
                day_buckets[key]["users"] = int(count)

    pv_day_col = func.date_trunc("day", ActivityLog.created_at)
    for day_dt, count in (
        await db.execute(
            select(pv_day_col.label("day"), func.count(ActivityLog.id))
            .where(
                ActivityLog.event_type == "page_view",
                ActivityLog.created_at >= fourteen_days_start,
            )
            .group_by(pv_day_col)
        )
    ).all():
        if day_dt is not None:
            key = day_dt.strftime("%Y-%m-%d")
            if key in day_buckets:
                day_buckets[key]["page_views"] = int(count)

    daily_activity = [
        AdminDailyPoint(
            date=day_str,
            monologues=vals["monologues"],
            shadowings=vals["shadowings"],
            users=vals["users"],
            page_views=vals["page_views"],
        )
        for day_str, vals in day_buckets.items()
    ]

    activity_7d_stats = (
        await db.execute(
            select(
                select(func.count(ActivityLog.id))
                .where(
                    ActivityLog.event_type == "page_view",
                    ActivityLog.created_at >= seven_days_ago,
                )
                .scalar_subquery(),
                select(func.count(func.distinct(ActivityLog.user_id)))
                .where(
                    ActivityLog.user_id.isnot(None),
                    ActivityLog.created_at >= seven_days_ago,
                )
                .scalar_subquery(),
            )
        )
    ).one()
    page_views_7d, active_users_7d = int(activity_7d_stats[0] or 0), int(activity_7d_stats[1] or 0)

    top_pages_rows = (
        await db.execute(
            select(ActivityLog.path, func.count(ActivityLog.id).label("views"))
            .where(
                ActivityLog.event_type == "page_view",
                ActivityLog.path.isnot(None),
                ActivityLog.created_at >= seven_days_ago,
            )
            .group_by(ActivityLog.path)
            .order_by(func.count(ActivityLog.id).desc())
            .limit(6)
        )
    ).all()
    top_pages = [AdminTopPageItem(path=row.path, views=int(row.views)) for row in top_pages_rows]

    recent_activity_rows = (
        await db.execute(
            select(
                ActivityLog.id,
                ActivityLog.event_type,
                ActivityLog.path,
                ActivityLog.details,
                ActivityLog.user_id,
                User.username,
                User.email,
                ActivityLog.created_at,
            )
            .outerjoin(User, User.id == ActivityLog.user_id)
            .order_by(ActivityLog.created_at.desc(), ActivityLog.id.desc())
            .limit(8)
        )
    ).all()
    recent_activity = [
        AdminActivityItem(
            id=row.id,
            event_type=row.event_type,
            path=row.path,
            details=row.details,
            user_id=row.user_id,
            username=row.username,
            email=row.email,
            created_at=row.created_at,
        )
        for row in recent_activity_rows
    ]

    sess_counts = (
        select(Session.user_id, func.count(Session.id).label("monologue_count"))
        .group_by(Session.user_id)
        .subquery()
    )
    att_counts = (
        select(
            ShadowingAttempt.user_id,
            func.count(ShadowingAttempt.attempt_id).label("shadowing_count"),
        )
        .group_by(ShadowingAttempt.user_id)
        .subquery()
    )
    recent_user_rows = (
        await db.execute(
            select(
                User.id,
                User.username,
                User.email,
                User.role,
                User.created_at,
                func.coalesce(sess_counts.c.monologue_count, 0).label("monologue_count"),
                func.coalesce(att_counts.c.shadowing_count, 0).label("shadowing_count"),
            )
            .outerjoin(sess_counts, sess_counts.c.user_id == User.id)
            .outerjoin(att_counts, att_counts.c.user_id == User.id)
            .order_by(User.created_at.desc(), User.id.desc())
            .limit(5)
        )
    ).all()
    recent_users = [
        AdminUserItem(
            id=row.id,
            username=row.username,
            email=row.email,
            role=row.role,
            created_at=row.created_at,
            monologue_count=int(row.monologue_count or 0),
            shadowing_count=int(row.shadowing_count or 0),
        )
        for row in recent_user_rows
    ]

    recent_session_rows = (
        await db.execute(
            select(
                Session.id,
                Session.session_id,
                Session.user_id,
                User.username,
                User.email,
                Session.created_at,
                Session.duration_seconds,
                Session.final_transcript,
                Session.feedback,
                Session.filler_word_count,
                Session.audio_path,
            )
            .join(User, User.id == Session.user_id)
            .order_by(Session.created_at.desc())
            .limit(5)
        )
    ).all()
    recent_sessions = [
        AdminSessionItem(
            id=row.id,
            session_id=row.session_id,
            user_id=row.user_id,
            username=row.username,
            email=row.email,
            created_at=row.created_at,
            duration_seconds=row.duration_seconds,
            final_transcript=row.final_transcript,
            feedback=row.feedback,
            filler_word_count=row.filler_word_count,
            audio_available=bool(row.audio_path),
        )
        for row in recent_session_rows
    ]

    return AdminOverview(
        role=admin.role,
        users=users,
        admins=admins,
        new_users_7d=new_users_7d,
        monologue_sessions=monologue_sessions,
        monologue_sessions_7d=monologue_sessions_7d,
        total_speaking_seconds=int(total_speaking_seconds or 0),
        avg_filler_words=round(float(avg_filler_words), 1) if avg_filler_words is not None else None,
        archived_monologue_audio=archived_monologue_audio,
        shadowing_attempts=shadowing_attempts,
        shadowing_attempts_7d=shadowing_attempts_7d,
        avg_shadowing_score=(
            round(float(avg_shadowing_score), 1) if avg_shadowing_score is not None else None
        ),
        avg_pacing_score=(
            round(float(avg_pacing_score), 1) if avg_pacing_score is not None else None
        ),
        archived_shadowing_audio=archived_shadowing_audio,
        page_views_7d=page_views_7d,
        active_users_7d=active_users_7d,
        top_pages=top_pages,
        recent_activity=recent_activity,
        daily_activity=daily_activity,
        recent_users=recent_users,
        recent_sessions=recent_sessions,
    )


@router.get("/activity", response_model=AdminActivityListResponse)
async def list_website_activity(
    event_type: Optional[str] = Query(default=None, max_length=64),
    search: Optional[str] = Query(default=None, max_length=150),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=15, ge=1, le=50),
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    filters = []
    if event_type and event_type.strip():
        filters.append(ActivityLog.event_type == event_type.strip())
    if search and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        filters.append(
            or_(
                User.username.ilike(pattern, escape="\\"),
                User.email.ilike(pattern, escape="\\"),
                ActivityLog.path.ilike(pattern, escape="\\"),
                ActivityLog.details.ilike(pattern, escape="\\"),
            )
        )

    total_stmt = select(func.count(ActivityLog.id)).outerjoin(User, User.id == ActivityLog.user_id)
    if filters:
        total_stmt = total_stmt.where(*filters)
    total = (await db.execute(total_stmt)).scalar_one()

    stmt = (
        select(
            ActivityLog.id,
            ActivityLog.event_type,
            ActivityLog.path,
            ActivityLog.details,
            ActivityLog.user_id,
            User.username,
            User.email,
            ActivityLog.created_at,
        )
        .outerjoin(User, User.id == ActivityLog.user_id)
        .order_by(ActivityLog.created_at.desc(), ActivityLog.id.desc())
    )
    if filters:
        stmt = stmt.where(*filters)
    stmt = stmt.offset((page - 1) * page_size).limit(page_size)

    rows = (await db.execute(stmt)).all()
    return AdminActivityListResponse(
        items=[
            AdminActivityItem(
                id=row.id,
                event_type=row.event_type,
                path=row.path,
                details=row.details,
                user_id=row.user_id,
                username=row.username,
                email=row.email,
                created_at=row.created_at,
            )
            for row in rows
        ],
        total=total,
        page=page,
        page_size=page_size,
    )


# ---------------------------------------------------------------------------
# User & Role Management
# ---------------------------------------------------------------------------


@router.get("/users", response_model=AdminUserListResponse)
async def list_users(
    search: Optional[str] = Query(default=None, max_length=150),
    role: Optional[Literal["user", "admin", "primary_admin"]] = Query(default=None),
    sort: Literal["newest", "oldest", "most_active"] = Query(default="newest"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=50),
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    filters = []
    if search and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        filters.append(
            or_(
                User.username.ilike(pattern, escape="\\"),
                User.email.ilike(pattern, escape="\\"),
            )
        )
    if role:
        filters.append(User.role == role)

    total_stmt = select(func.count(User.id))
    if filters:
        total_stmt = total_stmt.where(*filters)
    total = (await db.execute(total_stmt)).scalar_one()

    sess_counts = (
        select(Session.user_id, func.count(Session.id).label("monologue_count"))
        .group_by(Session.user_id)
        .subquery()
    )
    att_counts = (
        select(
            ShadowingAttempt.user_id,
            func.count(ShadowingAttempt.attempt_id).label("shadowing_count"),
        )
        .group_by(ShadowingAttempt.user_id)
        .subquery()
    )

    monologue_col = func.coalesce(sess_counts.c.monologue_count, 0).label("monologue_count")
    shadowing_col = func.coalesce(att_counts.c.shadowing_count, 0).label("shadowing_count")

    stmt = (
        select(
            User.id,
            User.username,
            User.email,
            User.role,
            User.created_at,
            monologue_col,
            shadowing_col,
        )
        .outerjoin(sess_counts, sess_counts.c.user_id == User.id)
        .outerjoin(att_counts, att_counts.c.user_id == User.id)
    )
    if filters:
        stmt = stmt.where(*filters)

    if sort == "oldest":
        stmt = stmt.order_by(User.created_at.asc(), User.id.asc())
    elif sort == "most_active":
        stmt = stmt.order_by((monologue_col + shadowing_col).desc(), User.created_at.desc())
    else:
        stmt = stmt.order_by(User.created_at.desc(), User.id.desc())

    stmt = stmt.offset((page - 1) * page_size).limit(page_size)
    rows = (await db.execute(stmt)).all()

    return AdminUserListResponse(
        items=[
            AdminUserItem(
                id=row.id,
                username=row.username,
                email=row.email,
                role=row.role,
                created_at=row.created_at,
                monologue_count=int(row.monologue_count or 0),
                shadowing_count=int(row.shadowing_count or 0),
            )
            for row in rows
        ],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/users/{user_id}", response_model=AdminUserDetailResponse)
async def get_user_detail(
    user_id: int,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    counts = (
        await db.execute(
            select(
                select(func.count(Session.id)).where(Session.user_id == user_id).scalar_subquery(),
                select(func.count(ShadowingAttempt.attempt_id))
                .where(ShadowingAttempt.user_id == user_id)
                .scalar_subquery(),
            )
        )
    ).one()

    recent_sessions_rows = (
        await db.execute(
            select(Session)
            .where(Session.user_id == user_id)
            .order_by(Session.created_at.desc())
            .limit(5)
        )
    ).scalars().all()

    recent_attempts_rows = (
        await db.execute(
            select(ShadowingAttempt)
            .where(ShadowingAttempt.user_id == user_id)
            .order_by(ShadowingAttempt.created_at.desc())
            .limit(5)
        )
    ).scalars().all()

    return AdminUserDetailResponse(
        user=AdminUserItem(
            id=user.id,
            username=user.username,
            email=user.email,
            role=user.role,
            created_at=user.created_at,
            monologue_count=int(counts[0] or 0),
            shadowing_count=int(counts[1] or 0),
        ),
        recent_sessions=[
            SessionSummary(
                id=s.id,
                session_id=s.session_id,
                created_at=s.created_at,
                duration_seconds=s.duration_seconds,
                final_transcript=s.final_transcript,
                feedback=s.feedback,
                filler_word_count=s.filler_word_count,
                audio_available=bool(s.audio_path),
            )
            for s in recent_sessions_rows
        ],
        recent_attempts=[
            ShadowingAttemptSummary(
                attempt_id=str(a.attempt_id),
                created_at=a.created_at,
                reference_transcript=a.reference_transcript,
                user_transcript=a.user_transcript,
                reference_duration_seconds=(
                    float(a.reference_duration_seconds)
                    if a.reference_duration_seconds is not None
                    else None
                ),
                user_duration_seconds=(
                    float(a.user_duration_seconds)
                    if a.user_duration_seconds is not None
                    else None
                ),
                reference_wpm=a.reference_wpm,
                user_wpm=a.user_wpm,
                accuracy_score=float(a.accuracy_score) if a.accuracy_score is not None else None,
                pacing_score=float(a.pacing_score) if a.pacing_score is not None else None,
                overall_score=float(a.overall_score) if a.overall_score is not None else None,
                words=a.word_feedback_json if isinstance(a.word_feedback_json, list) else [],
                feedback=a.feedback,
                user_audio_available=bool(a.user_audio_path),
                reference_audio_available=bool(a.reference_audio_path),
            )
            for a in recent_attempts_rows
        ],
    )


@router.patch("/users/{user_id}/role", response_model=AdminUserItem)
async def update_user_role(
    user_id: int,
    payload: AdminRoleUpdate,
    primary_admin: User = Depends(require_primary_admin),
    db: AsyncSession = Depends(get_db),
):
    if user_id == primary_admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Transfer primary admin ownership before changing your own role.",
        )

    target = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")

    if target.role == "primary_admin":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot modify the primary admin role directly.",
        )

    target.role = payload.role
    await log_activity(
        db,
        event_type="role_changed",
        user_id=primary_admin.id,
        path="/admin",
        details=f"Changed {target.username} role to {payload.role}",
    )
    await db.commit()
    await db.refresh(target)

    counts = (
        await db.execute(
            select(
                select(func.count(Session.id)).where(Session.user_id == user_id).scalar_subquery(),
                select(func.count(ShadowingAttempt.attempt_id))
                .where(ShadowingAttempt.user_id == user_id)
                .scalar_subquery(),
            )
        )
    ).one()

    return AdminUserItem(
        id=target.id,
        username=target.username,
        email=target.email,
        role=target.role,
        created_at=target.created_at,
        monologue_count=int(counts[0] or 0),
        shadowing_count=int(counts[1] or 0),
    )


@router.post("/users/{user_id}/transfer-primary", response_model=AdminUserItem)
async def transfer_primary_admin(
    user_id: int,
    primary_admin: User = Depends(require_primary_admin),
    db: AsyncSession = Depends(get_db),
):
    if user_id == primary_admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You are already the primary admin.",
        )

    target = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")

    await db.execute(
        update(User)
        .where(User.id == primary_admin.id, User.role == "primary_admin")
        .values(role="admin")
    )
    await db.execute(
        update(User)
        .where(User.id == target.id)
        .values(role="primary_admin")
    )
    await log_activity(
        db,
        event_type="primary_transferred",
        user_id=primary_admin.id,
        path="/admin",
        details=f"Transferred primary admin ownership to {target.username}",
    )
    await db.commit()
    await db.refresh(target)

    counts = (
        await db.execute(
            select(
                select(func.count(Session.id)).where(Session.user_id == user_id).scalar_subquery(),
                select(func.count(ShadowingAttempt.attempt_id))
                .where(ShadowingAttempt.user_id == user_id)
                .scalar_subquery(),
            )
        )
    ).one()

    return AdminUserItem(
        id=target.id,
        username=target.username,
        email=target.email,
        role=target.role,
        created_at=target.created_at,
        monologue_count=int(counts[0] or 0),
        shadowing_count=int(counts[1] or 0),
    )


@router.delete("/users/{user_id}", status_code=204)
async def delete_user_account(
    user_id: int,
    admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    if user_id == admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot delete your own account from the admin panel.",
        )

    target = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")

    if target.role == "primary_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="The primary admin account cannot be deleted. Transfer ownership first.",
        )

    if target.role == "admin" and admin.role != "primary_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the primary admin can remove another admin account.",
        )

    session_paths = (
        await db.execute(
            select(Session.audio_path).where(
                Session.user_id == user_id,
                Session.audio_path.isnot(None),
                Session.audio_path != "",
            )
        )
    ).scalars().all()

    shadowing_rows = (
        await db.execute(
            select(ShadowingAttempt.user_audio_path, ShadowingAttempt.reference_audio_path).where(
                ShadowingAttempt.user_id == user_id
            )
        )
    ).all()
    shadowing_paths = [
        p for row in shadowing_rows for p in (row[0], row[1]) if p
    ]

    deleted_username = target.username
    await db.execute(delete(User).where(User.id == user_id))
    await log_activity(
        db,
        event_type="user_deleted",
        user_id=admin.id,
        path="/admin",
        details=f"Deleted account {deleted_username}",
    )
    await db.commit()

    for path in session_paths:
        if path:
            try:
                await session_storage.delete(path)
            except Exception:
                pass
    for path in shadowing_paths:
        try:
            await shadowing_storage.delete(path)
        except Exception:
            pass

    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Monologue Sessions Moderation
# ---------------------------------------------------------------------------


@router.get("/sessions", response_model=AdminSessionListResponse)
async def list_all_sessions(
    search: Optional[str] = Query(default=None, max_length=200),
    user_id: Optional[int] = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=50),
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    filters = []
    if user_id is not None:
        filters.append(Session.user_id == user_id)
    if search and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        filters.append(
            or_(
                User.username.ilike(pattern, escape="\\"),
                User.email.ilike(pattern, escape="\\"),
                Session.final_transcript.ilike(pattern, escape="\\"),
            )
        )

    total_stmt = select(func.count(Session.id)).join(User, User.id == Session.user_id)
    if filters:
        total_stmt = total_stmt.where(*filters)
    total = (await db.execute(total_stmt)).scalar_one()

    stmt = (
        select(
            Session.id,
            Session.session_id,
            Session.user_id,
            User.username,
            User.email,
            Session.created_at,
            Session.duration_seconds,
            Session.final_transcript,
            Session.feedback,
            Session.filler_word_count,
            Session.audio_path,
        )
        .join(User, User.id == Session.user_id)
        .order_by(Session.created_at.desc())
    )
    if filters:
        stmt = stmt.where(*filters)
    stmt = stmt.offset((page - 1) * page_size).limit(page_size)

    rows = (await db.execute(stmt)).all()
    return AdminSessionListResponse(
        items=[
            AdminSessionItem(
                id=row.id,
                session_id=row.session_id,
                user_id=row.user_id,
                username=row.username,
                email=row.email,
                created_at=row.created_at,
                duration_seconds=row.duration_seconds,
                final_transcript=row.final_transcript,
                feedback=row.feedback,
                filler_word_count=row.filler_word_count,
                audio_available=bool(row.audio_path),
            )
            for row in rows
        ],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/sessions/{session_id}/audio")
async def admin_get_session_audio(
    session_id: str,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    session = (
        await db.execute(select(Session).where(Session.session_id == session_id))
    ).scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=404, detail="Recording not found.")
    if not session.audio_path:
        raise HTTPException(status_code=404, detail="Audio file unavailable.")

    try:
        audio_bytes = await session_storage.download(session.audio_path)
    except StorageError as exc:
        if str(exc) == "Audio file unavailable":
            raise HTTPException(status_code=404, detail="Audio file unavailable.") from exc
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    media_type = media_type_from_path(session.audio_path)
    suffix = Path(session.audio_path).suffix or ".webm"
    return Response(
        content=audio_bytes,
        media_type=media_type,
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f"inline; filename={session.session_id}{suffix}",
            "Content-Length": str(len(audio_bytes)),
        },
    )


@router.delete("/sessions/{session_id}", status_code=204)
async def admin_delete_session(
    session_id: str,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    session = (
        await db.execute(select(Session).where(Session.session_id == session_id))
    ).scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=404, detail="Recording not found.")

    audio_path = session.audio_path
    await db.delete(session)
    await db.commit()

    if audio_path:
        try:
            await session_storage.delete(audio_path)
        except Exception:
            pass

    return Response(status_code=204)


# ---------------------------------------------------------------------------
# Shadowing Attempts Moderation
# ---------------------------------------------------------------------------


@router.get("/shadowing-attempts", response_model=AdminShadowingAttemptListResponse)
async def list_all_shadowing_attempts(
    search: Optional[str] = Query(default=None, max_length=200),
    user_id: Optional[int] = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=50),
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    filters = []
    if user_id is not None:
        filters.append(ShadowingAttempt.user_id == user_id)
    if search and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        filters.append(
            or_(
                User.username.ilike(pattern, escape="\\"),
                User.email.ilike(pattern, escape="\\"),
                ShadowingAttempt.reference_transcript.ilike(pattern, escape="\\"),
                ShadowingAttempt.user_transcript.ilike(pattern, escape="\\"),
            )
        )

    total_stmt = select(func.count(ShadowingAttempt.attempt_id)).join(
        User, User.id == ShadowingAttempt.user_id
    )
    if filters:
        total_stmt = total_stmt.where(*filters)
    total = (await db.execute(total_stmt)).scalar_one()

    stmt = (
        select(
            ShadowingAttempt,
            User.username,
            User.email,
        )
        .join(User, User.id == ShadowingAttempt.user_id)
        .order_by(ShadowingAttempt.created_at.desc())
    )
    if filters:
        stmt = stmt.where(*filters)
    stmt = stmt.offset((page - 1) * page_size).limit(page_size)

    rows = (await db.execute(stmt)).all()
    return AdminShadowingAttemptListResponse(
        items=[
            AdminShadowingAttemptItem(
                attempt_id=str(attempt.attempt_id),
                user_id=attempt.user_id,
                username=username,
                email=email,
                created_at=attempt.created_at,
                reference_transcript=attempt.reference_transcript,
                user_transcript=attempt.user_transcript,
                reference_duration_seconds=(
                    float(attempt.reference_duration_seconds)
                    if attempt.reference_duration_seconds is not None
                    else None
                ),
                user_duration_seconds=(
                    float(attempt.user_duration_seconds)
                    if attempt.user_duration_seconds is not None
                    else None
                ),
                reference_wpm=attempt.reference_wpm,
                user_wpm=attempt.user_wpm,
                accuracy_score=(
                    float(attempt.accuracy_score) if attempt.accuracy_score is not None else None
                ),
                pacing_score=(
                    float(attempt.pacing_score) if attempt.pacing_score is not None else None
                ),
                overall_score=(
                    float(attempt.overall_score) if attempt.overall_score is not None else None
                ),
                words=(
                    attempt.word_feedback_json
                    if isinstance(attempt.word_feedback_json, list)
                    else []
                ),
                feedback=attempt.feedback,
                user_audio_available=bool(attempt.user_audio_path),
                reference_audio_available=bool(attempt.reference_audio_path),
            )
            for attempt, username, email in rows
        ],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/shadowing-attempts/{attempt_id}/audio")
async def admin_get_shadowing_audio(
    attempt_id: uuid.UUID,
    kind: Literal["user", "reference"] = Query(default="user"),
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    attempt = (
        await db.execute(
            select(ShadowingAttempt).where(ShadowingAttempt.attempt_id == attempt_id)
        )
    ).scalar_one_or_none()
    if not attempt:
        raise HTTPException(status_code=404, detail="Shadowing attempt not found.")

    audio_path = attempt.user_audio_path if kind == "user" else attempt.reference_audio_path
    if not audio_path:
        raise HTTPException(status_code=404, detail="Audio file unavailable.")

    try:
        audio_bytes = await shadowing_storage.download(audio_path)
    except StorageError as exc:
        if str(exc) == "Audio file unavailable":
            raise HTTPException(status_code=404, detail="Audio file unavailable.") from exc
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    media_type = media_type_from_path(audio_path)
    suffix = Path(audio_path).suffix or ".webm"
    return Response(
        content=audio_bytes,
        media_type=media_type,
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f"inline; filename=shadowing-{kind}-{attempt.attempt_id}{suffix}",
            "Content-Length": str(len(audio_bytes)),
        },
    )


@router.delete("/shadowing-attempts/{attempt_id}", status_code=204)
async def admin_delete_shadowing_attempt(
    attempt_id: uuid.UUID,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    attempt = (
        await db.execute(
            select(ShadowingAttempt).where(ShadowingAttempt.attempt_id == attempt_id)
        )
    ).scalar_one_or_none()
    if not attempt:
        raise HTTPException(status_code=404, detail="Shadowing attempt not found.")

    paths = [p for p in (attempt.user_audio_path, attempt.reference_audio_path) if p]
    await db.delete(attempt)
    await db.commit()

    for path in paths:
        try:
            await shadowing_storage.delete(path)
        except Exception:
            pass

    return Response(status_code=204)
