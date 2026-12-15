from __future__ import annotations

import asyncio
import os
import uuid
from pathlib import Path
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import PracticeAttempt, User
from schemas import AccentAttemptSummary, AccentTrainingResponse
from services.accent_engine import (
    RecognisedWord,
    build_tip,
    evaluate_attempt,
)
from services.audio_storage import (
    AudioStorage,
    StorageError,
    audio_extension_and_media_type,
    media_type_from_path,
)
from services.auth_service import get_current_user, require_current_user
from services.deepgram_service import (
    DeepgramAccentService,
    DeepgramError,
)


router = APIRouter(prefix="/accent", tags=["accent"])
storage = AudioStorage(
    prefix="accent-attempts",
    local_dir=os.getenv("ACCENT_LOCAL_STORAGE", "accent_attempts"),
)

_transcriber: Optional[DeepgramAccentService] = None


def _get_transcriber() -> DeepgramAccentService:
    global _transcriber
    if _transcriber is None:
        try:
            _transcriber = DeepgramAccentService()
        except ValueError as exc:
            raise HTTPException(status_code=500, detail=str(exc))
    return _transcriber


@router.post("/train", response_model=AccentTrainingResponse)
async def train_accent(
    text: str = Form(...),
    accent: Literal["american", "british"] = Form(...),
    audio: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_current_user),
):
    limit = 20 * 1024 * 1024
    audio_bytes = await audio.read(limit + 1)
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio upload")
    if len(audio_bytes) > limit:
        raise HTTPException(status_code=413, detail="Recording exceeds 20 MB.")

    transcriber = _get_transcriber()

    try:
        transcript_text, word_entries = await asyncio.to_thread(
            transcriber.transcribe_with_words,
            audio_bytes,
            content_type=audio.content_type or "application/octet-stream",
        )
    except DeepgramError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    recognised_words: List[RecognisedWord] = [
        RecognisedWord(
            word=entry.get("word", ""),
            confidence=float(entry.get("confidence", 0.0)),
        )
        for entry in word_entries
        if entry.get("word")
    ]

    feedback_items, score = evaluate_attempt(
        text,
        recognised_words,
        accent_target=accent,
    )

    tips = build_tip(feedback_items, accent)
    words_payload = [item.to_response() for item in feedback_items]
    attempt_uuid = uuid.uuid4()

    ext, media_type = audio_extension_and_media_type(audio.filename, audio.content_type)
    try:
        stored_key = await storage.upload_bytes(
            f"{attempt_uuid}{ext}",
            audio_bytes,
            content_type=media_type,
        )
    except StorageError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    attempt = PracticeAttempt(
        attempt_id=attempt_uuid,
        user_id=current_user.id,
        accent_target=accent,
        expected_text=text,
        audio_path=stored_key,
        transcript_raw=transcript_text or None,
        feedback_json=words_payload,
        overall_score=score,
    )

    db.add(attempt)
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        try:
            await storage.delete(stored_key)
        except Exception:
            pass
        raise

    return AccentTrainingResponse(
        attemptId=str(attempt_uuid),
        score=score,
        words=words_payload,
        tips=tips,
        transcript=transcript_text,
    )


@router.get("/history", response_model=list[AccentAttemptSummary])
async def accent_history(
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")

    stmt = (
        select(
            PracticeAttempt.attempt_id,
            PracticeAttempt.created_at,
            PracticeAttempt.accent_target,
            PracticeAttempt.expected_text,
            PracticeAttempt.overall_score,
            PracticeAttempt.transcript_raw,
            PracticeAttempt.feedback_json,
            PracticeAttempt.audio_path,
        )
        .where(PracticeAttempt.user_id == current_user.id)
        .order_by(PracticeAttempt.created_at.desc())
    )
    result = await db.execute(stmt)
    rows = result.all()

    summaries: list[AccentAttemptSummary] = []
    for row in rows:
        score_value = float(row.overall_score) if row.overall_score is not None else None
        words_value = row.feedback_json if isinstance(row.feedback_json, list) else []

        summaries.append(
            AccentAttemptSummary(
                attempt_id=str(row.attempt_id),
                created_at=row.created_at,
                accent_target=row.accent_target,
                expected_text=row.expected_text,
                score=score_value,
                transcript=row.transcript_raw,
                words=words_value,
                audio_available=bool(row.audio_path),
            )
        )

    return summaries


@router.get("/{attempt_id}", response_model=AccentAttemptSummary)
async def accent_detail(
    attempt_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")

    stmt = (
        select(
            PracticeAttempt.attempt_id,
            PracticeAttempt.created_at,
            PracticeAttempt.accent_target,
            PracticeAttempt.expected_text,
            PracticeAttempt.overall_score,
            PracticeAttempt.transcript_raw,
            PracticeAttempt.feedback_json,
            PracticeAttempt.audio_path,
        )
        .where(PracticeAttempt.attempt_id == attempt_id)
        .where(PracticeAttempt.user_id == current_user.id)
    )
    result = await db.execute(stmt)
    row = result.one_or_none()

    if row is None:
        raise HTTPException(status_code=404, detail="Recording not found")

    score_value = float(row.overall_score) if row.overall_score is not None else None
    words_value = row.feedback_json if isinstance(row.feedback_json, list) else []

    return AccentAttemptSummary(
        attempt_id=str(row.attempt_id),
        created_at=row.created_at,
        accent_target=row.accent_target,
        expected_text=row.expected_text,
        score=score_value,
        transcript=row.transcript_raw,
        words=words_value,
        audio_available=bool(row.audio_path),
    )


@router.get("/{attempt_id}/audio")
async def accent_audio(
    attempt_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")

    stmt = select(PracticeAttempt).where(PracticeAttempt.attempt_id == attempt_id)
    result = await db.execute(stmt)
    attempt = result.scalar_one_or_none()

    if not attempt or attempt.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Recording not found")

    if not attempt.audio_path:
        raise HTTPException(status_code=404, detail="Audio file unavailable")

    try:
        audio_bytes = await storage.download(attempt.audio_path)
    except StorageError as exc:
        if str(exc) == "Audio file unavailable":
            raise HTTPException(status_code=404, detail="Audio file unavailable") from exc
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    media_type = media_type_from_path(attempt.audio_path)
    suffix = Path(attempt.audio_path).suffix or ".webm"
    filename = f"{attempt.attempt_id}{suffix}"

    headers = {
        "Cache-Control": "no-store",
        "Content-Disposition": f"inline; filename={filename}",
        "Content-Length": str(len(audio_bytes)),
    }

    return Response(content=audio_bytes, media_type=media_type, headers=headers)


@router.delete("/{attempt_id}", status_code=204)
async def delete_accent_attempt(
    attempt_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")

    stmt = select(PracticeAttempt).where(PracticeAttempt.attempt_id == attempt_id)
    result = await db.execute(stmt)
    attempt = result.scalar_one_or_none()

    if not attempt or attempt.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Recording not found")

    if attempt.audio_path:
        try:
            await storage.delete(attempt.audio_path)
        except StorageError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        except Exception as exc:  # pragma: no cover - defensive guard
            raise HTTPException(status_code=500, detail=f"Failed to delete audio: {exc}") from exc

    await db.delete(attempt)
    await db.commit()

    return Response(status_code=204)
