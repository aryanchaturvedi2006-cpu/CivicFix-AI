from app.classifier import classify_complaint
from app.main import app
from fastapi.testclient import TestClient


def test_pothole_classification():
    result = classify_complaint(
        title="Dangerous pothole",
        description="A deep pothole is damaged on the main road",
    )
    assert result.category == "ROAD_DAMAGE"
    assert result.severity in {"HIGH", "CRITICAL"}
    assert result.departmentCode == "ROADS"


def test_health_endpoint():
    client = TestClient(app)
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "healthy"


def test_hindi_and_hinglish_classification():
    hindi = classify_complaint(
        title="सड़क में गड्ढा",
        description="मुख्य सड़क पर बड़ा गड्ढा है",
    )
    hinglish = classify_complaint(
        title="Pani ki pipeline leak",
        description="nalki se pani bah raha hai",
    )
    assert hindi.category == "ROAD_DAMAGE"
    assert hinglish.category == "WATER_LEAKAGE"


def test_predict_alias_and_model_report():
    client = TestClient(app)
    predict = client.post("/predict", json={
        "title": "Overflowing garbage bin",
        "description": "Trash and waste are blocking the public market",
        "latitude": 28.6139,
        "longitude": 77.2090,
    })
    report = client.get("/model/report")
    assert predict.status_code == 200
    assert report.status_code == 200
    assert report.json()["trainingSamples"] >= 300
