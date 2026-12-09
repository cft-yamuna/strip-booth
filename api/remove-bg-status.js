import { getBackgroundRemovalStatus, isValidJobId } from "./remove-bg.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.statusCode = 405;
    res.end("Method not allowed");
    return;
  }

  const env = process.env;
  if (!env.RUNPOD_API_KEY || !env.RUNPOD_ENDPOINT_ID) {
    res.statusCode = 503;
    res.end("Runpod is not configured");
    return;
  }

  const id = req.query?.id;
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
}
