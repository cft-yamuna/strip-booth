import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import QRCode from "qrcode";
import { getImageBase64, getBackgroundRemovalStatus, isValidJobId, submitBackgroundRemoval } from "./api/remove-bg.js";
import { createStripDownloads } from "./server/strip-download.js";
import { saveGuestRecord } from "./server/supabase-guest.js";
import { getSupabaseConfig, isSupabaseConfigured, uploadPhotoStrip } from "./server/supabase-upload.js";

const OUTPUT_DIR = path.resolve(process.cwd(), "output_images");
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

function getTimestampedFilename() {
  return `photo-strip-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
}

async function saveImage(imageBuffer) {
  let filename = getTimestampedFilename();
  try {
    await fs.writeFile(path.join(OUTPUT_DIR, filename), imageBuffer, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    filename = filename.replace(/\.png$/, `-${randomUUID()}.png`);
    await fs.writeFile(path.join(OUTPUT_DIR, filename), imageBuffer, { flag: "wx" });
  }
  return filename;
}

async function readJsonBody(req) {
  let body = "";

  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_IMAGE_BYTES * 2) {
      throw new Error("Image payload is too large");
    }
  }

  return JSON.parse(body || "{}");
}

function outputImageSaver(downloadHost, supabaseConfig) {
  return {
    name: "output-image-saver",
    configureServer: configure,
    configurePreviewServer: configure,
  };

  function configure(server) {
    const downloads = createStripDownloads(OUTPUT_DIR, downloadHost);
    server.httpServer?.once("close", downloads.close);

    server.middlewares.use("/api/save-output-image", async (req, res) => {
      if (req.method !== "POST") {
        res.statusCode = 405;
        res.end("Method not allowed");
        return;
      }

      try {
        const { imageData, details } = await readJsonBody(req);
        const match = /^data:image\/png;base64,(.+)$/.exec(imageData || "");

        if (!match) {
          res.statusCode = 400;
          res.end("Expected a PNG data URL");
          return;
        }

        const imageBuffer = Buffer.from(match[1], "base64");
        if (imageBuffer.byteLength > MAX_IMAGE_BYTES) {
          res.statusCode = 413;
          res.end("Image is too large");
          return;
        }

        await fs.mkdir(OUTPUT_DIR, { recursive: true });
        const filename = await saveImage(imageBuffer);

        let detailsFilename = "";
        if (details && typeof details === "object") {
          detailsFilename = filename.replace(/\.png$/, ".json");
          const metadata = {
            name: String(details.name || "").slice(0, 200),
            mobile: String(details.mobile || "").slice(0, 40),
            email: String(details.email || "").slice(0, 200),
            capturedAt: new Date().toISOString(),
          };
          await fs.writeFile(
            path.join(OUTPUT_DIR, detailsFilename),
            JSON.stringify(metadata, null, 2)
          );
        }

        let storage = null;
        let storageError = null;
        if (isSupabaseConfigured(supabaseConfig)) {
          try {
            storage = await uploadPhotoStrip(imageBuffer, filename, supabaseConfig);
          } catch (error) {
            storageError = error.message;
            console.warn(`Could not upload ${filename} to Supabase. ${error.message}`);
          }
        } else {
          storageError = "Supabase is not configured.";
        }

        let guest = null;
        let tableError = null;
        if (storage?.publicUrl) {
          try {
            guest = await saveGuestRecord(details, storage.publicUrl, supabaseConfig);
          } catch (error) {
            tableError = error.message;
            console.warn(`Could not save guest details for ${filename}. ${error.message}`);
          }
        }

        // The QR points at the hosted copy so guests can open it anywhere.
        let download = null;
        if (storage?.publicUrl) {
          const qrCode = await QRCode.toDataURL(storage.publicUrl).catch((error) => {
            server.config.logger.warn(`Photo strip QR unavailable: ${error.message}`);
            return null;
          });
          if (qrCode) download = { url: storage.publicUrl, qrCode };
        }

        if (!download) {
          download = await downloads.create(filename).catch((error) => {
            server.config.logger.warn(`Photo strip QR unavailable: ${error.message}`);
            return null;
          });
        }

        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            filename,
            path: path.join("output_images", filename),
            details: detailsFilename
              ? path.join("output_images", detailsFilename)
              : null,
            download,
            storage,
            storageError,
            guest,
            tableError,
          })
        );
      } catch (error) {
        console.error("Could not save output image.", error);
        res.statusCode = 500;
        res.end("Could not save output image");
      }
    });
  }
}

function runpodBackgroundRemoval({ RUNPOD_API_KEY, RUNPOD_ENDPOINT_ID }) {
  const env = { RUNPOD_API_KEY, RUNPOD_ENDPOINT_ID };
  const submitMiddleware = async (req, res) => {
    if (req.method !== "POST") {
      res.statusCode = 405;
      res.end("Method not allowed");
      return;
    }

    if (!RUNPOD_API_KEY || !RUNPOD_ENDPOINT_ID) {
      res.statusCode = 503;
      res.end("Runpod is not configured");
      return;
    }

    try {
      const { imageData } = await readJsonBody(req);
      const image = getImageBase64(imageData);
      if (!image) {
        res.statusCode = 400;
        res.end("Expected a PNG under 3 MB");
        return;
      }

      const id = await submitBackgroundRemoval(image, env);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ id }));
    } catch (error) {
      console.error("Runpod background removal failed.", error);
      res.statusCode = 502;
      res.end(error.message || "Runpod background removal failed");
    }
  };

  const statusMiddleware = async (req, res) => {
    if (req.method !== "GET") {
      res.statusCode = 405;
      res.end("Method not allowed");
      return;
    }

    if (!RUNPOD_API_KEY || !RUNPOD_ENDPOINT_ID) {
      res.statusCode = 503;
      res.end("Runpod is not configured");
      return;
    }

    const id = new URL(req.url, "http://localhost").searchParams.get("id");
    if (!isValidJobId(id)) {
      res.statusCode = 400;
      res.end("Invalid Runpod job ID");
      return;
    }

    try {
      const imageBuffer = await getBackgroundRemovalStatus(id, env);
      if (!imageBuffer) {
        res.statusCode = 202;
        res.end("Processing");
        return;
      }
      res.setHeader("Content-Type", "image/png");
      res.end(imageBuffer);
    } catch (error) {
      console.error("Runpod background removal failed.", error);
      res.statusCode = 502;
      res.end(error.message || "Runpod background removal failed");
    }
  };

  function configure(server) {
    server.middlewares.use("/api/remove-bg-status", statusMiddleware);
    server.middlewares.use("/api/remove-bg", submitMiddleware);
  }

  return {
    name: "runpod-background-removal",
    configureServer: configure,
    configurePreviewServer: configure,
  };
}

async function readHttpsOptions() {
  const certDir = path.resolve(process.cwd(), "certs");
  try {
    const [pfx, passphrase] = await Promise.all([
      fs.readFile(path.join(certDir, "strip-booth.pfx")),
      fs.readFile(path.join(certDir, "passphrase.txt"), "utf8"),
    ]);
    return { pfx, passphrase: passphrase.trim() };
  } catch {
    return null;
  }
}

export default defineConfig(async ({ mode }) => {
  const env = loadEnv(mode, process.cwd(), [
    "RUNPOD_",
    "STRIP_DOWNLOAD_HOST",
    "SUPABASE_",
    "VITE_SUPABASE_",
  ]);
  const https = mode === "https" ? await readHttpsOptions() : null;

  if (mode === "https" && !https) {
    console.warn(
      "HTTPS certificates are missing. Run scripts/create-https-cert.ps1, then start again. Falling back to HTTP."
    );
  }

  return {
    plugins: [
      react(),
      outputImageSaver(env.STRIP_DOWNLOAD_HOST, getSupabaseConfig(env)),
      runpodBackgroundRemoval(env),
    ],
    // `npm run dev:https` exposes the booth to the iPad over the LAN.
    ...(mode === "https"
      ? { server: { host: "0.0.0.0", ...(https ? { https } : {}) } }
      : {}),
  };
});
