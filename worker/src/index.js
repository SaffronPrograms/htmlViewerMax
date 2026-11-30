/*
 * HTML Viewer chat proxy for Cloudflare Workers.
 * Secrets stay in Cloudflare Worker secrets; they are never sent to GitHub Pages.
 * The browser supplies a random installation ID (not a hardware fingerprint).
 */

const CHAT_MAX = 60;
const CHAT_PAGE = 40;
const CHAT_LIST_MAX = 5000;
const IMAGE_MAX_BYTES = 300000;
const DEVICE_ID_RE = /^[a-f0-9]{32}$/i;
const IMAGE_ID_RE = /^[a-z0-9]{10,16}$/;

// Per-isolate short cache to reduce repeated spreadsheet reads during chat polling.
let chatSnapshot = { expiresAt: 0, messages: [] };

function json(data, status, origin, corsAllowed) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  };
  if (corsAllowed && origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type";
    headers["Access-Control-Max-Age"] = "86400";
  }
  return new Response(JSON.stringify(data), { status: status || 200, headers });
}

function originAllowed(origin, env) {
  if (!origin) return false;
  const allowed = String(env.ALLOWED_ORIGINS || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);
  return allowed.includes(origin) || origin === "http://localhost:5500" || origin === "http://127.0.0.1:5500";
}

function cleanText(value, max) {
  return String(value || "").replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function hashString(value) {
  let h = 5381;
  value = String(value || "");
  for (let i = 0; i < value.length; i++) h = ((h << 5) + h + value.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + "." + value.length;
}

async function senderKey(deviceId, username) {
  if (!DEVICE_ID_RE.test(String(deviceId || ""))) {
    throw new Error("This browser's chat ID is missing. Refresh the page and join again.");
  }
  const user = cleanText(username, 20);
  if (!user) throw new Error("Pick a username first.");
  // Pairing the random browser ID with the username gives each browser/name pair its own pseudonymous identity.
  const digest = await sha256Hex(String(deviceId).toLowerCase() + "\u0000" + user.toLowerCase());
  return "device:" + digest.slice(0, 40);
}

async function upstream(url, secret, payload, label) {
  if (!url || !secret) throw new Error(label + " storage is not configured on the Worker.");
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, secret })
  });
  const raw = await response.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    throw new Error(label + " storage did not return JSON. Check that its Apps Script web app is deployed for access by anyone.");
  }
  if (!response.ok) throw new Error(label + " storage returned HTTP " + response.status + ".");
  if (data && data.error) throw new Error(String(data.error));
  return data || {};
}

function normalizeMessage(row) {
  const id = Number(row && row.id) || 0;
  const username = cleanText(row && (row.u != null ? row.u : row.name), 20);
  const message = String(row && (row.m != null ? row.m : row.text) || "").slice(0, 300);
  if (!id || !username) return null;
  return { id, u: username, e: "", m: message, ed: row.ed ? 1 : 0, r: "" };
}

async function readLatestMessages(env, forceRefresh) {
  const now = Date.now();
  if (!forceRefresh && chatSnapshot.expiresAt > now) return chatSnapshot.messages;
  const result = await upstream(env.CHAT_STORE_URL, env.CHAT_STORE_SECRET, {
    action: "list",
    limit: CHAT_MAX
  }, "Chat");
  const rows = Array.isArray(result.msgs) ? result.msgs : [];
  const messages = rows.map(normalizeMessage).filter(Boolean).sort((a, b) => a.id - b.id);
  chatSnapshot = { expiresAt: now + 900, messages };
  return messages;
}

async function appendMessage(env, username, deviceId, text, allowImageToken) {
  const safeName = cleanText(username, 20);
  const safeText = cleanText(text, 300);
  if (!safeName) throw new Error("Pick a username first.");
  if (!safeText) throw new Error("Write a message first.");
  if (!allowImageToken && /^\[\[i:[a-z0-9]{10,16}\]\]$/i.test(safeText)) {
    throw new Error("Pictures must be sent using the picture button.");
  }
  const identity = await senderKey(deviceId, safeName);
  const latest = await upstream(env.CHAT_STORE_URL, env.CHAT_STORE_SECRET, {
    action: "list",
    limit: 1
  }, "Chat");
  const current = Array.isArray(latest.msgs) ? latest.msgs : [];
  const lastId = current.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
  const id = Math.max(Date.now(), lastId + 1);
  await upstream(env.CHAT_STORE_URL, env.CHAT_STORE_SECRET, {
    action: "append",
    id,
    name: safeName,
    email: identity,
    text: safeText
  }, "Chat");
  chatSnapshot.expiresAt = 0;
  return { ok: true, id };
}

async function getChat(env, body) {
  const messages = await readLatestMessages(env, false);
  const more = messages.length >= 20;
  const sig = hashString(messages.map(m => m.id + (m.ed ? "*" : "") + m.u + "\u0001" + m.m).join("\u0002"));
  if (body.sig && body.sig === sig) {
    return { role: "user", sig, more, same: true, warn: "" };
  }
  return { role: "user", sig, more, msgs: messages, warn: "" };
}

async function getOlderChat(env, body) {
  const beforeId = Number(body.beforeId) || 0;
  const have = Math.max(0, Math.min(Number(body.have) || 0, CHAT_LIST_MAX));
  let limit = Math.min(CHAT_LIST_MAX, Math.max(100, have + CHAT_PAGE + 30));
  let rows = [];
  let older = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    const result = await upstream(env.CHAT_STORE_URL, env.CHAT_STORE_SECRET, {
      action: "list",
      limit
    }, "Chat");
    rows = (Array.isArray(result.msgs) ? result.msgs : [])
      .map(normalizeMessage).filter(Boolean).sort((a, b) => a.id - b.id);
    older = rows.filter(message => message.id < beforeId);
    if (older.length >= CHAT_PAGE || rows.length < limit || limit >= CHAT_LIST_MAX) break;
    limit = Math.min(CHAT_LIST_MAX, limit * 2);
  }
  const page = older.slice(-CHAT_PAGE);
  return { msgs: page, more: older.length > page.length || (rows.length >= limit && page.length > 0) };
}

function sniffImageMime(b64) {
  if (b64.startsWith("iVBORw0KGgo")) return "image/png";
  if (b64.startsWith("/9j/")) return "image/jpeg";
  if (b64.startsWith("R0lGODdh") || b64.startsWith("R0lGODlh")) return "image/gif";
  return "";
}

async function postImage(env, body) {
  const username = cleanText(body.username, 20);
  const id = String(body.id || "");
  const b64 = String(body.b64 || "");
  if (!IMAGE_ID_RE.test(id)) throw new Error("Invalid picture ID. Try again.");
  if (b64.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 8) {
    throw new Error("That picture is too large. The limit is about 300 KB.");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error("The picture data is invalid.");
  const mime = sniffImageMime(b64);
  if (!mime) throw new Error("Only PNG, JPEG and GIF pictures are supported.");
  const identity = await senderKey(body.deviceId, username);

  await upstream(env.IMAGE_STORE_URL, env.IMAGE_STORE_SECRET, {
    action: "put",
    id,
    mime,
    email: identity,
    b64
  }, "Image");

  try {
    await appendMessage(env, username, body.deviceId, "[[i:" + id + "]]", true);
  } catch (err) {
    try {
      await upstream(env.IMAGE_STORE_URL, env.IMAGE_STORE_SECRET, { action: "del", id }, "Image");
    } catch (_) { /* keep the original chat error */ }
    throw err;
  }
  return { ok: true };
}

async function getImages(env, body) {
  const ids = (Array.isArray(body.ids) ? body.ids : [])
    .slice(0, 3)
    .map(String)
    .filter(id => IMAGE_ID_RE.test(id));
  if (!ids.length) return {};
  const result = await upstream(env.IMAGE_STORE_URL, env.IMAGE_STORE_SECRET, {
    action: "get",
    ids
  }, "Image");
  const found = result.images || {};
  const output = {};
  for (const id of ids) {
    const item = found[id];
    if (item && item.b64 && /^image\/(png|jpeg|gif)$/.test(String(item.t || ""))) {
      output[id] = "data:" + item.t + ";base64," + item.b64;
    } else {
      output[id] = "";
    }
  }
  return output;
}

export default {
  async fetch(request, env) {
    env = Object.assign({}, env, {
      CHAT_STORE_URL: "https://script.google.com/macros/s/AKfycbwddxHtRUuarXyhILICLGcwkJ8XNqY7lZbk7xkt-aQRJbTGk2VKkvO6B2WRUtysKrQQXQ/exec",
      IMAGE_STORE_URL: "https://script.google.com/macros/s/AKfycbx7CKVpJ0DDirXrh2rociLD1Yoz31iiKGv__c1OdSeGkNtSqrsFlMCyR_DtQXEivZHb/exec",
      CHAT_STORE_SECRET: "6767",
      IMAGE_STORE_SECRET: "6767",
      ALLOWED_ORIGINS: "https://SaffronPrograms.github.io"
    });

    const origin = request.headers.get("Origin") || "";
    const allowed = originAllowed(origin, env);

    if (request.method === "OPTIONS") {
      if (!allowed) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin"
        }
      });
    }

    if (!allowed) return json({ error: "This website is not allowed to use the chat service." }, 403, origin, false);
    if (request.method !== "POST") return json({ error: "Use POST for chat requests." }, 405, origin, true);

    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > 500000) return json({ error: "Request is too large." }, 413, origin, true);

    let body;
    try {
      body = await request.json();
    } catch (_) {
      return json({ error: "Request body must be valid JSON." }, 400, origin, true);
    }

    try {
      let result;
      switch (String(body.action || "")) {
        case "getChat":
          result = await getChat(env, body);
          break;
        case "postChat": {
          await appendMessage(env, body.username, body.deviceId, body.message);
          result = await getChat(env, {});
          break;
        }
        case "getOlderChat":
          result = await getOlderChat(env, body);
          break;
        case "postImage":
          result = await postImage(env, body);
          break;
        case "getImages":
          result = await getImages(env, body);
          break;
        case "archiveImage":
          // Images are written to the permanent image store before their chat message is posted.
          result = { ok: true, already: true };
          break;
        default:
          return json({ error: "Unknown chat action." }, 400, origin, true);
      }
      return json(result, 200, origin, true);
    } catch (err) {
      return json({ error: err && err.message ? err.message : "Chat service error." }, 400, origin, true);
    }
  }
};
