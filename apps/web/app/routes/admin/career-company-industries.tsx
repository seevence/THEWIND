// 后台「公司行业标签」：后台维护公司 → 产业链的覆盖，只服务政策—岗位推断图层，不改证据链。
// 没有后台标签的公司回落到 data/company-industry.ts 的内置规则；删除覆盖即恢复内置规则。
import { useState } from "react";
import { Form, useSearchParams } from "react-router";
import type { Route } from "./+types/career-company-industries";
import type { CareerAdminCompanyIndustryListV1, CareerAdminCompanyIndustryRow } from "@aihot/career-insights/contracts";
import { SITE } from "@aihot/site";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { num } from "../../features/admin/format";
import { AdminPage, Badge, Button, Card, DataTable, Field, Input, ReasonDialog, Time } from "../../features/admin/ui";

export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<CareerAdminCompanyIndustryListV1>(
    request,
    `/api/admin/career/company-industries${new URL(request.url).search}`,
  );
}

export const meta: Route.MetaFunction = () => [{ title: `公司行业标签 · ${SITE.name} 后台` }];

const SOURCE_LABEL: Record<CareerAdminCompanyIndustryRow["source"], { label: string; tone: "accent" | "muted" }> = {
  admin: { label: "后台", tone: "accent" },
  builtin: { label: "内置", tone: "muted" },
  none: { label: "未标注", tone: "muted" },
};

export default function CareerCompanyIndustries({ loaderData }: Route.ComponentProps) {
  const { rows, options } = loaderData;
  const [sp] = useSearchParams();
  const { run, pending } = useAdminAction();
  const [editing, setEditing] = useState<CareerAdminCompanyIndustryRow | null>(null);
  const [draftChains, setDraftChains] = useState<Set<string>>(new Set());
  const [draftNote, setDraftNote] = useState("");
  const [deleteArmed, setDeleteArmed] = useState(false);

  const saveLabel = `company-industry-save:${editing?.company_name ?? ""}`;
  const deleteLabel = `company-industry-delete:${editing?.company_name ?? ""}`;
  const path = editing === null ? "" : `/api/admin/career/company-industries/${encodeURIComponent(editing.company_name)}`;

  const openEditor = (row: CareerAdminCompanyIndustryRow) => {
    setEditing(row);
    setDraftChains(new Set(row.chains.map((chain) => chain.chain_id)));
    setDraftNote(row.note ?? "");
    setDeleteArmed(false);
  };

  const closeEditor = () => {
    setEditing(null);
    setDeleteArmed(false);
  };

  const save = async (): Promise<boolean> => {
    if (editing === null) return false;
    const result = await run(
      "PUT",
      path,
      { chains: [...draftChains], note: draftNote.trim() === "" ? undefined : draftNote },
      { label: saveLabel, success: "公司行业标签已保存" },
    );
    return result !== null;
  };

  const remove = async (): Promise<void> => {
    if (editing === null) return;
    const result = await run("DELETE", path, undefined, { label: deleteLabel, success: "已删除后台覆盖，回落内置规则" });
    if (result !== null) closeEditor();
  };

  return (
    <AdminPage
      title="公司行业标签"
      subtitle="仅服务推断图层，不改证据链。后台标签优先于内置规则；删除覆盖即回落到内置规则。"
    >
      <Form method="get" className="mb-4 flex max-w-md gap-2" preventScrollReset>
        <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="按公司名搜索" aria-label="搜索公司" />
        <Button type="submit" tone="secondary">搜索</Button>
      </Form>
      <Card title="公司行业" right={<span>{num(rows.length)} 家</span>} pad={false}>
        <DataTable
          rows={rows}
          rowKey={(row) => row.company_name}
          empty="还没有岗位公司；采集到岗位后这里会出现"
          columns={[
            {
              key: "company",
              label: "公司",
              render: (row) => (
                <div className="min-w-[180px]">
                  <div className="font-medium text-ink">{row.company_name}</div>
                  <div className="num text-[11.5px] text-ink-4">{num(row.job_count)} 个岗位</div>
                </div>
              ),
            },
            {
              key: "chains",
              label: "生效行业链",
              render: (row) =>
                row.chains.length === 0 ? (
                  <span className="text-ink-4">—</span>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {row.chains.map((chain) => (
                      <Badge key={chain.chain_id} tone="info">{chain.chain_name}</Badge>
                    ))}
                  </div>
                ),
            },
            {
              key: "source",
              label: "来源",
              render: (row) => {
                const source = SOURCE_LABEL[row.source];
                return <Badge tone={source.tone}>{source.label}</Badge>;
              },
            },
            { key: "updated", label: "更新时间", render: (row) => <Time at={row.updated_at} /> },
            {
              key: "actions",
              label: "",
              align: "right",
              render: (row) => <Button size="sm" onClick={() => openEditor(row)}>编辑</Button>,
            },
          ]}
        />
      </Card>

      <ReasonDialog
        open={editing !== null}
        title={editing === null ? "编辑公司行业标签" : `编辑：${editing.company_name}`}
        description="选中的链会覆盖内置规则；全部取消并保存等于删除后台覆盖。"
        requireReason={false}
        confirmLabel="保存"
        busy={pending === saveLabel}
        onClose={closeEditor}
        onSubmit={save}
      >
        <div>
          <div className="mb-1 block text-[12.5px] font-medium text-ink-2">行业链（可多选，最多 8 条）</div>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {options.map((chain) => (
              <label key={chain.chain_id} className="flex items-center gap-2 rounded-control px-2 py-1 text-[13px] text-ink-2 hover:bg-bg-sunk">
                <input
                  type="checkbox"
                  checked={draftChains.has(chain.chain_id)}
                  onChange={(event) => {
                    setDraftChains((previous) => {
                      const next = new Set(previous);
                      if (event.target.checked) next.add(chain.chain_id);
                      else next.delete(chain.chain_id);
                      return next;
                    });
                  }}
                />
                <span>{chain.chain_name}</span>
              </label>
            ))}
          </div>
        </div>
        <Field label="备注（可选）" hint="只给后台看，不进入推断结果。">
          <Input value={draftNote} onChange={(event) => setDraftNote(event.target.value)} placeholder="例如：主营储能电芯" />
        </Field>
        {editing?.source === "admin" && (
          <div className="border-t border-line pt-3">
            <Button
              tone="danger"
              size="sm"
              busy={pending === deleteLabel}
              onClick={() => {
                if (!deleteArmed) {
                  setDeleteArmed(true);
                  return;
                }
                void remove();
              }}
            >
              {deleteArmed ? "确认删除后台覆盖" : "删除后台覆盖"}
            </Button>
          </div>
        )}
      </ReasonDialog>
    </AdminPage>
  );
}
