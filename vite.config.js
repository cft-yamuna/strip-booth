import fs from "node:fs/promises";
import path from "node:path";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

const OUTPUT_DIR = path.resolve(process.cwd(), "output_images");
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_RUNPOD_IMAGE_BYTES = 7 * 1024 * 1024;

function getTimestampedFilename() {
  return `photo-strip-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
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

function outputImageSaver() {
  return {
    name: "output-image-saver",
    configureServer(server) {
      server.middlewares.use("/api/save-output-image", async (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end("Method not allowed");
          return;
        }

        try {
          const { imageData } = await readJsonBody(req);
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
          const filename = getTimestampedFilename();
          await fs.writeFile(path.join(OUTPUT_DIR, filename), imageBuffer);

          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ filename, path: path.join("output_images", filename) }));
        } catch (error) {
          console.error("Could not save output image.", error);
          res.statusCode = 500;
          res.end("Could not save output image");
        }
      });
    },
  };
}

function runpodBackgroundRemoval({ RUNPOD_API_KEY, RUNPOD_ENDPOINT_ID }) {
  const middleware = async (req, res) => {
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
      const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(imageData || "");
      if (!match || Buffer.byteLength(match[1], "base64") > MAX_RUNPOD_IMAGE_BYTES) {
        res.statusCode = 400;
        res.end("Expected a PNG under 7 MB");
        return;
      }

      const endpointUrl = `https://api.runpod.ai/v2/${encodeURIComponent(RUNPOD_ENDPOINT_ID)}`;
      const headers = {
        Authorization: `Bearer ${RUNPOD_API_KEY}`,
        "Content-Type": "application/json",
      };
      const response = await fetch(`${endpointUrl}/run`, {
        method: "POST",
        headers,
        // These image fields must match the deployed worker's handler.
        body: JSON.stringify({ input: { image: match[1] } }),
      });
      if (!response.ok) throw new Error(`Runpod returned HTTP ${response.status}`);

      let job = await response.json();
      if (!job.id) throw new Error("Runpod did not return a job ID");
      const deadline = Date.now() + 300000;
      while (job.status === "IN_QUEUE" || job.status === "IN_PROGRESS") {
        if (Date.now() >= deadline) throw new Error("Runpod job timed out");
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const statusResponse = await fetch(`${endpointUrl}/status/${encodeURIComponent(job.id)}`, { headers });
        if (!statusResponse.ok) throw new Error(`Runpod status returned HTTP ${statusResponse.status}`);
        job = await statusResponse.json();
      }
      if (job.status !== "COMPLETED") throw new Error(`Runpod job status: ${job.status || "unknown"}`);

      const image = typeof job.output === "string" ? job.output : job.output?.image;
      if (typeof image !== "string") throw new Error("Runpod output did not contain an image");

      const imageBuffer = Buffer.from(image.replace(/^data:image\/png;base64,/, ""), "base64");
      if (imageBuffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
        throw new Error("Runpod output was not a PNG image");
      }

      res.setHeader("Content-Type", "image/png");
      res.end(imageBuffer);
    } catch (error) {
      console.error("Runpod background removal failed.", error);
      res.statusCode = 502;
      res.end("Runpod background removal failed");
    }
  };

  return {
    name: "runpod-background-removal",
    configureServer(server) {
      server.middlewares.use("/api/remove-bg", middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use("/api/remove-bg", middleware);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "RUNPOD_");
  return { plugins: [react(), outputImageSaver(), runpodBackgroundRemoval(env)] };
});
