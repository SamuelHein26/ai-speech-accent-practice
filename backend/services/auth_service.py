import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from jose import JWTError, jwt
from passlib.context import CryptContext
from fastapi import HTTPException, Depends, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from models import User
from database import get_db
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[2] / ".env")

SECRET_KEY = os.getenv("SECRET_KEY", "dev-insecure-secret-key-change-in-production-1234567890")
ALGORITHM = os.getenv("ALGORITHM", "HS256")
ACCESS_TOKEN_EXPIRE_MINUTES=60

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="login", auto_error=False) 

def verify_password(plain_password, hashed_password):
    return pwd_context.verify(plain_password, hashed_password)


def hash_password(password):
    return pwd_context.hash(password)


def validate_password_strength(password: str) -> str | None:
    """Return an error message if password does not meet strength requirements, else None."""
    if len(password) < 12 or not password.strip():
        return "Use at least 12 characters for your password. It cannot be all whitespace."
    if len(password.encode("utf-8")) > 72:
        return "Password is too long. Use up to 72 bytes. Some characters take more than one byte."
    if "\x00" in password:
        return "Password contains an unsupported character."
    if not any(ch.isupper() for ch in password):
        return "Include at least one uppercase letter (A-Z)."
    if not any(ch.isdigit() for ch in password):
        return "Include at least one number (0-9)."
    if not any(not ch.isalnum() and not ch.isspace() for ch in password):
        return "Include at least one special character (e.g. !@#$%^&*)."
    return None

def create_access_token(data: dict, expires_delta: timedelta | None = None):
    to_encode = data.copy()
    expire = datetime.now(timezone.utc) + (expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)

async def get_current_user(
    token: str = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db)
):
    return await user_for_token(token, db)


async def user_for_token(token: str | None, db: AsyncSession) -> User | None:
    if not token:
        return None

    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        email = payload.get("sub")
        if not email:
            return None

        stmt = select(User).where(User.email == email)
        result = await db.execute(stmt)
        user = result.scalar_one_or_none()
        return user
    except JWTError:
        return None


async def require_current_user(user: User | None = Depends(get_current_user)) -> User:
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sign in to practise.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


async def require_admin(user: User = Depends(require_current_user)) -> User:
    if user.role not in ("admin", "primary_admin"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required.")
    return user


async def require_primary_admin(user: User = Depends(require_current_user)) -> User:
    if user.role != "primary_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Primary admin access required.",
        )
    return user
