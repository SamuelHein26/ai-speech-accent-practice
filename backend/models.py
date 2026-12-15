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
    practice_attempts = relationship(
        "PracticeAttempt", back_populates="user", cascade="all, delete-orphan"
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


class PracticeAttempt(Base):
    __tablename__ = "practice_attempts"
    __table_args__ = (
        Index("ix_practice_attempts_user_id_created_at", "user_id", "created_at"),
    )

    attempt_id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    accent_target = Column(String(32), nullable=False)
    expected_text = Column(Text, nullable=False)
    audio_path = Column(Text, nullable=True)
    transcript_raw = Column(Text, nullable=True)
    feedback_json = Column(JSONB, nullable=False, server_default=text("'[]'::jsonb"))
    overall_score = Column(Numeric(5, 2), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    user = relationship("User", back_populates="practice_attempts")
