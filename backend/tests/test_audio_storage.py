import asyncio
from pathlib import Path

import pytest

from services.audio_storage import (
    AudioStorage,
    StorageError,
    audio_extension_and_media_type,
    media_type_from_path,
)


def test_audio_extension_and_media_type_normalizes_mime_with_codecs():
    ext, media_type = audio_extension_and_media_type(
        "take.bin",
        "audio/webm;codecs=opus",
    )
    assert ext == ".webm"
    assert media_type == "audio/webm"


def test_audio_extension_and_media_type_falls_back_to_filename():
    ext, media_type = audio_extension_and_media_type(
        "comftalk-monologue.m4a",
        "application/octet-stream",
    )
    assert ext == ".m4a"
    assert media_type == "audio/mp4"


def test_media_type_from_path():
    assert media_type_from_path("recordings/abc.wav") == "audio/wav"
    assert media_type_from_path("accent-attempts/abc.m4a") == "audio/mp4"
    assert media_type_from_path("accent-attempts/abc.ogg") == "audio/ogg"
    assert media_type_from_path("accent-attempts/abc.webm") == "audio/webm"


def test_local_storage_creates_directory_lazily_and_roundtrips(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    for key in (
        "STORAGE_BUCKET",
        "S3_BUCKET_NAME",
        "S3_BUCKET",
        "STORAGE_ACCESS_KEY_ID",
        "AWS_ACCESS_KEY_ID",
        "STORAGE_SECRET_ACCESS_KEY",
        "AWS_SECRET_ACCESS_KEY",
    ):
        monkeypatch.delenv(key, raising=False)

    archive_dir = tmp_path / "lazy_recordings"
    storage = AudioStorage(local_dir=archive_dir)

    # Initializing AudioStorage must not create an empty folder eagerly.
    assert not archive_dir.exists()
    assert not storage.is_configured()

    payload = b"fake-opus-audio-bytes"
    stored_path = asyncio.run(
        storage.upload_bytes("session-123.webm", payload, content_type="audio/webm")
    )

    assert archive_dir.exists()
    assert Path(stored_path).exists()
    assert asyncio.run(storage.download(stored_path)) == payload

    asyncio.run(storage.delete(stored_path))
    assert not Path(stored_path).exists()

    with pytest.raises(StorageError, match="Audio file unavailable"):
        asyncio.run(storage.download(stored_path))
