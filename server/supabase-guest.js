import { randomUUID } from "node:crypto";

export const TABLE = "ai_artistry_mcafee";

function clean(value, maxLength) {
  return String(value ?? "").trim().slice(0, maxLength);
}

export async function saveGuestRecord(details, imageUrl, config) {
  const row = {
    unique_id: randomUUID(),
    name: clean(details?.name, 200) || "Guest",
    phone: clean(details?.mobile, 40) || null,
    image_url: imageUrl,
  };

  const response = await fetch(`${config.url}/rest/v1/${TABLE}`, {
    method: "POST",
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${config.key}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(row),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Supabase table insert failed (${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""})`
    );
  }

  return row;
}
