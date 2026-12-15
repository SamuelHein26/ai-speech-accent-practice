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
from models import PracticeAttempt, Session, User
from schemas import (
    AccentAttemptSummary,
    AdminAccentAttemptItem,
    AdminAccentAttemptListResponse,
    AdminDailyPoint,
    AdminOverview,
    AdminRoleUpdate,
    AdminSessionItem,
    AdminSessionListResponse,
    AdminUserDetailResponse,
    AdminUserItem,
    AdminUserListResponse,
    SessionSummary,
)
from services.audio_storage import AudioStorage, StorageError, media_type_from_path
from services.auth_service import require_admin, require_primary_admin

router = APIRouter(prefix="/admin", tags=["Admin"])

session_storage = AudioStorage()
accent_storage = AudioStorage(
    prefix="accent-attempts",
    local_dir=os.getenv("ACCENT_LOCAL_STORAGE", "accent_attempts"),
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
            select(func.count()).select_from(PracticeAttempt).scalar_subquery(),
            select(func.count())
            .select_from(PracticeAttempt)
            .where(PracticeAttempt.created_at >= seven_days_ago)
            .scalar_subquery(),
            select(func.avg(PracticeAttempt.overall_score)).scalar_subquery(),
            select(func.count())
            .select_from(PracticeAttempt)
            .where(PracticeAttempt.accent_target == "american")
            .scalar_subquery(),
            select(func.count())
            .select_from(PracticeAttempt)
            .where(PracticeAttempt.accent_target == "british")
            .scalar_subquery(),
            select(func.count())
            .select_from(PracticeAttempt)
            .where(PracticeAttempt.audio_path.isnot(None), PracticeAttempt.audio_path != "")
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
        accent_attempts,
        accent_attempts_7d,
        avg_accent_score,
        american_attempts,
        british_attempts,
        archived_accent_audio,
    ) = stats.one()

    # Build 14-day daily activity buckets for charts and sparklines.
    day_buckets: dict[str, dict[str, int]] = {}
    for offset in range(14):
        day_str = (fourteen_days_start + timedelta(days=offset)).strftime("%Y-%m-%d")
        day_buckets[day_str] = {"monologues": 0, "accents": 0, "users": 0}

    sess_day_col = func.date_trunc("day", Session.created_at)
    sess_daily_rows = (
        await db.execute(
            select(sess_day_col.label("day"), func.count(Session.id))
            .where(Session.created_at >= fourteen_days_start)
            .group_by(sess_day_col)
        )
    ).all()
    for day_dt, count in sess_daily_rows:
        if day_dt is not None:
            key = day_dt.strftime("%Y-%m-%d")
            if key in day_buckets:
                day_buckets[key]["monologues"] = int(count)

    att_day_col = func.date_trunc("day", PracticeAttempt.created_at)
    att_daily_rows = (
        await db.execute(
            select(att_day_col.label("day"), func.count(PracticeAttempt.attempt_id))
            .where(PracticeAttempt.created_at >= fourteen_days_start)
            .group_by(att_day_col)
        )
    ).all()
    for day_dt, count in att_daily_rows:
        if day_dt is not None:
            key = day_dt.strftime("%Y-%m-%d")
            if key in day_buckets:
                day_buckets[key]["accents"] = int(count)

    user_day_col = func.date_trunc("day", User.created_at)
    user_daily_rows = (
        await db.execute(
            select(user_day_col.label("day"), func.count(User.id))
            .where(User.created_at >= fourteen_days_start)
            .group_by(user_day_col)
        )
    ).all()
    for day_dt, count in user_daily_rows:
        if day_dt is not None:
            key = day_dt.strftime("%Y-%m-%d")
            if key in day_buckets:
                day_buckets[key]["users"] = int(count)

    daily_activity = [
        AdminDailyPoint(
            date=day_str,
            monologues=vals["monologues"],
            accents=vals["accents"],
            users=vals["users"],
        )
        for day_str, vals in day_buckets.items()
    ]

    # Latest 5 users and latest 5 monologue sessions for overview activity cards.
    sess_counts = (
        select(Session.user_id, func.count(Session.id).label("monologue_count"))
        .group_by(Session.user_id)
        .subquery()
    )
    att_counts = (
        select(
            PracticeAttempt.user_id,
            func.count(PracticeAttempt.attempt_id).label("accent_count"),
        )
        .group_by(PracticeAttempt.user_id)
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
                func.coalesce(att_counts.c.accent_count, 0).label("accent_count"),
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
            accent_count=int(row.accent_count or 0),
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
        accent_attempts=accent_attempts,
        accent_attempts_7d=accent_attempts_7d,
        avg_accent_score=round(float(avg_accent_score), 1) if avg_accent_score is not None else None,
        american_attempts=american_attempts,
        british_attempts=british_attempts,
        archived_accent_audio=archived_accent_audio,
        daily_activity=daily_activity,
        recent_users=recent_users,
        recent_sessions=recent_sessions,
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
            PracticeAttempt.user_id,
            func.count(PracticeAttempt.attempt_id).label("accent_count"),
        )
        .group_by(PracticeAttempt.user_id)
        .subquery()
    )

    monologue_col = func.coalesce(sess_counts.c.monologue_count, 0).label("monologue_count")
    accent_col = func.coalesce(att_counts.c.accent_count, 0).label("accent_count")

    stmt = (
        select(
            User.id,
            User.username,
            User.email,
            User.role,
            User.created_at,
            monologue_col,
            accent_col,
        )
        .outerjoin(sess_counts, sess_counts.c.user_id == User.id)
        .outerjoin(att_counts, att_counts.c.user_id == User.id)
    )
    if filters:
        stmt = stmt.where(*filters)

    if sort == "oldest":
        stmt = stmt.order_by(User.created_at.asc(), User.id.asc())
    elif sort == "most_active":
        stmt = stmt.order_by((monologue_col + accent_col).desc(), User.created_at.desc())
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
                accent_count=int(row.accent_count or 0),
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
                select(func.count(PracticeAttempt.attempt_id))
                .where(PracticeAttempt.user_id == user_id)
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
            select(PracticeAttempt)
            .where(PracticeAttempt.user_id == user_id)
            .order_by(PracticeAttempt.created_at.desc())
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
            accent_count=int(counts[1] or 0),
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
            AccentAttemptSummary(
                attempt_id=str(a.attempt_id),
                created_at=a.created_at,
                accent_target=a.accent_target,
                expected_text=a.expected_text,
                score=float(a.overall_score) if a.overall_score is not None else None,
                transcript=a.transcript_raw,
                words=a.feedback_json if isinstance(a.feedback_json, list) else [],
                audio_available=bool(a.audio_path),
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
    await db.commit()
    await db.refresh(target)

    counts = (
        await db.execute(
            select(
                select(func.count(Session.id)).where(Session.user_id == user_id).scalar_subquery(),
                select(func.count(PracticeAttempt.attempt_id))
                .where(PracticeAttempt.user_id == user_id)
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
        accent_count=int(counts[1] or 0),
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

    # Execute in deterministic statement order so the partial unique index
    # `uq_users_primary_admin` is never violated mid-transaction.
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
    await db.commit()
    await db.refresh(target)

    counts = (
        await db.execute(
            select(
                select(func.count(Session.id)).where(Session.user_id == user_id).scalar_subquery(),
                select(func.count(PracticeAttempt.attempt_id))
                .where(PracticeAttempt.user_id == user_id)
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
        accent_count=int(counts[1] or 0),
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

    attempt_paths = (
        await db.execute(
            select(PracticeAttempt.audio_path).where(
                PracticeAttempt.user_id == user_id,
                PracticeAttempt.audio_path.isnot(None),
                PracticeAttempt.audio_path != "",
            )
        )
    ).scalars().all()

    await db.execute(delete(User).where(User.id == user_id))
    await db.commit()

    # Best-effort cleanup of archived audio files after DB deletion succeeds.
    for path in session_paths:
        if path:
            try:
                await session_storage.delete(path)
            except Exception:
                pass
    for path in attempt_paths:
        if path:
            try:
                await accent_storage.delete(path)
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
# Accent Attempts Moderation
# ---------------------------------------------------------------------------


@router.get("/accent-attempts", response_model=AdminAccentAttemptListResponse)
async def list_all_accent_attempts(
    search: Optional[str] = Query(default=None, max_length=200),
    accent: Optional[Literal["american", "british"]] = Query(default=None),
    user_id: Optional[int] = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=50),
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    filters = []
    if user_id is not None:
        filters.append(PracticeAttempt.user_id == user_id)
    if accent:
        filters.append(PracticeAttempt.accent_target == accent)
    if search and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        filters.append(
            or_(
                User.username.ilike(pattern, escape="\\"),
                User.email.ilike(pattern, escape="\\"),
                PracticeAttempt.expected_text.ilike(pattern, escape="\\"),
                PracticeAttempt.transcript_raw.ilike(pattern, escape="\\"),
            )
        )

    total_stmt = select(func.count(PracticeAttempt.attempt_id)).join(
        User, User.id == PracticeAttempt.user_id
    )
    if filters:
        total_stmt = total_stmt.where(*filters)
    total = (await db.execute(total_stmt)).scalar_one()

    stmt = (
        select(
            PracticeAttempt.attempt_id,
            PracticeAttempt.user_id,
            User.username,
            User.email,
            PracticeAttempt.created_at,
            PracticeAttempt.accent_target,
            PracticeAttempt.expected_text,
            PracticeAttempt.overall_score,
            PracticeAttempt.transcript_raw,
            PracticeAttempt.feedback_json,
            PracticeAttempt.audio_path,
        )
        .join(User, User.id == PracticeAttempt.user_id)
        .order_by(PracticeAttempt.created_at.desc())
    )
    if filters:
        stmt = stmt.where(*filters)
    stmt = stmt.offset((page - 1) * page_size).limit(page_size)

    rows = (await db.execute(stmt)).all()
    return AdminAccentAttemptListResponse(
        items=[
            AdminAccentAttemptItem(
                attempt_id=str(row.attempt_id),
                user_id=row.user_id,
                username=row.username,
                email=row.email,
                created_at=row.created_at,
                accent_target=row.accent_target,
                expected_text=row.expected_text,
                score=float(row.overall_score) if row.overall_score is not None else None,
                transcript=row.transcript_raw,
                words=row.feedback_json if isinstance(row.feedback_json, list) else [],
                audio_available=bool(row.audio_path),
            )
            for row in rows
        ],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/accent-attempts/{attempt_id}/audio")
async def admin_get_accent_audio(
    attempt_id: uuid.UUID,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    attempt = (
        await db.execute(select(PracticeAttempt).where(PracticeAttempt.attempt_id == attempt_id))
    ).scalar_one_or_none()
    if not attempt:
        raise HTTPException(status_code=404, detail="Recording not found.")
    if not attempt.audio_path:
        raise HTTPException(status_code=404, detail="Audio file unavailable.")

    try:
        audio_bytes = await accent_storage.download(attempt.audio_path)
    except StorageError as exc:
        if str(exc) == "Audio file unavailable":
            raise HTTPException(status_code=404, detail="Audio file unavailable.") from exc
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    media_type = media_type_from_path(attempt.audio_path)
    suffix = Path(attempt.audio_path).suffix or ".webm"
    return Response(
        content=audio_bytes,
        media_type=media_type,
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f"inline; filename={attempt.attempt_id}{suffix}",
            "Content-Length": str(len(audio_bytes)),
        },
    )


@router.delete("/accent-attempts/{attempt_id}", status_code=204)
async def admin_delete_accent_attempt(
    attempt_id: uuid.UUID,
    _admin: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    attempt = (
        await db.execute(select(PracticeAttempt).where(PracticeAttempt.attempt_id == attempt_id))
    ).scalar_one_or_none()
    if not attempt:
        raise HTTPException(status_code=404, detail="Recording not found.")

    audio_path = attempt.audio_path
    await db.delete(attempt)
    await db.commit()

    if audio_path:
        try:
            await accent_storage.delete(audio_path)
        except Exception:
            pass

    return Response(status_code=204)
