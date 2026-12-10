import assert from "node:assert/strict";
import { test } from "node:test";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlQ0GAAAAAASUVORK5CYII=";
const ENV_KEYS = ["SUPABASE_URL", "SUPABASE_API_KEY", "SUPABASE_ANON_KEY", "SUPABASE_BUCKET", "SUPABASE_FOLDER", "VITE_SUPABASE_URL", "VITE_SUPABASE_API_KEY", "VITE_SUPABASE_ANON_KEY", "VITE_SUPABASE_BUCKET", "VITE_SUPABASE_FOLDER"];

function setup(t, { configured = true, uploadStatus = 200, tableStatus = 201 } = {}) {
  const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  if (configured) {
    process.env.VITE_SUPABASE_URL = "https://storage.example.test";
    process.env.VITE_SUPABASE_ANON_KEY = "test-key";
  }
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    const status = String(url).includes("/storage/") ? uploadStatus : tableStatus;
    return new Response(status >= 400 ? "Permission denied" : "{}", { status });
  });
  t.after(() => {
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  });
  return calls;
}

async function request(body = { imageData: `data:image/png;base64,${PNG}` }, method = "POST") {
  const { default: handler } = await import("../api/save-output-image.js");
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; },
  };
  await handler({ method, body }, res);
  return res;
}

test("Vercel save endpoint uploads the PNG and returns a hosted QR download", async (t) => {
  const calls = setup(t);
  const res = await request(JSON.stringify({ imageData: `data:image/png;base64,${PNG}`, details: { name: "Guest", mobile: "123" } }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "application/json");
  const result = JSON.parse(res.body);
  assert.match(calls[0].url, /^https:\/\/storage.example.test\/storage\/v1\/object\/AI%20Artistry\/go-hybrid\/photo-strip-.+\.png$/);
  assert.deepEqual(calls[0].options.body, Buffer.from(PNG, "base64"));
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-key");
  assert.equal(result.download.url, result.storage.publicUrl);
  assert.match(result.download.qrCode, /^data:image\/png;base64,/);
  const row = JSON.parse(calls[1].options.body);
  assert.equal(row.image_url, result.download.url);
  assert.equal(row.name, "Guest");
  assert.equal(row.phone, "123");
});

test("guest table failure still returns the uploaded photo QR", async (t) => {
  setup(t, { tableStatus: 403 });
  const res = await request();
  assert.equal(res.statusCode, 200);
  const result = JSON.parse(res.body);
  assert.match(result.download.qrCode, /^data:image\/png;base64,/);
  assert.match(result.tableError, /403/);
});

test("missing Supabase environment returns a clear configuration error", async (t) => {
  const calls = setup(t, { configured: false });
  const res = await request();
  assert.equal(res.statusCode, 503);
  assert.match(res.body, /Supabase is not configured/);
  assert.equal(calls.length, 0);
});

test("upload denial reports failure without returning a broken QR", async (t) => {
  const calls = setup(t, { uploadStatus: 403 });
  const res = await request();
  assert.equal(res.statusCode, 502);
  assert.match(res.body, /403/);
  assert.equal(calls.length, 1);
});

test("invalid requests never upload an image", async (t) => {
  const calls = setup(t);
  assert.equal((await request({}, "GET")).statusCode, 405);
  assert.equal((await request({ imageData: "invalid" })).statusCode, 400);
  assert.equal((await request({ imageData: "data:image/png;base64,aGVsbG8=" })).statusCode, 400);
  assert.equal((await request("{invalid json")).statusCode, 400);
  assert.equal((await request({ imageData: `data:image/png;base64,${"A".repeat(4 * 1024 * 1024 + 4)}` })).statusCode, 413);
  assert.equal(calls.length, 0);
});
