import uuid
from typing import Literal

from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import relationship

from core.db_base import Base

UserRole = Literal["user", "admin", "primary_admin"]


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role IN ('user', 'admin', 'primary_admin')", name="ck_users_role"),
        Index(
            "uq_users_primary_admin",
            "role",
            unique=True,
            postgresql_where=text("role = 'primary_admin'"),
        ),
    )

    id = Column(Integer, primary_key=True)
    username = Column(String(100), unique=True, nullable=False)
    email = Column(String(150), unique=True, nullable=False)
    hashed_password = Column(String(255), nullable=False)
    role = Column(String(20), nullable=False, server_default="user")
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    sessions = relationship("Session", back_populates="user", cascade="all, delete-orphan")
    shadowing_attempts = relationship(
        "ShadowingAttempt", back_populates="user", cascade="all, delete-orphan"
    )


class Session(Base):
    __tablename__ = "sessions"
    __table_args__ = (
        Index("ix_sessions_user_id_created_at", "user_id", "created_at"),
    )

    id = Column(Integer, primary_key=True)
    session_id = Column(String, unique=True, index=True, nullable=False)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    final_transcript = Column(Text, nullable=True)
    feedback = Column(Text, nullable=True)
    audio_path = Column(String(512), nullable=True)
    duration_seconds = Column(Integer, nullable=True)
    filler_word_count = Column(Integer, nullable=True)

    user = relationship("User", back_populates="sessions")


class ShadowingAttempt(Base):
    __tablename__ = "shadowing_attempts"
    __table_args__ = (
        Index("ix_shadowing_attempts_user_id_created_at", "user_id", "created_at"),
    )

    attempt_id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    reference_transcript = Column(Text, nullable=False)
    user_transcript = Column(Text, nullable=True)
    reference_audio_path = Column(Text, nullable=True)
    user_audio_path = Column(Text, nullable=True)
    reference_duration_seconds = Column(Numeric(5, 2), nullable=True)
    user_duration_seconds = Column(Numeric(5, 2), nullable=True)
    reference_wpm = Column(Integer, nullable=True)
    user_wpm = Column(Integer, nullable=True)
    accuracy_score = Column(Numeric(5, 2), nullable=True)
    pacing_score = Column(Numeric(5, 2), nullable=True)
    overall_score = Column(Numeric(5, 2), nullable=True)
    word_feedback_json = Column(JSONB, nullable=False, server_default=text("'[]'::jsonb"))
    feedback = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    user = relationship("User", back_populates="shadowing_attempts")


class ActivityLog(Base):
    __tablename__ = "activity_logs"
    __table_args__ = (
        Index("ix_activity_logs_created_at", "created_at"),
        Index("ix_activity_logs_event_type_created_at", "event_type", "created_at"),
        Index("ix_activity_logs_user_id", "user_id"),
    )

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    event_type = Column(String(64), nullable=False)
    path = Column(String(255), nullable=True)
    details = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    user = relationship("User")
