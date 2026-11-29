import type { Db } from "@aihot/backend/db";
import type { JSONValue } from "postgres";
import {
  INDUSTRY_CHAINS,
  mergeIndustryChains,
  parseIndustryChainDocument,
  type IndustryChainV1,
} from "../data/industry-chains.ts";

interface IndustryChainOverrideRow {
  chain_id: string;
  document: unknown;
}

export async function listIndustryChainOverrides(db: Db): Promise<IndustryChainV1[]> {
  const rows = await db<IndustryChainOverrideRow[]>`
    SELECT chain_id, document
    FROM career_industry_chains
    ORDER BY chain_id ASC`;
  return rows.map((row) => parseIndustryChainDocument(row.document));
}

export async function resolveIndustryChains(db: Db): Promise<IndustryChainV1[]> {
  const overrides = await listIndustryChainOverrides(db);
  return mergeIndustryChains(INDUSTRY_CHAINS, overrides);
}

export async function saveIndustryChainOverride(db: Db, document: IndustryChainV1): Promise<void> {
  const parsed = parseIndustryChainDocument(document);
  await db`
    INSERT INTO career_industry_chains (chain_id, document)
    VALUES (${parsed.chain_id}, ${db.json(parsed as unknown as JSONValue)}::jsonb)
    ON CONFLICT (chain_id) DO UPDATE SET
      document = EXCLUDED.document,
      updated_at = now()`;
}

export async function deleteIndustryChainOverride(db: Db, chainId: string): Promise<boolean> {
  const rows = await db<{ chain_id: string }[]>`
    DELETE FROM career_industry_chains
    WHERE chain_id = ${chainId.trim()}
    RETURNING chain_id`;
  return rows.length > 0;
}