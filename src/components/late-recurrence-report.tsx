"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { humanDate, money, percent, reportSearch, shiftDay, type RecurrenceFilters, type RecurrenceReportData, type ReportFilterOptions, type ReportScope } from "@/lib/portfolio-reports";
import { buttonClass, controlClass, ReportScopeControls } from "@/components/report-scope";
import { useFinancialReport } from "@/components/use-financial-report";

const outcomes = { latePaid: "Quitada com atraso", open: "Vencida em aberto", onTime: "Quitada no prazo", dueToday: "Vence hoje" };

export function LateRecurrenceReport({ initialReport, initialFilters, options }: {
  initialReport: RecurrenceReportData; initialFilters: RecurrenceFilters; options: ReportFilterOptions;
}) {
  const [scope, setScope] = useState<ReportScope>(initialFilters);
  const [period, setPeriod] = useState("90");
  const [from, setFrom] = useState(initialFilters.from);
  const [to, setTo] = useState(initialFilters.to);
  const [bucket, setBucket] = useState<number | null>(initialFilters.bucket);
  const [search, setSearch] = useState(initialFilters.search);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [page, setPage] = useState(initialFilters.page);
  const invalid = Boolean(from && to && from > to) || Boolean(to && to > initialReport.today);
  const query = reportSearch(scope, { from, to, bucket, search, page });
  const { data: report, loading, error, retry } = useFinancialReport(initialReport, "/api/reports/late-recurrence?" + query, !invalid);
  const currentPage = report.page;
  const visible = report.members;
  const filtered = { length: report.matchedCount };
  const resetSelection = () => { setPage(0); setExpanded(null); setBucket(null); };

  return <section className="mt-6 min-w-0 space-y-5" aria-label="Reincidência de atraso" aria-busy={loading}>
    <div><h2 className="text-xl font-bold text-primary">Reincidência de atraso</h2>
      <p className="mt-1 max-w-3xl text-sm text-primary">Veja quem teve duas ou mais parcelas em atraso e a proporção sobre o histórico analisado.</p>
      <p className="mt-2 text-xs text-primary">Parcelas únicas · situação atual dos pagamentos.</p>
    </div>
    <div className="odonto-card space-y-4 p-4 sm:p-5">
      <ReportScopeControls options={options} value={scope} onChange={value => { setScope(value); resetSelection(); }} />
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1.5 text-xs font-semibold text-primary">Período dos vencimentos
          <select className={controlClass} value={period} onChange={event => {
            const value = event.target.value; setPeriod(value); resetSelection();
            if (value !== "custom") { setFrom(value === "all" ? "" : shiftDay(initialReport.today, -(Number(value) - 1))); setTo(initialReport.today); }
          }}><option value="30">Últimos 30 dias</option><option value="90">Últimos 90 dias</option>
            <option value="180">Últimos 180 dias</option><option value="all">Todo o histórico</option><option value="custom">Personalizado</option>
          </select>
        </label>
        <label className="space-y-1.5 text-xs font-semibold text-primary">Vencimento inicial
          <input className={controlClass} type="date" value={from} max={initialReport.today} onChange={event => { setFrom(event.target.value); setPeriod("custom"); resetSelection(); }} />
        </label>
        <label className="space-y-1.5 text-xs font-semibold text-primary">Vencimento final
          <input className={controlClass} type="date" value={to} max={initialReport.today} onChange={event => { setTo(event.target.value); setPeriod("custom"); resetSelection(); }} />
        </label>
      </div>
      {invalid && <p role="alert" className="text-sm text-danger">A data inicial deve ser anterior ou igual à data final.</p>}
    </div>
    {loading && <p role="status" className="text-sm text-primary">Atualizando reincidência…</p>}
    {error && <div role="alert" className="odonto-card p-4 text-sm text-primary">{error} <button className={buttonClass} onClick={retry}>Tentar novamente</button></div>}
    {!invalid && <>
      <dl className="grid gap-4 border-y border-subtle py-5 sm:grid-cols-3">
        <div><dt className="text-sm text-primary">Associados reincidentes</dt><dd className="mt-1 text-3xl font-bold tabular-nums text-brand">{report.recurrent} <span className="text-sm font-normal text-primary">de {report.memberCount} analisados</span></dd>
          <p className="mt-1 text-xs text-primary">{percent(report.rate)} com 2 ou mais parcelas em atraso</p></div>
        <div><dt className="text-sm text-primary">Parcelas quitadas com atraso</dt><dd className="mt-1 text-3xl font-bold tabular-nums text-primary">{report.latePaid}</dd>
          <p className="mt-1 text-xs text-primary">Pagamento concluído após o vencimento</p></div>
        <div><dt className="text-sm text-primary">Parcelas vencidas em aberto</dt><dd className="mt-1 text-3xl font-bold tabular-nums text-danger">{report.open}</dd>
          <p className="mt-1 text-xs text-primary">Inclui pagamentos parciais com saldo vencido</p></div>
      </dl>
      <div className="grid min-w-0 gap-5 lg:grid-cols-2">
        <section className="odonto-card min-w-0 p-4 sm:p-5" aria-labelledby="recurrence-distribution">
          <h3 id="recurrence-distribution" className="font-bold text-primary">Associados por quantidade de atrasos</h3>
          <p className="mt-1 text-xs text-primary">Selecione uma barra para ver os associados.</p>
          <div className="mt-6 space-y-3">
            {report.buckets.map(group => <button type="button" key={group.bucket} aria-pressed={bucket === group.bucket}
              aria-label={`${group.label}: ${group.count} associados`} onClick={() => { setBucket(bucket === group.bucket ? null : group.bucket); setPage(0); setExpanded(null); }}
              className={`block w-full rounded-lg p-2 text-left outline-offset-2 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand ${bucket === group.bucket ? "bg-surface-selected ring-1 ring-brand" : ""}`}>
              <span className="mb-2 flex items-baseline justify-between gap-2 text-sm"><span className="text-primary">{group.label}</span>
                <strong className="tabular-nums text-primary">{group.count} <span className="text-xs font-normal">({percent(report.memberCount ? group.count / report.memberCount * 100 : 0)})</span></strong></span>
              <span className="block h-3 overflow-hidden rounded bg-surface-tertiary"><span className="block h-full rounded"
                style={{ backgroundColor: group.bucket < 2 ? "var(--color-brand-primary)" : "var(--color-danger)", width: `${group.count / Math.max(1, ...report.buckets.map(item => item.count)) * 100}%` }} /></span>
            </button>)}
          </div>
        </section>
        <section className="odonto-card min-w-0 p-4 sm:p-5" aria-labelledby="recurrence-months">
          <h3 id="recurrence-months" className="font-bold text-primary">Atrasos por mês de vencimento</h3>
          <p className="mt-1 text-xs text-primary">Parcelas quitadas com atraso e parcelas ainda em aberto.</p>
          {report.memberCount ? <div className="mt-4 h-64 min-w-0" role="img" aria-label="Gráfico de parcelas em atraso por mês. Os valores individuais estão no detalhamento dos associados.">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <BarChart data={report.monthly} margin={{ top: 12, right: 5, left: -20, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--color-border-default)" />
                <XAxis dataKey="month" tickFormatter={value => value.slice(5, 7) + "/" + value.slice(2, 4)} tick={{ fill: "var(--color-text-primary)", fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis allowDecimals={false} tick={{ fill: "var(--color-text-primary)", fontSize: 11 }} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={{ background: "var(--color-surface-primary)", borderColor: "var(--color-border-default)", color: "var(--color-text-primary)", borderRadius: 8 }} />
                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 12 }} />
                <Bar dataKey="paid" name="Quitadas com atraso" stackId="late" fill="var(--color-brand-primary)" maxBarSize={48} isAnimationActive={false} />
                <Bar dataKey="open" name="Vencidas em aberto" stackId="late" fill="var(--color-danger)" radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div> : <p className="py-20 text-center text-sm text-primary">Não há parcelas elegíveis neste período.</p>}
        </section>
      </div>
      <section className="odonto-card min-w-0 overflow-hidden" aria-labelledby="recurrence-members">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          <div><h3 id="recurrence-members" className="font-bold text-primary">Associados {bucket === null ? "analisados" : `· ${report.buckets[bucket].label.toLowerCase()}`}</h3>
            <p aria-live="polite" className="mt-1 text-xs text-primary">{filtered.length} associados · ordenados por quantidade de atrasos</p></div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            <input className={controlClass + " sm:!w-64"} type="search" aria-label="Buscar associado por nome ou código" placeholder="Buscar nome ou código" value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
            {bucket !== null && <button className={buttonClass} onClick={() => { setBucket(null); setPage(0); }}>Ver todos</button>}
          </div>
        </div>
        <p className="px-4 pb-3 text-xs text-primary lg:hidden">Deslize a tabela para ver todas as colunas e abrir as parcelas.</p>
        <div className="overflow-x-auto" tabIndex={0} aria-label="Tabela de associados com rolagem horizontal">
          <table className="w-full min-w-[780px] text-left text-sm">
            <caption className="sr-only">Associados e quantidade de parcelas em atraso no período selecionado</caption>
            <thead className="bg-surface-secondary text-xs text-primary"><tr>
              <th scope="col" className="px-5 py-3">Associado</th><th scope="col" className="p-3 text-right">Atrasos / analisadas</th>
              <th scope="col" className="p-3 text-right">Quitadas com atraso</th><th scope="col" className="p-3 text-right">Em aberto</th>
              <th scope="col" className="p-3 text-right">Saldo vencido</th><th scope="col" className="p-3">Histórico</th>
            </tr></thead>
            <tbody>{visible.map(member => <Fragment key={member.id}>
              <tr className="border-t border-subtle hover:bg-surface-hover">
                <th scope="row" className="px-5 py-4 font-semibold text-primary">{member.name}<span className="mt-1 block text-xs font-normal">{member.code}</span></th>
                <td className="p-3 text-right tabular-nums"><strong>{member.late} / {member.total}</strong><span className="mt-1 block text-xs">{percent(member.rate)}</span></td>
                <td className="p-3 text-right tabular-nums">{member.latePaid}</td><td className="p-3 text-right tabular-nums">{member.open}</td>
                <td className="whitespace-nowrap p-3 text-right tabular-nums">{money(member.pending)}</td>
                <td className="p-3"><button className={buttonClass} aria-expanded={expanded === member.id} aria-controls={`member-${member.id}`}
                  aria-label={`Ver parcelas de ${member.name}`} onClick={() => setExpanded(expanded === member.id ? null : member.id)}>{expanded === member.id ? "Fechar" : "Ver parcelas"}</button></td>
              </tr>
              {expanded === member.id && <tr id={`member-${member.id}`}><td colSpan={6} className="border-t border-subtle bg-surface-secondary p-5">
                <div className="mb-3 flex items-center justify-between gap-3"><h4 className="font-bold">Histórico no período · {member.code}</h4><Link href={member.href} className="font-semibold text-brand underline underline-offset-4">Abrir associado</Link></div>
                <ul className="divide-y divide-[var(--color-border-subtle)]">{member.items.map(item => <li key={item.id} className="grid grid-cols-[1fr_1fr_1.3fr_1fr] gap-4 py-3 text-xs">
                  <span>{item.installment}<span className="mt-1 block">{item.type === "orto" ? "Orto" : item.type === "clinico" ? "Clínico" : "Sem classificação"}</span></span>
                  <span>Venceu em {humanDate(item.due!)}<span className="mt-1 block">{item.payment ? `Pagamento em ${humanDate(item.payment)}` : "Sem pagamento"}</span></span>
                  <span className={item.late ? "font-semibold text-danger" : "text-primary"}>{outcomes[item.outcome]}<span className="mt-1 block font-normal">{item.late ? `${item.days} dias de atraso` : "Sem atraso"}</span></span>
                  <span className="text-right">Valor: {money(item.amount)}<span className="mt-1 block">Saldo: {money(item.pending)}</span></span>
                </li>)}</ul>
                {member.total > member.items.length && <p className="mt-3 text-xs">Exibindo as {member.items.length} parcelas mais recentes deste recorte. Use um período menor ou abra o associado para consultar as demais.</p>}
              </td></tr>}
            </Fragment>)}</tbody>
          </table>
          {!visible.length && <p className="p-8 text-center text-sm text-primary">Nenhum associado encontrado. Altere o período, os filtros ou a busca.</p>}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-subtle p-4 text-xs text-primary">
          <span>Página {currentPage + 1} de {Math.max(1, Math.ceil(filtered.length / 10))}</span>
          <div className="flex gap-2"><button className={buttonClass} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Anterior</button>
            <button className={buttonClass} disabled={(currentPage + 1) * 10 >= filtered.length} onClick={() => setPage(currentPage + 1)}>Próxima</button></div>
        </div>
      </section>
      <details className="text-xs leading-relaxed text-primary"><summary className="cursor-pointer font-semibold underline-offset-4 hover:underline">Como a reincidência é calculada</summary>
        <p className="mt-3 max-w-3xl">Reincidente é quem tem pelo menos duas parcelas em atraso no recorte. Cada parcela conta uma vez, mesmo vinculada a vários lotes. A proporção compara atrasos com parcelas analisadas do mesmo associado.</p>
        <p className="mt-2 max-w-3xl">São consideradas parcelas com vencimento até hoje. Quitações após o vencimento e saldos ainda vencidos contam como atraso. Uma parcela parcialmente paga e vencida entra somente em “Em aberto”. Parcelas acordadas, excluídas ou sem datas suficientes ficam fora do cálculo. O recorte usa a data de vencimento; a situação é a atual, em {humanDate(initialReport.today)}.</p>
      </details>
    </>}
  </section>;
}
