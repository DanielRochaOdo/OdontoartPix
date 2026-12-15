"use client";

import type { ReportFilterOptions, ReportScope } from "@/lib/portfolio-reports";
export const controlClass = "min-h-10 w-full rounded-lg border border-default bg-surface-primary px-3 py-2 text-sm text-primary outline-offset-2 focus-visible:outline-2 focus-visible:outline-brand";
export const buttonClass = "rounded-lg border border-default bg-surface-primary px-3 py-2 text-xs font-semibold text-primary hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

export function ReportScopeControls({ options, value, onChange }: {
  options: ReportFilterOptions; value: ReportScope; onChange: (value: ReportScope) => void;
}) {
  const batches = options.batches.filter(batch => !value.campaigns.length || value.campaigns.includes(batch.campaignId));
  return <div className="grid gap-3 sm:grid-cols-3">
    <label className="space-y-1.5 text-xs font-semibold text-primary">Campanha
      <select className={controlClass} value={value.campaigns.length > 1 ? "selection" : value.campaigns[0] ?? ""}
        onChange={event => onChange({ ...value, campaigns: event.target.value ? [event.target.value] : [], batches: [] })}>
        {value.campaigns.length > 1 && <option value="selection" disabled>{value.campaigns.length} campanhas selecionadas</option>}
        <option value="">Todas as campanhas</option>{options.campaigns.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>
    <label className="space-y-1.5 text-xs font-semibold text-primary">Lote
      <select className={controlClass} value={value.batches.length > 1 ? "selection" : value.batches[0] ?? ""}
        onChange={event => onChange({ ...value, batches: event.target.value ? [event.target.value] : [] })}>
        {value.batches.length > 1 && <option value="selection" disabled>{value.batches.length} lotes selecionados</option>}
        <option value="">Todos os lotes</option>{batches.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>
    <label className="space-y-1.5 text-xs font-semibold text-primary">Tipo de parcela
      <select className={controlClass} value={value.plan} onChange={event => onChange({ ...value, plan: event.target.value })}>
        <option value="all">Todos os tipos</option><option value="clinico">Clínico</option><option value="orto">Orto</option><option value="sem-classificacao">Sem classificação</option>
      </select>
    </label>
  </div>;
}
