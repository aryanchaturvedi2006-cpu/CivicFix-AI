import mongoose from 'mongoose';
import { ComplaintCategory, ComplaintStatus } from '../constants/status.js';
import { Role } from '../constants/roles.js';
import { env } from '../config/env.js';
import { ComplaintModel, DuplicateCandidateReviewStatus, DuplicateReviewStatus } from '../models/index.js';
import { AIClient, AISimilarityConfidenceBand } from './ai-client.service.js';
import { AuditService } from './audit.service.js';
import { calculateHaversineDistance } from '../utils/geo.util.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.util.js';

export interface DuplicateThresholds {
  radiusMeters: number;
  similarityThreshold: number;
  timeWindowDays: number;
  maxCandidates: number;
}

export interface DuplicateDetectionInput {
  title: string;
  description: string;
  category: ComplaintCategory;
  latitude?: number | null;
  longitude?: number | null;
}

export interface AdminDuplicateSuggestion {
  candidateId: string;
  trackingNumber: string;
  title: string;
  category: ComplaintCategory;
  description: string;
  status: ComplaintStatus;
  location: {
    latitude: number;
    longitude: number;
    address: string | null;
    wardNumber: string | null;
  };
  distanceMeters: number;
  similarityScore: number;
  semanticScore: number | null;
  lexicalScore: number;
  combinedScore: number;
  sharedKeywords: string[];
  confidenceBand: AISimilarityConfidenceBand;
  reviewStatus: DuplicateCandidateReviewStatus;
  createdAt: Date;
}

export interface CitizenDuplicateSuggestion {
  complaintId: string;
  trackingNumber: string;
  title: string;
  category: ComplaintCategory;
  status: ComplaintStatus;
  distanceMeters: number;
  similarityScore: number;
  confidenceBand: AISimilarityConfidenceBand;
  sharedKeywords: string[];
  createdAt: Date;
}

export interface DuplicateCheckResult {
  locationAvailable: boolean;
  hasPotentialDuplicates: boolean;
  warningMessage: string | null;
  thresholds: DuplicateThresholds;
  suggestions: AdminDuplicateSuggestion[];
  citizenSuggestions: CitizenDuplicateSuggestion[];
}

const LOCAL_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'have',
  'in', 'is', 'it', 'its', 'near', 'nearby', 'of', 'on', 'or', 'that', 'the',
  'this', 'to', 'was', 'were', 'with', 'please', 'help', 'issue', 'problem',
  'area', 'since', 'days', 'today', 'yesterday', 'residents', 'people', 'causing',
]);

const LOCAL_SYNONYMS: Record<string, string> = {
  kachra: 'garbage', kachda: 'garbage', kuda: 'garbage', kooda: 'garbage',
  trash: 'garbage', waste: 'garbage', rubbish: 'garbage', litter: 'garbage',
  dump: 'garbage', dustbin: 'bin', stink: 'smell', stinking: 'smell',
  sadak: 'road', rasta: 'road', asphalt: 'road', tarmac: 'road',
  gaddha: 'pothole', khadda: 'pothole', crater: 'pothole', potholes: 'pothole',
  pit: 'pothole', ditch: 'pothole', footpath: 'pavement', sidewalk: 'pavement',
  paani: 'water', pani: 'water', pipe: 'pipeline', pipes: 'pipeline',
  naali: 'drain', nali: 'drain', gutter: 'drain', sewer: 'drain',
  sewage: 'drain', drainage: 'drain', manhole: 'drain',
  blocked: 'clog', clogged: 'clog', blockage: 'clog', choked: 'clog',
  overflowing: 'overflow', streetlight: 'lamp', streetlights: 'lamp',
  light: 'lamp', lights: 'lamp', batti: 'lamp', pole: 'lamp', post: 'lamp',
  andhera: 'dark', darkness: 'dark', unlit: 'dark',
  toota: 'broken', tuta: 'broken', faulty: 'broken',
  kharab: 'damaged', damage: 'damaged', cracked: 'damaged',
  burst: 'leaking', leak: 'leaking', leaks: 'leaking', leakage: 'leaking',
};

export class DuplicateDetectionService {
  public static getDefaultThresholds(): DuplicateThresholds {
    return {
      radiusMeters: env.DUPLICATE_RADIUS_METERS,
      similarityThreshold: env.DUPLICATE_SIMILARITY_THRESHOLD,
      timeWindowDays: env.DUPLICATE_TIME_WINDOW_DAYS,
      maxCandidates: env.DUPLICATE_MAX_CANDIDATES,
    };
  }

  public static hasValidCoordinates(latitude?: number | null, longitude?: number | null): boolean {
    return (
      typeof latitude === 'number' &&
      typeof longitude === 'number' &&
      Number.isFinite(latitude) &&
      Number.isFinite(longitude) &&
      latitude >= -90 &&
      latitude <= 90 &&
      longitude >= -180 &&
      longitude <= 180
    );
  }

  /**
   * Computes category compatibility score in [0, 1].
   * Exact category match = 1.0, closely related (WATER_LEAKAGE <-> DRAINAGE) = 0.4,
   * OTHER = 0.25, unrelated categories = 0.0.
   */
  public static computeCategorySimilarity(
    categoryA: ComplaintCategory,
    categoryB: ComplaintCategory
  ): number {
    if (categoryA === categoryB) {
      return 1.0;
    }
    if (
      (categoryA === ComplaintCategory.WATER_LEAKAGE && categoryB === ComplaintCategory.DRAINAGE) ||
      (categoryA === ComplaintCategory.DRAINAGE && categoryB === ComplaintCategory.WATER_LEAKAGE)
    ) {
      return 0.4;
    }
    if (categoryA === ComplaintCategory.OTHER || categoryB === ComplaintCategory.OTHER) {
      return 0.25;
    }
    return 0.0;
  }

  /**
   * Weights existing complaint status so active/open complaints are prioritized,
   * resolved/verified complaints are down-weighted, and rejected complaints are excluded.
   */
  public static computeStatusWeight(status: ComplaintStatus): number {
    if (status === ComplaintStatus.REJECTED) {
      return 0.0;
    }
    if (status === ComplaintStatus.RESOLVED || status === ComplaintStatus.VERIFIED) {
      return 0.5;
    }
    return 1.0;
  }

  /**
   * Smooth geographic proximity decay within radiusMeters: 1.0 at 0m, 0.5 at radiusMeters.
   */
  public static computeGeoScore(distanceMeters: number, radiusMeters: number): number {
    if (radiusMeters <= 0 || distanceMeters > radiusMeters) {
      return 0.0;
    }
    const raw = 1.0 - 0.5 * (distanceMeters / radiusMeters);
    return Math.max(0, Math.min(1, Number(raw.toFixed(4))));
  }

  /**
   * Combines text similarity (55%), geographic proximity (25%), and category match (20%),
   * scaled by existing complaint status weight.
   */
  public static computeCombinedScore(params: {
    textSimilarity: number;
    distanceMeters: number;
    radiusMeters: number;
    categoryA: ComplaintCategory;
    categoryB: ComplaintCategory;
    candidateStatus: ComplaintStatus;
  }): number {
    const statusWeight = this.computeStatusWeight(params.candidateStatus);
    if (statusWeight === 0) {
      return 0;
    }
    const geoScore = this.computeGeoScore(params.distanceMeters, params.radiusMeters);
    const categoryScore = this.computeCategorySimilarity(params.categoryA, params.categoryB);
    if (categoryScore === 0) {
      return 0;
    }
    const raw = statusWeight * (0.55 * params.textSimilarity + 0.25 * geoScore + 0.20 * categoryScore);
    return Math.max(0, Math.min(1, Number(raw.toFixed(4))));
  }

  public static toCitizenSafeSuggestion(suggestion: AdminDuplicateSuggestion): CitizenDuplicateSuggestion {
    return {
      complaintId: suggestion.candidateId,
      trackingNumber: suggestion.trackingNumber,
      title: suggestion.title,
      category: suggestion.category,
      status: suggestion.status,
      distanceMeters: suggestion.distanceMeters,
      similarityScore: suggestion.similarityScore,
      confidenceBand: suggestion.confidenceBand,
      sharedKeywords: suggestion.sharedKeywords,
      createdAt: suggestion.createdAt,
    };
  }

  /**
   * Lightweight local lexical fallback used only when the Python AI microservice is unavailable.
   */
  public static computeLocalLexicalSimilarity(
    target: { title: string; description: string },
    candidate: { title: string; description: string }
  ): {
    similarityScore: number;
    lexicalScore: number;
    sharedKeywords: string[];
    confidenceBand: AISimilarityConfidenceBand;
  } {
    const tokenize = (text: string): string[] => {
      const cleaned = text
        .toLowerCase()
        .replace(/not working|out of order|stopped working/g, 'broken')
        .replace(/street lights?|lamp post|light pole/g, 'lamp')
        .replace(/pot holes?/g, 'pothole');
      const raw = cleaned.match(/[a-z]+/g) || [];
      const out: string[] = [];
      for (const t of raw) {
        const canonical = LOCAL_SYNONYMS[t] || t;
        if (!LOCAL_STOPWORDS.has(canonical) && canonical.length > 2) {
          out.push(canonical);
        }
      }
      return out;
    };

    const tTokens = tokenize(`${target.title} ${target.description}`);
    const cTokens = tokenize(`${candidate.title} ${candidate.description}`);
    const tSet = new Set(tTokens);
    const cSet = new Set(cTokens);
    const shared = Array.from(tSet).filter((t) => cSet.has(t)).slice(0, 10);

    const wordTotal = tSet.size + cSet.size;
    const wordDice = wordTotal === 0 ? 0 : (2 * shared.length) / wordTotal;

    const trigrams = (s: string): Set<string> => {
      const norm = s.toLowerCase().replace(/\s+/g, ' ').trim();
      if (norm.length < 3) return norm ? new Set([norm]) : new Set();
      const set = new Set<string>();
      for (let i = 0; i <= norm.length - 3; i++) {
        set.add(norm.slice(i, i + 3));
      }
      return set;
    };
    const tTri = trigrams(tTokens.join(' '));
    const cTri = trigrams(cTokens.join(' '));
    let triOverlap = 0;
    for (const g of tTri) {
      if (cTri.has(g)) triOverlap++;
    }
    const triTotal = tTri.size + cTri.size;
    const charDice = triTotal === 0 ? 0 : (2 * triOverlap) / triTotal;

    const score = Math.max(0, Math.min(1, Number((0.6 * wordDice + 0.4 * charDice).toFixed(4))));
    const confidenceBand: AISimilarityConfidenceBand =
      score >= 0.75 ? 'HIGH' : score >= 0.45 ? 'MEDIUM' : 'LOW';

    return {
      similarityScore: score,
      lexicalScore: score,
      sharedKeywords: shared,
      confidenceBand,
    };
  }

  /**
   * Evaluates a complaint input against existing nearby complaints using:
   * 1. Geographic proximity (Haversine distance within configurable radius)
   * 2. Category compatibility
   * 3. AI text similarity (with local lexical fallback)
   * 4. Existing complaint status
   *
   * Never mutates or blocks complaint submission. Handles missing coordinates gracefully.
   */
  public static async detectDuplicates(
    input: DuplicateDetectionInput,
    options?: {
      excludeComplaintId?: string;
      radiusMeters?: number;
      similarityThreshold?: number;
      timeWindowDays?: number;
      maxCandidates?: number;
    }
  ): Promise<DuplicateCheckResult> {
    const defaults = this.getDefaultThresholds();
    const thresholds: DuplicateThresholds = {
      radiusMeters: options?.radiusMeters ?? defaults.radiusMeters,
      similarityThreshold: options?.similarityThreshold ?? defaults.similarityThreshold,
      timeWindowDays: options?.timeWindowDays ?? defaults.timeWindowDays,
      maxCandidates: options?.maxCandidates ?? defaults.maxCandidates,
    };

    if (!this.hasValidCoordinates(input.latitude, input.longitude)) {
      return {
        locationAvailable: false,
        hasPotentialDuplicates: false,
        warningMessage: null,
        thresholds,
        suggestions: [],
        citizenSuggestions: [],
      };
    }

    const lat = input.latitude as number;
    const lng = input.longitude as number;

    if (!ComplaintModel || typeof ComplaintModel.find !== 'function') {
      return {
        locationAvailable: true,
        hasPotentialDuplicates: false,
        warningMessage: null,
        thresholds,
        suggestions: [],
        citizenSuggestions: [],
      };
    }

    const timeWindowStart = new Date(Date.now() - thresholds.timeWindowDays * 24 * 60 * 60 * 1000);
    const compatibleCategories = this.getCompatibleCategories(input.category);

    const filter: any = {
      category: { $in: compatibleCategories },
      status: { $nin: [ComplaintStatus.REJECTED] },
      createdAt: { $gte: timeWindowStart },
      location: {
        $geoWithin: {
          $centerSphere: [[lng, lat], thresholds.radiusMeters / 6371000],
        },
      },
    };

    if (options?.excludeComplaintId) {
      filter._id = {
        $ne: mongoose.Types.ObjectId.isValid(options.excludeComplaintId)
          ? new mongoose.Types.ObjectId(options.excludeComplaintId)
          : options.excludeComplaintId,
      };
    }

    const findResult = ComplaintModel.find(filter);
    if (!findResult) {
      return {
        locationAvailable: true,
        hasPotentialDuplicates: false,
        warningMessage: null,
        thresholds,
        suggestions: [],
        citizenSuggestions: [],
      };
    }
    const query = typeof (findResult as any).sort === 'function' ? (findResult as any).sort({ createdAt: -1 }) : findResult;
    const rawCandidates = typeof (query as any).limit === 'function' ? await (query as any).limit(20) : await query;

    if (!Array.isArray(rawCandidates) || rawCandidates.length === 0) {
      return {
        locationAvailable: true,
        hasPotentialDuplicates: false,
        warningMessage: null,
        thresholds,
        suggestions: [],
        citizenSuggestions: [],
      };
    }

    const seenIds = new Set<string>();
    const geoFiltered: Array<{ doc: any; distanceMeters: number }> = [];

    for (const candidate of rawCandidates) {
      if (options?.excludeComplaintId && candidate._id.toString() === options.excludeComplaintId.toString()) {
        continue;
      }

      let targetDoc = candidate;
      if (candidate.isDuplicate && candidate.primaryComplaintId) {
        const rootPrimary = await ComplaintModel.findById(candidate.primaryComplaintId);
        if (!rootPrimary || rootPrimary.isDuplicate || rootPrimary.status === ComplaintStatus.REJECTED) {
          continue;
        }
        if (options?.excludeComplaintId && rootPrimary._id.toString() === options.excludeComplaintId.toString()) {
          continue;
        }
        targetDoc = rootPrimary;
      }

      if (!this.hasValidCoordinates(targetDoc.latitude, targetDoc.longitude)) {
        continue;
      }

      const distanceMeters = calculateHaversineDistance(lat, lng, targetDoc.latitude, targetDoc.longitude);
      if (distanceMeters > thresholds.radiusMeters) {
        continue;
      }

      const idStr = targetDoc._id.toString();
      if (seenIds.has(idStr)) {
        continue;
      }
      seenIds.add(idStr);
      geoFiltered.push({ doc: targetDoc, distanceMeters: Number(distanceMeters.toFixed(2)) });

      if (geoFiltered.length >= Math.min(10, thresholds.maxCandidates * 2)) {
        break;
      }
    }

    if (geoFiltered.length === 0) {
      return {
        locationAvailable: true,
        hasPotentialDuplicates: false,
        warningMessage: null,
        thresholds,
        suggestions: [],
        citizenSuggestions: [],
      };
    }

    const aiRequestTargetId = options?.excludeComplaintId || new mongoose.Types.ObjectId().toString();
    const comparisonsMap = new Map<
      string,
      {
        similarityScore: number;
        semanticScore: number | null;
        lexicalScore: number;
        sharedKeywords: string[];
        confidenceBand: AISimilarityConfidenceBand;
      }
    >();

    try {
      const simResponse = await AIClient.compareSimilarity({
        target: {
          id: aiRequestTargetId,
          title: input.title.trim(),
          description: input.description.trim(),
        },
        candidates: geoFiltered.slice(0, 10).map((item) => ({
          id: item.doc._id.toString(),
          title: item.doc.title,
          description: item.doc.description,
        })),
      });

      for (const comp of simResponse.comparisons) {
        comparisonsMap.set(comp.candidateId, {
          similarityScore: comp.similarityScore,
          semanticScore: comp.semanticScore,
          lexicalScore: comp.lexicalScore,
          sharedKeywords: comp.sharedKeywords,
          confidenceBand: comp.confidenceBand,
        });
      }
    } catch (err) {
      logger.warn('AI similarity service unavailable during duplicate check; falling back to local lexical matcher', {
        error: (err as Error).message,
      });
      for (const item of geoFiltered) {
        const local = this.computeLocalLexicalSimilarity(
          { title: input.title, description: input.description },
          { title: item.doc.title, description: item.doc.description }
        );
        comparisonsMap.set(item.doc._id.toString(), {
          similarityScore: local.similarityScore,
          semanticScore: null,
          lexicalScore: local.lexicalScore,
          sharedKeywords: local.sharedKeywords,
          confidenceBand: local.confidenceBand,
        });
      }
    }

    const suggestions: AdminDuplicateSuggestion[] = [];
    for (const item of geoFiltered) {
      const idStr = item.doc._id.toString();
      const sim = comparisonsMap.get(idStr);
      if (!sim) continue;

      const combinedScore = this.computeCombinedScore({
        textSimilarity: sim.similarityScore,
        distanceMeters: item.distanceMeters,
        radiusMeters: thresholds.radiusMeters,
        categoryA: input.category,
        categoryB: item.doc.category,
        candidateStatus: item.doc.status,
      });

      // Require both text similarity and multi-factor combined score to meet threshold
      if (sim.similarityScore < thresholds.similarityThreshold || combinedScore < thresholds.similarityThreshold) {
        continue;
      }

      suggestions.push({
        candidateId: idStr,
        trackingNumber: item.doc.trackingNumber,
        title: item.doc.title,
        category: item.doc.category,
        description: item.doc.description,
        status: item.doc.status,
        location: {
          latitude: item.doc.latitude,
          longitude: item.doc.longitude,
          address: item.doc.address ?? null,
          wardNumber: item.doc.wardNumber ?? null,
        },
        distanceMeters: item.distanceMeters,
        similarityScore: sim.similarityScore,
        semanticScore: sim.semanticScore,
        lexicalScore: sim.lexicalScore,
        combinedScore,
        sharedKeywords: sim.sharedKeywords,
        confidenceBand: sim.confidenceBand,
        reviewStatus: 'PENDING',
        createdAt: item.doc.createdAt instanceof Date ? item.doc.createdAt : new Date(item.doc.createdAt),
      });
    }

    suggestions.sort((a, b) => b.combinedScore - a.combinedScore);
    const trimmed = suggestions.slice(0, thresholds.maxCandidates);
    const hasPotentialDuplicates = trimmed.length > 0;

    return {
      locationAvailable: true,
      hasPotentialDuplicates,
      warningMessage: hasPotentialDuplicates
        ? 'Similar complaint(s) have already been reported near this location. You may still submit your complaint if this is a separate issue.'
        : null,
      thresholds,
      suggestions: trimmed,
      citizenSuggestions: trimmed.map((s) => this.toCitizenSafeSuggestion(s)),
    };
  }

  private static getCompatibleCategories(category: ComplaintCategory): ComplaintCategory[] {
    if (category === ComplaintCategory.WATER_LEAKAGE) {
      return [ComplaintCategory.WATER_LEAKAGE, ComplaintCategory.DRAINAGE, ComplaintCategory.OTHER];
    }
    if (category === ComplaintCategory.DRAINAGE) {
      return [ComplaintCategory.DRAINAGE, ComplaintCategory.WATER_LEAKAGE, ComplaintCategory.OTHER];
    }
    if (category === ComplaintCategory.OTHER) {
      return Object.values(ComplaintCategory);
    }
    return [category, ComplaintCategory.OTHER];
  }

  /**
   * Returns duplicate inspection details for a specific complaint.
   * Citizens see only privacy-safe suggestions on their own complaint.
   * Admins/Authorities see full suspected related complaint details.
   */
  public static async getDuplicateDetailsForComplaint(
    complaintId: string,
    actor: { id: string; role: Role; departmentId?: string | null }
  ) {
    const complaint = await ComplaintModel.findById(complaintId).lean();
    if (!complaint) {
      throw new NotFoundError(`Complaint with ID '${complaintId}' not found`, 'COMPLAINT_NOT_FOUND');
    }

    if (actor.role === Role.CITIZEN) {
      if (complaint.citizenId.toString() !== actor.id.toString()) {
        throw new ForbiddenError('Access denied. You do not own this complaint.');
      }
    } else if (actor.role === Role.AUTHORITY) {
      if (
        !complaint.departmentId ||
        !actor.departmentId ||
        complaint.departmentId.toString() !== actor.departmentId.toString()
      ) {
        throw new ForbiddenError(
          'Access denied. You can only inspect duplicate suggestions for complaints in your assigned department.',
          'FORBIDDEN'
        );
      }
    } else if (actor.role !== Role.ADMIN) {
      throw new ForbiddenError(
        'Access denied. Your role is not authorized to inspect duplicate suggestions.',
        'FORBIDDEN'
      );
    }

    const storedCandidates = Array.isArray(complaint.ai?.candidateSimilarities)
      ? complaint.ai.candidateSimilarities
      : [];

    const candidateIds = storedCandidates.map((c: any) => c.candidateId);
    const relatedDocs =
      candidateIds.length > 0
        ? await ComplaintModel.find({ _id: { $in: candidateIds } })
            .select(
              'trackingNumber title category description status latitude longitude address wardNumber createdAt'
            )
            .lean()
        : [];

    const docMap = new Map<string, any>();
    for (const d of relatedDocs) {
      docMap.set(d._id.toString(), d);
    }

    const fullSuggestions: AdminDuplicateSuggestion[] = [];
    for (const cs of storedCandidates) {
      const cId = cs.candidateId.toString();
      const doc = docMap.get(cId);
      if (!doc) continue;

      const dist =
        typeof cs.distanceMeters === 'number'
          ? cs.distanceMeters
          : this.hasValidCoordinates(complaint.latitude, complaint.longitude) &&
              this.hasValidCoordinates(doc.latitude, doc.longitude)
            ? Number(calculateHaversineDistance(complaint.latitude, complaint.longitude, doc.latitude, doc.longitude).toFixed(2))
            : 0;

      fullSuggestions.push({
        candidateId: cId,
        trackingNumber: doc.trackingNumber,
        title: doc.title,
        category: doc.category,
        description: doc.description,
        status: doc.status,
        location: {
          latitude: doc.latitude,
          longitude: doc.longitude,
          address: doc.address ?? null,
          wardNumber: doc.wardNumber ?? null,
        },
        distanceMeters: dist,
        similarityScore: cs.similarityScore,
        semanticScore: cs.semanticScore ?? null,
        lexicalScore: cs.lexicalScore,
        combinedScore: cs.combinedScore ?? cs.similarityScore,
        sharedKeywords: cs.sharedKeywords || [],
        confidenceBand: cs.confidenceBand || 'LOW',
        reviewStatus: cs.reviewStatus || 'PENDING',
        createdAt: doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
      });
    }

    const hasPendingWarning =
      complaint.duplicateReviewStatus === 'PENDING_REVIEW' ||
      fullSuggestions.some((s) => s.reviewStatus === 'PENDING' && s.similarityScore >= env.DUPLICATE_SIMILARITY_THRESHOLD);

    if (actor.role === Role.CITIZEN) {
      // Dismissed suggestions must never reappear in citizen-facing results
      const citizenVisibleSuggestions =
        complaint.duplicateReviewStatus === 'DISMISSED'
          ? []
          : fullSuggestions.filter((s) => s.reviewStatus !== 'DISMISSED');

      const citizenHasPendingWarning =
        citizenVisibleSuggestions.length > 0 &&
        (complaint.duplicateReviewStatus === 'PENDING_REVIEW' ||
          citizenVisibleSuggestions.some(
            (s) => s.reviewStatus === 'PENDING' && s.similarityScore >= env.DUPLICATE_SIMILARITY_THRESHOLD
          ));

      return {
        complaintId: complaint._id.toString(),
        trackingNumber: complaint.trackingNumber,
        isDuplicate: Boolean(complaint.isDuplicate),
        duplicateReviewStatus: (complaint.duplicateReviewStatus || 'NONE') as DuplicateReviewStatus,
        hasDuplicateWarning: citizenHasPendingWarning,
        suggestions: citizenVisibleSuggestions.map((s) => this.toCitizenSafeSuggestion(s)),
      };
    }

    return {
      complaintId: complaint._id.toString(),
      trackingNumber: complaint.trackingNumber,
      title: complaint.title,
      category: complaint.category,
      status: complaint.status,
      isDuplicate: Boolean(complaint.isDuplicate),
      primaryComplaintId: complaint.primaryComplaintId ? complaint.primaryComplaintId.toString() : null,
      duplicateReviewStatus: (complaint.duplicateReviewStatus || 'NONE') as DuplicateReviewStatus,
      hasDuplicateWarning: hasPendingWarning,
      suggestions: fullSuggestions,
    };
  }

  /**
   * Lists complaints with pending duplicate suggestions for the Admin / Authority dashboard.
   */
  public static async listPendingDuplicateReviews(
    actor: { role: Role; departmentId?: string | null },
    pagination: { page?: number; limit?: number }
  ) {
    const page = Math.max(1, pagination.page ?? 1);
    const limit = Math.min(50, Math.max(1, pagination.limit ?? 20));
    const skip = (page - 1) * limit;

    const filter: any = {
      duplicateReviewStatus: 'PENDING_REVIEW',
      isDuplicate: false,
      status: { $nin: [ComplaintStatus.REJECTED] },
    };

    if (actor.role !== Role.ADMIN && actor.role !== Role.AUTHORITY) {
      throw new ForbiddenError('Access denied. Insufficient permissions to list pending duplicate reviews.', 'FORBIDDEN');
    }

    if (actor.role === Role.AUTHORITY) {
      if (!actor.departmentId) {
        throw new ForbiddenError('Authority account is not assigned to any department.', 'FORBIDDEN');
      }
      filter.departmentId = new mongoose.Types.ObjectId(actor.departmentId);
    }

    const [complaints, total] = await Promise.all([
      ComplaintModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ComplaintModel.countDocuments(filter),
    ]);

    const candidateIds = new Set<string>();
    for (const c of complaints) {
      for (const cs of c.ai?.candidateSimilarities || []) {
        candidateIds.add(cs.candidateId.toString());
      }
    }

    const relatedDocs =
      candidateIds.size > 0
        ? await ComplaintModel.find({
            _id: { $in: Array.from(candidateIds).map((id) => new mongoose.Types.ObjectId(id)) },
          })
            .select(
              'trackingNumber title category description status latitude longitude address wardNumber createdAt'
            )
            .lean()
        : [];

    const docMap = new Map<string, any>();
    for (const d of relatedDocs) {
      docMap.set(d._id.toString(), d);
    }

    const items = complaints.map((c: any) => {
      const related: AdminDuplicateSuggestion[] = [];
      for (const cs of c.ai?.candidateSimilarities || []) {
        const doc = docMap.get(cs.candidateId.toString());
        if (!doc) continue;
        const dist =
          typeof cs.distanceMeters === 'number'
            ? cs.distanceMeters
            : Number(calculateHaversineDistance(c.latitude, c.longitude, doc.latitude, doc.longitude).toFixed(2));
        related.push({
          candidateId: doc._id.toString(),
          trackingNumber: doc.trackingNumber,
          title: doc.title,
          category: doc.category,
          description: doc.description,
          status: doc.status,
          location: {
            latitude: doc.latitude,
            longitude: doc.longitude,
            address: doc.address ?? null,
            wardNumber: doc.wardNumber ?? null,
          },
          distanceMeters: dist,
          similarityScore: cs.similarityScore,
          semanticScore: cs.semanticScore ?? null,
          lexicalScore: cs.lexicalScore,
          combinedScore: cs.combinedScore ?? cs.similarityScore,
          sharedKeywords: cs.sharedKeywords || [],
          confidenceBand: cs.confidenceBand || 'LOW',
          reviewStatus: cs.reviewStatus || 'PENDING',
          createdAt: doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
        });
      }

      return {
        complaintId: c._id.toString(),
        trackingNumber: c.trackingNumber,
        title: c.title,
        category: c.category,
        description: c.description,
        status: c.status,
        location: {
          latitude: c.latitude,
          longitude: c.longitude,
          address: c.address ?? null,
          wardNumber: c.wardNumber ?? null,
        },
        duplicateReviewStatus: c.duplicateReviewStatus,
        createdAt: c.createdAt,
        suspectedRelatedComplaints: related,
      };
    });

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  private static validateDismissState(
    complaint: any,
    complaintId: string,
    normalizedCandidateId: string | undefined,
    actor: { role: Role; departmentId?: string | null }
  ) {
    if (!complaint) {
      throw new NotFoundError(`Complaint with ID '${complaintId}' not found`, 'COMPLAINT_NOT_FOUND');
    }

    if (actor.role === Role.AUTHORITY) {
      if (
        !complaint.departmentId ||
        !actor.departmentId ||
        complaint.departmentId.toString() !== actor.departmentId.toString()
      ) {
        throw new ForbiddenError(
          'Access denied. You can only dismiss duplicate suggestions for complaints in your assigned department.',
          'FORBIDDEN'
        );
      }
    }

    if (complaint.isDuplicate || complaint.duplicateReviewStatus === 'CONFIRMED_DUPLICATE') {
      throw new ConflictError(
        'Cannot dismiss suggestions on a complaint already confirmed as a duplicate.',
        'ALREADY_CONFIRMED_DUPLICATE'
      );
    }

    const candidates = complaint.ai?.candidateSimilarities || [];

    if (normalizedCandidateId !== undefined) {
      const target = candidates.find((c: any) => c.candidateId.toString() === normalizedCandidateId);
      if (!target) {
        throw new NotFoundError(
          `Candidate suggestion '${normalizedCandidateId}' not found on complaint '${complaintId}'`,
          'CANDIDATE_NOT_FOUND'
        );
      }
      if (target.reviewStatus === 'DISMISSED') {
        throw new ConflictError(
          `Candidate suggestion '${normalizedCandidateId}' has already been dismissed.`,
          'ALREADY_DISMISSED'
        );
      }
      if (target.reviewStatus === 'CONFIRMED') {
        throw new ConflictError(
          'Cannot dismiss a candidate suggestion that has already been confirmed.',
          'ALREADY_CONFIRMED_DUPLICATE'
        );
      }
    } else {
      if (candidates.length === 0) {
        throw new ValidationError(
          'This complaint has no duplicate candidate suggestions to dismiss.',
          'NO_DUPLICATE_SUGGESTIONS'
        );
      }
      const pendingCandidates = candidates.filter((cs: any) => (cs.reviewStatus || 'PENDING') === 'PENDING');
      if (complaint.duplicateReviewStatus === 'DISMISSED' || pendingCandidates.length === 0) {
        throw new ConflictError(
          'Duplicate suggestions on this complaint have already been dismissed.',
          'ALREADY_DISMISSED'
        );
      }
    }
  }

  /**
   * Allows Admin or Authority to reject/dismiss duplicate suggestion(s) on a complaint.
   * Uses atomic conditional updates so concurrent dismissals never overwrite each other,
   * never overwrite confirmed duplicates, and never emit duplicate audit logs.
   */
  public static async dismissDuplicateSuggestions(
    complaintId: string,
    input: { candidateId?: string; reason?: string },
    actor: { id: string; role: Role; departmentId?: string | null }
  ) {
    if (actor.role !== Role.ADMIN && actor.role !== Role.AUTHORITY) {
      throw new ForbiddenError(
        'Access denied. Only administrators or department authorities can dismiss duplicate suggestions.',
        'FORBIDDEN'
      );
    }

    let normalizedCandidateId: string | undefined;
    if (input.candidateId !== undefined) {
      normalizedCandidateId = input.candidateId.trim();
      if (!normalizedCandidateId) {
        throw new ValidationError('Candidate ID cannot be empty', 'INVALID_CANDIDATE_ID');
      }
    }

    const existing = await ComplaintModel.findById(complaintId);
    this.validateDismissState(existing, complaintId, normalizedCandidateId, actor);

    const now = new Date();
    const actorObjId = mongoose.Types.ObjectId.isValid(actor.id) ? new mongoose.Types.ObjectId(actor.id) : null;
    const normalizedReason = input.reason?.trim() || null;

    let resultDoc: any = null;

    if (normalizedCandidateId !== undefined) {
      const candidateObjId = mongoose.Types.ObjectId.isValid(normalizedCandidateId)
        ? new mongoose.Types.ObjectId(normalizedCandidateId)
        : normalizedCandidateId;

      const dismissal = await ComplaintModel.updateOne(
        {
          _id: complaintId,
          isDuplicate: { $ne: true },
          duplicateReviewStatus: { $ne: 'CONFIRMED_DUPLICATE' },
          'ai.candidateSimilarities': {
            $elemMatch: {
              candidateId: candidateObjId,
              reviewStatus: { $nin: ['DISMISSED', 'CONFIRMED'] },
            },
          },
        },
        {
          $set: {
            'ai.candidateSimilarities.$[elem].reviewStatus': 'DISMISSED',
            'ai.candidateSimilarities.$[elem].reviewedById': actorObjId,
            'ai.candidateSimilarities.$[elem].reviewedAt': now,
            'ai.candidateSimilarities.$[elem].reviewNotes': normalizedReason,
          },
        },
        {
          arrayFilters: [
            {
              'elem.candidateId': candidateObjId,
              'elem.reviewStatus': { $nin: ['DISMISSED', 'CONFIRMED'] },
            },
          ],
        }
      );

      if (dismissal.modifiedCount !== 1) {
        const latest = await ComplaintModel.findById(complaintId);
        this.validateDismissState(latest, complaintId, normalizedCandidateId, actor);
        throw new ConflictError(
          'Complaint state changed concurrently during duplicate dismissal. Please retry.',
          'CONCURRENT_DISMISS_MODIFICATION'
        );
      }

      const updated = await ComplaintModel.findById(complaintId);
      if (!updated) {
        throw new NotFoundError(`Complaint with ID '${complaintId}' not found`, 'COMPLAINT_NOT_FOUND');
      }

      resultDoc = updated;

      const stillPending = (updated.ai?.candidateSimilarities || []).some(
        (c: any) => (c.reviewStatus || 'PENDING') === 'PENDING'
      );

      if (!stillPending) {
        const finalized = await ComplaintModel.updateOne(
          {
            _id: complaintId,
            isDuplicate: { $ne: true },
            duplicateReviewStatus: { $nin: ['DISMISSED', 'CONFIRMED_DUPLICATE'] },
            'ai.candidateSimilarities': {
              $not: { $elemMatch: { reviewStatus: { $nin: ['DISMISSED', 'CONFIRMED'] } } },
            },
          },
          {
            $set: {
              duplicateReviewStatus: 'DISMISSED',
              duplicateReviewedById: actorObjId,
              duplicateReviewedAt: now,
              duplicateReviewNotes: normalizedReason || 'Duplicate suggestion dismissed by reviewer',
            },
          }
        );

        const latestAfter = await ComplaintModel.findById(complaintId);
        if (!latestAfter) {
          throw new NotFoundError(`Complaint with ID '${complaintId}' not found`, 'COMPLAINT_NOT_FOUND');
        }
        if (
          finalized.modifiedCount !== 1 &&
          latestAfter.duplicateReviewStatus !== 'DISMISSED' &&
          latestAfter.duplicateReviewStatus !== 'CONFIRMED_DUPLICATE' &&
          !latestAfter.isDuplicate
        ) {
          logger.warn('Duplicate candidates were dismissed but the aggregate review status was not finalized', {
            complaintId,
          });
        }
        resultDoc = latestAfter;
      }
    } else {
      const dismissal = await ComplaintModel.updateOne(
        {
          _id: complaintId,
          isDuplicate: { $ne: true },
          duplicateReviewStatus: { $nin: ['DISMISSED', 'CONFIRMED_DUPLICATE'] },
          'ai.candidateSimilarities': {
            $elemMatch: {
              reviewStatus: { $nin: ['DISMISSED', 'CONFIRMED'] },
            },
          },
        },
        {
          $set: {
            'ai.candidateSimilarities.$[elem].reviewStatus': 'DISMISSED',
            'ai.candidateSimilarities.$[elem].reviewedById': actorObjId,
            'ai.candidateSimilarities.$[elem].reviewedAt': now,
            'ai.candidateSimilarities.$[elem].reviewNotes': normalizedReason,
            duplicateReviewStatus: 'DISMISSED',
            duplicateReviewedById: actorObjId,
            duplicateReviewedAt: now,
            duplicateReviewNotes: normalizedReason || 'Duplicate suggestion dismissed by reviewer',
          },
        },
        {
          arrayFilters: [
            {
              'elem.reviewStatus': { $nin: ['DISMISSED', 'CONFIRMED'] },
            },
          ],
        }
      );

      if (dismissal.modifiedCount !== 1) {
        const latest = await ComplaintModel.findById(complaintId);
        this.validateDismissState(latest, complaintId, undefined, actor);
        throw new ConflictError(
          'Complaint state changed concurrently during duplicate dismissal. Please retry.',
          'CONCURRENT_DISMISS_MODIFICATION'
        );
      }

      const updated = await ComplaintModel.findById(complaintId);
      if (!updated) {
        throw new NotFoundError(`Complaint with ID '${complaintId}' not found`, 'COMPLAINT_NOT_FOUND');
      }

      resultDoc = updated;
    }

    try {
      await AuditService.log({
        userId: actor.id,
        action: 'DUPLICATE_SUGGESTION_DISMISSED',
        entity: 'Complaint',
        entityId: resultDoc._id.toString(),
        newValues: {
          candidateId: normalizedCandidateId || 'ALL',
          reason: normalizedReason,
          duplicateReviewStatus: resultDoc.duplicateReviewStatus,
          actorRole: actor.role,
        },
      });
    } catch (auditErr) {
      logger.warn('Failed to write audit log for duplicate dismissal', {
        complaintId: resultDoc._id.toString(),
        error: (auditErr as Error).message,
      });
    }

    return {
      complaintId: resultDoc._id.toString(),
      trackingNumber: resultDoc.trackingNumber,
      isDuplicate: resultDoc.isDuplicate,
      duplicateReviewStatus: resultDoc.duplicateReviewStatus,
      reviewedAt: now,
    };
  }
}
