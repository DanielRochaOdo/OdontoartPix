import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseMemberFile } from "@/lib/imports";

describe("historico por lote", () => {
  it("preserva valores originais das sete colunas e as linhas rejeitadas", async () => {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Nome", "CodigoAssociadoEmpresa", "Parcela", "Valor da Parcela", "CPF", "Vencimento", "Tipo Parcela"],
      ["Pessoa A", "00123", "00077", "12,34", "00123456789", "01/12/2026", "Clínico"],
      ["Pessoa B", "00123", "00077", "12,34", "", "", "Clínico"],
      ["Pessoa C", "00124", "00078", "inválido", "", "", "Implante"]
    ]);
    XLSX.utils.book_append_sheet(book, sheet, "Modelo");
    const buffer = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
    const parsed = await parseMemberFile(new File([buffer], "qualquer.xlsx"));
    expect(parsed.sourceRows).toHaveLength(3);
    expect(parsed.sourceRows[0].fields).toEqual({
      name: "Pessoa A", associatedCode: "00123", installmentCode: "00077",
      amount: "12,34", cpf: "00123456789", dueDate: "01/12/2026", type: "Clínico"
    });
    expect(parsed.sourceRows[2].fields).toMatchObject({ amount: "inválido", type: "Implante" });
    expect(parsed.imports).toHaveLength(1);
    expect(parsed.issues).toHaveLength(2);
    expect(parsed.issues[0].reason).toContain("duplicada");
  });

  it("captura na transação existente sem acionar processamento e exibe o botão junto ao modelo", () => {
    const importer = readFileSync("src/app/api/campanhas/importar-v2/route.ts", "utf8");
    const page = readFileSync("src/app/(protected)/campanhas/page.tsx", "utf8");
    const api = readFileSync("src/app/api/campanhas/historico-uploads/route.ts", "utf8");
    const ui = readFileSync("src/components/campaign-upload-history.tsx", "utf8");
    expect(importer.indexOf("await withTransaction")).toBeLessThan(importer.indexOf("await recordCampaignUpload(client"));
    expect(importer).toContain("jobsCreated: 0");
    expect(page.indexOf("Baixar modelo XLSX")).toBeLessThan(page.indexOf("<CampaignUploadHistory />"));
    expect(api).toContain('requireApiUser(["administrador", "operador", "visualizador"])');
    expect(api).toContain('private, no-store');
    expect(ui).toContain('row.payment_status === "paid"');
    expect(ui).toContain("Base atual do lote (reconstruída)");
  });
});
