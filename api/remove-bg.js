const MAX_IMAGE_BASE64_LENGTH = 4 * 1024 * 1024;

export function getImageBase64(imageData) {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(imageData || "");
  return match && match[1].length <= MAX_IMAGE_BASE64_LENGTH ? match[1] : null;
}

export function isValidJobId(id) {
  return typeof id === "string" && /^[A-Za-z0-9-]+$/.test(id);
}

function runpodRequestSettings({ RUNPOD_API_KEY, RUNPOD_ENDPOINT_ID }) {
  const endpointUrl = `https://api.runpod.ai/v2/${encodeURIComponent(RUNPOD_ENDPOINT_ID)}`;
  const headers = {
    Authorization: `Bearer ${RUNPOD_API_KEY}`,
    "Content-Type": "application/json",
  };
  return { endpointUrl, headers };
}

export async function submitBackgroundRemoval(image, env) {
  const { endpointUrl, headers } = runpodRequestSettings(env);
  const response = await fetch(`${endpointUrl}/run`, {
    method: "POST",
    headers,
    // These image fields must match the deployed worker's handler.
    body: JSON.stringify({ input: { image } }),
  });
  if (!response.ok) throw new Error(`Runpod returned HTTP ${response.status}`);

  const job = await response.json();
  if (!isValidJobId(job.id)) throw new Error("Runpod did not return a valid job ID");
  return job.id;
}

export async function getBackgroundRemovalStatus(id, env) {
  const { endpointUrl, headers } = runpodRequestSettings(env);
  const response = await fetch(`${endpointUrl}/status/${encodeURIComponent(id)}`, { headers });
  if (!response.ok) throw new Error(`Runpod status returned HTTP ${response.status}`);
  const job = await response.json();
  if (job.status === "IN_QUEUE" || job.status === "IN_PROGRESS") return null;
  if (job.status !== "COMPLETED") throw new Error(`Runpod job status: ${job.status || "unknown"}`);

  const output = typeof job.output === "string" ? job.output : job.output?.image;
  if (typeof output !== "string") throw new Error("Runpod output did not contain an image");

  const imageBuffer = Buffer.from(output.replace(/^data:image\/png;base64,/, ""), "base64");
  if (imageBuffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    throw new Error("Runpod output was not a PNG image");
  }
  return imageBuffer;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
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

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const image = getImageBase64(body?.imageData);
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
}
