import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";
import submitHandler from "../api/remove-bg.js";
import statusHandler from "../api/remove-bg-status.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlQ0GAAAAAASUVORK5CYII=";

function mockRunpod(t) {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.RUNPOD_API_KEY;
  const originalId = process.env.RUNPOD_ENDPOINT_ID;
  process.env.RUNPOD_API_KEY = "test-key";
  process.env.RUNPOD_ENDPOINT_ID = "ofi5hg5pdmucq9";

  const calls = [];
  let statusChecks = 0;
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith("/run")) {
      return new Response(JSON.stringify({ id: "job-1", status: "IN_QUEUE" }));
    }
    if (String(url).endsWith("/status/job-1")) {
      statusChecks += 1;
      const job = statusChecks === 1
        ? { id: "job-1", status: "IN_PROGRESS" }
        : { id: "job-1", status: "COMPLETED", output: { image: PNG } };
      return new Response(JSON.stringify(job));
    }
    return originalFetch(url, options);
  };

  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.RUNPOD_API_KEY;
    else process.env.RUNPOD_API_KEY = originalKey;
    if (originalId === undefined) delete process.env.RUNPOD_ENDPOINT_ID;
    else process.env.RUNPOD_ENDPOINT_ID = originalId;
  });
  return { calls, originalFetch };
}

function response() {
  return {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; },
  };
}

test("Vercel functions submit a frame and return its completed PNG", async (t) => {
  const { calls } = mockRunpod(t);
  const submitted = response();
  await submitHandler({ method: "POST", body: { imageData: `data:image/png;base64,${PNG}` } }, submitted);
  assert.equal(submitted.statusCode, 200);
  assert.deepEqual(JSON.parse(submitted.body), { id: "job-1" });
  assert.equal(calls[0].url, "https://api.runpod.ai/v2/ofi5hg5pdmucq9/run");
  assert.deepEqual(JSON.parse(calls[0].options.body), { input: { image: PNG } });
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-key");

  const pending = response();
  await statusHandler({ method: "GET", query: { id: "job-1" } }, pending);
  assert.equal(pending.statusCode, 202);

  const completed = response();
  await statusHandler({ method: "GET", query: { id: "job-1" } }, completed);
  assert.equal(completed.statusCode, 200);
  assert.equal(completed.headers["Content-Type"], "image/png");
  assert.equal(completed.body.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
});

test("Vite exposes both API routes during local development", async (t) => {
  const { originalFetch } = mockRunpod(t);
  const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  await server.listen();
  const baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`;

  const submitted = await originalFetch(`${baseUrl}/api/remove-bg`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ imageData: `data:image/png;base64,${PNG}` }),
  });
  assert.equal(submitted.status, 200);
  assert.deepEqual(await submitted.json(), { id: "job-1" });

  const pending = await originalFetch(`${baseUrl}/api/remove-bg-status?id=job-1`);
  assert.equal(pending.status, 202);
  const completed = await originalFetch(`${baseUrl}/api/remove-bg-status?id=job-1`);
  assert.equal(completed.status, 200);
  assert.equal(completed.headers.get("content-type"), "image/png");
});
