import * as XLSX from "xlsx";
import { toCents } from "@/lib/money";
import type { UploadSourceRow } from "@/lib/campaign-upload-history-types";

export type InstallmentType = "clinico" | "orto";

export type ImportRow = {
  associatedCode: string;
  targetInstallmentId: string;
  installmentAmountCents: number;
  installmentType: InstallmentType;
  cpf?: string;
  name?: string;
  dueDate?: string;
  line: number;
};

export type ImportIssue = {
  line: number;
  associatedCode?: string;
  targetInstallmentId?: string;
  installmentAmountCents?: number | null;
  installmentType?: InstallmentType;
  cpf?: string;
  name?: string;
  dueDate?: string;
  reason: string;
};

export type ImportInspectionRow = {
  line: number;
  associatedCode?: string;
  targetInstallmentId?: string;
  installmentAmountCents?: number | null;
  installmentType?: InstallmentType;
  cpf?: string;
  name?: string;
  dueDate?: string;
};

export type MemberUpdateRow = {
  associatedCode: string;
  name?: string;
  cpf?: string;
  targetInstallmentId: string;
  installmentAmountCents?: number;
  dueDate?: string;
  line: number;
};

export type MemberUpdateIssue = {
  line: number;
  associatedCode?: string;
  reason: string;
};

function normalizeHeader(value: unknown) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function readColumn(row: Record<string, unknown>, aliases: string[]) {
  const normalizedAliases = new Set(aliases.map(normalizeHeader));
  const entry = Object.entries(row).find(([key]) => normalizedAliases.has(normalizeHeader(key)));
  return entry?.[1];
}

function normalizeAssociatedCode(value: unknown) {
  return String(value ?? "").trim();
}

function normalizeInstallmentId(value: unknown) {
  return String(value ?? "").trim();
}

function normalizeInstallmentAmount(value: unknown) {
  const parsed = toCents(value);
  if (parsed.warning) {
    return { cents: 0, valid: false };
  }

  return { cents: parsed.cents, valid: true };
}

function normalizeInstallmentType(value: unknown): InstallmentType | undefined {
  const normalized = String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

  if (normalized === "clinico") return "clinico";
  if (normalized === "orto") return "orto";
  return undefined;
}

function normalizeCpf(value: unknown) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!digits) return undefined;
  return digits.length < 11 ? digits.padStart(11, "0") : digits;
}

function normalizeDueDate(value: unknown) {
  const normalized = String(value ?? "").trim();
  return normalized || undefined;
}

export async function parseMemberFile(file: File) {
  const buffer = Buffer.from(await file.arrayBuffer());
  const extension = file.name.split(".").pop()?.toLowerCase();
  const text = buffer.toString("utf8");
  const rows: Array<Record<string, unknown>> = [];

  if (extension === "xlsx" || extension === "xls") {
    const workbook = XLSX.read(buffer, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: "",
      raw: false
    });
    if (json.length > 0) {
      rows.push(...json);
    } else {
      const aoa = XLSX.utils.sheet_to_json<Array<string | number | null>>(sheet, {
        header: 1,
        defval: "",
        raw: false
      });
      for (const [index, row] of aoa.entries()) {
        const values = Array.isArray(row) ? row : [];
        rows.push({
          nome: String(values[0] ?? ""),
          codigo_associado_empresa: String(values[1] ?? ""),
          parcela: String(values[2] ?? ""),
          valor_parcela: String(values[3] ?? ""),
          cpf: String(values[4] ?? ""),
          vencimento: String(values[5] ?? ""),
          tipo_parcela: String(values[6] ?? ""),
          __line: index + 1
        });
      }
    }
  } else {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.replace(/^\uFEFF/, "").trim())
      .filter(Boolean);
    for (const [index, line] of lines.entries()) {
      const tokens = line.split(/[;,|\t]/).map((value) => value.trim()).filter(Boolean);
      if (tokens.length === 1) {
        rows.push({ codigo_associado_empresa: tokens[0], __line: index + 1 });
        continue;
      }

      rows.push({
        nome: tokens[0] ?? "",
        codigo_associado_empresa: tokens[1] ?? "",
        parcela: tokens[2] ?? "",
        valor_parcela: tokens[3] ?? "",
        cpf: tokens[4] ?? "",
        vencimento: tokens[5] ?? "",
        tipo_parcela: tokens[6] ?? "",
        __line: index + 1
      });
    }
  }

  const imports: ImportRow[] = [];
  const issues: ImportIssue[] = [];
  const inspectedRows: ImportInspectionRow[] = [];
  const sourceRows: UploadSourceRow[] = [];
  const seen = new Set<string>();

  for (const [index, row] of rows.entries()) {
    const line = Number(row.__line ?? index + 2);
    const fields = {
      associatedCode: String(readColumn(row, ["codigo_associado_empresa","CodigoAssociadoEmpresa","codigo_associado","codigo_usuario","codigo","external_user_code"]) ?? ""),
      installmentCode: String(readColumn(row, ["parcela","id","installment_id","target_installment_id"]) ?? ""),
      amount: String(readColumn(row, ["valor da parcela","valor_parcela","valorparcela","valor","amount"]) ?? ""),
      type: String(readColumn(row, ["tipo parcela","tipo da parcela","tipo_parcela","tipoparcela","clinico_orto","classificacao"]) ?? ""),
      cpf: String(readColumn(row, ["cpf","cpf_usuario","CpfUsuario","cpf/cnpj"]) ?? ""),
      name: String(readColumn(row, ["nome","nome completo","name","associado"]) ?? ""),
      dueDate: String(readColumn(row, ["data de vencimento","data_vencimento","vencimento","due_date","dueDate"]) ?? "")
    };
    sourceRows.push({ line, fields });
    const associatedCode = normalizeAssociatedCode(
      readColumn(row, [
        "codigo_associado_empresa",
        "CodigoAssociadoEmpresa",
        "codigo_associado",
        "codigo_usuario",
        "codigo",
        "external_user_code"
      ])
    );
    const targetInstallmentId = normalizeInstallmentId(
      readColumn(row, ["parcela", "id", "installment_id", "target_installment_id"])
    );
    const installmentAmount = normalizeInstallmentAmount(
      readColumn(row, [
        "valor da parcela",
        "valor_parcela",
        "valorparcela",
        "valor",
        "amount"
      ])
    );
    const installmentType = normalizeInstallmentType(
      readColumn(row, [
        "tipo parcela",
        "tipo da parcela",
        "tipo_parcela",
        "tipoparcela",
        "clinico_orto",
        "classificacao"
      ])
    );
    const cpf = normalizeCpf(
      readColumn(row, ["cpf", "cpf_usuario", "CpfUsuario", "cpf/cnpj"])
    );
    const name = String(
      readColumn(row, ["nome", "nome completo", "name", "associado"]) ?? ""
    ).trim() || undefined;
    const dueDate = normalizeDueDate(
      readColumn(row, ["data de vencimento", "data_vencimento", "vencimento", "due_date", "dueDate"])
    );

    inspectedRows.push({
      line,
      associatedCode: associatedCode || undefined,
      targetInstallmentId: targetInstallmentId || undefined,
      installmentAmountCents: installmentAmount.valid ? installmentAmount.cents : null,
      installmentType,
      cpf,
      name,
      dueDate
    });

    if (!associatedCode) {
      issues.push({
        line,
        targetInstallmentId: targetInstallmentId || undefined,
        installmentAmountCents: installmentAmount.valid ? installmentAmount.cents : null,
        installmentType,
        cpf,
        name,
        dueDate,
        reason: "CodigoAssociadoEmpresa ausente."
      });
      continue;
    }

    if (!targetInstallmentId) {
      issues.push({
        line,
        associatedCode,
        installmentAmountCents: installmentAmount.valid ? installmentAmount.cents : null,
        installmentType,
        cpf,
        name,
        dueDate,
        reason: "Parcela ausente."
      });
      continue;
    }

    if (!installmentAmount.valid) {
      issues.push({
        line,
        associatedCode,
        targetInstallmentId,
        installmentType,
        cpf,
        name,
        dueDate,
        reason: "Valor da Parcela ausente ou invalido."
      });
      continue;
    }

    if (!installmentType) {
      issues.push({
        line,
        associatedCode,
        targetInstallmentId,
        installmentAmountCents: installmentAmount.cents,
        cpf,
        name,
        dueDate,
        reason: "Tipo da Parcela ausente ou invalido. Use Clinico ou Orto."
      });
      continue;
    }

    if (seen.has(targetInstallmentId)) {
      issues.push({
        line,
        associatedCode,
        targetInstallmentId,
        installmentAmountCents: installmentAmount.cents,
        installmentType,
        cpf,
        name,
        dueDate,
        reason: "Parcela duplicada no arquivo."
      });
      continue;
    }

    seen.add(targetInstallmentId);
    imports.push({
      associatedCode,
      targetInstallmentId,
      installmentAmountCents: installmentAmount.cents,
      installmentType,
      cpf,
      name,
      dueDate,
      line
    });
  }

  return { imports, issues, inspectedRows, sourceRows };
}

export async function parseMemberUpdateFile(file: File) {
  const buffer = Buffer.from(await file.arrayBuffer());
  const extension = file.name.split(".").pop()?.toLowerCase();
  const text = buffer.toString("utf8");
  const rows: Array<Record<string, unknown>> = [];

  if (extension === "xlsx" || extension === "xls") {
    const workbook = XLSX.read(buffer, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const json = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: "",
      raw: false
    });
    rows.push(...json);
  } else {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.replace(/^\uFEFF/, "").trim())
      .filter(Boolean);
    for (const [index, line] of lines.entries()) {
      const tokens = line.split(/[;,|\t]/).map((value) => value.trim());
      if (index === 0 && normalizeHeader(tokens[0]) === normalizeHeader("CodigoAssociadoEmpresa")) {
        continue;
      }
      rows.push({
        codigo_associado_empresa: tokens[0] ?? "",
        nome: tokens[1] ?? "",
        parcela: tokens[2] ?? "",
        valor_parcela: tokens[3] ?? "",
        cpf: tokens[4] ?? "",
        vencimento: tokens[5] ?? ""
      });
    }
  }

  const updates: MemberUpdateRow[] = [];
  const issues: MemberUpdateIssue[] = [];

  for (const [index, row] of rows.entries()) {
    const line = index + 2;
    const associatedCode = normalizeAssociatedCode(
      readColumn(row, ["codigo_associado_empresa", "CodigoAssociadoEmpresa", "codigo_associado", "codigo", "external_user_code"])
    );
    const nameValue = readColumn(row, ["nome", "nome completo", "name", "associado"]);
    const name = nameValue == null ? undefined : String(nameValue).trim() || undefined;
    const cpf = normalizeCpf(readColumn(row, ["cpf", "cpf_usuario", "CpfUsuario", "cpf/cnpj"]));
    const targetInstallmentId = normalizeInstallmentId(
      readColumn(row, ["parcela", "id", "installment_id", "target_installment_id"])
    ) || undefined;
    const rawAmount = readColumn(row, ["valor da parcela", "valor_parcela", "valorparcela", "valor", "amount"]);
    const hasAmount = rawAmount != null && String(rawAmount).trim() !== "";
    const installmentAmount = hasAmount ? normalizeInstallmentAmount(rawAmount) : null;
    const dueDate = normalizeDueDate(
      readColumn(row, ["data de vencimento", "data_vencimento", "vencimento", "due_date", "dueDate"])
    );

    if (!associatedCode) {
      issues.push({ line, reason: "CodigoAssociadoEmpresa ausente." });
      continue;
    }

    if (!targetInstallmentId) {
      issues.push({ line, associatedCode, reason: "Parcela ausente." });
      continue;
    }

    if (installmentAmount && !installmentAmount.valid) {
      issues.push({ line, associatedCode, reason: "Valor da Parcela invalido." });
      continue;
    }

    if (!name && !cpf && !dueDate && !installmentAmount) {
      issues.push({ line, associatedCode, reason: "Nenhum dado foi informado para atualizacao." });
      continue;
    }

    updates.push({
      associatedCode,
      name,
      cpf,
      targetInstallmentId,
      installmentAmountCents: installmentAmount?.cents,
      dueDate,
      line
    });
  }

  return { updates, issues };
}
