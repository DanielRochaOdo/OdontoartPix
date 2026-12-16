import { PageHeader } from "@/components/page-header";
import { PageSurface } from "@/components/page-surface";

export default function PunctualityLoading() {
  return <PageSurface>
    <PageHeader eyebrow="Relatórios financeiros" title="Pontualidade de Pagamentos" />
    <p role="status" className="mt-6 text-sm text-secondary">Consultando pagamentos…</p>
  </PageSurface>;
}
