from app.main import app
from app.similarity import (
    assign_confidence_band,
    compare_pair,
    compute_character_dice,
    compute_word_dice,
    get_character_trigrams,
    normalize_text,
)
from fastapi.testclient import TestClient
import pytest


client = TestClient(app)


# ============================================================================
# Unit Tests for Similarity Utilities
# ============================================================================

def test_normalization_and_stopwords():
    tokens = normalize_text("The garbage is overflowing on the road with bad smell!")
    assert "garbage" in tokens
    assert "road" in tokens
    assert "smell" in tokens
    assert "the" not in tokens
    assert "with" not in tokens


def test_character_trigrams():
    trigrams = get_character_trigrams("pothole")
    assert "pot" in trigrams
    assert "oth" in trigrams
    assert "ole" in trigrams


def test_word_dice_identical():
    tokens = ["garbage", "road", "smell"]
    assert compute_word_dice(tokens, tokens) == 1.0


def test_word_dice_disjoint():
    assert compute_word_dice(["garbage"], ["streetlight"]) == 0.0


def test_character_dice_identical():
    trigrams = {"pot", "oth", "tho"}
    assert compute_character_dice(trigrams, trigrams) == 1.0


def test_confidence_band_thresholds():
    assert assign_confidence_band(0.85) == "HIGH"
    assert assign_confidence_band(0.75) == "HIGH"
    assert assign_confidence_band(0.60) == "MEDIUM"
    assert assign_confidence_band(0.45) == "MEDIUM"
    assert assign_confidence_band(0.30) == "LOW"
    assert assign_confidence_band(0.0) == "LOW"


# ============================================================================
# Core Similarity API Endpoint Tests (12 Test Scenarios)
# ============================================================================

def test_scenario_1_identical_complaint_descriptions():
    payload = {
        "target": {
            "id": "t-1",
            "title": "Severe pothole on main road",
            "description": "Deep crater damaging cars on 5th main road",
        },
        "candidates": [
            {
                "id": "c-1",
                "title": "Severe pothole on main road",
                "description": "Deep crater damaging cars on 5th main road",
            }
        ],
    }
    response = client.post("/api/v1/similarity", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["targetId"] == "t-1"
    assert len(data["comparisons"]) == 1
    comp = data["comparisons"][0]
    assert comp["candidateId"] == "c-1"
    assert comp["similarityScore"] == 1.0
    assert comp["lexicalScore"] == 1.0
    assert comp["confidenceBand"] == "HIGH"
    assert "pothole" in comp["sharedKeywords"] or "road" in comp["sharedKeywords"]


def test_scenario_2_paraphrased_complaints():
    payload = {
        "target": {
            "id": "t-2",
            "title": "Deep pothole causing vehicle breakdown",
            "description": "Large road damage and deep pothole near bus station",
        },
        "candidates": [
            {
                "id": "c-2",
                "title": "Dangerous crater on road surface",
                "description": "Damaged asphalt and potholes near the bus stop",
            }
        ],
    }
    response = client.post("/api/v1/similarity", json=payload)
    assert response.status_code == 200
    comp = response.json()["comparisons"][0]
    assert comp["similarityScore"] >= 0.45
    assert comp["confidenceBand"] in {"MEDIUM", "HIGH"}
    assert any(k in comp["sharedKeywords"] for k in ["road", "pothole"])


def test_scenario_3_completely_unrelated_complaints():
    payload = {
        "target": {
            "id": "t-3",
            "title": "Overflowing garbage bin and trash heap",
            "description": "Waste has not been collected for days and stinks",
        },
        "candidates": [
            {
                "id": "c-3",
                "title": "Streetlight broken and pole dark",
                "description": "Lamp bulb not working creating dark street at night",
            }
        ],
    }
    response = client.post("/api/v1/similarity", json=payload)
    assert response.status_code == 200
    comp = response.json()["comparisons"][0]
    assert comp["similarityScore"] < 0.25
    assert comp["confidenceBand"] == "LOW"


def test_scenario_4_same_location_different_incident():
    payload = {
        "target": {
            "id": "t-4",
            "title": "Fallen tree blocking roadway",
            "description": "Huge tree collapsed across lane near metro pillar 102",
        },
        "candidates": [
            {
                "id": "c-4",
                "title": "Clean water pipe leak",
                "description": "Underground drinking pipeline burst near metro pillar 102",
            }
        ],
    }
    response = client.post("/api/v1/similarity", json=payload)
    assert response.status_code == 200
    comp = response.json()["comparisons"][0]
    # Despite sharing "metro" and "pillar", distinct incident types result in low-to-medium score
    assert comp["similarityScore"] < 0.60


def test_scenario_5_empty_and_whitespace_input():
    # Empty title
    payload_empty_title = {
        "target": {
            "id": "t-5",
            "title": "   ",
            "description": "Valid description with sufficient characters",
        },
        "candidates": [
            {
                "id": "c-5",
                "title": "Valid title",
                "description": "Valid candidate description with enough text",
            }
        ],
    }
    res1 = client.post("/api/v1/similarity", json=payload_empty_title)
    assert res1.status_code == 422

    # Whitespace-only description
    payload_empty_desc = {
        "target": {
            "id": "t-5",
            "title": "Valid title",
            "description": "\t  \n  ",
        },
        "candidates": [
            {
                "id": "c-5",
                "title": "Valid title",
                "description": "Valid candidate description with enough text",
            }
        ],
    }
    res2 = client.post("/api/v1/similarity", json=payload_empty_desc)
    assert res2.status_code == 422


def test_scenario_6_hindi_hinglish_transliterated_terms():
    payload = {
        "target": {
            "id": "t-6",
            "title": "Sadak pe kachra aur kooda phaila hai",
            "description": "Poore raste pe badboo aur gandagi hai safai chahiye",
        },
        "candidates": [
            {
                "id": "c-6",
                "title": "Garbage dump on the road",
                "description": "Waste and trash stinking on road, cleaning needed urgently",
            }
        ],
    }
    response = client.post("/api/v1/similarity", json=payload)
    assert response.status_code == 200
    comp = response.json()["comparisons"][0]
    # Canonical synonyms map 'kachra'->'garbage', 'sadak'->'road', 'badboo'->'smell'
    assert comp["similarityScore"] >= 0.40
    assert any(k in comp["sharedKeywords"] for k in ["garbage", "road", "smell", "cleaning"])


def test_scenario_7_onnx_unavailable_fallback():
    payload = {
        "target": {
            "id": "t-7",
            "title": "Blocked drainage overflowing",
            "description": "Sewage water leaking from clogged manhole cover",
        },
        "candidates": [
            {
                "id": "c-7",
                "title": "Clogged sewer and gutter",
                "description": "Drain water overflowing into houses",
            }
        ],
    }
    response = client.post("/api/v1/similarity", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["engine"] in {"lexical-fallback-v1", "onnx-minilm-v1"}
    comp = data["comparisons"][0]
    if data["engine"] == "lexical-fallback-v1":
        # Semantic score must not be fabricated when ONNX is absent
        assert comp["semanticScore"] is None
        assert comp["similarityScore"] == comp["lexicalScore"]


def test_scenario_8_and_9_score_range_and_finite_clamping():
    # Direct test on pair comparison function to verify bounds
    score, sem, lex, shared = compare_pair(
        target_title="Short title",
        target_desc="Very short description for testing",
        candidate_title="Another title",
        candidate_desc="Another description for range verification",
    )
    assert 0.0 <= score <= 1.0
    assert 0.0 <= lex <= 1.0
    if sem is not None:
        assert 0.0 <= sem <= 1.0


def test_scenario_10_batch_comparisons():
    payload = {
        "target": {
            "id": "t-10",
            "title": "Water pipeline burst flooding street",
            "description": "Huge water leakage from broken pipeline on 4th cross",
        },
        "candidates": [
            {
                "id": "c-10-1",
                "title": "Drinking water leak from pipe",
                "description": "Continuous water leakage on 4th cross street",
            },
            {
                "id": "c-10-2",
                "title": "Garbage dump near corner",
                "description": "Waste collection bin missing and trash piled up",
            },
            {
                "id": "c-10-3",
                "title": "Streetlight bulb broken",
                "description": "Lamp not working making intersection dark",
            },
        ],
    }
    response = client.post("/api/v1/similarity", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert len(data["comparisons"]) == 3
    assert data["comparisons"][0]["candidateId"] == "c-10-1"
    assert data["comparisons"][1]["candidateId"] == "c-10-2"
    assert data["comparisons"][2]["candidateId"] == "c-10-3"
    # First candidate (water pipeline) should have substantially higher score than unrelated candidates
    assert data["comparisons"][0]["similarityScore"] > data["comparisons"][1]["similarityScore"]
    assert data["comparisons"][0]["similarityScore"] > data["comparisons"][2]["similarityScore"]


def test_scenario_11_missing_candidate_fields():
    payload = {
        "target": {
            "id": "t-11",
            "title": "Valid target title",
            "description": "Valid target description with enough characters",
        },
        "candidates": [
            {
                "id": "c-11",
                # Missing 'title' and 'description'
            }
        ],
    }
    response = client.post("/api/v1/similarity", json=payload)
    assert response.status_code == 422


def test_scenario_12_pii_fields_rejected_by_schema():
    # Attempting to include citizen PII (citizenName, email, phone) in target
    payload_pii = {
        "target": {
            "id": "t-12",
            "title": "Valid title text",
            "description": "Valid description with enough characters",
            "citizenName": "John Doe",  # Forbidden PII
            "email": "johndoe@example.com",  # Forbidden PII
        },
        "candidates": [
            {
                "id": "c-12",
                "title": "Valid candidate title",
                "description": "Valid candidate description with enough characters",
            }
        ],
    }
    response = client.post("/api/v1/similarity", json=payload_pii)
    # Extra fields are forbidden by Pydantic model_config: {"extra": "forbid"}
    assert response.status_code == 422
