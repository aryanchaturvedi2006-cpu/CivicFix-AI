import math
import os
import re
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator


# Model and Engine metadata
FALLBACK_ENGINE_VERSION = "lexical-fallback-v1"
ONNX_ENGINE_VERSION = "onnx-minilm-v1"
MODEL_VERSION = "rule-engine-v1"

# Standard English and Hindi functional words commonly found in civic complaint descriptions
STOPWORDS = {
    # English functional words
    "a", "about", "above", "after", "again", "against", "all", "am", "an", "and",
    "any", "are", "as", "at", "be", "because", "been", "before", "being", "below",
    "between", "both", "but", "by", "can", "did", "do", "does", "doing", "don",
    "down", "during", "each", "few", "for", "from", "further", "had", "has",
    "have", "having", "he", "her", "here", "hers", "herself", "him", "himself",
    "his", "how", "i", "if", "in", "into", "is", "it", "its", "itself", "just",
    "me", "more", "most", "my", "myself", "no", "nor", "not", "now", "of", "off",
    "on", "once", "only", "or", "other", "our", "ours", "ourselves", "out", "over",
    "own", "s", "same", "she", "should", "so", "some", "such", "t", "than", "that",
    "the", "their", "theirs", "them", "themselves", "then", "there", "these",
    "they", "this", "those", "through", "to", "too", "under", "until", "up",
    "very", "was", "we", "were", "what", "when", "where", "which", "while",
    "who", "whom", "why", "will", "with", "you", "your", "yours", "yourself",
    "yourselves", "please", "sir", "madam", "help", "need", "issue", "problem",
    "bus", "stop", "station",
    # Generic time/location/filler words that inflate false positives across unrelated issues
    "near", "nearby", "opposite", "behind", "front", "corner", "around", "since",
    "day", "days", "week", "weeks", "month", "months", "morning", "evening",
    "night", "yesterday", "today", "urgent", "urgently", "immediately", "asap",
    "citizen", "citizens", "resident", "residents", "people", "public", "facing",
    "causing", "area", "locality", "colony", "sector", "ward", "zone", "there",
    "much", "many", "lot", "lots", "getting", "became", "become", "still",

    # Common Hindi / Hinglish functional words
    "hai", "hain", "pe", "par", "ko", "se", "aur", "ka", "ki", "ke", "mein",
    "main", "ye", "yeh", "wo", "woh", "bhi", "tha", "thi", "the", "kar",
    "karo", "karein", "kijiye", "raha", "rahi", "rahe", "hoga", "hogi",
    "chahiye", "diya", "diye", "hota", "hoti", "hote", "kuch", "bohot",
    "bahut", "kripya", "kripyae", "poore", "poora", "pura",
}

# Multi-word civic phrases normalized before tokenization
CIVIC_PHRASES = (
    ("not working", "broken"),
    ("out of order", "broken"),
    ("stopped working", "broken"),
    ("street light", "lamp"),
    ("street lights", "lamp"),
    ("lamp post", "lamp"),
    ("light pole", "lamp"),
    ("electric pole", "lamp"),
    ("water logging", "waterlogging"),
    ("man hole", "manhole"),
    ("garbage bin", "bin"),
    ("trash can", "bin"),
    ("waste bin", "bin"),
    ("bad smell", "smell"),
    ("foul smell", "smell"),
    ("pot hole", "pothole"),
    ("pot holes", "pothole"),
)

# Transliterated Hindi/Hinglish and English civic domain synonyms mapped to canonical terms
CIVIC_SYNONYMS = {
    # Garbage & Sanitation
    "kachra": "garbage",
    "kachda": "garbage",
    "kuda": "garbage",
    "kooda": "garbage",
    "gandagi": "garbage",
    "trash": "garbage",
    "waste": "garbage",
    "rubbish": "garbage",
    "litter": "garbage",
    "debris": "garbage",
    "filth": "garbage",
    "dump": "garbage",
    "dumping": "garbage",
    "dustbin": "bin",
    "container": "bin",
    "stink": "smell",
    "stinking": "smell",
    "odor": "smell",
    "odour": "smell",
    "badboo": "smell",
    "rotting": "smell",
    "safai": "cleaning",
    "uncollected": "piled",
    "piled": "piled",

    # Roads & Infrastructure
    "sadak": "road",
    "sadkein": "road",
    "sadko": "road",
    "rasta": "road",
    "raste": "road",
    "raasta": "road",
    "roadway": "road",
    "highway": "road",
    "asphalt": "road",
    "tarmac": "road",
    "lane": "road",
    "gaddha": "pothole",
    "gaddhe": "pothole",
    "gaddho": "pothole",
    "khadda": "pothole",
    "khaddhe": "pothole",
    "khaddho": "pothole",
    "crater": "pothole",
    "craters": "pothole",
    "potholes": "pothole",
    "pit": "pothole",
    "pits": "pothole",
    "ditch": "pothole",
    "sunken": "pothole",
    "caved": "pothole",
    "footpath": "pavement",
    "sidewalk": "pavement",
    "vehicle": "vehicle",
    "vehicles": "vehicle",
    "car": "vehicle",
    "cars": "vehicle",
    "bike": "vehicle",
    "bikes": "vehicle",
    "motorist": "vehicle",
    "motorists": "vehicle",
    "traffic": "vehicle",
    "commuters": "vehicle",
    "hazard": "hazard",
    "hazardous": "hazard",
    "dangerous": "hazard",
    "danger": "hazard",
    "unsafe": "hazard",
    "risk": "hazard",
    "deep": "large",
    "big": "large",
    "huge": "large",
    "massive": "large",
    "giant": "large",

    # Water & Drainage
    "paani": "water",
    "pani": "water",
    "jal": "water",
    "waterlogging": "water",
    "flooding": "water",
    "flooded": "water",
    "puddle": "water",
    "pipe": "pipeline",
    "pipes": "pipeline",
    "mainline": "pipeline",
    "tap": "pipeline",
    "valve": "pipeline",
    "naali": "drain",
    "nali": "drain",
    "gutter": "drain",
    "sewer": "drain",
    "sewage": "drain",
    "sewerage": "drain",
    "drainage": "drain",
    "manhole": "drain",
    "culvert": "drain",
    "blockage": "clog",
    "blocked": "clog",
    "clogged": "clog",
    "choked": "clog",
    "stagnant": "clog",
    "overflowing": "overflow",
    "overflows": "overflow",
    "backflow": "overflow",

    # Streetlights & Electrical
    "bijli": "electric",
    "streetlight": "lamp",
    "streetlights": "lamp",
    "light": "lamp",
    "lights": "lamp",
    "batti": "lamp",
    "battie": "lamp",
    "bulb": "lamp",
    "pole": "lamp",
    "post": "lamp",
    "andhera": "dark",
    "darkness": "dark",
    "blackout": "dark",
    "unlit": "dark",
    "outage": "dark",
    "flickering": "broken",

    # Incident conditions
    "toota": "broken",
    "tuta": "broken",
    "tooti": "broken",
    "faulty": "broken",
    "defective": "broken",
    "nonfunctional": "broken",
    "malfunctioning": "broken",
    "kharaab": "damaged",
    "kharab": "damaged",
    "damage": "damaged",
    "damaging": "damaged",
    "cracked": "damaged",
    "uneven": "damaged",
    "burst": "leaking",
    "rupture": "leaking",
    "ruptured": "leaking",
    "leak": "leaking",
    "leaks": "leaking",
    "leaked": "leaking",
    "leakage": "leaking",
    "oozing": "leaking",
    "seeping": "leaking",
}


# ============================================================================
# Pydantic Schemas
# ============================================================================

class ComplaintItem(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=5, max_length=160)
    description: str = Field(min_length=10, max_length=5000)

    model_config = {
        "extra": "forbid",  # Strictly rejects citizen PII or unapproved fields
    }

    @field_validator("title", "description", mode="before")
    @classmethod
    def validate_non_empty_text(cls, v: str) -> str:
        if not isinstance(v, str):
            raise ValueError("Field must be a string")
        stripped = v.strip()
        if not stripped:
            raise ValueError("Field cannot be empty or whitespace only")
        return stripped


class SimilarityBatchRequest(BaseModel):
    target: ComplaintItem
    candidates: list[ComplaintItem] = Field(min_length=1, max_length=10)

    model_config = {
        "extra": "forbid",  # Rejects PII or unexpected fields at root
    }


class ComparisonResult(BaseModel):
    candidateId: str
    similarityScore: float = Field(ge=0.0, le=1.0)
    semanticScore: float | None = Field(default=None, ge=0.0, le=1.0)
    lexicalScore: float = Field(ge=0.0, le=1.0)
    sharedKeywords: list[str]
    confidenceBand: Literal["LOW", "MEDIUM", "HIGH"]


class SimilarityBatchResponse(BaseModel):
    targetId: str
    comparisons: list[ComparisonResult]
    engine: str
    modelVersion: str
    processedAt: str


# ============================================================================
# Text Normalization & Lexical Similarity Helpers
# ============================================================================

def normalize_text(text: str) -> list[str]:
    """
    Normalizes input text by:
    1. Lowercasing and normalizing multi-word civic phrases.
    2. Extracting alphabetical word tokens.
    3. Mapping English and Hindi/Hinglish terms to canonical forms.
    4. Removing common English, Hindi, and generic filler stopwords.
    """
    cleaned = text.lower()
    for phrase, replacement in CIVIC_PHRASES:
        cleaned = cleaned.replace(phrase, replacement)
    raw_tokens = re.findall(r"[a-z]+", cleaned)
    tokens: list[str] = []
    for token in raw_tokens:
        canonical = CIVIC_SYNONYMS.get(token, token)
        if canonical not in STOPWORDS and len(canonical) > 2:
            tokens.append(canonical)
    return tokens


def get_character_trigrams(text: str) -> set[str]:
    """Generates character 3-grams for normalized text representation."""
    normalized = re.sub(r"\s+", " ", text.lower().strip())
    if len(normalized) < 3:
        return {normalized} if normalized else set()
    return {normalized[i:i + 3] for i in range(len(normalized) - 2)}


def compute_word_dice(tokens1: list[str], tokens2: list[str]) -> float:
    """Computes Sørensen-Dice coefficient between unique word tokens."""
    set1, set2 = set(tokens1), set(tokens2)
    total = len(set1) + len(set2)
    if total == 0:
        return 0.0
    intersection = set1 & set2
    return (2.0 * len(intersection)) / total


def compute_character_dice(trigrams1: set[str], trigrams2: set[str]) -> float:
    """Computes Sørensen-Dice coefficient between character 3-grams."""
    total = len(trigrams1) + len(trigrams2)
    if total == 0:
        return 0.0
    intersection = trigrams1 & trigrams2
    return (2.0 * len(intersection)) / total


def extract_shared_keywords(tokens1: list[str], tokens2: list[str]) -> list[str]:
    """Extracts deduplicated shared domain keywords between two token lists."""
    set2 = set(tokens2)
    seen: set[str] = set()
    shared: list[str] = []
    for token in tokens1:
        if token in set2 and token not in seen:
            seen.add(token)
            shared.append(token)
    return shared[:10]


def assign_confidence_band(score: float) -> Literal["LOW", "MEDIUM", "HIGH"]:
    """
    Assigns an advisory confidence band:
    - HIGH: >= 0.75
    - MEDIUM: 0.45 <= score < 0.75
    - LOW: < 0.45
    """
    if score >= 0.75:
        return "HIGH"
    if score >= 0.45:
        return "MEDIUM"
    return "LOW"


# ============================================================================
# Pluggable ONNX Model Session Loader
# ============================================================================

class ONNXModelHolder:
    """
    Manages optional ONNX sentence embedding model session.
    Approved model: sentence-transformers/all-MiniLM-L6-v2 (Apache 2.0 license).
    If the model file is not present or onnxruntime is uninstalled, gracefully reports unavailable.
    """
    def __init__(self) -> None:
        self.session = None
        self.tokenizer = None
        self.is_available = False
        self._initialize()

    def _initialize(self) -> None:
        model_path = os.environ.get("ONNX_MODEL_PATH", "/app/models/all-MiniLM-L6-v2.onnx")
        if not os.path.isfile(model_path):
            # Model file not present in local deployment
            self.is_available = False
            return

        try:
            import onnxruntime as ort  # type: ignore
            from tokenizers import Tokenizer  # type: ignore

            tokenizer_path = os.environ.get("ONNX_TOKENIZER_PATH", "/app/models/tokenizer.json")
            if not os.path.isfile(tokenizer_path):
                self.is_available = False
                return

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 2
            opts.inter_op_num_threads = 1
            self.session = ort.InferenceSession(model_path, opts)
            self.tokenizer = Tokenizer.from_file(tokenizer_path)
            self.is_available = True
        except Exception:
            self.session = None
            self.tokenizer = None
            self.is_available = False

    def compute_embedding(self, text: str) -> list[float] | None:
        if not self.is_available or self.session is None or self.tokenizer is None:
            return None

        try:
            import numpy as np  # type: ignore

            encoded = self.tokenizer.encode(text)
            input_ids = np.array([encoded.ids], dtype=np.int64)
            attention_mask = np.array([encoded.attention_mask], dtype=np.int64)

            inputs = {
                "input_ids": input_ids,
                "attention_mask": attention_mask,
            }

            outputs = self.session.run(None, inputs)
            # outputs[0] has shape [batch_size, seq_len, hidden_dim]
            last_hidden_state = outputs[0]

            # Mean pooling over attention mask
            mask_expanded = np.expand_dims(attention_mask, -1)
            sum_embeddings = np.sum(last_hidden_state * mask_expanded, axis=1)
            sum_mask = np.clip(mask_expanded.sum(axis=1), a_min=1e-9, a_max=None)
            mean_pooled = sum_embeddings / sum_mask

            # Normalize embedding
            norm = np.linalg.norm(mean_pooled, axis=1, keepdims=True)
            normalized = mean_pooled / np.clip(norm, a_min=1e-9, a_max=None)
            return normalized[0].tolist()
        except Exception:
            return None


# Global singleton instance
onnx_holder = ONNXModelHolder()


# ============================================================================
# Core Similarity Comparison Engine
# ============================================================================

def compare_pair(
    target_title: str,
    target_desc: str,
    candidate_title: str,
    candidate_desc: str,
) -> tuple[float, float | None, float, list[str]]:
    """
    Computes lexical and (optional) semantic similarity between target and candidate.
    Returns: (combined_score, semantic_score_or_none, lexical_score, shared_keywords)
    """
    target_combined = f"{target_title} {target_desc}".strip()
    candidate_combined = f"{candidate_title} {candidate_desc}".strip()

    # 1. Exact match check (identical text)
    if target_combined.lower() == candidate_combined.lower():
        tokens = normalize_text(target_combined)
        shared = extract_shared_keywords(tokens, tokens)
        semantic = 1.0 if onnx_holder.is_available else None
        return 1.0, semantic, 1.0, shared

    # 2. Tokenize and extract shared keywords
    t_tokens = normalize_text(target_combined)
    c_tokens = normalize_text(candidate_combined)
    shared_keywords = extract_shared_keywords(t_tokens, c_tokens)

    # 3. Compute lexical similarity (Word Dice + Character 3-Gram Dice on canonical text)
    word_dice = compute_word_dice(t_tokens, c_tokens)
    t_canonical = " ".join(t_tokens)
    c_canonical = " ".join(c_tokens)
    t_trigrams = get_character_trigrams(t_canonical)
    c_trigrams = get_character_trigrams(c_canonical)
    char_dice = compute_character_dice(t_trigrams, c_trigrams)

    raw_lexical = 0.60 * word_dice + 0.40 * char_dice
    # Ensure safe non-negative finite float
    lexical_score = max(0.0, min(1.0, raw_lexical))
    if not math.isfinite(lexical_score):
        lexical_score = 0.0

    # 4. Compute optional ONNX semantic similarity
    semantic_score: float | None = None
    if onnx_holder.is_available:
        t_emb = onnx_holder.compute_embedding(target_combined)
        c_emb = onnx_holder.compute_embedding(candidate_combined)
        if t_emb is not None and c_emb is not None:
            # Cosine similarity of normalized vectors
            dot = sum(a * b for a, b in zip(t_emb, c_emb))
            raw_semantic = max(0.0, min(1.0, dot))
            if math.isfinite(raw_semantic):
                semantic_score = round(raw_semantic, 4)

    # 5. Compute combined similarity score
    if semantic_score is not None:
        # Documented weighted combination: 70% semantic embedding + 30% lexical n-grams
        raw_combined = 0.70 * semantic_score + 0.30 * lexical_score
    else:
        # Fallback mode: lexical score is the combined score
        raw_combined = lexical_score

    combined_score = max(0.0, min(1.0, raw_combined))
    if not math.isfinite(combined_score):
        combined_score = 0.0

    return round(combined_score, 4), semantic_score, round(lexical_score, 4), shared_keywords


def compare_batch(request: SimilarityBatchRequest) -> SimilarityBatchResponse:
    """
    Executes comparison of 1 target complaint against 1 to 10 candidate complaints.
    Guarantees isolation: failure in one candidate comparison does not fail the batch.
    """
    target = request.target
    comparisons: list[ComparisonResult] = []

    for candidate in request.candidates:
        try:
            comb_score, sem_score, lex_score, shared = compare_pair(
                target_title=target.title,
                target_desc=target.description,
                candidate_title=candidate.title,
                candidate_desc=candidate.description,
            )
            band = assign_confidence_band(comb_score)
            comparisons.append(
                ComparisonResult(
                    candidateId=candidate.id,
                    similarityScore=comb_score,
                    semanticScore=sem_score,
                    lexicalScore=lex_score,
                    sharedKeywords=shared,
                    confidenceBand=band,
                )
            )
        except Exception:
            # Safe per-candidate fallback on unexpected error
            comparisons.append(
                ComparisonResult(
                    candidateId=candidate.id,
                    similarityScore=0.0,
                    semanticScore=None,
                    lexicalScore=0.0,
                    sharedKeywords=[],
                    confidenceBand="LOW",
                )
            )

    engine_name = ONNX_ENGINE_VERSION if onnx_holder.is_available else FALLBACK_ENGINE_VERSION

    return SimilarityBatchResponse(
        targetId=target.id,
        comparisons=comparisons,
        engine=engine_name,
        modelVersion=MODEL_VERSION,
        processedAt=datetime.now(timezone.utc).isoformat(),
    )
