"""Drop redundant sessions_session_id_key constraint so schema matches models."""

from alembic import op


revision = "0004_align_session_id_index"
down_revision = "0003_user_roles"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # `ix_sessions_session_id` already enforces uniqueness on `sessions.session_id`.
    # Dropping the duplicate table-level constraint aligns databases created via
    # 0001_initial_schema with SQLAlchemy's metadata and Supabase.
    op.execute("ALTER TABLE public.sessions DROP CONSTRAINT IF EXISTS sessions_session_id_key")


def downgrade() -> None:
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_constraint c
                JOIN pg_class rel ON rel.oid = c.conrelid
                JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
                WHERE nsp.nspname = 'public'
                  AND rel.relname = 'sessions'
                  AND c.conname = 'sessions_session_id_key'
            ) THEN
                ALTER TABLE public.sessions
                    ADD CONSTRAINT sessions_session_id_key UNIQUE (session_id);
            END IF;
        END $$;
        """
    )
