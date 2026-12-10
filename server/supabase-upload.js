const DEFAULT_BUCKET = "AI Artistry";
const DEFAULT_FOLDER = "go-hybrid";

function encodeObjectPath(path) {
  return path
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function getSupabaseConfig(env) {
  return {
    url: (env.SUPABASE_URL || env.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, ""),
    key: (
      env.SUPABASE_API_KEY ||
      env.SUPABASE_ANON_KEY ||
      env.VITE_SUPABASE_API_KEY ||
      env.VITE_SUPABASE_ANON_KEY ||
      ""
    ).trim(),
    bucket: (env.SUPABASE_BUCKET || env.VITE_SUPABASE_BUCKET || DEFAULT_BUCKET).trim(),
    folder: (env.SUPABASE_FOLDER || env.VITE_SUPABASE_FOLDER || DEFAULT_FOLDER)
      .trim()
      .replace(/^\/+|\/+$/g, ""),
  };
}

export function isSupabaseConfigured(config) {
  return Boolean(config?.url && config?.key && config?.bucket);
}

export function getPublicUrl(config, objectName) {
  return `${config.url}/storage/v1/object/public/${encodeObjectPath(
    config.bucket
  )}/${encodeObjectPath(objectName)}`;
}

export async function uploadPhotoStrip(imageBuffer, filename, config) {
  const objectName = [config.folder, filename].filter(Boolean).join("/");
  const endpoint = `${config.url}/storage/v1/object/${encodeObjectPath(
    config.bucket
  )}/${encodeObjectPath(objectName)}`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${config.key}`,
      "Content-Type": "image/png",
      "Cache-Control": "max-age=31536000",
      "x-upsert": "true",
    },
    body: imageBuffer,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Supabase upload failed (${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""})`
    );
  }

  return {
    bucket: config.bucket,
    path: objectName,
    publicUrl: getPublicUrl(config, objectName),
  };
}
