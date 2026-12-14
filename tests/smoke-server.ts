// Smoke test do servidor HTTP e do webhook (sem Discord real).
// Roda com: node dist/... nao; use: npx tsx tests/smoke-server.ts
import { openDatabase } from "../src/db/index";
import { migrate } from "../src/db/migrations";
import { createWebServer } from "../src/web/server";

const db = openDatabase(":memory:");
migrate(db);

const fakeClient = {} as never;
const app = createWebServer(db, fakeClient);
const server = app.listen(0, async () => {
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const health = await fetch(`http://127.0.0.1:${port}/health`);
  console.log("GET /health ->", health.status, await health.text());

  const webhook = await fetch(`http://127.0.0.1:${port}/webhook/mercadopago?data.id=abc&type=payment`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "payment", data: { id: "abc" } }),
  });
  console.log("POST /webhook/mercadopago (sem segredo/access token) ->", webhook.status, await webhook.text());

  server.close();
  process.exit(0);
});
