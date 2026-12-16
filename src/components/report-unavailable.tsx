export function ReportUnavailable({ title }: { title: string }) {
  return <section className="odonto-card mt-6 p-5"><h2 className="text-xl font-bold text-primary">{title}</h2>
    <p role="alert" className="mt-2 text-sm text-primary">Não foi possível carregar este relatório. Confira os filtros e atualize a página para tentar novamente.</p></section>;
}
