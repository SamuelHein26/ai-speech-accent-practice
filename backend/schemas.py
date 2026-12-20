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
    total_shadowing_attempts: int = 0


class UserUpdate(BaseModel):
    username: Optional[str] = None
    password: Optional[str] = None
    current_password: Optional[str] = None


class AvailabilityResponse(BaseModel):
    username_available: Optional[bool] = None
    email_available: Optional[bool] = None


class ActivityTrackRequest(BaseModel):
    path: str
    event_type: Literal["page_view"] = "page_view"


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


class ShadowingReferenceAnalysis(BaseModel):
    transcript: str
    duration_seconds: float
    word_count: int
    speaking_rate_wpm: Optional[int] = None


class ShadowingWordFeedback(BaseModel):
    text: str
    status: Literal["match", "unclear", "mismatch", "missing"]
    note: Optional[str] = None
    spoken: Optional[str] = None
    confidence: Optional[float] = None


class ShadowingEvaluationResponse(BaseModel):
    attempt_id: str
    overall_score: float
    accuracy_score: float
    pacing_score: float
    reference_duration_seconds: Optional[float] = None
    user_duration_seconds: Optional[float] = None
    reference_wpm: Optional[int] = None
    user_wpm: Optional[int] = None
    reference_transcript: str
    user_transcript: str
    words: List[ShadowingWordFeedback]
    feedback: str


class ShadowingAttemptSummary(BaseModel):
    attempt_id: str
    created_at: datetime
    reference_transcript: str
    user_transcript: Optional[str] = None
    reference_duration_seconds: Optional[float] = None
    user_duration_seconds: Optional[float] = None
    reference_wpm: Optional[int] = None
    user_wpm: Optional[int] = None
    accuracy_score: Optional[float] = None
    pacing_score: Optional[float] = None
    overall_score: Optional[float] = None
    words: List[ShadowingWordFeedback] = []
    feedback: Optional[str] = None
    user_audio_available: bool
    reference_audio_available: bool

    model_config = ConfigDict(from_attributes=True)


class AdminDailyPoint(BaseModel):
    date: str
    monologues: int = 0
    shadowings: int = 0
    users: int = 0
    page_views: int = 0


class AdminTopPageItem(BaseModel):
    path: str
    views: int


class AdminActivityItem(BaseModel):
    id: int
    event_type: str
    path: Optional[str] = None
    details: Optional[str] = None
    user_id: Optional[int] = None
    username: Optional[str] = None
    email: Optional[str] = None
    created_at: datetime


class AdminActivityListResponse(BaseModel):
    items: List[AdminActivityItem]
    total: int
    page: int
    page_size: int


class AdminUserItem(BaseModel):
    id: int
    username: str
    email: EmailStr
    role: UserRole
    created_at: datetime
    monologue_count: int = 0
    shadowing_count: int = 0

    model_config = ConfigDict(from_attributes=True)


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


class AdminShadowingAttemptItem(BaseModel):
    attempt_id: str
    user_id: int
    username: str
    email: EmailStr
    created_at: datetime
    reference_transcript: str
    user_transcript: Optional[str] = None
    reference_duration_seconds: Optional[float] = None
    user_duration_seconds: Optional[float] = None
    reference_wpm: Optional[int] = None
    user_wpm: Optional[int] = None
    accuracy_score: Optional[float] = None
    pacing_score: Optional[float] = None
    overall_score: Optional[float] = None
    words: List[ShadowingWordFeedback] = []
    feedback: Optional[str] = None
    user_audio_available: bool
    reference_audio_available: bool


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
    shadowing_attempts: int
    shadowing_attempts_7d: int = 0
    avg_shadowing_score: Optional[float] = None
    avg_pacing_score: Optional[float] = None
    archived_shadowing_audio: int = 0
    page_views_7d: int = 0
    active_users_7d: int = 0
    top_pages: List[AdminTopPageItem] = []
    recent_activity: List[AdminActivityItem] = []
    daily_activity: List[AdminDailyPoint] = []
    recent_users: List[AdminUserItem] = []
    recent_sessions: List[AdminSessionItem] = []


class AdminUserListResponse(BaseModel):
    items: List[AdminUserItem]
    total: int
    page: int
    page_size: int


class AdminRoleUpdate(BaseModel):
    role: Literal["user", "admin"]


class AdminSessionListResponse(BaseModel):
    items: List[AdminSessionItem]
    total: int
    page: int
    page_size: int


class AdminShadowingAttemptListResponse(BaseModel):
    items: List[AdminShadowingAttemptItem]
    total: int
    page: int
    page_size: int


class AdminUserDetailResponse(BaseModel):
    user: AdminUserItem
    recent_sessions: List[SessionSummary]
    recent_attempts: List[ShadowingAttemptSummary]
