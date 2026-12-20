from services.shadowing_engine import (
    RecognisedWord,
    build_fallback_feedback,
    compute_pacing_score,
    compute_wpm,
    evaluate_shadowing,
)


def test_perfect_shadowing_match_scores_100():
    words = [
        RecognisedWord("The", 0.98),
        RecognisedWord("quick", 0.96),
        RecognisedWord("brown", 0.97),
        RecognisedWord("fox", 0.95),
    ]
    result = evaluate_shadowing(
        "The quick brown fox.",
        words,
        reference_duration=2.0,
        user_duration=2.0,
        reference_wpm=120,
    )
    assert result.accuracy_score == 100.0
    assert result.pacing_score == 100.0
    assert result.overall_score == 100.0
    assert all(w.status == "match" for w in result.words)


def test_detects_missing_unclear_and_mismatched_words():
    words = [
        RecognisedWord("The", 0.95),
        RecognisedWord("quack", 0.91),
        RecognisedWord("fox", 0.72),
    ]
    result = evaluate_shadowing(
        "The quick brown fox",
        words,
        reference_duration=3.0,
        user_duration=4.5,
    )
    statuses = [w.status for w in result.words]
    assert statuses[0] == "match"
    assert statuses[-1] == "unclear"
    assert sorted(statuses[1:3]) == ["mismatch", "missing"]
    assert result.accuracy_score < 50.0
    assert result.pacing_score < 100.0
    feedback = build_fallback_feedback(result)
    assert "quick" in feedback or "brown" in feedback


def test_compute_wpm_and_pacing_score():
    assert compute_wpm(20, 10.0) == 120
    assert compute_wpm(0, 10.0) is None
    assert compute_pacing_score(
        reference_duration=8.0,
        user_duration=8.0,
        reference_wpm=140,
        user_wpm=140,
    ) == 100.0
    assert (
        compute_pacing_score(
            reference_duration=8.0,
            user_duration=16.0,
            reference_wpm=140,
            user_wpm=70,
        )
        == 50.0
    )
