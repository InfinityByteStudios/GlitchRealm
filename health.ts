import { neon } from "@neondatabase/serverless";

export default async function health(request: Request): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { Allow: "GET" },
    });
  }

  try {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not configured");
    const sql = neon(connectionString);
    await sql`SELECT 1`;
    return Response.json({ ok: true, database: "connected" });
  } catch (error) {
    console.error("Neon database health check failed:", error);
    return Response.json({ ok: false, error: "Database unavailable" }, { status: 503 });
  }
}
