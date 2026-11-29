import { useState } from "react";
import type { Route } from "./+types/career-industry-chains";
import type { CareerAdminIndustryChainRow } from "@aihot/career-insights/contracts";
import { SITE } from "@aihot/site";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { AdminPage, Badge, Button, Card, DataTable, Field, ReasonDialog, Textarea } from "../../features/admin/ui";

export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<{ rows: CareerAdminIndustryChainRow[] }>(request, "/api/admin/career/industry-chains");
}

export const meta: Route.MetaFunction = () => [{ title: `产业链词典 · ${SITE.name} 后台` }];

const NEW_CHAIN: CareerAdminIndustryChainRow["document"] = {
  chain_id: "new_chain",
  name: "新产业链",
  aliases: ["新产业链"],
  nodes: [
    {
      node_id: "new_node",
      name: "新节点",
      aliases: ["新节点"],
      role_families: ["unknown"],
      skills: [],
      title_keywords: [],
    },
  ],
};

export default function CareerIndustryChains({ loaderData }: Route.ComponentProps) {
  const { rows } = loaderData;
  const { run, pending } = useAdminAction();
  const [editing, setEditing] = useState<CareerAdminIndustryChainRow | null>(null);
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);

  const saveLabel = `industry-chain-save:${editing?.document.chain_id ?? ""}`;
  const deleteLabel = `industry-chain-delete:${editing?.document.chain_id ?? ""}`;

  const openEditor = (row: CareerAdminIndustryChainRow) => {
    setEditing(row);
    setDraft(JSON.stringify(row.document, null, 2));
    setDraftError(null);
    setDeleteArmed(false);
  };

  const closeEditor = () => {
    setEditing(null);
    setDraftError(null);
    setDeleteArmed(false);
  };

  const save = async (): Promise<boolean> => {
    if (editing === null) return false;
    let document: unknown;
    try {
      document = JSON.parse(draft);
    } catch {
      setDraftError("JSON 格式不正确，请检查括号、引号与逗号。");
      return false;
    }
    const result = await run("PUT", "/api/admin/career/industry-chains", document, {
      label: saveLabel,
      success: "产业链文档已保存；显式重建后才会影响链接",
    });
    return result !== null;
  };

  const remove = async (): Promise<void> => {
    if (editing === null) return;
    const result = await run(
      "DELETE",
      "/api/admin/career/industry-chains",
      { chain_id: editing.document.chain_id },
      { label: deleteLabel, success: "已删除后台覆盖，回落内置词典" },
    );
    if (result !== null) closeEditor();
  };

  return (
    <AdminPage
      title="产业链词典"
      subtitle="后台覆盖按 chain_id 整条替换或追加内置链。保存不会自动修改线上链接，需运行 node scripts/build-policy-job-links.ts --with-overrides 显式重建。"
      actions={
        <Button onClick={() => openEditor({ document: NEW_CHAIN, source: "builtin" })}>新增产业链</Button>
      }
    >
      <Card title="生效词典" right={<span>{rows.length} 条链</span>} pad={false}>
        <DataTable
          rows={rows}
          rowKey={(row) => row.document.chain_id}
          empty="暂无产业链"
          columns={[
            {
              key: "chain",
              label: "产业链",
              render: (row) => (
                <div className="min-w-[180px]">
                  <div className="font-medium text-ink">{row.document.name}</div>
                  <div className="font-mono text-[11.5px] text-ink-4">{row.document.chain_id}</div>
                </div>
              ),
            },
            {
              key: "aliases",
              label: "链别名",
              render: (row) => <span className="text-ink-2">{row.document.aliases.join("、")}</span>,
            },
            { key: "nodes", label: "节点", render: (row) => `${row.document.nodes.length} 个` },
            {
              key: "source",
              label: "来源",
              render: (row) => (
                <Badge tone={row.source === "admin" ? "accent" : "muted"}>
                  {row.source === "admin" ? "后台覆盖" : "内置"}
                </Badge>
              ),
            },
            {
              key: "actions",
              label: "",
              align: "right",
              render: (row) => <Button size="sm" onClick={() => openEditor(row)}>编辑文档</Button>,
            },
          ]}
        />
      </Card>

      <ReasonDialog
        open={editing !== null}
        title={editing === null ? "编辑产业链" : `编辑：${editing.document.name}`}
        description="文档需包含非空链/节点 ID、名称和别名，以及合法职族。保存内置链会生成整条后台覆盖。"
        requireReason={false}
        confirmLabel="保存文档"
        busy={pending === saveLabel}
        onClose={closeEditor}
        onSubmit={save}
      >
        <Field label="产业链 JSON 文档" hint="nodes、skills、title_keywords、role_families 使用 JSON 数组。">
          <Textarea
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setDraftError(null);
            }}
            rows={18}
            spellCheck={false}
            className="font-mono text-[12px]"
          />
        </Field>
        {draftError !== null && <p role="alert" className="text-[12.5px] text-hot">{draftError}</p>}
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