from datetime import datetime
from typing import List, Literal, Optional

from pydantic import BaseModel, ConfigDict, EmailStr
from models import UserRole


class UserCreate(BaseModel):
    username: str
    email: EmailStr
    password: str


class UserLogin(BaseModel):
    username: str
    password: str


class UserResponse(BaseModel):
    id: int
    username: str
    email: EmailStr
    created_at: datetime
    role: UserRole

    model_config = ConfigDict(from_attributes=True)


class UserProfileResponse(UserResponse):
    total_sessions: int
    total_accent_attempts: int = 0


class UserUpdate(BaseModel):
    username: Optional[str] = None
    password: Optional[str] = None


class Token(BaseModel):
    access_token: str
    token_type: str


class TopicRequest(BaseModel):
    transcript: str


class TopicResponse(BaseModel):
    topics: List[str]


class FeedbackRequest(BaseModel):
    transcript: str
    session_id: Optional[str] = None


class FeedbackResponse(BaseModel):
    feedback: str


class SessionCompleteResponse(BaseModel):
    session_id: str
    final: str
    filler_word_count: int


class SessionSummary(BaseModel):
    id: int
    session_id: str
    created_at: datetime
    duration_seconds: Optional[int]
    final_transcript: Optional[str]
    feedback: Optional[str] = None
    filler_word_count: Optional[int]
    audio_available: bool

    model_config = ConfigDict(from_attributes=True)


class AccentWordFeedback(BaseModel):
    text: str
    status: Literal["ok", "bad", "accent_mismatch"]
    note: Optional[str] = None
    spoken: Optional[str] = None
    confidence: Optional[float] = None


class AccentTrainingResponse(BaseModel):
    attemptId: str
    score: float
    words: List[AccentWordFeedback]
    tips: str
    transcript: str


class AccentAttemptSummary(BaseModel):
    attempt_id: str
    created_at: datetime
    accent_target: str
    expected_text: Optional[str] = None
    score: Optional[float]
    transcript: Optional[str]
    words: List[AccentWordFeedback] = []
    audio_available: bool

    model_config = ConfigDict(from_attributes=True)


class AdminDailyPoint(BaseModel):
    date: str
    monologues: int = 0
    accents: int = 0
    users: int = 0


class AdminOverview(BaseModel):
    role: Literal["admin", "primary_admin"]
    users: int
    admins: int
    new_users_7d: int = 0
    monologue_sessions: int
    monologue_sessions_7d: int = 0
    total_speaking_seconds: int = 0
    avg_filler_words: Optional[float] = None
    archived_monologue_audio: int = 0
    accent_attempts: int
    accent_attempts_7d: int = 0
    avg_accent_score: Optional[float] = None
    american_attempts: int = 0
    british_attempts: int = 0
    archived_accent_audio: int = 0
    daily_activity: List[AdminDailyPoint] = []
    recent_users: List["AdminUserItem"] = []
    recent_sessions: List["AdminSessionItem"] = []


class AdminUserItem(BaseModel):
    id: int
    username: str
    email: EmailStr
    role: UserRole
    created_at: datetime
    monologue_count: int = 0
    accent_count: int = 0

    model_config = ConfigDict(from_attributes=True)


class AdminUserListResponse(BaseModel):
    items: List[AdminUserItem]
    total: int
    page: int
    page_size: int


class AdminRoleUpdate(BaseModel):
    role: Literal["user", "admin"]


class AdminSessionItem(BaseModel):
    id: int
    session_id: str
    user_id: int
    username: str
    email: EmailStr
    created_at: datetime
    duration_seconds: Optional[int]
    final_transcript: Optional[str]
    feedback: Optional[str] = None
    filler_word_count: Optional[int]
    audio_available: bool


class AdminSessionListResponse(BaseModel):
    items: List[AdminSessionItem]
    total: int
    page: int
    page_size: int


class AdminAccentAttemptItem(BaseModel):
    attempt_id: str
    user_id: int
    username: str
    email: EmailStr
    created_at: datetime
    accent_target: str
    expected_text: Optional[str] = None
    score: Optional[float]
    transcript: Optional[str]
    words: List[AccentWordFeedback] = []
    audio_available: bool


class AdminAccentAttemptListResponse(BaseModel):
    items: List[AdminAccentAttemptItem]
    total: int
    page: int
    page_size: int


class AdminUserDetailResponse(BaseModel):
    user: AdminUserItem
    recent_sessions: List[SessionSummary]
    recent_attempts: List[AccentAttemptSummary]


AdminOverview.model_rebuild()
