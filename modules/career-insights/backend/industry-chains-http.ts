import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorOf, sessionPrincipal, type AdminPrincipal } from "@aihot/backend/admin/auth";
import { audit } from "@aihot/backend/audit";
import { sql, type Db } from "@aihot/backend/db";
import { ADMIN } from "@aihot/site";
import type { CareerAdminIndustryChainListV1 } from "../contracts/admin.ts";
import {
  INDUSTRY_CHAINS,
  IndustryChainValidationError,
  mergeIndustryChains,
  parseIndustryChainDocument,
} from "../data/industry-chains.ts";
import {
  deleteIndustryChainOverride,
  listIndustryChainOverrides,
  saveIndustryChainOverride,
} from "./industry-chains-store.ts";

export const CAREER_INDUSTRY_CHAINS_PATH = "/api/admin/career/industry-chains";

function notFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({ error: { code: "not_found", message: "Not found." } });
}

function unauthorized(reply: FastifyReply): FastifyReply {
  return reply.code(401).send({ error: { code: "unauthorized", message: "Sign in to the admin first." } });
}

function badRequest(reply: FastifyReply, error: IndustryChainValidationError): FastifyReply {
  return reply.code(400).send({
    error: { code: "invalid_parameter", message: error.message },
    detail: error.message,
  });
}

async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<AdminPrincipal | null> {
  reply.header("Cache-Control", "no-store");
  if (!ADMIN) {
    notFound(reply);
    return null;
  }
  const admin = await sessionPrincipal(request.headers.cookie);
  if (!admin) unauthorized(reply);
  return admin;
}

function deleteChainId(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new IndustryChainValidationError("请求体必须是 JSON 对象。");
  }
  const chainId = (value as Record<string, unknown>).chain_id;
  if (typeof chainId !== "string" || chainId.trim().length === 0) {
    throw new IndustryChainValidationError("chain_id 必须是非空字符串。");
  }
  return chainId.trim();
}

export function registerCareerIndustryChains(app: FastifyInstance, db: Db = sql): void {
  app.get(CAREER_INDUSTRY_CHAINS_PATH, async (request, reply) => {
    if ((await requireAdmin(request, reply)) === null) return reply;
    const overrides = await listIndustryChainOverrides(db);
    const overrideIds = new Set(overrides.map((chain) => chain.chain_id));
    const documents = mergeIndustryChains(INDUSTRY_CHAINS, overrides);
    const body: CareerAdminIndustryChainListV1 = {
      rows: documents.map((document) => ({
        document,
        source: overrideIds.has(document.chain_id) ? "admin" : "builtin",
      })),
    };
    return body;
  });

  app.put<{ Body: unknown }>(CAREER_INDUSTRY_CHAINS_PATH, async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (admin === null) return reply;
    try {
      const document = parseIndustryChainDocument(request.body);
      await saveIndustryChainOverride(db, document);
      await audit(
        actorOf(admin),
        "career.industry_chains.save",
        `career-industry-chain:${document.chain_id}`,
        null,
        null,
        { document },
      );
      return { ok: true, document };
    } catch (error) {
      if (error instanceof IndustryChainValidationError) return badRequest(reply, error);
      throw error;
    }
  });

  app.delete<{ Body: unknown }>(CAREER_INDUSTRY_CHAINS_PATH, async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (admin === null) return reply;
    try {
      const chainId = deleteChainId(request.body);
      const deleted = await deleteIndustryChainOverride(db, chainId);
      if (!deleted) {
        return reply.code(404).send({
          error: { code: "not_found", message: "Industry chain override not found." },
          detail: "产业链后台覆盖不存在。",
        });
      }
      await audit(
        actorOf(admin),
        "career.industry_chains.delete",
        `career-industry-chain:${chainId}`,
        null,
        null,
        { chain_id: chainId },
      );
      return { ok: true, chain_id: chainId };
    } catch (error) {
      if (error instanceof IndustryChainValidationError) return badRequest(reply, error);
      throw error;
    }
  });
}