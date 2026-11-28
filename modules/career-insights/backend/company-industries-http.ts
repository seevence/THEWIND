// 后台「公司行业标签」的写/读接口：GET 列表、PUT 覆盖一家公司、DELETE 删除覆盖。
// 守卫与 admin-overview 一致：站点未配置后台时 404，未登录 401，全部 no-store；
// 参数/校验失败 400，错误体同时带 detail（后台 useAdminAction 读这个字段）。
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { actorOf, sessionPrincipal, type AdminPrincipal } from "@aihot/backend/admin/auth";
import { audit } from "@aihot/backend/audit";
import { sql, type Db } from "@aihot/backend/db";
import { ADMIN } from "@aihot/site";
import type { CareerAdminCompanyIndustryListV1 } from "../contracts/admin.ts";
import { INDUSTRY_CHAINS } from "../data/industry-chains.ts";
import {
  CompanyIndustryValidationError,
  deleteCompanyIndustryTags,
  listCompanyIndustryRows,
  replaceCompanyIndustryTags,
} from "./company-industries.ts";

export const CAREER_COMPANY_INDUSTRIES_PATH = "/api/admin/career/company-industries";

function notFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({ error: { code: "not_found", message: "Not found." } });
}

function unauthorized(reply: FastifyReply): FastifyReply {
  return reply.code(401).send({ error: { code: "unauthorized", message: "Sign in to the admin first." } });
}

function badRequest(reply: FastifyReply, error: CompanyIndustryValidationError): FastifyReply {
  return reply.code(400).send({
    error: { code: "invalid_parameter", message: error.message },
    detail: error.message,
  });
}

/** 与 admin-overview 相同的守卫；返回管理员会话（写入审计用），未通过时返回 null。 */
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

function queryText(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new CompanyIndustryValidationError(`${name} 必须是字符串。`);
  return value;
}

function queryLimit(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) {
    throw new CompanyIndustryValidationError("limit 必须是正整数。");
  }
  return Number(value);
}

function bodyRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CompanyIndustryValidationError("请求体必须是 JSON 对象。");
  }
  return value as Record<string, unknown>;
}

export function registerCareerCompanyIndustries(app: FastifyInstance, db: Db = sql): void {
  app.get<{ Querystring: Record<string, unknown> }>(CAREER_COMPANY_INDUSTRIES_PATH, async (request, reply) => {
    if ((await requireAdmin(request, reply)) === null) return reply;
    try {
      const q = queryText(request.query.q, "q");
      const limit = queryLimit(request.query.limit);
      const rows = await listCompanyIndustryRows(db, { ...(q === undefined ? {} : { q }), ...(limit === undefined ? {} : { limit }) });
      const body: CareerAdminCompanyIndustryListV1 = {
        rows,
        options: INDUSTRY_CHAINS.map((chain) => ({ chain_id: chain.chain_id, chain_name: chain.name })),
      };
      return body;
    } catch (error) {
      if (error instanceof CompanyIndustryValidationError) return badRequest(reply, error);
      throw error;
    }
  });

  app.put<{ Params: { company: string }; Body: unknown }>(
    `${CAREER_COMPANY_INDUSTRIES_PATH}/:company`,
    async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (admin === null) return reply;
      try {
        const body = bodyRecord(request.body);
        const chains = body.chains;
        if (!Array.isArray(chains)) throw new CompanyIndustryValidationError("chains 必须是数组。");
        if (body.note !== undefined && body.note !== null && typeof body.note !== "string") {
          throw new CompanyIndustryValidationError("note 必须是字符串。");
        }
        const result = await replaceCompanyIndustryTags(
          db,
          request.params.company,
          chains as string[],
          typeof body.note === "string" ? body.note : null,
        );
        await audit(
          actorOf(admin),
          "career.company_industries.replace",
          `career-company:${result.company_name}`,
          null,
          null,
          { chains: result.chains, note: typeof body.note === "string" ? body.note.trim() || null : null },
        );
        return { ok: true, ...result };
      } catch (error) {
        if (error instanceof CompanyIndustryValidationError) return badRequest(reply, error);
        throw error;
      }
    },
  );

  app.delete<{ Params: { company: string } }>(
    `${CAREER_COMPANY_INDUSTRIES_PATH}/:company`,
    async (request, reply) => {
      const admin = await requireAdmin(request, reply);
      if (admin === null) return reply;
      try {
        const result = await deleteCompanyIndustryTags(db, request.params.company);
        await audit(
          actorOf(admin),
          "career.company_industries.delete",
          `career-company:${result.company_name}`,
          null,
          null,
          { deleted: result.deleted },
        );
        return { ok: true, ...result };
      } catch (error) {
        if (error instanceof CompanyIndustryValidationError) return badRequest(reply, error);
        throw error;
      }
    },
  );
}
