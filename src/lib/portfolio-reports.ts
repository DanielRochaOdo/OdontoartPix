export type ReportScope = { campaigns: string[]; batches: string[]; plan: string };
export type ReportFilterOptions = {
  campaigns: { id: string; name: string }[];
  batches: { id: string; name: string; campaignId: string }[];
};
export const emptyScope: ReportScope = { campaigns: [], batches: [], plan: "all" };
export const money = (cents: number | null) => cents === null ? "—" : (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const humanDate = (iso: string) => iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : "—";
export const shortDate = (iso: string) => iso.slice(8, 10) + "/" + iso.slice(5, 7);
export const percent = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%";
export const reportToday = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Fortaleza", year: "numeric", month: "2-digit", day: "2-digit"
}).format(new Date());
export function shiftDay(iso: string, days: number) {
  const date = new Date(iso + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T12:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function readReportScope(params: URLSearchParams): ReportScope {
  const ids = (key: string) => {
    const values = [...new Set(params.getAll(key))];
    if (values.length > 100 || values.some(id => !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id))) {
      throw new Error("Campanha ou lote inválido.");
    }
    return values;
  };
  const plan = params.get("plan") || "all";
  if (!["all", "clinico", "orto", "sem-classificacao"].includes(plan)) throw new Error("Tipo de parcela inválido.");
  return { campaigns: ids("campaignId"), batches: ids("batchId"), plan };
}
export function reportSearch(scope: ReportScope, values: Record<string, string | number | null> = {}) {
  const params = new URLSearchParams();
  scope.campaigns.forEach(id => params.append("campaignId", id));
  scope.batches.forEach(id => params.append("batchId", id));
  params.set("plan", scope.plan);
  Object.entries(values).forEach(([key, value]) => { if (value !== null) params.set(key, String(value)); });
  return params.toString();
}
export function readPortfolioDays(params: URLSearchParams) {
  const days = Number(params.get("days") || "90");
  if (![30, 60, 90, 180].includes(days)) throw new Error("Período de evolução inválido.");
  return days;
}
export type RecurrenceFilters = ReportScope & { from: string; to: string; bucket: number | null; search: string; page: number };
export function readRecurrenceFilters(params: URLSearchParams, today = reportToday()): RecurrenceFilters {
  const from = params.get("from") ?? shiftDay(today, -89);
  const to = params.get("to") || today;
  if ((from && !validDate(from)) || !validDate(to) || (from && from > to) || to > today) throw new Error("Período dos vencimentos inválido.");
  const bucket = params.has("bucket") ? Number(params.get("bucket")) : null;
  if (bucket !== null && ![0, 1, 2, 3].includes(bucket)) throw new Error("Grupo de atraso inválido.");
  const search = (params.get("search") ?? "").trim();
  const page = Number(params.get("page") || "0");
  if (search.length > 150 || !Number.isInteger(page) || page < 0 || page > 100000) throw new Error("Busca ou página inválida.");
  return { ...readReportScope(params), from, to, bucket, search, page };
}

export type DailyPoint = { date: string; pending: number | null; agreed: number | null; received: number;
  pendingChange: number | null; agreedChange: number | null; imported: number; paymentCount: number };
export type PortfolioReport = {
  today: string; startedOn: string; hasData: boolean; installmentCount: number; partialBalance: number;
  undatedReceived: number; opening: { pending: number | null; agreed: number | null };
  points: DailyPoint[]; totals: { received: number; imported: number };
};
export type PortfolioSource = {
  startedOn: string; installmentCount: number; partialBalance: number; undatedReceived: number;
  changes: { date: string; pending: number; agreed: number; imported: number }[];
  payments: { date: string; received: number; count: number }[];
};
export function buildPortfolioReport(source: PortfolioSource, today: string, days: number): PortfolioReport {
  const from = shiftDay(today, -(days - 1));
  const changes = new Map(source.changes.map(row => [row.date, row]));
  const payments = new Map(source.payments.map(row => [row.date, row]));
  let pending = 0, agreed = 0;
  for (const row of source.changes) if (row.date < from) { pending += row.pending; agreed += row.agreed; }
  const opening = { pending: from > source.startedOn ? pending : null, agreed: from > source.startedOn ? agreed : null };
  const points: DailyPoint[] = [];
  const totals = { received: 0, imported: 0 };
  for (let date = from; date <= today; date = shiftDay(date, 1)) {
    const change = changes.get(date);
    pending += change?.pending ?? 0; agreed += change?.agreed ?? 0;
    const received = payments.get(date)?.received ?? 0;
    const imported = change?.imported ?? 0;
    points.push({ date, pending: date >= source.startedOn ? pending : null, agreed: date >= source.startedOn ? agreed : null,
      pendingChange: date > source.startedOn ? change?.pending ?? 0 : null,
      agreedChange: date > source.startedOn ? change?.agreed ?? 0 : null,
      received, imported, paymentCount: payments.get(date)?.count ?? 0 });
    totals.received += received; totals.imported += imported;
  }
  return { today, startedOn: source.startedOn, hasData: source.installmentCount > 0, installmentCount: source.installmentCount,
    partialBalance: source.partialBalance, undatedReceived: source.undatedReceived, opening, points, totals };
}
export type RecurrenceItem = { id: string; installment: string; due: string; payment: string | null; type: string;
  amount: number; pending: number; outcome: "latePaid" | "open" | "onTime" | "dueToday"; late: boolean; days: number };
export type RecurrenceMember = { id: string; name: string; code: string; href: string; total: number; late: number;
  latePaid: number; open: number; pending: number; rate: number; items: RecurrenceItem[] };
export type RecurrenceReportData = { today: string; memberCount: number; recurrent: number; rate: number; latePaid: number; open: number;
  buckets: { bucket: number; label: string; count: number }[]; monthly: { month: string; paid: number; open: number }[];
  matchedCount: number; page: number; members: RecurrenceMember[] };
