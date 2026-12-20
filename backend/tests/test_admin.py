import asyncio
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException

from models import User
from routers import admin as admin_router
from schemas import AdminRoleUpdate
from services.auth_service import require_admin, require_primary_admin


def _make_user(user_id: int, username: str, role: str) -> User:
    return User(
        id=user_id,
        username=username,
        email=f"{username}@example.com",
        hashed_password="hashed-password",
        role=role,
        created_at=datetime(2026, 12, 1, tzinfo=timezone.utc),
    )


def test_role_dependencies_enforce_hierarchy():
    regular = _make_user(1, "alice", "user")
    admin = _make_user(2, "bob", "admin")
    primary = _make_user(3, "owner", "primary_admin")

    with pytest.raises(HTTPException) as exc:
        asyncio.run(require_admin(regular))
    assert exc.value.status_code == 403

    assert asyncio.run(require_admin(admin)) is admin
    assert asyncio.run(require_admin(primary)) is primary

    with pytest.raises(HTTPException) as exc_primary:
        asyncio.run(require_primary_admin(admin))
    assert exc_primary.value.status_code == 403

    assert asyncio.run(require_primary_admin(primary)) is primary


def test_update_user_role_blocks_self_change_and_promotes_user():
    primary = _make_user(1, "owner", "primary_admin")
    target = _make_user(2, "member", "user")

    db = MagicMock()
    db.commit = AsyncMock()
    db.refresh = AsyncMock()

    with pytest.raises(HTTPException) as self_exc:
        asyncio.run(
            admin_router.update_user_role(
                user_id=1,
                payload=AdminRoleUpdate(role="admin"),
                primary_admin=primary,
                db=db,
            )
        )
    assert self_exc.value.status_code == 400

    first_res = MagicMock()
    first_res.scalar_one_or_none.return_value = target
    counts_res = MagicMock()
    counts_res.one.return_value = (3, 5)
    db.execute = AsyncMock(side_effect=[first_res, counts_res])

    updated = asyncio.run(
        admin_router.update_user_role(
            user_id=2,
            payload=AdminRoleUpdate(role="admin"),
            primary_admin=primary,
            db=db,
        )
    )
    assert updated.role == "admin"
    assert updated.monologue_count == 3
    assert updated.shadowing_count == 5
    db.commit.assert_awaited_once()


def test_transfer_primary_admin_demotes_current_before_promoting_target():
    primary = _make_user(1, "owner", "primary_admin")
    target = _make_user(2, "successor", "admin")

    def _after_refresh(obj: User) -> None:
        obj.role = "primary_admin"

    db = MagicMock()
    db.commit = AsyncMock()
    db.refresh = AsyncMock(side_effect=_after_refresh)

    select_res = MagicMock()
    select_res.scalar_one_or_none.return_value = target
    upd_demote_res = MagicMock()
    upd_promote_res = MagicMock()
    counts_res = MagicMock()
    counts_res.one.return_value = (1, 2)

    executed_statements = []

    async def _execute_side_effect(stmt):
        executed_statements.append(stmt)
        idx = len(executed_statements)
        return [select_res, upd_demote_res, upd_promote_res, counts_res][idx - 1]

    db.execute = AsyncMock(side_effect=_execute_side_effect)

    result = asyncio.run(
        admin_router.transfer_primary_admin(
            user_id=2,
            primary_admin=primary,
            db=db,
        )
    )

    assert result.role == "primary_admin"
    # Statement 2 must demote current primary_admin to 'admin' BEFORE statement 3 sets 'primary_admin'
    demote_params = executed_statements[1].compile().params
    promote_params = executed_statements[2].compile().params
    assert "admin" in demote_params.values()
    assert "primary_admin" in promote_params.values()
    db.commit.assert_awaited_once()


def test_delete_user_account_enforces_role_boundaries_and_cleans_storage(monkeypatch: pytest.MonkeyPatch):
    admin = _make_user(10, "mod", "admin")
    peer_admin = _make_user(11, "peer", "admin")
    primary = _make_user(1, "owner", "primary_admin")
    regular = _make_user(20, "learner", "user")

    db = MagicMock()
    db.commit = AsyncMock()

    # 1. Cannot delete self
    with pytest.raises(HTTPException) as self_exc:
        asyncio.run(admin_router.delete_user_account(user_id=10, admin=admin, db=db))
    assert self_exc.value.status_code == 400

    # 2. Regular admin cannot delete another admin
    peer_res = MagicMock()
    peer_res.scalar_one_or_none.return_value = peer_admin
    db.execute = AsyncMock(return_value=peer_res)
    with pytest.raises(HTTPException) as peer_exc:
        asyncio.run(admin_router.delete_user_account(user_id=11, admin=admin, db=db))
    assert peer_exc.value.status_code == 403

    # 3. Primary admin cannot be deleted
    prim_res = MagicMock()
    prim_res.scalar_one_or_none.return_value = primary
    db.execute = AsyncMock(return_value=prim_res)
    with pytest.raises(HTTPException) as prim_exc:
        asyncio.run(admin_router.delete_user_account(user_id=1, admin=peer_admin, db=db))
    assert prim_exc.value.status_code == 403

    # 4. Regular admin CAN delete a regular user and stored audio paths are cleaned up
    user_res = MagicMock()
    user_res.scalar_one_or_none.return_value = regular
    sess_paths_res = MagicMock()
    sess_paths_res.scalars.return_value.all.return_value = ["recordings/s1.webm"]
    att_paths_res = MagicMock()
    att_paths_res.all.return_value = [("shadowing/user/a1.webm", "shadowing/ref/a1.mp3")]
    del_res = MagicMock()
    db.execute = AsyncMock(side_effect=[user_res, sess_paths_res, att_paths_res, del_res])

    deleted_sessions = []
    deleted_shadowings = []

    async def _del_sess(key: str) -> None:
        deleted_sessions.append(key)

    async def _del_shad(key: str) -> None:
        deleted_shadowings.append(key)

    monkeypatch.setattr(admin_router.session_storage, "delete", _del_sess)
    monkeypatch.setattr(admin_router.shadowing_storage, "delete", _del_shad)

    resp = asyncio.run(admin_router.delete_user_account(user_id=20, admin=admin, db=db))
    assert resp.status_code == 204
    assert deleted_sessions == ["recordings/s1.webm"]
    assert deleted_shadowings == ["shadowing/user/a1.webm", "shadowing/ref/a1.mp3"]
