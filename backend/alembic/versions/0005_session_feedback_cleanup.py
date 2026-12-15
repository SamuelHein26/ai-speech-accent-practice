"""Clean stale guest schema remnants, add session feedback, and index FKs."""

import sqlalchemy as sa
from alembic import op


revision = "0005_session_feedback_cleanup"
down_revision = "0004_align_session_id_index"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Remove any orphaned rows created before guest practice was retired.
    op.execute("DELETE FROM public.sessions WHERE user_id IS NULL")
    op.execute("DELETE FROM public.practice_attempts WHERE user_id IS NULL")

    # Remove stale guest flag and add monologue coaching feedback column.
    op.drop_column("sessions", "is_guest")
    op.add_column("sessions", sa.Column("feedback", sa.Text(), nullable=True))

    # Enforce non-null ownership and cascade cleanup when an account is deleted.
    op.alter_column("sessions", "user_id", existing_type=sa.Integer(), nullable=False)
    op.drop_constraint("sessions_user_id_fkey", "sessions", type_="foreignkey")
    op.create_foreign_key(
        "sessions_user_id_fkey",
        "sessions",
        "users",
        ["user_id"],
        ["id"],
        ondelete="CASCADE",
    )

    op.alter_column("practice_attempts", "user_id", existing_type=sa.Integer(), nullable=False)
    op.drop_constraint("practice_attempts_user_id_fkey", "practice_attempts", type_="foreignkey")
    op.create_foreign_key(
        "practice_attempts_user_id_fkey",
        "practice_attempts",
        "users",
        ["user_id"],
        ["id"],
        ondelete="CASCADE",
    )

    # Drop duplicate single-column PK indexes (already covered by *_pkey) and
    # add composite FK + history-ordering indexes.
    op.execute("DROP INDEX IF EXISTS public.ix_users_id")
    op.execute("DROP INDEX IF EXISTS public.ix_sessions_id")
    op.create_index(
        "ix_sessions_user_id_created_at",
        "sessions",
        ["user_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_practice_attempts_user_id_created_at",
        "practice_attempts",
        ["user_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_practice_attempts_user_id_created_at", table_name="practice_attempts")
    op.drop_index("ix_sessions_user_id_created_at", table_name="sessions")
    op.create_index("ix_sessions_id", "sessions", ["id"], unique=False)
    op.create_index("ix_users_id", "users", ["id"], unique=False)

    op.drop_constraint("practice_attempts_user_id_fkey", "practice_attempts", type_="foreignkey")
    op.create_foreign_key(
        "practice_attempts_user_id_fkey",
        "practice_attempts",
        "users",
        ["user_id"],
        ["id"],
    )
    op.alter_column("practice_attempts", "user_id", existing_type=sa.Integer(), nullable=True)

    op.drop_constraint("sessions_user_id_fkey", "sessions", type_="foreignkey")
    op.create_foreign_key(
        "sessions_user_id_fkey",
        "sessions",
        "users",
        ["user_id"],
        ["id"],
    )
    op.alter_column("sessions", "user_id", existing_type=sa.Integer(), nullable=True)

    op.drop_column("sessions", "feedback")
    op.add_column(
        "sessions",
        sa.Column("is_guest", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
