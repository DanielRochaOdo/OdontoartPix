"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { CampaignControlIcon } from "@/components/campaign-control-icon";
import {
  HISTORY_PAGE_SIZE, type HistoryBatch, type HistoryUpload, type HistoryPage,
  type HistoryRowsPage, type HistoryRow, type HistoryLink
} from "@/lib/campaign-upload-history-types";

const control = "odonto-control min-w-0 w-full px-3 py-2 text-sm";
const action = "inline-flex items-center justify-center gap-2 rounded-lg border border-default px-3 py-2 text-sm font-semibold text-brand hover:bg-surface-hover disabled:opacity-50";
type Filter = "all" | "yes" | "no";
type BatchDetail = { batch: HistoryBatch; uploads: HistoryPage<HistoryUpload> };
type Result<T> = { data: T | null; busy: boolean; error: string };
const dateLabel = (value: string) => new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Fortaleza"
}).format(new Date(value));
const numberLabel = (value: number) => value.toLocaleString("pt-BR");
function url(params: Record<string, string | number | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  return "/api/campanhas/historico-uploads?" + search.toString();
}

function useHistory<T>(endpoint: string | null, refresh: number): Result<T> {
  const [state, setState] = useState<{ key: string | null; result: Result<T> }>({
    key: null, result: { data: null, busy: false, error: "" }
  });
  const key = endpoint === null ? null : endpoint + "#" + refresh;
  useEffect(() => {
    if (!endpoint || key === null) return;
    const controller = new AbortController();
    setState({ key, result: { data: null, busy: true, error: "" } });
    (async () => {
      try {
        const response = await fetch(endpoint, { signal: controller.signal, cache: "no-store" });
        const json = await response.json();
        if (!response.ok || !json.success) throw new Error(json.error?.message ?? "Não foi possível consultar o histórico.");
        if (!controller.signal.aborted) setState({ key, result: { data: json.data as T, busy: false, error: "" } });
      } catch (error) {
        if (!controller.signal.aborted) setState({ key, result: {
          data: null, busy: false, error: error instanceof Error ? error.message : "Falha de comunicação."
        } });
      }
    })();
    return () => controller.abort();
  }, [endpoint, key]);
  if (key === null) return { data: null, busy: false, error: "" };
  return state.key === key ? state.result : { data: null, busy: true, error: "" };
}

function Pagination({ page, total, onPage }: { page: number; total: number; onPage: (page: number) => void }) {
  const last = Math.max(1, Math.ceil(total / HISTORY_PAGE_SIZE));
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-subtle px-3 py-3 text-xs text-secondary">
      <span>{numberLabel(total)} registro(s) · Página {page} de {last}</span>
      <div className="flex gap-2">
        <button type="button" className={action} disabled={page <= 1} onClick={() => onPage(page - 1)}>Anterior</button>
        <button type="button" className={action} disabled={page >= last} onClick={() => onPage(page + 1)}>Próxima</button>
      </div>
    </div>
  );
}

function Feedback({ busy, error }: { busy: boolean; error: string }) {
  if (error) return <p role="alert" className="rounded-lg border border-red-500/30 p-3 text-sm text-red-600 dark:text-red-300">{error}</p>;
  if (busy) return <p role="status" className="p-4 text-center text-sm text-secondary">Carregando histórico...</p>;
  return null;
}

function Paid({ row }: { row: HistoryRow }) {
  const paid = row.payment_status === "paid";
  const reason = row.payment_status === null ? "Sem confirmação financeira"
    : row.payment_status === "agreed" ? "Acordado"
    : row.payment_status === "excluded" ? "Excluído"
    : paid && (row.pending_amount_cents ?? 0) > 0 ? "Pago com saldo residual"
    : paid ? "Pagamento confirmado" : "Não pago";
  return <span className="inline-flex flex-col gap-0.5 whitespace-nowrap" title={reason}>
    <strong className={paid ? "text-emerald-700 dark:text-emerald-300" : row.payment_status === "unpaid" ? "text-red-600 dark:text-red-300" : "text-secondary"}>{paid ? "SIM" : "NÃO"}</strong>
    {(row.payment_status !== "unpaid" && row.payment_status !== "paid") || (paid && (row.pending_amount_cents ?? 0) > 0)
      ? <small className="text-muted">{reason}</small> : null}
  </span>;
}

export function CampaignUploadHistory() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [batch, setBatch] = useState<HistoryBatch | null>(null);
  const [upload, setUpload] = useState<HistoryUpload | null>(null);
  const [selectedRow, setSelectedRow] = useState<HistoryRow | null>(null);
  const [listPage, setListPage] = useState(1);
  const [uploadPage, setUploadPage] = useState(1);
  const [rowPage, setRowPage] = useState(1);
  const [listDraft, setListDraft] = useState({ campaign: "", batch: "", from: "", to: "" });
  const [listFilters, setListFilters] = useState(listDraft);
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [paid, setPaid] = useState<Filter>("all");
  const [other, setOther] = useState<Filter>("all");

  const list = useHistory<HistoryPage<HistoryBatch>>(opened && !batch ? url({ view: "list", page: listPage, ...listFilters }) : null, refresh);
  const detail = useHistory<BatchDetail>(opened && batch ? url({ view: "batch", batchId: batch.id, page: uploadPage }) : null, refresh);
  const rows = useHistory<HistoryRowsPage>(opened && batch && (batch.active || upload) ? url({
    view: "rows", batchId: batch.id, uploadId: upload?.id, page: rowPage, search, paid, other
  }) : null, refresh);
  const links = useHistory<HistoryLink[]>(opened && batch && selectedRow ? url({
    view: "links", batchId: batch.id, uploadId: upload?.id, rowId: selectedRow.id
  }) : null, refresh);

  function resetRows() {
    setRowPage(1); setSelectedRow(null); setSearch(""); setSearchDraft(""); setPaid("all"); setOther("all");
  }
  function openBatch(next: HistoryBatch) {
    setBatch(next); setUpload(null); setUploadPage(1); resetRows();
  }
  function changeUpload(next: HistoryUpload | null) {
    setUpload(next); resetRows();
  }
  function backToList() {
    setBatch(null); setUpload(null); setSelectedRow(null);
  }
  function open() {
    backToList(); setOpened(true); setRefresh(v => v + 1);
    dialog.current?.showModal();
  }
  function close() {
    dialog.current?.close();
  }
  function applyList(event: FormEvent) {
    event.preventDefault(); setListFilters({ ...listDraft }); setListPage(1);
  }
  function applySearch(event: FormEvent) {
    event.preventDefault(); setSearch(searchDraft); setRowPage(1); setSelectedRow(null);
  }
  const currentBatch = detail.data?.batch ?? batch;
  const cell = "border-b border-subtle px-3 py-2 align-top";
  return (
    <>
      <button type="button" onClick={open} className="inline-flex items-center justify-center gap-2 rounded-xl border border-brand bg-brand-soft px-5 py-3 text-sm font-semibold text-brand shadow-sm transition hover:bg-surface-hover">
        <CampaignControlIcon name="table" className="h-5 w-5" /> Histórico de uploads
      </button>
      <dialog ref={dialog} aria-labelledby="campaign-upload-history-title" onClose={() => { setOpened(false); backToList(); }}
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-[1500px] overflow-hidden rounded-2xl border border-default bg-surface-primary p-0 text-primary shadow-2xl backdrop:bg-[#08182b]/70">
        <div className="flex max-h-[calc(100dvh-2rem)] min-h-0 min-w-0 flex-col">
          <header className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-subtle p-4 sm:p-5">
            <div className="min-w-0 flex-1">
              {batch ? <button type="button" className="mb-1 text-sm font-semibold text-brand" onClick={backToList}>← Voltar ao histórico</button> : null}
              <h2 id="campaign-upload-history-title" className="break-words text-xl font-bold text-primary">{currentBatch?.batch_name ?? "Histórico de uploads"}</h2>
              <p className="mt-1 text-sm text-secondary">{currentBatch ? "Campanha: " + currentBatch.campaign_name : "Consulte as bases importadas por campanha e lote."}</p>
            </div>
            <button type="button" className={action} onClick={() => { setSelectedRow(null); setRefresh(v => v + 1); }}>Atualizar</button>
            <button type="button" aria-label="Fechar histórico" onClick={close} className={action}>✕</button>
          </header>
          <main className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3 sm:p-5">
            {!batch ? <>
              <form onSubmit={applyList} className="grid gap-2 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_170px_170px_auto] xl:items-end">
                <label className="text-xs font-medium text-secondary">Campanha<input className={control} maxLength={160} value={listDraft.campaign} onChange={e => setListDraft(v => ({ ...v, campaign: e.target.value }))} placeholder="Nome da campanha"/></label>
                <label className="text-xs font-medium text-secondary">Lote<input className={control} maxLength={160} value={listDraft.batch} onChange={e => setListDraft(v => ({ ...v, batch: e.target.value }))} placeholder="Nome do lote"/></label>
                <label className="text-xs font-medium text-secondary">De (último registro)<input type="date" className={control} value={listDraft.from} onChange={e => setListDraft(v => ({ ...v, from: e.target.value }))}/></label>
                <label className="text-xs font-medium text-secondary">Até<input type="date" className={control} value={listDraft.to} onChange={e => setListDraft(v => ({ ...v, to: e.target.value }))}/></label>
                <button type="submit" className={action}>Pesquisar</button>
              </form>
              <Feedback {...list}/>
              {list.data ? <section className="overflow-hidden rounded-xl border border-default">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] text-left text-sm">
                    <thead className="bg-surface-secondary text-xs text-secondary"><tr>{["Lote", "Campanha", "Último registro", "Registros", "Uploads", "Ação"].map(h => <th key={h} scope="col" className={cell}>{h}</th>)}</tr></thead>
                    <tbody>{list.data.rows.map(b => <tr key={b.id} className="hover:bg-surface-hover">
                      <td className={cell}><button type="button" className="text-left font-semibold text-brand hover:underline" onClick={() => openBatch(b)}>{b.batch_name}</button>{!b.active ? <p className="text-xs text-muted">Lote excluído · histórico preservado</p> : null}</td>
                      <td className={cell}>{b.campaign_name}</td>
                      <td className={cell}>{dateLabel(b.latest_at)}{b.upload_count === 0 ? <p className="text-xs text-muted">Criação do lote</p> : null}</td>
                      <td className={cell}>{numberLabel(b.records)}{!b.active ? <p className="text-xs text-muted">Último upload</p> : null}</td>
                      <td className={cell}>{b.upload_count || "—"}</td>
                      <td className={cell}><button type="button" onClick={() => openBatch(b)} aria-label={"Abrir lote " + b.batch_name} className={action}><CampaignControlIcon name="open" className="h-4 w-4"/></button></td>
                    </tr>)}</tbody>
                  </table>
                  {!list.data.rows.length ? <p className="p-5 text-center text-sm text-muted">Nenhum lote encontrado.</p> : null}
                </div>
                <Pagination page={listPage} total={list.data.total} onPage={setListPage}/>
              </section> : null}
            </> : <>
              <Feedback {...detail}/>
              <section className="space-y-2 rounded-xl border border-default bg-surface-secondary p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-primary">Bases do lote</h3>
                  {currentBatch?.active ? <button type="button" onClick={() => changeUpload(null)} className={action} aria-pressed={!upload}>Base atual do lote</button> : null}
                </div>
                <p className="text-xs text-secondary">A base atual é reconstruída a partir dos vínculos existentes, não é uma cópia do arquivo original. Os novos uploads conservam as linhas recebidas, inclusive as rejeitadas.</p>
                {detail.data ? <>
                  {detail.data.uploads.rows.length ? <div className="max-h-52 space-y-1 overflow-y-auto">
                    {detail.data.uploads.rows.map(u => <button key={u.id} type="button" aria-pressed={upload?.id === u.id} onClick={() => changeUpload(u)}
                      className={"flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs " + (upload?.id === u.id ? "border-brand bg-brand-soft" : "border-subtle bg-surface-primary hover:bg-surface-hover")}>
                      <span><strong className="text-primary">{dateLabel(u.created_at)}</strong> · {u.uploaded_by_name}<br/><span className="text-muted">{u.campaign_name} / {u.batch_name} na importação</span></span>
                      <span>{numberLabel(u.row_count)} linhas · {numberLabel(u.imported_count)} importadas</span>
                    </button>)}
                  </div> : <p className="text-xs text-muted">Nenhum upload original registrado para este lote.</p>}
                  {detail.data.uploads.total > HISTORY_PAGE_SIZE ? <Pagination page={uploadPage} total={detail.data.uploads.total} onPage={setUploadPage}/> : null}
                </> : null}
              </section>
              {(!batch.active && !upload) ? <p className="text-sm text-secondary">Selecione uma importação acima para consultar suas linhas.</p> : <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-bold text-primary">{upload ? "Importação de " + dateLabel(upload.created_at) : "Base atual do lote (reconstruída)"}</h3>
                  <span className="text-xs text-muted">PAGO e outros lotes refletem a consulta atual ao banco.</span>
                </div>
                <form onSubmit={applySearch} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_150px_170px_auto] sm:items-end">
                  <label className="text-xs font-medium text-secondary">Pesquisar<input className={control} value={searchDraft} maxLength={160} onChange={e => setSearchDraft(e.target.value)} placeholder="Nome, CPF, código ou parcela"/></label>
                  <label className="text-xs font-medium text-secondary">PAGO<select className={control} value={paid} onChange={e => { setPaid(e.target.value as Filter); setRowPage(1); setSelectedRow(null); }}><option value="all">Todos</option><option value="yes">SIM</option><option value="no">NÃO</option></select></label>
                  <label className="text-xs font-medium text-secondary">Outros lotes<select className={control} value={other} onChange={e => { setOther(e.target.value as Filter); setRowPage(1); setSelectedRow(null); }}><option value="all">Todos</option><option value="yes">Com outros lotes</option><option value="no">Sem outros lotes</option></select></label>
                  <button type="submit" className={action}>Pesquisar</button>
                </form>
                <Feedback {...rows}/>
                {rows.data ? <>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      ["Registros no filtro", rows.data.total],
                      ["PAGO: SIM", rows.data.paid],
                      ["PAGO: NÃO", rows.data.not_confirmed],
                      ["Sem confirmação (em NÃO)", rows.data.unknown]
                    ].map(([label, value]) => <div key={String(label)} className="rounded-xl border border-default p-3"><p className="text-xs text-secondary">{label}</p><p className="mt-1 text-xl font-bold tabular-nums text-primary">{numberLabel(Number(value))}</p></div>)}
                  </div>
                  <p className="text-xs text-muted">Contagens de linhas da base consultada, não totais financeiros do Dashboard.</p>
                  <section className="overflow-hidden rounded-xl border border-default">
                    <div className="max-h-[48dvh] overflow-auto">
                      <table className="w-full min-w-[1060px] text-left text-xs">
                        <thead className="sticky top-0 bg-surface-secondary text-secondary"><tr>{["Nome", "Código associado", "Parcela", "Valor da parcela", "CPF", "Vencimento", "Tipo parcela", ...(upload ? ["Resultado"] : []), "PAGO", "Outros lotes"].map(h => <th key={h} scope="col" className={cell}>{h}</th>)}</tr></thead>
                        <tbody>{rows.data.rows.map(row => <tr key={row.id} className="hover:bg-surface-hover">
                          {([row.source_fields.name, row.source_fields.associatedCode, row.source_fields.installmentCode, row.source_fields.amount, row.source_fields.cpf, row.source_fields.dueDate, row.source_fields.type]).map((value, index) => <td key={index} className={cell + " max-w-[230px] break-words"}>{value || "—"}</td>)}
                          {upload ? <td className={cell + " max-w-[220px]"}><span className="font-semibold">{row.imported ? "Importada" : "Ignorada"}</span>{row.reason ? <p className="text-muted">{row.reason}</p> : null}</td> : null}
                          <td className={cell}><Paid row={row}/></td>
                          <td className={cell}><button type="button" className={action} onClick={() => setSelectedRow(row)} aria-label={"Consultar outros lotes da parcela " + row.source_fields.installmentCode} title="Consultar outros lotes"><CampaignControlIcon name="batch" className="h-4 w-4"/>{row.other_count}</button></td>
                        </tr>)}</tbody>
                      </table>
                      {!rows.data.rows.length ? <p className="p-5 text-center text-sm text-muted">Nenhum registro encontrado.</p> : null}
                    </div>
                    <Pagination page={rowPage} total={rows.data.total} onPage={p => { setRowPage(p); setSelectedRow(null); }}/>
                  </section>
                </> : null}
                {selectedRow ? <section className="space-y-2 rounded-xl border border-brand bg-surface-secondary p-4" aria-label="Outros lotes da parcela" aria-live="polite">
                  <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-bold text-primary">Outros lotes da parcela {selectedRow.source_fields.installmentCode || "—"}</h3><p className="text-xs text-secondary">{selectedRow.source_fields.name} · {selectedRow.source_fields.associatedCode}</p></div><button type="button" className={action} onClick={() => setSelectedRow(null)}>Fechar vínculos</button></div>
                  <Feedback {...links}/>
                  {links.data?.length ? <ul className="space-y-1">{links.data.map(l => <li key={l.batch_id}><Link href={"/lotes/" + l.batch_id} onClick={close} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-primary px-3 py-2 text-sm hover:bg-surface-hover"><span><strong className="text-brand">{l.batch_name}</strong><span className="ml-2 text-xs text-secondary">{l.campaign_name}</span></span><span className="text-xs text-brand">Abrir lote ↗</span></Link></li>)}</ul> : links.data ? <p className="text-sm text-secondary">Nenhum outro lote ativo encontrado para esta parcela.</p> : null}
                </section> : null}
              </>}
            </>}
          </main>
        </div>
      </dialog>
    </>
  );
}
