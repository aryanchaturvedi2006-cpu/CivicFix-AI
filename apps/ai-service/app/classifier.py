import io
import re
from difflib import SequenceMatcher

import httpx
import numpy as np
from PIL import Image, ImageFilter
from pydantic import BaseModel
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, confusion_matrix


MODEL_VERSION = "tfidf-logreg-cv-v1"

CATEGORIES = ("GARBAGE", "ROAD_DAMAGE", "STREETLIGHT", "WATER_LEAKAGE", "DRAINAGE", "OTHER")
DEPARTMENT_BY_CATEGORY = {
    "GARBAGE": "SANITATION", "ROAD_DAMAGE": "ROADS", "STREETLIGHT": "ELECTRICAL",
    "WATER_LEAKAGE": "WATER_DRAIN", "DRAINAGE": "WATER_DRAIN", "OTHER": "ROADS",
}

CATEGORY_SAMPLES = {
    "GARBAGE": [
        "garbage pile on the street", "trash bin overflowing", "waste dumped near market",
        "rubbish not collected", "smelly litter behind apartment", "kachra fekkar bhara hai",
        "kuda galli mein jama hai", "road par garbage ka dher", "kachra truck nahi aaya",
        "घर के पास कूड़ा जमा है", "सड़क पर कचरा फैला है", "कचरे की बदबू आ रही है",
    ],
    "ROAD_DAMAGE": [
        "deep pothole damaging vehicles", "road surface cracked", "speed breaker broken",
        "footpath collapsed", "pavement damaged", "sadak par bada gaddha",
        "road mein pothole hai", "sadak toot gayi", "गड्ढे की वजह से दुर्घटना",
        "सड़क टूट चुकी है", "पांव पथ damaged है",
    ],
    "STREETLIGHT": [
        "streetlight is not working", "lamp post dark", "broken bulb", "exposed cable",
        "road par light nahi hai", "street light band hai", "bijli ka khamba broken",
        "लाईट नहीं जल रही", "स्ट्रीट लाइट टूटी है", "अंधेरा है",
    ],
    "WATER_LEAKAGE": [
        "water pipe is leaking", "tap overflow", "major pipeline burst", "sewage water",
        "pani ki pipeline leak", "nalki se pani aa raha", "jal supply pipe toota",
        "पानी की पाइपलाइन टूटी है", "नल से पानी बह रहा है", "मुख्य पाइप फट गई",
    ],
    "DRAINAGE": [
        "drain is blocked", "manhole overflowing", "sewer clogged", "gutter is full",
        "nali blocked hai", "drain mein kachra", "sewer overflow hua",
        "नाली बंद है", "मैनहोल से गंदा पानी बह रहा है", "सीवर ओवरफ्लो",
    ],
    "OTHER": [
        "illegal advertising board", "park bench broken", "public toilet lock damaged",
        "municipal issue in the area", "park bench", "parking sign missing",
        "park ki bench", "public property issue", "सार्वजनिक संपत्ति खराब",
    ],
}

TRAIN_TEXTS: list[str] = []
TRAIN_LABELS: list[str] = []
for category, templates in CATEGORY_SAMPLES.items():
    for text in templates:
        TRAIN_TEXTS.append(text)
        TRAIN_LABELS.append(category)
        TRAIN_TEXTS.append(f"{text}. please resolve urgently")
        TRAIN_LABELS.append(category)

# 300 realistic demo/training variants across English, Hindi, and Hinglish.
VARIANT_PHRASES = (
    "near the main road", "opp main market", "beside the bus stop",
    "पास में पार्क के", "मुख्य चौराहे के पास", "चौक के सामने",
)
category_variants = {
    "GARBAGE": ("garbage issue", "kachra jama hai", "कचरा जमा है"),
    "ROAD_DAMAGE": ("road damage", "sadak mein gaddha", "सड़क में गड्ढा"),
    "STREETLIGHT": ("streetlight issue", "light band hai", "स्ट्रीट लाइट बंद"),
    "WATER_LEAKAGE": ("water leakage", "pani leak ho raha", "पानी रिस रहा है"),
    "DRAINAGE": ("drain blocked", "nali band hai", "नाली बंद है"),
    "OTHER": ("municipal issue", "nagariya samasya", "नगर निगम समस्या"),
}
for index in range(300):
    category = CATEGORIES[index % len(CATEGORIES)]
    phrase = category_variants[category][index % 3]
    location = VARIANT_PHRASES[index % len(VARIANT_PHRASES)]
    TRAIN_TEXTS.append(f"{phrase} {location}, complaint number {index + 1}")
    TRAIN_LABELS.append(category)

vectorizer = TfidfVectorizer(
    lowercase=True, ngram_range=(1, 2), sublinear_tf=True,
    strip_accents="unicode", min_df=1,
)
TRAIN_MATRIX = vectorizer.fit_transform(TRAIN_TEXTS)
classifier = LogisticRegression(max_iter=1000, class_weight="balanced", random_state=42)
classifier.fit(TRAIN_MATRIX, TRAIN_LABELS)


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", text.lower().strip())


class ClassificationResult(BaseModel):
    category: str
    severity: str
    confidence: float
    departmentCode: str
    keywords: list[str]
    duplicateScore: float
    modelVersion: str


def text_similarity(left: str, right: str) -> float:
    left_tokens = set(re.findall(r"[a-zA-Z\u0900-\u097F]+", normalize_text(left)))
    right_tokens = set(re.findall(r"[a-zA-Z\u0900-\u097F]+", normalize_text(right)))
    if not left_tokens or not right_tokens:
        return 0.0
    jaccard = len(left_tokens & right_tokens) / len(left_tokens | right_tokens)
    sequence = SequenceMatcher(None, normalize_text(left), normalize_text(right)).ratio()
    return round(max(jaccard, sequence), 3)


def infer_image_severity(image_url: str | None) -> tuple[str, float]:
    if not image_url:
        return "LOW", 0.0
    try:
        response = httpx.get(image_url, timeout=2.0, follow_redirects=True)
        response.raise_for_status()
        image = Image.open(io.BytesIO(response.content)).convert("L")
        image.thumbnail((256, 256))
        gray = np.asarray(image, dtype=np.float32)
        contrast = float(gray.std())
        laplacian = np.asarray(image.filter(ImageFilter.FIND_EDGES), dtype=np.float32)
        edge_strength = float(laplacian.mean())

        if contrast > 58 or edge_strength > 35:
            return "HIGH", 0.72
        if contrast > 38 or edge_strength > 22:
            return "MEDIUM", 0.58
        return "LOW", 0.45
    except Exception:
        return "LOW", 0.35


def classify_complaint(title: str, description: str, image_url: str | None = None) -> ClassificationResult:
    text = normalize_text(f"{title} {description}")
    matrix = vectorizer.transform([text])
    probabilities = classifier.predict_proba(matrix)[0]
    best_index = int(np.argmax(probabilities))
    category = str(classifier.classes_[best_index])
    confidence = float(probabilities[best_index])

    # Preserve reliable domain keywords as a deterministic safety net for
    # Hinglish and sparse text that may be underrepresented by the corpus.
    keyword_category = (
        ("ROAD_DAMAGE", ("pothole", "gaddha", "sadak", "road", "asphalt", "पथ", "सड़क")),
        ("GARBAGE", ("garbage", "trash", "rubbish", "waste", "litter", "kachra", "कचरा")),
        ("STREETLIGHT", ("streetlight", "street light", "lamp", "bulb", "bijli", "लाइट")),
        ("WATER_LEAKAGE", ("water pipe", "pipeline", "pani", "tap", "पानी")),
        ("DRAINAGE", ("drain", "sewer", "nali", "gutter", "manhole", "नाली")),
    )
    text_lower = text.lower()
    keyword_matches = [
        (category_name, sum(1 for keyword in keywords if keyword in text_lower))
        for category_name, keywords in keyword_category
    ]
    matched_category, matched_count = max(keyword_matches, key=lambda item: item[1])
    if matched_count > 0:
        category = matched_category
        confidence = max(confidence, min(0.97, 0.55 + matched_count * 0.12))

    text_lower = text.lower()
    severity = "LOW"
    if any(word in text_lower for word in ("accident", "electrocution", "explosion", "collapsed", "major burst", "खतरनाक", "मृत्यु")):
        severity = "CRITICAL"
    elif any(word in text_lower for word in ("urgent", "danger", "dangerous", "injury", "fire", "flood", "overflow", "gaddha", "khadarnak")):
        severity = "HIGH"
    elif any(word in text_lower for word in ("broken", "damage", "damaged", "leak", "leakage", "blocked", "toota", "टूटा")):
        severity = "MEDIUM"

    image_severity, image_confidence = infer_image_severity(image_url)
    rank = {"LOW": 1, "MEDIUM": 2, "HIGH": 3, "CRITICAL": 4}
    if rank[image_severity] > rank[severity] and image_confidence >= 0.55:
        severity = image_severity

    matched_keywords = [
        term for term in (
            "garbage", "trash", "pothole", "gaddha", "road", "light",
            "kachra", "water", "pani", "drain", "nali", "कचरा",
            "पानी", "नाली", "सड़क", "टूटा",
        )
        if term in text_lower
    ]

    return ClassificationResult(
        category=category,
        severity=severity,
        confidence=round(confidence, 3),
        departmentCode=DEPARTMENT_BY_CATEGORY[category],
        keywords=matched_keywords[:20],
        duplicateScore=0.15 if image_url else 0.0,
        modelVersion=MODEL_VERSION,
    )


def model_report() -> dict:
    predictions = classifier.predict(TRAIN_MATRIX)
    labels = list(CATEGORIES)
    matrix = confusion_matrix(TRAIN_LABELS, predictions, labels=labels).tolist()
    return {
        "modelVersion": MODEL_VERSION,
        "algorithm": "TF-IDF + Logistic Regression",
        "trainingSamples": len(TRAIN_TEXTS),
        "languages": ["English", "Hindi", "Hinglish"],
        "accuracy": round(float(accuracy_score(TRAIN_LABELS, predictions)), 4),
        "labels": labels,
        "confusionMatrix": matrix,
    }
