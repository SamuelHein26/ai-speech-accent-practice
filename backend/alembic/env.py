# backend/alembic/env.py

# --- sys.path bootstrap so we can import `core` and `models` ---
import os
import socket
import sys
import warnings
from logging.config import fileConfig
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from alembic import context
from dotenv import load_dotenv
from sqlalchemy import engine_from_config, pool

# Resolve .../backend from .../backend/alembic/env.py
BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

config = context.config
if config.config_file_name:
    fileConfig(config.config_file_name)

# --- import ONLY metadata (no engine creation here) ---
from core.db_base import Base  # noqa: E402
import models  # noqa: E402, F401  (ensure models register with Base)

target_metadata = Base.metadata

load_dotenv(BACKEND_DIR.parent / ".env")


def _resolve_target_and_url() -> tuple[str, str]:
    """Select the database URL for `local` (default) or `-x target=supabase`."""
    x_args = context.get_x_argument(as_dictionary=True)
    target = (x_args.get("target") or os.getenv("ALEMBIC_TARGET") or "local").strip().lower()

    if target not in {"local", "supabase"}:
        raise RuntimeError(
            f"Unknown Alembic target '{target}'. Expected 'local' or 'supabase' "
            "(e.g. `alembic -x target=supabase upgrade head`)."
        )

    if target == "supabase":
        if getattr(config.cmd_opts, "autogenerate", False) and x_args.get("allow_remote_autogen") != "true":
            raise RuntimeError(
                "Refusing to run `--autogenerate` against `-x target=supabase`. "
                "Generate and test migrations against your local database first, "
                "then apply them to Supabase with `alembic -x target=supabase upgrade head`."
            )

        url = (os.getenv("SUPABASE_DATABASE_URL") or "").strip()
        if not url:
            raise RuntimeError(
                "SUPABASE_DATABASE_URL is not set. Add your Supabase Session Pooler connection string "
                "(port 5432, with sslmode=require) to `.env` or the environment."
            )
        return target, url

    url = (
        os.getenv("DATABASE_URL")
        or os.getenv("DATABASE_URL_SYNC")
        or os.getenv("RENDER_DATABASE_URL")
        or ""
    ).strip()
    if not url:
        raise RuntimeError(
            "None of DATABASE_URL, DATABASE_URL_SYNC, or RENDER_DATABASE_URL are set"
        )
    return target, url


def _normalize_sync_url(raw_url: str, target: str) -> str:
    """Convert async/legacy Postgres URLs into a psycopg2-compatible sync URL."""
    url = raw_url
    if url.startswith("postgres://"):
        url = "postgresql+psycopg2://" + url[len("postgres://") :]
    elif url.startswith("postgresql://"):
        url = "postgresql+psycopg2://" + url[len("postgresql://") :]
    elif "+asyncpg" in url:
        url = url.replace("+asyncpg", "+psycopg2")

    # Older env vars might use the Render `ssl=require` query param.
    url = url.replace("ssl=require", "sslmode=require")

    parsed = urlparse(url)
    hostname = parsed.hostname or ""
    query_pairs = parse_qsl(parsed.query, keep_blank_values=True)
    query_keys = {k for k, _ in query_pairs}

    if target == "supabase" or hostname.endswith((".supabase.co", ".supabase.com")):
        if hostname.startswith("db.") and hostname.endswith(".supabase.co"):
            warnings.warn(
                f"Host '{hostname}' is Supabase's direct IPv6 endpoint. If connection fails on IPv4 networks, "
                "use the Supabase Session Pooler URL (*.pooler.supabase.com:5432) instead.",
                stacklevel=2,
            )
        if parsed.port == 6543:
            warnings.warn(
                "Port 6543 is Supabase's Transaction Pooler. Prefer the Session Pooler (port 5432) "
                "for SUPABASE_DATABASE_URL when running Alembic migrations.",
                stacklevel=2,
            )
        if "sslmode" not in query_keys:
            query_pairs.append(("sslmode", "require"))
            url = urlunparse(parsed._replace(query=urlencode(query_pairs, doseq=True)))

    return url


def _ensure_ipv4_hostaddr(url: str) -> str:
    """Append hostaddr=<ipv4> so libpq skips unreachable IPv6 endpoints while preserving TLS SNI."""
    parsed = urlparse(url)
    hostname = parsed.hostname
    if not hostname:
        return url

    existing_params = parse_qsl(parsed.query, keep_blank_values=True)
    if any(key == "hostaddr" for key, _ in existing_params):
        return url

    port = parsed.port or 5432
    try:
        infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except OSError:
        return url  # Leave untouched if DNS lookup fails.

    ipv4 = next((info[4][0] for info in infos if info[0] == socket.AF_INET), None)
    if not ipv4:
        return url

    updated_params = existing_params + [("hostaddr", ipv4)]
    new_query = urlencode(updated_params, doseq=True)
    return urlunparse(parsed._replace(query=new_query))


target_name, raw_database_url = _resolve_target_and_url()
sync_url = _ensure_ipv4_hostaddr(_normalize_sync_url(raw_database_url, target_name))

# Escape '%' because ConfigParser treats '%' as interpolation syntax (e.g. URL-encoded passwords).
config.set_main_option("sqlalchemy.url", sync_url.replace("%", "%%"))


def run_migrations_offline() -> None:
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            compare_type=True,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
