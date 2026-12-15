"""Audio storage service.

Provides a single ``AudioStorage`` class that stores and retrieves audio
files from Supabase Storage (or any S3-compatible object storage) and falls
back to local disk when no cloud credentials are configured.

Configuration is done via environment variables:

  STORAGE_ENDPOINT_URL       Supabase S3 endpoint (e.g. https://<project>.storage.supabase.co/storage/v1/s3)
  STORAGE_ACCESS_KEY_ID      Supabase S3 access key ID
  STORAGE_SECRET_ACCESS_KEY  Supabase S3 secret access key
  STORAGE_BUCKET             Storage bucket name (default: "recordings")
  STORAGE_REGION             Storage region (match your Supabase project region, e.g. ap-southeast-1)
  STORAGE_PREFIX             Key prefix inside bucket (default: "recordings")

  (Legacy S3_ENDPOINT_URL, S3_BUCKET_NAME, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
   and AWS_REGION are also supported as fallbacks).

  ACCENT_LOCAL_STORAGE Local fallback directory for accent attempt audio
                       when no cloud credentials are set (default: backend/accent_attempts).
  SESSION_ARCHIVE_DIR  Local fallback directory for monologue session audio
                       (default: backend/recordings).
"""

from __future__ import annotations

import asyncio
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import boto3
from botocore.exceptions import BotoCoreError, ClientError

_BACKEND_DIR = Path(__file__).resolve().parents[1]

_MIME_TO_EXT: dict[str, tuple[str, str]] = {
    "audio/webm": (".webm", "audio/webm"),
    "video/webm": (".webm", "audio/webm"),
    "audio/mp4": (".m4a", "audio/mp4"),
    "audio/x-m4a": (".m4a", "audio/mp4"),
    "video/mp4": (".m4a", "audio/mp4"),
    "audio/ogg": (".ogg", "audio/ogg"),
    "application/ogg": (".ogg", "audio/ogg"),
    "audio/wav": (".wav", "audio/wav"),
    "audio/x-wav": (".wav", "audio/wav"),
    "audio/wave": (".wav", "audio/wav"),
    "audio/mpeg": (".mp3", "audio/mpeg"),
    "audio/mp3": (".mp3", "audio/mpeg"),
}

_EXT_TO_MIME: dict[str, str] = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".webm": "audio/webm",
}


def audio_extension_and_media_type(
    filename: str | None,
    content_type: str | None,
    *,
    default_ext: str = ".webm",
) -> tuple[str, str]:
    """Return a normalized ``(extension, media_type)`` pair for an uploaded recording."""
    base_mime = (content_type or "").split(";")[0].strip().lower()
    if base_mime in _MIME_TO_EXT:
        return _MIME_TO_EXT[base_mime]

    if filename:
        ext = Path(filename).suffix.lower()
        if ext in _EXT_TO_MIME:
            return ext, _EXT_TO_MIME[ext]

    fallback_ext = default_ext if default_ext.startswith(".") else f".{default_ext}"
    return fallback_ext, _EXT_TO_MIME.get(fallback_ext, "audio/webm")


def media_type_from_path(path: str) -> str:
    """Infer an HTTP audio ``Content-Type`` from a stored object key or file path."""
    ext = Path(path).suffix.lower()
    return _EXT_TO_MIME.get(ext, "audio/webm")


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------


class StorageError(RuntimeError):
    """Raised for any storage-related error."""


# ---------------------------------------------------------------------------
# Internal configuration dataclass
# ---------------------------------------------------------------------------


@dataclass
class _StorageConfig:
    bucket: Optional[str]
    region: Optional[str]
    access_key: Optional[str]
    secret_key: Optional[str]
    prefix: str
    endpoint_url: Optional[str] = None

    @classmethod
    def from_env(cls, prefix_override: str | None = None) -> "_StorageConfig":
        raw_prefix = (
            os.getenv("STORAGE_PREFIX")
            or os.getenv("S3_STORAGE_PREFIX")
            or "recordings"
        ).strip().rstrip("/")
        prefix = prefix_override.rstrip("/") if prefix_override else raw_prefix
        return cls(
            bucket=(
                os.getenv("STORAGE_BUCKET")
                or os.getenv("S3_BUCKET_NAME")
                or os.getenv("S3_BUCKET")
            ),
            region=(
                os.getenv("STORAGE_REGION")
                or os.getenv("AWS_REGION")
                or os.getenv("S3_REGION")
                or "us-east-1"
            ),
            access_key=(
                os.getenv("STORAGE_ACCESS_KEY_ID")
                or os.getenv("AWS_ACCESS_KEY_ID")
            ),
            secret_key=(
                os.getenv("STORAGE_SECRET_ACCESS_KEY")
                or os.getenv("AWS_SECRET_ACCESS_KEY")
            ),
            prefix=prefix,
            endpoint_url=(
                os.getenv("STORAGE_ENDPOINT_URL")
                or os.getenv("S3_ENDPOINT_URL")
            ),
        )

    def is_configured(self) -> bool:
        return bool(self.bucket and self.access_key and self.secret_key)

    def prefixed(self, key: str) -> str:
        k = key.lstrip("/")
        return f"{self.prefix}/{k}" if self.prefix else k


def _resolve_local_dir(raw_dir: Path | str) -> Path:
    path = Path(raw_dir)
    if path.is_absolute():
        return path
    return (_BACKEND_DIR / path).resolve()


# ---------------------------------------------------------------------------
# Public class
# ---------------------------------------------------------------------------


class AudioStorage:
    """Store and retrieve audio recordings from cloud storage or local disk.

    When ``STORAGE_BUCKET``, ``STORAGE_ACCESS_KEY_ID``, and
    ``STORAGE_SECRET_ACCESS_KEY`` are all set, files are stored in the configured
    S3-compatible bucket. Otherwise, files are written lazily to ``local_dir``.
    """

    def __init__(
        self,
        *,
        prefix: str | None = None,
        local_dir: Path | str | None = None,
    ) -> None:
        self._config = _StorageConfig.from_env(prefix_override=prefix)
        self._client = None
        self._local_dir = _resolve_local_dir(
            local_dir or os.getenv("SESSION_ARCHIVE_DIR", "recordings")
        )

    # ------------------------------------------------------------------
    # Public interface
    # ------------------------------------------------------------------

    def is_configured(self) -> bool:
        """Return True if cloud credentials are present."""
        return self._config.is_configured()

    async def upload_file(
        self,
        object_key: str,
        file_path: str,
        *,
        content_type: str = "audio/wav",
    ) -> str:
        """Upload a local file to cloud storage or copy into local archive."""
        if self.is_configured():
            return await asyncio.to_thread(
                self._upload_file_sync, object_key, file_path, content_type
            )
        data = await asyncio.to_thread(Path(file_path).read_bytes)
        return await asyncio.to_thread(self._write_local, object_key, data)

    async def upload_bytes(
        self,
        object_key: str,
        data: bytes,
        *,
        content_type: str = "audio/webm",
    ) -> str:
        """Upload raw bytes to cloud storage or write to local disk.

        Returns the stored key (cloud) or the local file path.
        """
        if self.is_configured():
            return await asyncio.to_thread(
                self._put_bytes_sync, object_key, data, content_type
            )
        return await asyncio.to_thread(self._write_local, object_key, data)

    async def download(self, stored_key: str) -> bytes:
        """Download audio bytes from cloud storage or local disk."""
        if self.is_configured():
            return await asyncio.to_thread(self._get_bytes_sync, stored_key)
        return await asyncio.to_thread(self._read_local, stored_key)

    async def delete(self, stored_key: str) -> None:
        """Delete audio from cloud storage or local disk."""
        if self.is_configured():
            await asyncio.to_thread(self._delete_sync, stored_key)
            return
        await asyncio.to_thread(self._delete_local, stored_key)

    def presigned_url(self, stored_key: str, *, expires_in: int = 3600) -> str:
        """Generate a temporary pre-signed download URL."""
        if not self.is_configured():
            raise StorageError("Cloud storage is not configured")
        client = self._get_client()
        try:
            return client.generate_presigned_url(
                "get_object",
                Params={"Bucket": self._config.bucket, "Key": stored_key},
                ExpiresIn=expires_in,
            )
        except (ClientError, BotoCoreError) as exc:
            raise StorageError(f"Failed to generate presigned URL: {exc}") from exc

    # ------------------------------------------------------------------
    # Internal sync helpers  (called via asyncio.to_thread)
    # ------------------------------------------------------------------

    def _get_client(self):
        if self._client is None:
            if not self.is_configured():
                raise StorageError("Cloud storage is not configured")
            self._client = boto3.client(
                "s3",
                aws_access_key_id=self._config.access_key,
                aws_secret_access_key=self._config.secret_key,
                region_name=self._config.region,
                endpoint_url=self._config.endpoint_url,
            )
        return self._client

    def _upload_file_sync(
        self, object_key: str, file_path: str, content_type: str
    ) -> str:
        final_key = self._config.prefixed(object_key)
        try:
            self._get_client().upload_file(
                file_path,
                self._config.bucket,
                final_key,
                ExtraArgs={"ContentType": content_type},
            )
        except (ClientError, BotoCoreError) as exc:
            raise StorageError(f"Upload failed: {exc}") from exc
        return final_key

    def _put_bytes_sync(self, object_key: str, data: bytes, content_type: str) -> str:
        final_key = self._config.prefixed(object_key)
        try:
            self._get_client().put_object(
                Bucket=self._config.bucket,
                Key=final_key,
                Body=data,
                ContentType=content_type,
            )
        except (ClientError, BotoCoreError) as exc:
            raise StorageError(f"Upload failed: {exc}") from exc
        return final_key

    def _get_bytes_sync(self, stored_key: str) -> bytes:
        try:
            resp = self._get_client().get_object(
                Bucket=self._config.bucket, Key=stored_key
            )
            return resp["Body"].read()
        except (ClientError, BotoCoreError) as exc:
            raise StorageError(f"Download failed: {exc}") from exc

    def _delete_sync(self, stored_key: str) -> None:
        try:
            self._get_client().delete_object(
                Bucket=self._config.bucket, Key=stored_key
            )
        except (ClientError, BotoCoreError) as exc:
            raise StorageError(f"Delete failed: {exc}") from exc

    def _resolve_stored_local_path(self, stored_key: str) -> Path:
        path = Path(stored_key)
        if path.is_absolute():
            return path
        candidate = self._local_dir / stored_key
        if candidate.exists():
            return candidate
        # Backward compatibility for legacy relative paths like "./recordings/foo.wav"
        backend_relative = (_BACKEND_DIR / path).resolve()
        if backend_relative.exists():
            return backend_relative
        return candidate

    def _write_local(self, object_key: str, data: bytes) -> str:
        dest = self._local_dir / object_key.lstrip("/")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        return str(dest)

    def _read_local(self, stored_key: str) -> bytes:
        path = self._resolve_stored_local_path(stored_key)
        if not path.exists():
            raise StorageError("Audio file unavailable")
        return path.read_bytes()

    def _delete_local(self, stored_key: str) -> None:
        path = self._resolve_stored_local_path(stored_key)
        if path.exists():
            try:
                path.unlink()
            except OSError as exc:
                raise StorageError(f"Failed to delete audio: {exc}") from exc
