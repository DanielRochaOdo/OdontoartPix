"use client";

import Link from "next/link";
import { useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { humanDate, money, reportSearch, shortDate, type DailyPoint, type PortfolioReport, type ReportFilterOptions, type ReportScope } from "@/lib/portfolio-reports";
import { buttonClass, controlClass, ReportScopeControls } from "@/components/report-scope";
import { useFinancialReport } from "@/components/use-financial-report";

const series = [
  { key: "pending", label: "Saldo pendente", color: "var(--color-brand-primary)" },
  { key: "agreed", label: "Saldo em acordo", color: "var(--color-warning)" },
  { key: "received", label: "Recebido no dia", color: "var(--color-info)" }
] as const;
const axisMoney = (value: number) => (value / 100).toLocaleString("pt-BR", { notation: "compact", maximumFractionDigits: 1 });

export function PortfolioEvolution({ initialReport, initialScope, options, compact = false }: {
  initialReport: PortfolioReport; initialScope: ReportScope; options: ReportFilterOptions; compact?: boolean;
}) {
  const [scope, setScope] = useState(initialScope);
  const [days, setDays] = useState(initialReport.points.length);
  const [selectedDay, setSelectedDay] = useState(initialReport.today);
  const [chartRevision, setChartRevision] = useState(0);
  const [visible, setVisible] = useState({ pending: true, agreed: true, received: true });
  const query = reportSearch(scope, { days });
  const { data: history, loading, error, retry } = useFinancialReport(initialReport, "/api/reports/portfolio-evolution?" + query);
  const selectDay = (date: string) => { setSelectedDay(date); setChartRevision(value => value + 1); };
  return <section id="evolucao-carteira" className="mt-6 min-w-0 space-y-5" aria-labelledby={compact ? "portfolio-compact-title" : "portfolio-title"} aria-busy={loading}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 id={compact ? "portfolio-compact-title" : "portfolio-title"} className="text-xl font-bold text-primary">Evolução diária da carteira</h2>
        <p className="mt-1 max-w-3xl text-sm text-primary">{compact ? "Últimos 30 dias · acompanha os filtros de campanha e lote acima." : "Acompanhe o saldo da carteira e entenda o que mudou em cada dia."}</p></div>
      {compact && <Link href={"/resumo-analise?tab=evolucao&" + query} className={buttonClass}>Ver análise completa</Link>}
    </div>
    {history && <p className="rounded-lg border border-default bg-surface-secondary px-4 py-3 text-xs leading-relaxed text-primary">
      Saldos registrados a partir de <strong>{humanDate(history.startedOn)}</strong>. Os dias anteriores não têm histórico de saldos.
      O dia atual mostra a última informação disponível.
    </p>}
    {!compact && <div className="odonto-card space-y-4 p-4 sm:p-5">
      <ReportScopeControls options={options} value={scope} onChange={setScope} />
      <div className="flex flex-wrap items-end gap-4">
        <label className="w-full space-y-1.5 text-xs font-semibold text-primary sm:w-56">Período da evolução
          <select value={days} className={controlClass} onChange={event => setDays(Number(event.target.value))}>
            {[30, 60, 90, 180].map(value => <option key={value} value={value}>Últimos {value} dias</option>)}
          </select>
        </label>
        {history && <p className="pb-2 text-xs text-primary">{humanDate(history.points[0].date)} a {humanDate(history.today)} · {history.installmentCount.toLocaleString("pt-BR")} parcelas únicas</p>}
      </div>
    </div>}
    {loading && <p role="status" className="text-sm text-primary">Atualizando evolução…</p>}
    {error && <div role="alert" className="odonto-card p-4 text-sm text-primary">{error} <button className={buttonClass} onClick={retry}>Tentar novamente</button></div>}
    {history && renderResults(history)}
  </section>;

  function renderResults(history: PortfolioReport) {
    if (!history.hasData) return <div className="odonto-card p-10 text-center text-sm text-primary">Não há parcelas para os filtros selecionados. Escolha outra campanha, lote ou tipo de parcela.</div>;
    const final = history.points[history.points.length - 1];
    const selected = history.points.find(point => point.date === selectedDay) ?? final;
    const previous = history.points[history.points.indexOf(selected) - 1] ?? history.opening;
    const delta = final.pending !== null && history.opening.pending !== null ? final.pending - history.opening.pending : null;
    const average = history.totals.received / history.points.length;
    const movements = history.points.filter(point => point.received || point.imported || point.pendingChange || point.agreedChange).slice().reverse();
    return <>
      <dl className={`grid gap-4 border-y border-subtle py-5 sm:grid-cols-2 ${compact ? "xl:grid-cols-4" : "xl:grid-cols-5"}`}>
        <div><dt className="text-xs text-primary">Saldo pendente ao final</dt><dd className="mt-1 text-2xl font-bold tabular-nums text-brand">{money(final.pending)}</dd>
          <p className="mt-1 text-xs text-primary">{delta === null ? "Sem saldo anterior para comparação" : delta === 0 ? "Sem variação no período" : `${delta > 0 ? "Aumento" : "Redução"} de ${money(Math.abs(delta))} no período`}</p></div>
        <div><dt className="text-xs text-primary">Recebido no período</dt><dd className="mt-1 text-2xl font-bold tabular-nums text-primary">{money(history.totals.received)}</dd><p className="mt-1 text-xs text-primary">Soma dos pagamentos dos dias exibidos</p></div>
        <div><dt className="text-xs text-primary">Saldo em acordo ao final</dt><dd className="mt-1 text-2xl font-bold tabular-nums text-primary">{money(final.agreed)}</dd><p className="mt-1 text-xs text-primary">Valor separado do saldo pendente</p></div>
        <div><dt className="text-xs text-primary">Média de pagamento por dia</dt><dd className="mt-1 text-2xl font-bold tabular-nums text-primary">{money(average)}</dd><p className="mt-1 text-xs text-primary">Total recebido ÷ {history.points.length} dias, incluindo dias sem pagamento</p></div>
        {!compact && <div><dt className="text-xs text-primary">Entradas registradas no período</dt><dd className="mt-1 text-2xl font-bold tabular-nums text-primary">{money(history.totals.imported)}</dd><p className="mt-1 text-xs text-primary">Disponíveis desde {humanDate(history.startedOn)}</p></div>}
      </dl>
      {history.partialBalance > 0 && <p className="text-xs text-primary">O saldo pendente inclui {money(history.partialBalance)} ainda em aberto em parcelas com pagamento parcial.</p>}
      {history.undatedReceived > 0 && <p className="text-xs text-primary">Há {money(history.undatedReceived)} recebidos sem data válida. Esses valores não entram no gráfico nem na média diária.</p>}
      <div className="odonto-card min-w-0 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-x-5 gap-y-3">{series.map(item => <label key={item.key} className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-primary">
            <input type="checkbox" checked={visible[item.key]} className="h-4 w-4 accent-[var(--color-brand-primary)]" onChange={event => setVisible({ ...visible, [item.key]: event.target.checked })} />
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: item.color }} />{item.label}
          </label>)}</div>
          {!compact && <span className="text-xs text-primary">Selecione um dia no gráfico para detalhar.</span>}
        </div>
        <div className="mb-2 mt-5 flex justify-between gap-4 text-[11px] text-primary"><span>Saldos · R$</span><span>Recebido no dia · R$</span></div>
        <div className={compact ? "h-64 min-w-0" : "h-80 min-w-0"} role="img" aria-label="Evolução diária: linhas mostram saldos registrados; barras mostram recebimentos. Os valores estão no detalhamento por dia.">
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <ComposedChart key={query + ":" + chartRevision} data={history.points} margin={{ top: 12, right: 0, left: 0, bottom: 5 }} onClick={state => { if (!compact && state.activeLabel) setSelectedDay(String(state.activeLabel)); }}>
              <CartesianGrid vertical={false} stroke="var(--color-border-default)" />
              <XAxis dataKey="date" tickFormatter={shortDate} minTickGap={36} tick={{ fill: "var(--color-text-primary)", fontSize: 11 }} tickLine={false} axisLine={false} />
              <YAxis yAxisId="balance" width={45} tickFormatter={axisMoney} tick={{ fill: "var(--color-text-primary)", fontSize: 11 }} axisLine={false} tickLine={false} />
              <YAxis yAxisId="payment" orientation="right" width={40} tickFormatter={axisMoney} tick={{ fill: "var(--color-text-primary)", fontSize: 11 }} axisLine={false} tickLine={false} />
              <Tooltip trigger={compact ? "hover" : "click"} content={({ active, payload }) => {
                const point = payload?.[0]?.payload as DailyPoint | undefined;
                return active && point ? <div className="rounded-lg border border-default bg-surface-primary p-3 text-xs text-primary shadow-lg">
                  <p className="mb-2 font-bold">{humanDate(point.date)}</p>
                  {series.filter(item => visible[item.key]).map(item => <p key={item.key} className="mt-1 flex justify-between gap-4"><span>{item.label}</span><strong>{money(point[item.key])}</strong></p>)}
                  {point.pending === null && <p className="mt-2">Sem histórico de saldos neste dia.</p>}
                </div> : null;
              }} />
              {visible.received && <Bar yAxisId="payment" dataKey="received" name="Recebido no dia" fill="var(--color-info)" fillOpacity={0.85} radius={[2, 2, 0, 0]} maxBarSize={18} isAnimationActive={false} />}
              {visible.agreed && <Line yAxisId="balance" type="stepAfter" dataKey="agreed" stroke="var(--color-warning)" strokeWidth={2} strokeDasharray="5 4" dot={{ r: 2 }} isAnimationActive={false} />}
              {visible.pending && <Line yAxisId="balance" type="stepAfter" dataKey="pending" stroke="var(--color-brand-primary)" strokeWidth={2.5} dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />}
              {visible.pending && history.points.filter(point => point.pending !== null && (point.pendingChange || point.date === history.startedOn || point.date === history.today)).map(point => <ReferenceDot key={point.date}
                yAxisId="balance" x={point.date} y={point.pending!} r={3.5} fill="var(--color-brand-primary)" stroke="var(--color-surface-primary)" strokeWidth={1.5} />)}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <p className="mt-3 text-xs text-primary">Os pontos mostram registros de saldo. A ausência de linha indica falta de histórico.</p>
        {!Object.values(visible).some(Boolean) && <p role="status" className="mt-3 text-sm text-primary">Selecione uma série acima para exibir o gráfico.</p>}
      </div>
      {!compact && <>
        <section className="odonto-card p-4 sm:p-5" aria-labelledby="portfolio-day-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 id="portfolio-day-title" className="font-bold text-primary">Movimentação de {humanDate(selected.date)}</h3>
            <label className="flex items-center gap-2 text-xs font-semibold text-primary">Consultar dia<input type="date" className={controlClass + " !w-auto"} value={selected.date} min={history.points[0].date} max={history.today} onChange={event => selectDay(event.target.value)} /></label>
          </div>
          <dl aria-live="polite" className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {([["Saldo pendente anterior", previous.pending], ["Variação observada", selected.pendingChange], ["Saldo pendente ao final", selected.pending], ["Recebido no dia", selected.received]] as const).map(([label, value]) =>
              <div key={label}><dt className="text-xs text-primary">{label}</dt><dd className="mt-2 text-lg font-bold tabular-nums text-primary">{money(value)}</dd></div>)}
          </dl>
          <p className="mt-4 border-t border-subtle pt-4 text-xs text-primary">{selected.paymentCount} parcelas com recebimento · Saldo em acordo: {money(selected.agreed)}</p>
        </section>
        <details className="odonto-card overflow-hidden" open>
          <summary className="cursor-pointer p-4 font-bold text-primary sm:p-5">Dias com movimentação <span className="text-sm font-normal">({movements.length})</span></summary>
          <p className="px-4 pb-3 text-xs text-primary lg:hidden">Deslize a tabela para consultar todos os valores.</p>
          <div className="max-h-80 overflow-auto" tabIndex={0} aria-label="Tabela de movimentações com rolagem">
            <table className="w-full min-w-[720px] text-left text-xs tabular-nums">
              <caption className="sr-only">Recebimentos e saldos registrados por dia. Selecione a data para detalhar.</caption>
              <thead className="sticky top-0 bg-surface-secondary text-primary"><tr><th scope="col" className="px-5 py-3">Data</th>{["Entradas registradas", "Recebido", "Variação do saldo", "Saldo em acordo", "Saldo pendente"].map(label => <th scope="col" className="p-3 text-right" key={label}>{label}</th>)}</tr></thead>
              <tbody>{movements.map(point => <tr key={point.date} className="border-t border-subtle hover:bg-surface-hover">
                <th scope="row" className="px-5 py-3"><button className="font-semibold text-brand underline underline-offset-4" onClick={() => selectDay(point.date)}>{humanDate(point.date)}</button></th>
                {[point.date < history.startedOn ? null : point.imported, point.received, point.pendingChange, point.agreed, point.pending].map((value, index) => <td key={index} className="whitespace-nowrap p-3 text-right">{money(value)}</td>)}
              </tr>)}</tbody>
            </table>
            {!movements.length && <p className="p-6 text-sm text-primary">Nenhuma movimentação disponível neste período.</p>}
          </div>
        </details>
      </>}
      <p className="max-w-4xl text-xs leading-relaxed text-primary">A evolução considera as parcelas atualmente vinculadas às campanhas e lotes selecionados. Novas entradas, pagamentos, acordos, exclusões e ajustes podem alterar os saldos. Acordo não é recebimento. Os recebimentos usam a data de pagamento informada no ERP; em pagamentos por etapas, o valor acumulado fica associado à data informada.</p>
    </>;
  }
}
