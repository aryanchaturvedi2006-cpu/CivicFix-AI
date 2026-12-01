from fastapi.testclient import TestClient

from app.main import app


client = TestClient(app)


def test_paraphrased_pothole_different_wording_same_issue():
    payload = {
        "target": {
            "id": "p-target",
            "title": "Deep pothole on main road",
            "description": "Large pothole on the main road causing traffic hazard for vehicles",
        },
        "candidates": [
            {
                "id": "p-cand",
                "title": "Road surface damaged with big crater",
                "description": "Huge pit on asphalt road is dangerous for cars and bikes",
            }
        ],
    }
    res = client.post("/api/v1/similarity", json=payload)
    assert res.status_code == 200
    comp = res.json()["comparisons"][0]
    assert comp["similarityScore"] >= 0.45
    assert comp["confidenceBand"] in {"MEDIUM", "HIGH"}


def test_paraphrased_water_pipe_burst_vs_leaking():
    payload = {
        "target": {
            "id": "w-target",
            "title": "Water pipe burst on lane 4",
            "description": "Drinking water is flooding the road from a ruptured pipe",
        },
        "candidates": [
            {
                "id": "w-cand",
                "title": "Mainline pipeline leaking water",
                "description": "Clean water is oozing out onto the street from broken pipeline",
            }
        ],
    }
    res = client.post("/api/v1/similarity", json=payload)
    assert res.status_code == 200
    comp = res.json()["comparisons"][0]
    assert comp["similarityScore"] >= 0.45


def test_paraphrased_streetlight_not_working_vs_lamp_dark():
    payload = {
        "target": {
            "id": "s-target",
            "title": "Street light not working",
            "description": "The electric pole lamp is out of order and street is dark",
        },
        "candidates": [
            {
                "id": "s-cand",
                "title": "Broken lamp post causing darkness",
                "description": "Faulty bulb on streetlight pole leaves the road unlit",
            }
        ],
    }
    res = client.post("/api/v1/similarity", json=payload)
    assert res.status_code == 200
    comp = res.json()["comparisons"][0]
    assert comp["similarityScore"] >= 0.45


def test_false_positive_different_issues_same_generic_location_words():
    payload = {
        "target": {
            "id": "fp-target",
            "title": "Overflowing garbage bin near bus stop",
            "description": "Trash and waste piled up with foul smell since 3 days for residents",
        },
        "candidates": [
            {
                "id": "fp-cand",
                "title": "Streetlight bulb flickering near bus stop",
                "description": "Electric lamp post is unlit at night causing darkness for residents",
            }
        ],
    }
    res = client.post("/api/v1/similarity", json=payload)
    assert res.status_code == 200
    comp = res.json()["comparisons"][0]
    assert comp["similarityScore"] < 0.45
    assert comp["confidenceBand"] == "LOW"
