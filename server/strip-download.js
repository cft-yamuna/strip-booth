import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { isIPv4 } from "node:net";
import path from "node:path";
import QRCode from "qrcode";

function defaultNetworkAddress() {
  return new Promise((resolve, reject) => {
    const socket = createSocket("udp4");
    socket.once("error", (error) => {
      socket.close();
      reject(error);
    });
    // Selecting a route with a UDP socket does not send a packet.
    socket.connect(9, "192.0.2.1", () => {
      const { address } = socket.address();
      socket.close();
      resolve(address);
    });
  });
}

export function createStripDownloads(directory, configuredAddress) {
  const files = new Map();
  const server = createServer(async (req, res) => {
    const filename = files.get(req.url);
    if (!filename || (req.method !== "GET" && req.method !== "HEAD")) {
      res.writeHead(404).end();
      return;
    }

    try {
      const image = await readFile(path.join(directory, filename));
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Disposition": 'attachment; filename="photo-strip.png"',
        "Content-Length": image.length,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : image);
    } catch {
      res.writeHead(404).end();
    }
  });

  async function listen() {
    const host = configuredAddress || await defaultNetworkAddress();
    if (!isIPv4(host) || host === "0.0.0.0") throw new Error("Use a local IPv4 address for STRIP_DOWNLOAD_HOST.");

    const ready = once(server, "listening");
    server.listen(0, host);
    await ready;
    server.unref();
    return `http://${host}:${server.address().port}`;
  }

  let origin;
  return {
    async create(filename) {
      origin ??= listen().catch((error) => {
        origin = undefined;
        throw error;
      });
      const route = `/strip/${randomBytes(16).toString("base64url")}`;
      const url = `${await origin}${route}`;
      const qrCode = await QRCode.toDataURL(url);
      files.set(route, filename);
      return { url, qrCode };
    },
    close() {
      server.close();
    },
  };
}
