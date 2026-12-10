import { randomUUID } from "node:crypto";
import QRCode from "qrcode";
import { saveGuestRecord } from "../server/supabase-guest.js";
import { getSupabaseConfig, isSupabaseConfigured, uploadPhotoStrip } from "../server/supabase-upload.js";

// Keep the base64 JSON request below Vercel's request body limit.
const MAX_IMAGE_BASE64_LENGTH = 4 * 1024 * 1024;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.statusCode = 405;
    res.end("Method not allowed");
    return;
  }

  const config = getSupabaseConfig(process.env);
  if (!isSupabaseConfigured(config)) {
    res.statusCode = 503;
    res.end("Supabase is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY, then redeploy.");
    return;
  }

  let body;
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  } catch {
    res.statusCode = 400;
    res.end("Expected a JSON body");
    return;
  }

  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(body?.imageData || "");
  if (!match) {
    res.statusCode = 400;
    res.end("Expected a PNG data URL");
    return;
  }
  if (match[1].length > MAX_IMAGE_BASE64_LENGTH) {
    res.statusCode = 413;
    res.end("Image must be under 3 MB");
    return;
  }
  const imageBuffer = Buffer.from(match[1], "base64");
  if (imageBuffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    res.statusCode = 400;
    res.end("Expected a PNG image");
    return;
  }

  try {
    const filename = `photo-strip-${randomUUID()}.png`;
    const storage = await uploadPhotoStrip(imageBuffer, filename, config);
    const qrCode = await QRCode.toDataURL(storage.publicUrl);
    let guest = null;
    let tableError = null;
    try {
      guest = await saveGuestRecord(body.details, storage.publicUrl, config);
    } catch (error) {
      tableError = error.message;
    }

    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      filename,
      download: { url: storage.publicUrl, qrCode },
      storage,
      storageError: null,
      guest,
      tableError,
    }));
  } catch (error) {
    res.statusCode = 502;
    res.end(error.message || "Could not upload the photo strip");
  }
}
