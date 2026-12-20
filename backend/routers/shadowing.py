from __future__ import annotations

import asyncio
import os
import uuid
import wave
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db
from models import ShadowingAttempt, User
from schemas import (
    ShadowingAttemptSummary,
    ShadowingEvaluationResponse,
    ShadowingReferenceAnalysis,
)
from services.activity_service import log_activity
from services.audio_storage import (
    AudioStorage,
    StorageError,
    audio_extension_and_media_type,
    media_type_from_path,
)
from services.auth_service import get_current_user, require_current_user
from services.deepgram_service import DeepgramAccentService, DeepgramError
from services.llm_service import LLMService, _build_service as _build_llm_service
from services.shadowing_engine import (
    RecognisedWord,
    build_fallback_feedback,
    compute_wpm,
    evaluate_shadowing,
)

router = APIRouter(prefix="/shadowing", tags=["Shadowing"])

storage = AudioStorage(
    prefix="shadowing",
    local_dir=os.getenv("SHADOWING_LOCAL_STORAGE", "shadowing_attempts"),
)

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_REFERENCE_SECONDS = 10.5
MAX_SHADOWING_SECONDS = 25.0

_transcriber: Optional[DeepgramAccentService] = None
_llm_service: Optional[LLMService] = None


def _get_transcriber() -> DeepgramAccentService:
    global _transcriber
    if _transcriber is None:
        try:
            _transcriber = DeepgramAccentService()
        except ValueError as exc:
            raise HTTPException(status_code=500, detail=str(exc))
    return _transcriber


def _get_llm() -> Optional[LLMService]:
    global _llm_service
    if _llm_service is None:
        try:
            _llm_service = _build_llm_service()
        except Exception:
            return None
    return _llm_service


async def _convert_and_measure_wav(
    audio_bytes: bytes,
    *,
    hard_cap_seconds: float,
) -> tuple[bytes, float]:
    """Decode uploaded audio to 16 kHz mono WAV and return ``(wav_bytes, duration_seconds)``."""
    with TemporaryDirectory(prefix="comftalk-shadow-") as workdir:
        source = Path(workdir) / "source"
        wav_path = Path(workdir) / "normalized.wav"
        await asyncio.to_thread(source.write_bytes, audio_bytes)

        proc = await asyncio.create_subprocess_exec(
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-format_whitelist",
            "matroska,webm,ogg,mov,mp4,m4a,mp3,3gp,3g2,mj2,wav,aac,flac",
            "-i",
            str(source),
            "-t",
            f"{hard_cap_seconds:.2f}",
            "-ar",
            "16000",
            "-ac",
            "1",
            str(wav_path),
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            await asyncio.wait_for(proc.wait(), timeout=30)
        except (TimeoutError, asyncio.CancelledError):
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
            raise

        if proc.returncode != 0 or not wav_path.exists():
            raise HTTPException(status_code=422, detail="Unable to read this audio clip.")

        with wave.open(str(wav_path), "rb") as converted:
            framerate = converted.getframerate() or 16000
            duration = round(converted.getnframes() / framerate, 2)

        wav_bytes = await asyncio.to_thread(wav_path.read_bytes)
        return wav_bytes, duration


@router.post("/analyze-reference", response_model=ShadowingReferenceAnalysis)
async def analyze_reference_clip(
    audio: UploadFile = File(...),
    _current_user: User = Depends(require_current_user),
):
    audio_bytes = await audio.read(MAX_UPLOAD_BYTES + 1)
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio upload.")
    if len(audio_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Reference clip exceeds 20 MB.")

    # Allow decoding up to 11.5s so we can detect and reject clips longer than 10s cleanly.
    wav_bytes, duration = await _convert_and_measure_wav(audio_bytes, hard_cap_seconds=11.5)
    if duration > MAX_REFERENCE_SECONDS:
        raise HTTPException(
            status_code=422,
            detail=f"Reference clip is {duration:.1f}s long. Please use a clip of 10 seconds or shorter.",
        )

    transcriber = _get_transcriber()
    try:
        transcript_text, word_entries = await asyncio.to_thread(
            transcriber.transcribe_with_words,
            wav_bytes,
            content_type="audio/wav",
        )
    except DeepgramError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    cleaned = transcript_text.strip()
    if not cleaned:
        raise HTTPException(
            status_code=422,
            detail="No speech was detected in the reference clip. Try a clearer recording.",
        )

    word_count = len([w for w in word_entries if w.get("word")]) or len(cleaned.split())
    wpm = compute_wpm(word_count, duration)

    return ShadowingReferenceAnalysis(
        transcript=cleaned,
        duration_seconds=duration,
        word_count=word_count,
        speaking_rate_wpm=wpm,
    )


@router.post("/evaluate", response_model=ShadowingEvaluationResponse)
async def evaluate_shadowing_attempt(
    reference_transcript: str = Form(...),
    user_audio: UploadFile = File(...),
    reference_duration_seconds: Optional[float] = Form(default=None),
    reference_wpm: Optional[int] = Form(default=None),
    reference_audio: Optional[UploadFile] = File(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_current_user),
):
    cleaned_ref = reference_transcript.strip()
    if not cleaned_ref:
        raise HTTPException(status_code=400, detail="Reference transcript is required.")

    user_bytes = await user_audio.read(MAX_UPLOAD_BYTES + 1)
    if not user_bytes:
        raise HTTPException(status_code=400, detail="Empty shadowing recording.")
    if len(user_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Recording exceeds 20 MB.")

    ref_bytes: Optional[bytes] = None
    if reference_audio is not None:
        ref_bytes = await reference_audio.read(MAX_UPLOAD_BYTES + 1)
        if ref_bytes and len(ref_bytes) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Reference clip exceeds 20 MB.")

    wav_bytes, user_duration = await _convert_and_measure_wav(
        user_bytes, hard_cap_seconds=MAX_SHADOWING_SECONDS
    )

    transcriber = _get_transcriber()
    try:
        user_transcript, word_entries = await asyncio.to_thread(
            transcriber.transcribe_with_words,
            wav_bytes,
            content_type="audio/wav",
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

    eval_result = evaluate_shadowing(
        cleaned_ref,
        recognised_words,
        reference_duration=reference_duration_seconds,
        user_duration=user_duration,
        reference_wpm=reference_wpm,
    )

    flagged_items = [w for w in eval_result.words if w.status != "match"]
    flagged_summary = "; ".join(
        f"{w.text} ({w.status}{f', heard {w.spoken}' if w.spoken else ''})"
        for w in flagged_items[:8]
    )

    feedback_text = build_fallback_feedback(eval_result)
    llm = _get_llm()
    if llm is not None:
        try:
            generated = await asyncio.to_thread(
                llm.analyze_shadowing,
                reference_transcript=cleaned_ref,
                user_transcript=user_transcript.strip(),
                accuracy_score=eval_result.accuracy_score,
                pacing_score=eval_result.pacing_score,
                reference_wpm=eval_result.reference_wpm,
                user_wpm=eval_result.user_wpm,
                reference_duration=reference_duration_seconds,
                user_duration=user_duration,
                flagged_summary=flagged_summary,
            )
            if generated and generated.strip():
                feedback_text = generated.strip()
        except Exception:
            pass

    attempt_uuid = uuid.uuid4()
    user_ext, user_media = audio_extension_and_media_type(
        user_audio.filename, user_audio.content_type
    )
    uploaded_keys: list[str] = []

    try:
        user_key = await storage.upload_bytes(
            f"user/{attempt_uuid}{user_ext}",
            user_bytes,
            content_type=user_media,
        )
        uploaded_keys.append(user_key)

        ref_key: Optional[str] = None
        if ref_bytes and reference_audio is not None:
            ref_ext, ref_media = audio_extension_and_media_type(
                reference_audio.filename, reference_audio.content_type
            )
            ref_key = await storage.upload_bytes(
                f"ref/{attempt_uuid}{ref_ext}",
                ref_bytes,
                content_type=ref_media,
            )
            uploaded_keys.append(ref_key)
    except StorageError as exc:
        for key in uploaded_keys:
            try:
                await storage.delete(key)
            except Exception:
                pass
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    words_payload = [item.to_response() for item in eval_result.words]
    attempt = ShadowingAttempt(
        attempt_id=attempt_uuid,
        user_id=current_user.id,
        reference_transcript=cleaned_ref,
        user_transcript=user_transcript.strip() or None,
        reference_audio_path=ref_key,
        user_audio_path=user_key,
        reference_duration_seconds=reference_duration_seconds,
        user_duration_seconds=user_duration,
        reference_wpm=eval_result.reference_wpm,
        user_wpm=eval_result.user_wpm,
        accuracy_score=eval_result.accuracy_score,
        pacing_score=eval_result.pacing_score,
        overall_score=eval_result.overall_score,
        word_feedback_json=words_payload,
        feedback=feedback_text,
    )

    db.add(attempt)
    await log_activity(
        db,
        event_type="shadowing_completed",
        user_id=current_user.id,
        path="/shadowing",
        details=f"Completed shadowing attempt (score {round(eval_result.overall_score)}/100)",
    )
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        for key in uploaded_keys:
            try:
                await storage.delete(key)
            except Exception:
                pass
        raise

    return ShadowingEvaluationResponse(
        attempt_id=str(attempt_uuid),
        overall_score=eval_result.overall_score,
        accuracy_score=eval_result.accuracy_score,
        pacing_score=eval_result.pacing_score,
        reference_duration_seconds=reference_duration_seconds,
        user_duration_seconds=user_duration,
        reference_wpm=eval_result.reference_wpm,
        user_wpm=eval_result.user_wpm,
        reference_transcript=cleaned_ref,
        user_transcript=user_transcript.strip(),
        words=words_payload,
        feedback=feedback_text,
    )


def _to_summary(row: ShadowingAttempt) -> ShadowingAttemptSummary:
    return ShadowingAttemptSummary(
        attempt_id=str(row.attempt_id),
        created_at=row.created_at,
        reference_transcript=row.reference_transcript,
        user_transcript=row.user_transcript,
        reference_duration_seconds=(
            float(row.reference_duration_seconds)
            if row.reference_duration_seconds is not None
            else None
        ),
        user_duration_seconds=(
            float(row.user_duration_seconds) if row.user_duration_seconds is not None else None
        ),
        reference_wpm=row.reference_wpm,
        user_wpm=row.user_wpm,
        accuracy_score=float(row.accuracy_score) if row.accuracy_score is not None else None,
        pacing_score=float(row.pacing_score) if row.pacing_score is not None else None,
        overall_score=float(row.overall_score) if row.overall_score is not None else None,
        words=row.word_feedback_json if isinstance(row.word_feedback_json, list) else [],
        feedback=row.feedback,
        user_audio_available=bool(row.user_audio_path),
        reference_audio_available=bool(row.reference_audio_path),
    )


@router.get("/history", response_model=list[ShadowingAttemptSummary])
async def shadowing_history(
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")

    rows = (
        await db.execute(
            select(ShadowingAttempt)
            .where(ShadowingAttempt.user_id == current_user.id)
            .order_by(ShadowingAttempt.created_at.desc())
        )
    ).scalars().all()
    return [_to_summary(row) for row in rows]


@router.get("/{attempt_id}", response_model=ShadowingAttemptSummary)
async def shadowing_detail(
    attempt_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")

    row = (
        await db.execute(
            select(ShadowingAttempt)
            .where(ShadowingAttempt.attempt_id == attempt_id)
            .where(ShadowingAttempt.user_id == current_user.id)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Shadowing attempt not found.")
    return _to_summary(row)


@router.get("/{attempt_id}/audio")
async def shadowing_audio(
    attempt_id: uuid.UUID,
    kind: Literal["user", "reference"] = Query(default="user"),
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")

    attempt = (
        await db.execute(
            select(ShadowingAttempt).where(ShadowingAttempt.attempt_id == attempt_id)
        )
    ).scalar_one_or_none()
    if not attempt or attempt.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Shadowing attempt not found.")

    audio_path = attempt.user_audio_path if kind == "user" else attempt.reference_audio_path
    if not audio_path:
        raise HTTPException(status_code=404, detail="Audio file unavailable.")

    try:
        audio_bytes = await storage.download(audio_path)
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


@router.delete("/{attempt_id}", status_code=204)
async def delete_shadowing_attempt(
    attempt_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=401, detail="Not authenticated")

    attempt = (
        await db.execute(
            select(ShadowingAttempt).where(ShadowingAttempt.attempt_id == attempt_id)
        )
    ).scalar_one_or_none()
    if not attempt or attempt.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Shadowing attempt not found.")

    paths = [p for p in (attempt.user_audio_path, attempt.reference_audio_path) if p]
    await db.delete(attempt)
    await db.commit()

    for path in paths:
        try:
            await storage.delete(path)
        except Exception:
            pass

    return Response(status_code=204)
