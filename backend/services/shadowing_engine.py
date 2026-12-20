from __future__ import annotations

import re
from dataclasses import dataclass
from typing import List, Literal, Optional, Sequence

WORD_SPLIT_RE = re.compile(r"\s+")
PUNCT_RE = re.compile(r"^[^\w']+|[^\w']+$")
CONFIDENCE_THRESHOLD = 0.85

WordStatus = Literal["match", "unclear", "mismatch", "missing"]


@dataclass
class RecognisedWord:
    word: str
    confidence: float


@dataclass
class ShadowingWordFeedback:
    text: str
    status: WordStatus
    note: Optional[str] = None
    spoken: Optional[str] = None
    confidence: Optional[float] = None

    def to_response(self) -> dict:
        payload: dict = {"text": self.text, "status": self.status}
        if self.note:
            payload["note"] = self.note
        if self.spoken is not None:
            payload["spoken"] = self.spoken
        if self.confidence is not None:
            payload["confidence"] = self.confidence
        return payload


@dataclass
class ShadowingEvaluationResult:
    words: List[ShadowingWordFeedback]
    accuracy_score: float
    pacing_score: float
    overall_score: float
    user_wpm: Optional[int]
    reference_wpm: Optional[int]


def _strip_punct(token: str) -> str:
    return PUNCT_RE.sub("", token).lower()


def _tokenise(text: str) -> List[str]:
    return [token for token in WORD_SPLIT_RE.split(text.strip()) if token]


def compute_wpm(word_count: int, duration_seconds: float | None) -> Optional[int]:
    if word_count <= 0 or not duration_seconds or duration_seconds <= 0.1:
        return None
    return max(1, round((word_count / duration_seconds) * 60.0))


def compute_pacing_score(
    *,
    reference_duration: float | None,
    user_duration: float | None,
    reference_wpm: int | None,
    user_wpm: int | None,
) -> float:
    """Return a 0-100 score reflecting how closely the user matched reference pacing."""
    ratios: list[float] = []
    if reference_wpm and user_wpm and reference_wpm > 0 and user_wpm > 0:
        ratios.append(min(reference_wpm, user_wpm) / max(reference_wpm, user_wpm))
    if reference_duration and user_duration and reference_duration > 0.2 and user_duration > 0.2:
        ratios.append(
            min(reference_duration, user_duration) / max(reference_duration, user_duration)
        )

    if not ratios:
        return 100.0 if user_wpm else 0.0

    avg_ratio = sum(ratios) / len(ratios)
    return round(max(0.0, min(100.0, avg_ratio * 100.0)), 2)


def _align_tokens(
    expected_tokens: Sequence[str],
    spoken_tokens: Sequence[RecognisedWord],
) -> List[tuple[int | None, int | None]]:
    n = len(expected_tokens)
    m = len(spoken_tokens)

    exp_norm = [_strip_punct(t) for t in expected_tokens]
    spk_norm = [_strip_punct(w.word) for w in spoken_tokens]

    dp = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        dp[i][0] = -i
    for j in range(m + 1):
        dp[0][j] = -j

    for i in range(1, n + 1):
        for j in range(1, m + 1):
            if exp_norm[i - 1] == spk_norm[j - 1] and exp_norm[i - 1]:
                match_score = dp[i - 1][j - 1] + 2
            else:
                match_score = dp[i - 1][j - 1] - 1
            dp[i][j] = max(match_score, dp[i - 1][j] - 1, dp[i][j - 1] - 1)

    i, j = n, m
    alignment: List[tuple[int | None, int | None]] = []
    while i > 0 or j > 0:
        if i > 0 and j > 0:
            is_exact = exp_norm[i - 1] == spk_norm[j - 1] and exp_norm[i - 1]
            diag_score = dp[i - 1][j - 1] + (2 if is_exact else -1)
            if dp[i][j] == diag_score:
                alignment.append((i - 1, j - 1))
                i -= 1
                j -= 1
                continue
        if i > 0 and dp[i][j] == dp[i - 1][j] - 1:
            alignment.append((i - 1, None))
            i -= 1
        else:
            alignment.append((None, j - 1))
            j -= 1

    alignment.reverse()
    return alignment


def evaluate_shadowing(
    reference_text: str,
    recognised: Sequence[RecognisedWord],
    *,
    reference_duration: float | None = None,
    user_duration: float | None = None,
    reference_wpm: int | None = None,
) -> ShadowingEvaluationResult:
    expected_tokens = _tokenise(reference_text)
    spoken_tokens = list(recognised)

    feedback: List[ShadowingWordFeedback] = []
    alignment = _align_tokens(expected_tokens, spoken_tokens)

    for e_idx, s_idx in alignment:
        if e_idx is None:
            continue

        expected = expected_tokens[e_idx]
        stripped_expected = _strip_punct(expected)
        if not stripped_expected:
            feedback.append(ShadowingWordFeedback(text=expected, status="match"))
            continue

        if s_idx is None:
            feedback.append(
                ShadowingWordFeedback(
                    text=expected,
                    status="missing",
                    note=f"Missed '{expected}' from the reference clip.",
                )
            )
            continue

        spoken = spoken_tokens[s_idx]
        normalised_spoken = _strip_punct(spoken.word)

        if normalised_spoken == stripped_expected:
            if spoken.confidence >= CONFIDENCE_THRESHOLD:
                feedback.append(
                    ShadowingWordFeedback(
                        text=expected,
                        status="match",
                        spoken=spoken.word,
                        confidence=spoken.confidence,
                    )
                )
            else:
                feedback.append(
                    ShadowingWordFeedback(
                        text=expected,
                        status="unclear",
                        note=(
                            f"'{spoken.word}' sounded slightly unclear "
                            f"(confidence {spoken.confidence:.0%})."
                        ),
                        spoken=spoken.word,
                        confidence=spoken.confidence,
                    )
                )
        else:
            feedback.append(
                ShadowingWordFeedback(
                    text=expected,
                    status="mismatch",
                    note=f"Heard '{spoken.word}' instead of '{expected}'.",
                    spoken=spoken.word,
                    confidence=spoken.confidence,
                )
            )

    total_words = sum(1 for item in feedback if _strip_punct(item.text))
    matched_points = sum(
        1.0 if item.status == "match" else (0.5 if item.status == "unclear" else 0.0)
        for item in feedback
        if _strip_punct(item.text)
    )
    accuracy_score = 0.0 if total_words == 0 else round((matched_points / total_words) * 100.0, 2)

    computed_ref_wpm = reference_wpm or compute_wpm(total_words, reference_duration)
    user_word_count = sum(1 for w in spoken_tokens if _strip_punct(w.word))
    user_wpm = compute_wpm(user_word_count, user_duration)

    if user_word_count == 0:
        pacing_score = 0.0
    else:
        pacing_score = compute_pacing_score(
            reference_duration=reference_duration,
            user_duration=user_duration,
            reference_wpm=computed_ref_wpm,
            user_wpm=user_wpm,
        )

    overall_score = round((accuracy_score * 0.75) + (pacing_score * 0.25), 2)

    return ShadowingEvaluationResult(
        words=feedback,
        accuracy_score=accuracy_score,
        pacing_score=pacing_score,
        overall_score=overall_score,
        user_wpm=user_wpm,
        reference_wpm=computed_ref_wpm,
    )


def build_fallback_feedback(result: ShadowingEvaluationResult) -> str:
    issues = [w for w in result.words if w.status != "match"]
    lines = [
        f"Overall shadowing match: {result.overall_score:.0f}/100 "
        f"(word accuracy {result.accuracy_score:.0f}%, pacing match {result.pacing_score:.0f}%)."
    ]

    if result.reference_wpm and result.user_wpm:
        diff = result.user_wpm - result.reference_wpm
        if abs(diff) <= 12:
            lines.append(
                f"Your pace ({result.user_wpm} WPM) closely matched the reference clip ({result.reference_wpm} WPM)."
            )
        elif diff > 12:
            lines.append(
                f"You spoke a bit faster ({result.user_wpm} WPM) than the reference ({result.reference_wpm} WPM). "
                "Try leaning into the natural pauses."
            )
        else:
            lines.append(
                f"You spoke slightly slower ({result.user_wpm} WPM) than the reference ({result.reference_wpm} WPM). "
                "Try linking adjacent words more smoothly."
            )

    if issues:
        sample = ", ".join(f'"{w.text}"' for w in issues[:4])
        lines.append(f"Focus your next take on: {sample}.")
    else:
        lines.append("Every word matched clearly — great control and articulation!")

    return "\n\n".join(lines)
