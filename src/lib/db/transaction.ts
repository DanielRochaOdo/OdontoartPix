import type { PoolClient, QueryResultRow } from "pg";
import { getDbPool } from "@/lib/db/pool";

export async function withTransaction<T>(
  operation: (client: PoolClient) => Promise<T>,
  options?: { readOnly: boolean }
) {
  const client = await getDbPool().connect();
  let discard = false;
  try {
    await client.query(options?.readOnly ? "begin read only" : "begin");
    const result = await operation(client);
    await client.query("commit");
    return result;
  } catch (error) {
    try {
      await client.query("rollback");
    } catch (rollbackError) {
      discard = true;
      throw new AggregateError(
        [error, rollbackError],
        `Falha na transação (${String(error)}) e no rollback (${String(rollbackError)}). Conexão descartada.`,
        { cause: error }
      );
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function clientQuery<T extends QueryResultRow = QueryResultRow>(
  client: PoolClient,
  text: string,
  values: readonly unknown[] = []
) {
  return client.query<T>(text, [...values]);
}
