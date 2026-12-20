"""Replace accent practice_attempts table with shadowing_attempts."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision = "0006_shadowing_mode"
down_revision = "0005_session_feedback_cleanup"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_index("ix_practice_attempts_user_id_created_at", table_name="practice_attempts")
    op.drop_table("practice_attempts")

    op.create_table(
        "shadowing_attempts",
        sa.Column("attempt_id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("reference_transcript", sa.Text(), nullable=False),
        sa.Column("user_transcript", sa.Text(), nullable=True),
        sa.Column("reference_audio_path", sa.Text(), nullable=True),
        sa.Column("user_audio_path", sa.Text(), nullable=True),
        sa.Column("reference_duration_seconds", sa.Numeric(5, 2), nullable=True),
        sa.Column("user_duration_seconds", sa.Numeric(5, 2), nullable=True),
        sa.Column("reference_wpm", sa.Integer(), nullable=True),
        sa.Column("user_wpm", sa.Integer(), nullable=True),
        sa.Column("accuracy_score", sa.Numeric(5, 2), nullable=True),
        sa.Column("pacing_score", sa.Numeric(5, 2), nullable=True),
        sa.Column("overall_score", sa.Numeric(5, 2), nullable=True),
        sa.Column(
            "word_feedback_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("feedback", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "ix_shadowing_attempts_user_id_created_at",
        "shadowing_attempts",
        ["user_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_shadowing_attempts_user_id_created_at", table_name="shadowing_attempts")
    op.drop_table("shadowing_attempts")

    op.create_table(
        "practice_attempts",
        sa.Column("attempt_id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("accent_target", sa.String(length=32), nullable=False),
        sa.Column("expected_text", sa.Text(), nullable=False),
        sa.Column("audio_path", sa.Text(), nullable=True),
        sa.Column("transcript_raw", sa.Text(), nullable=True),
        sa.Column(
            "feedback_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("overall_score", sa.Numeric(5, 2), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "ix_practice_attempts_user_id_created_at",
        "practice_attempts",
        ["user_id", "created_at"],
        unique=False,
    )
