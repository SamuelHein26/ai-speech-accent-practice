from __future__ import annotations

import os
import re
from typing import Optional


def _build_service() -> "LLMService":
    """Factory: read LLM_BACKEND and return the right implementation."""
    backend = os.getenv("LLM_BACKEND", "gemini").lower()

    if backend == "gemini":
        return _GeminiService()
    if backend == "ollama":
        return _OllamaService()
    # Legacy / explicit openai
    return _OpenAIService()


# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------

def _clean_topics(raw_text: str) -> list[str]:
    """Strip numbering/bullets and return up to 3 non-empty topic lines."""
    topics: list[str] = []
    for line in raw_text.split("\n"):
        cleaned = re.sub(r"^[\d\.\-\•\*\s]+", "", line).strip()
        if (
            cleaned
            and not cleaned.lower().startswith("here are")
            and not cleaned.lower().startswith("sure")
        ):
            topics.append(cleaned)
    return topics[:3]


_TOPIC_PROMPT_TEMPLATE = (
    "You are an AI conversation coach. Based on the user's recent monologue, "
    "suggest exactly 3 short, engaging follow-up topic ideas (each under 15 words) "
    "to help them keep speaking naturally.\n"
    "Output ONLY the 3 topics, one per line, with no introductory text, no numbering, "
    "and no bullet points.\n\n"
    "Transcript: {transcript}"
)

_FEEDBACK_PROMPT_TEMPLATE = (
    "You are an expert speech and public speaking coach. Analyze this transcript and provide encouraging, structured feedback.\n"
    "Note: If pauses are present, they are tagged as [pause X.Xs].\n\n"
    "Evaluate the speaker across these areas:\n"
    "1. Pacing & Rhythm: Comment on the flow, speed, and any awkward pauses or hesitations.\n"
    "2. Clarity & Filler Words: Point out filler words ('um', 'uh', 'like', 'you know', etc.) and where speech was crisp.\n"
    "3. Structure & Expression: Engagement, sentence flow, and vocal energy.\n"
    "4. Top 2 Actionable Next Steps: Practical, concise tips for their next practice session.\n\n"
    "Transcript:\n{transcript}"
)

_SHADOWING_PROMPT_TEMPLATE = (
    "You are an encouraging English shadowing and pronunciation coach. "
    "Compare the learner's shadowing recording against the short reference clip and give concise, practical feedback.\n\n"
    "Reference clip transcript: {reference_transcript}\n"
    "Learner transcript: {user_transcript}\n"
    "Word accuracy: {accuracy_score:.0f}% | Pacing match: {pacing_score:.0f}%\n"
    "Reference pace: {reference_wpm} WPM ({reference_duration}) | Learner pace: {user_wpm} WPM ({user_duration})\n"
    "Flagged words: {flagged_summary}\n\n"
    "Provide structured coaching covering:\n"
    "1. Accuracy & Articulation: Highlight what sounded clear and any missed, unclear, or substituted words.\n"
    "2. Pacing & Rhythm Match: Compare their timing and cadence to the reference clip.\n"
    "3. Top 2 Next-Take Tips: Concrete adjustments to try when replaying and shadowing the clip again."
)


# ---------------------------------------------------------------------------
# Base class
# ---------------------------------------------------------------------------

class LLMService:
    """Abstract base — subclasses implement _complete(prompt) -> str."""

    def generate_topics(self, transcript: str) -> list[str]:
        prompt = _TOPIC_PROMPT_TEMPLATE.format(transcript=transcript)
        raw = self._complete(prompt)
        return _clean_topics(raw)

    def analyze_speech(self, transcript: str) -> str:
        prompt = _FEEDBACK_PROMPT_TEMPLATE.format(transcript=transcript)
        return self._complete(prompt)

    def analyze_shadowing(
        self,
        *,
        reference_transcript: str,
        user_transcript: str,
        accuracy_score: float,
        pacing_score: float,
        reference_wpm: Optional[int],
        user_wpm: Optional[int],
        reference_duration: Optional[float],
        user_duration: Optional[float],
        flagged_summary: str,
    ) -> str:
        prompt = _SHADOWING_PROMPT_TEMPLATE.format(
            reference_transcript=reference_transcript,
            user_transcript=user_transcript or "(no speech detected)",
            accuracy_score=accuracy_score,
            pacing_score=pacing_score,
            reference_wpm=reference_wpm if reference_wpm is not None else "unknown",
            user_wpm=user_wpm if user_wpm is not None else "unknown",
            reference_duration=f"{reference_duration:.1f}s" if reference_duration else "unknown",
            user_duration=f"{user_duration:.1f}s" if user_duration else "unknown",
            flagged_summary=flagged_summary or "None",
        )
        return self._complete(prompt)

    def _complete(self, prompt: str) -> str:  # pragma: no cover
        raise NotImplementedError


# ---------------------------------------------------------------------------
# Gemini backend  (production)
# ---------------------------------------------------------------------------

class _GeminiService(LLMService):
    """Uses google-genai SDK with gemini-2.5-flash (or GEMINI_MODEL)."""

    def __init__(self) -> None:
        from google import genai  # type: ignore[import-untyped]

        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise ValueError("GEMINI_API_KEY is not configured")
        self._model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
        self._client = genai.Client(api_key=api_key)

    def _complete(self, prompt: str) -> str:
        response = self._client.models.generate_content(
            model=self._model,
            contents=prompt,
        )
        return (response.text or "").strip()


# ---------------------------------------------------------------------------
# Ollama backend  (local dev)
# ---------------------------------------------------------------------------

class _OllamaService(LLMService):
    """Uses the OpenAI SDK pointed at a local Ollama instance."""

    def __init__(self) -> None:
        from openai import OpenAI  # type: ignore[import-untyped]

        base_url = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434/v1")
        self._model = os.getenv("OLLAMA_MODEL", "llama3.2:3b")
        self._client = OpenAI(base_url=base_url, api_key="ollama")

    def _complete(self, prompt: str) -> str:
        completion = self._client.chat.completions.create(
            model=self._model,
            messages=[{"role": "user", "content": prompt}],
        )
        return (completion.choices[0].message.content or "").strip()


# ---------------------------------------------------------------------------
# OpenAI backend  (legacy / fallback)
# ---------------------------------------------------------------------------

class _OpenAIService(LLMService):
    """Original OpenAI gpt-4o-mini implementation kept as fallback."""

    def __init__(self, api_key: Optional[str] = None) -> None:
        from openai import OpenAI  # type: ignore[import-untyped]

        key = api_key or os.getenv("OPENAI_API_KEY")
        if not key:
            raise ValueError("OPENAI_API_KEY is not configured")
        self._client = OpenAI(api_key=key)

    def _complete(self, prompt: str) -> str:
        completion = self._client.chat.completions.create(
            model="gpt-4o-mini",
            messages=[{"role": "user", "content": prompt}],
        )
        return (completion.choices[0].message.content or "").strip()


