import { Pool, type PoolClient } from "pg";
import { expect } from "vitest";

/** Keeps all reads and fixtures on the same transaction in a local test database. */
export async function withSyncTestTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const database = process.env.DATABASE_NAME;
  expect(process.env.DATABASE_HOST).toBe("127.0.0.1");
  expect(["odontoart_pix_ci", "odontoart_pix_lab_test"]).toContain(database);
  const pool = new Pool({
    host: "127.0.0.1", port: Number(process.env.DATABASE_PORT), database,
    user: process.env.DATABASE_USER, password: process.env.DATABASE_PASSWORD, ssl: false, max: 1
  });
  try {
    const client = await pool.connect();
    try {
      expect((await client.query("select current_database() as db")).rows[0].db).toBe(database);
      await client.query("begin");
      try {
        return await run(client);
      } finally {
        await client.query("rollback");
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}
