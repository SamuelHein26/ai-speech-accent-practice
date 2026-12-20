from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select

from database import get_db
from models import Session, ShadowingAttempt, User
from schemas import (
    AvailabilityResponse,
    Token,
    UserCreate,
    UserLogin,
    UserProfileResponse,
    UserResponse,
    UserUpdate,
)
from services.activity_service import log_activity
from services.auth_service import (
    create_access_token,
    get_current_user,
    hash_password,
    validate_password_strength,
    verify_password,
)

router = APIRouter(prefix="/users", tags=["Users"])


@router.get("/check-availability", response_model=AvailabilityResponse)
async def check_availability(
    username: Optional[str] = Query(default=None, max_length=100),
    email: Optional[str] = Query(default=None, max_length=150),
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    username_available: Optional[bool] = None
    email_available: Optional[bool] = None

    if username is not None and username.strip():
        clean_username = username.strip()
        stmt = select(User.id).where(func.lower(User.username) == clean_username.lower())
        if current_user is not None:
            stmt = stmt.where(User.id != current_user.id)
        existing = (await db.execute(stmt)).scalar_one_or_none()
        username_available = existing is None

    if email is not None and email.strip():
        clean_email = email.strip()
        stmt = select(User.id).where(func.lower(User.email) == clean_email.lower())
        if current_user is not None:
            stmt = stmt.where(User.id != current_user.id)
        existing = (await db.execute(stmt)).scalar_one_or_none()
        email_available = existing is None

    return AvailabilityResponse(
        username_available=username_available,
        email_available=email_available,
    )


@router.post("/register", response_model=Token)
async def register_user(user_data: UserCreate, db: AsyncSession = Depends(get_db)):
    clean_username = user_data.username.strip()
    clean_email = str(user_data.email).strip()

    if not clean_username:
        raise HTTPException(status_code=422, detail="Username cannot be empty.")
    if len(clean_username) > 100:
        raise HTTPException(status_code=422, detail="Username must be 100 characters or fewer.")
    if len(clean_email) > 150:
        raise HTTPException(status_code=422, detail="Email address must be 150 characters or fewer.")

    password_error = validate_password_strength(user_data.password)
    if password_error:
        raise HTTPException(status_code=422, detail=password_error)

    username_result = await db.execute(
        select(User).where(func.lower(User.username) == clean_username.lower())
    )
    if username_result.scalar_one_or_none():
        raise HTTPException(status_code=400, detail="Username already exists")

    email_result = await db.execute(
        select(User).where(func.lower(User.email) == clean_email.lower())
    )
    if email_result.scalar_one_or_none():
        raise HTTPException(status_code=400, detail="Email already registered")

    new_user = User(
        username=clean_username,
        email=clean_email,
        hashed_password=hash_password(user_data.password),
    )
    db.add(new_user)
    await db.flush()
    await log_activity(
        db,
        event_type="register",
        user_id=new_user.id,
        path="/register",
        details=f"Registered account {new_user.username}",
    )
    await db.commit()
    await db.refresh(new_user)

    access_token = create_access_token(data={"sub": new_user.email})
    return {"access_token": access_token, "token_type": "bearer"}


@router.post("/login", response_model=Token)
async def login_user(user_data: UserLogin, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(User).where(
            (func.lower(User.username) == user_data.username.strip().lower())
            | (func.lower(User.email) == user_data.username.strip().lower())
        )
    )
    user = result.scalar_one_or_none()

    if not user or not verify_password(user_data.password, user.hashed_password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")

    await log_activity(
        db,
        event_type="login",
        user_id=user.id,
        path="/login",
        details=f"Signed in as {user.username}",
        commit=True,
    )

    access_token = create_access_token(data={"sub": user.email})
    return {"access_token": access_token, "token_type": "bearer"}


@router.get("/me", response_model=UserProfileResponse)
async def get_profile(
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")

    counts_stmt = select(
        select(func.count(Session.id))
        .where(Session.user_id == current_user.id)
        .scalar_subquery(),
        select(func.count(ShadowingAttempt.attempt_id))
        .where(ShadowingAttempt.user_id == current_user.id)
        .scalar_subquery(),
    )
    total_sessions, total_shadowing_attempts = (await db.execute(counts_stmt)).one()

    return UserProfileResponse(
        id=current_user.id,
        username=current_user.username,
        email=current_user.email,
        created_at=current_user.created_at,
        role=current_user.role,
        total_sessions=total_sessions,
        total_shadowing_attempts=total_shadowing_attempts,
    )


@router.patch("/me", response_model=UserResponse)
async def update_profile(
    updates: UserUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user),
):
    if not current_user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")

    has_changes = False
    changed_parts: list[str] = []

    if updates.username is not None:
        clean_username = updates.username.strip()
        if not clean_username:
            raise HTTPException(status_code=422, detail="Username cannot be empty.")
        if len(clean_username) > 100:
            raise HTTPException(status_code=422, detail="Username must be 100 characters or fewer.")
        if clean_username != current_user.username:
            username_exists = await db.execute(
                select(User).where(
                    func.lower(User.username) == clean_username.lower(),
                    User.id != current_user.id,
                )
            )
            if username_exists.scalar_one_or_none():
                raise HTTPException(status_code=400, detail="Username already exists")
            current_user.username = clean_username
            has_changes = True
            changed_parts.append("username")

    if updates.password is not None and updates.password != "":
        if not updates.current_password:
            raise HTTPException(
                status_code=422, detail="Enter your current password to set a new password."
            )
        if not verify_password(updates.current_password, current_user.hashed_password):
            raise HTTPException(status_code=400, detail="Current password is incorrect.")
        password_error = validate_password_strength(updates.password)
        if password_error:
            raise HTTPException(status_code=422, detail=password_error)
        current_user.hashed_password = hash_password(updates.password)
        has_changes = True
        changed_parts.append("password")

    if not has_changes:
        raise HTTPException(status_code=400, detail="No changes provided")

    await log_activity(
        db,
        event_type="profile_updated",
        user_id=current_user.id,
        path="/profile",
        details=f"Updated {' and '.join(changed_parts)}",
    )
    await db.commit()
    await db.refresh(current_user)

    return current_user
