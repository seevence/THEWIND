export { validateNormalizedJobV1 } from "./validate.ts";
export type { ValidationIssueV1, ValidationResultV1 } from "./validate.ts";

export {
  METRIC_SPECS_V1,
  computeCareerMetrics,
  computeJobFamilyShareMetrics,
  computeObservedNewJobsMetric,
  computePolicyJobSharedThemesMetric,
  computeSharedThemes,
  computeSkillDemandShareMetrics,
  computeStudentFriendlyShareMetric,
} from "./metrics.ts";
export type {
  CareerMetricsInputV1,
  CareerMetricsResultV1,
  MetricComputeOptionsV1,
  MetricJobInputV1,
  ObservationSnapshotV1,
} from "./metrics.ts";

export {
  SKILL_ALIASES,
  SKILL_DICTIONARY_VERSION,
  SKILL_LABELS,
  THEME_DICTIONARY_VERSION,
  THEME_LABELS,
} from "./dictionaries.ts";

export {
  isCurrentNormalizerVersion,
  LLM_NORMALIZER_VERSION_PREFIX,
  NORMALIZER_VERSION,
  normalizeRawJob,
  normalizeRawJobs,
  resolveDegree,
  resolveEmploymentType,
  resolveExperience,
  resolveLocations,
  resolveRoleFamily,
  resolveSkills,
  resolveStudentFriendly,
} from "./normalize.ts";
export type { ExperienceRequirementV1, NormalizeResultV1, SkillMatchV1 } from "./normalize.ts";

export {
  canonicalizeJobUrl,
  computeContentHash,
  computeJobKey,
  dedupeNormalizedJobs,
  groupNearDuplicateJobs,
  sha256Hex,
} from "./dedupe.ts";
export type {
  ContentHashInputV1,
  DedupeResultV1,
  NearDuplicateGroupV1,
} from "./dedupe.ts";
export { inspectMetricSample } from "./quality.ts";
export type {
  DedupeSummaryV1,
  FieldCoverageV1,
  QualityJobInputV1,
  SampleInspectionOptionsV1,
  SampleInspectionV1,
  SkillCoverageV1,
} from "./quality.ts";

export {
  INDUSTRY_CHAINS,
  INDUSTRY_CHAIN_DICTIONARY_VERSION,
  industryChainsForRoleFamily,
  matchIndustryChain,
  matchJobChainNodes,
} from "./industry-chains.ts";
export type {
  IndustryChainId,
  IndustryChainMatchV1,
  IndustryChainNodeV1,
  IndustryChainV1,
  JobChainNodeMatchV1,
} from "./industry-chains.ts";

export {
  INDUSTRY_VOCABULARY,
  INDUSTRY_VOCABULARY_VERSION,
  formatIndustryVocabularyForPrompt,
  normalizeIndustryTerm,
  resolveIndustryVocabulary,
} from "./industry-vocabulary.ts";
export type {
  IndustryVocabularyEntryV1,
  IndustryVocabularyMatchV1,
} from "./industry-vocabulary.ts";

export {
  OCCUPATION_VOCABULARY,
  OCCUPATION_VOCABULARY_VERSION,
  formatOccupationVocabularyForPrompt,
  resolveOccupationVocabulary,
} from "./occupation-vocabulary.ts";
export type {
  OccupationVocabularyEntryV1,
  OccupationVocabularyMatchV1,
} from "./occupation-vocabulary.ts";

export {
  POLICY_JOB_MATCH_CONFIRM_THRESHOLD,
  POLICY_JOB_MATCH_REVIEW_THRESHOLD,
  POLICY_JOB_MATCH_TIME_WINDOW_DAYS,
  POLICY_JOB_MATCH_VERSION,
  POLICY_JOB_MATCH_WEIGHTS,
  POLICY_MATCH_MIN_FIELD_CONFIDENCE,
  matchPolicyToJob,
  matchPolicyToJobs,
  resolveRoleFamilyFromText,
  selectDisplayableMatches,
} from "./policy-job-match.ts";
export type {
  JobMatchInputV1,
  PolicyJobMatchStatusV1,
  PolicyJobMatchV1,
  PolicyMatchInputV1,
} from "./policy-job-match.ts";

export {
  POLICY_EVENT_DEFAULT_POST_WEEKS,
  POLICY_EVENT_DEFAULT_PRE_WEEKS,
  POLICY_EVENT_MIN_POST_WEEKS,
  POLICY_EVENT_MIN_PRE_WEEKS,
  POLICY_EVENT_MIN_TREATMENT_JOBS,
  POLICY_EVENT_STUDY_VERSION,
  aggregateWeeklyJobCounts,
  aggregateWeeklySkillCounts,
  isoWeekStart,
  runPlaceboTest,
  runPolicyEventStudy,
  shiftIsoDate,
} from "./policy-event-study.ts";
export type {
  AggregateWeeklyOptionsV1,
  JobWeekSourceV1,
  PlaceboTestResultV1,
  PolicyEventStudyInputV1,
  PolicyEventStudyResultV1,
  WeeklyPointV1,
  WeeklySeriesPointV1,
} from "./policy-event-study.ts";

export {
  POLICY_EVAL_VERSION,
  POLICY_LABEL_FIELDS,
  computeEvidenceCoverage,
  computeExtractionMetrics,
  computeLinkPrecisionAtK,
  normalizeLabel,
} from "./policy-eval.ts";
export type {
  EvidenceCoverageV1,
  FieldScoreV1,
  LabelCanonicalizerV1,
  LinkLabelV1,
  LinkPrecisionAtKV1,
  PolicyEvalOptionsV1,
  PolicyExtractionMetricsV1,
  PolicyLabelFieldV1,
  PolicyLabelSetV1,
} from "./policy-eval.ts";