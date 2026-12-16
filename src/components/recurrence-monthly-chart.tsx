"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { RecurrenceReportData } from "@/lib/portfolio-reports";

export default function RecurrenceMonthlyChart({ monthly }: { monthly: RecurrenceReportData["monthly"] }) {
  return <ResponsiveContainer width="100%" height="100%" minWidth={0}>
    <BarChart data={monthly} margin={{ top: 12, right: 5, left: -20, bottom: 0 }}>
      <CartesianGrid vertical={false} stroke="var(--color-border-default)" />
      <XAxis dataKey="month" tickFormatter={value => value.slice(5, 7) + "/" + value.slice(2, 4)} tick={{ fill: "var(--color-text-primary)", fontSize: 11 }} tickLine={false} axisLine={false} />
      <YAxis allowDecimals={false} tick={{ fill: "var(--color-text-primary)", fontSize: 11 }} tickLine={false} axisLine={false} />
      <Tooltip contentStyle={{ background: "var(--color-surface-primary)", borderColor: "var(--color-border-default)", color: "var(--color-text-primary)", borderRadius: 8 }} />
      <Legend wrapperStyle={{ fontSize: 11, paddingTop: 12 }} />
      <Bar dataKey="paid" name="Quitadas com atraso" stackId="late" fill="var(--color-brand-primary)" maxBarSize={48} isAnimationActive={false} />
      <Bar dataKey="open" name="Vencidas em aberto" stackId="late" fill="var(--color-danger)" radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false} />
    </BarChart>
  </ResponsiveContainer>;
}
