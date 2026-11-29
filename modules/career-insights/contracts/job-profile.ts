export const JOB_PROFILE_SCHEMA_VERSION = "job-profile/1";

export interface JobProfileChainNodeV1 {
  chain_id: string;
  node_id: string;
  confidence: number;
  evidence_quote: string;
}

export interface JobProfileV1 {
  schema_version: string;
  job_id: string;
  job_title: string;
  model_version: string;
  prompt_version: string;
  extracted_at: string;
  chain_nodes: JobProfileChainNodeV1[];
  skills: string[];
  overall_confidence: number;
  limitations: string[];
}