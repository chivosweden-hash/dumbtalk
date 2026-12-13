import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

const DEFAULT_NETWORKS = ["discord", "instagram"];

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function readLimitedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let exceeded = false;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        exceeded = true;
        chunks.length = 0;
      } else if (!exceeded) {
        chunks.push(chunk);
      }
    });
    req.on("end", () => {
      if (exceeded) {
        const error = new Error("Images must be 50 MB or smaller");
        error.status = 413;
        reject(error);
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
    req.on("error", reject);
  });
}

function normalizeNetwork(value) {
  return String(value || "").trim().toLowerCase().replace(/[ _-]+/g, "");
}

function itemsOf(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.accounts)) return payload.accounts;
  return [];
}

function timestamp(value) {
  const number = Number(value);
  if (Number.isFinite(number) && number > 0) return number < 10_000_000_000 ? number * 1000 : number;
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function safeMediaURL(value) {
  const source = String(value || "").trim();
  if (!source || source.length > 4096) return "";
  try {
    const parsed = new URL(source);
    if (!["mxc:", "localmxc:"].includes(parsed.protocol)) return "";
    if (!parsed.hostname || !parsed.pathname || parsed.pathname === "/" || parsed.username || parsed.password || parsed.search || parsed.hash) return "";
    return source;
  } catch {
    return "";
  }
}

function safeAvatarURL(value) {
  let source = String(value || "").trim();
  if (!source || source.length > 4096) return "";
  if (source.startsWith("/")) source = pathToFileURL(source).href;
  try {
    const parsed = new URL(source);
    if (!["mxc:", "localmxc:", "file:"].includes(parsed.protocol)) return "";
    if (!parsed.pathname || parsed.pathname === "/" || parsed.username || parsed.password || parsed.search || parsed.hash) return "";
    return source;
  } catch {
    return "";
  }
}

function attachmentKind(attachment) {
  const type = String(attachment?.type || "").toLowerCase();
  const mimeType = String(attachment?.mimeType || "").toLowerCase();
  if (type === "img" || type === "image" || mimeType.startsWith("image/")) return "image";
  if (type === "video" || mimeType.startsWith("video/")) return "video";
  if (type === "audio" || type === "voice" || type === "voice-note" || type === "voicenote" || mimeType.startsWith("audio/")) return "audio";
  return "file";
}

export class BeeperService {
  constructor({
    baseUrl = process.env.BEEPER_API_URL || "",
    accessToken = process.env.BEEPER_ACCESS_TOKEN || "",
    networks = process.env.BEEPER_NETWORKS || "",
    whisperUrl = process.env.WHISPER_API_URL || "",
    enabled = true,
    persistEnabled = async () => {},
  } = {}) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, "");
    this.accessToken = accessToken;
    this.whisperUrl = String(whisperUrl).replace(/\/+$/, "");
    this.networks = new Set((networks ? networks.split(",") : DEFAULT_NETWORKS).map(normalizeNetwork).filter(Boolean));
    this.enabled = enabled;
    this.persistEnabled = persistEnabled;
  }

  isConfigured() {
    return Boolean(this.baseUrl && this.accessToken);
  }

  includesNetwork(network) {
    return this.networks.has("*") || this.networks.has(normalizeNetwork(network));
  }

  async request(path, options = {}) {
    if (!this.isConfigured()) throw new Error("Beeper API is not configured");
    const url = new URL(path, this.baseUrl + "/");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          authorization: `Bearer ${this.accessToken}`,
          ...(options.body ? { "content-type": "application/json" } : {}),
          ...options.headers,
        },
        signal: controller.signal,
      });
      const raw = await response.text();
      let payload = {};
      try { payload = raw ? JSON.parse(raw) : {}; } catch {}
      if (!response.ok) {
        const error = new Error(response.status === 401 || response.status === 403
          ? "Beeper rejected its API token"
          : `Beeper API returned ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return payload;
    } finally {
      clearTimeout(timeout);
    }
  }

  async accounts() {
    const payload = await this.request("/v1/accounts");
    return itemsOf(payload).filter(account => this.includesNetwork(account.network || account.bridge?.provider || account.bridge?.id));
  }

  async statusPayload() {
    if (!this.isConfigured()) {
      return { id: "beeper", label: "Beeper", ready: true, connected: false, configured: false, accountsAvailable: false, accountLabel: "Needs VPS setup" };
    }
    try {
      const accounts = await this.accounts();
      return {
        id: "beeper",
        label: "Beeper",
        ready: true,
        connected: this.enabled && accounts.length > 0,
        configured: true,
        accountsAvailable: accounts.length > 0,
        accountLabel: accounts.length
          ? accounts.map(account => account.network || account.bridge?.provider || account.accountID).join(", ")
          : `No ${[...this.networks].join(", ")} account`,
      };
    } catch (error) {
      return { id: "beeper", label: "Beeper", ready: false, connected: false, configured: true, accountsAvailable: false, error: error.message };
    }
  }

  async listChats(archived) {
    const chats = [];
    let cursor;
    for (let page = 0; page < 5; page++) {
      const query = new URLSearchParams({ limit: "200" });
      if (cursor) {
        query.set("cursor", cursor);
        query.set("direction", "before");
      }
      const payload = await this.request(`/v1/chats?${query}`);
      const items = itemsOf(payload);
      chats.push(...items);
      if (!payload?.hasMore || !payload?.oldestCursor || items.length === 0) break;
      cursor = payload.oldestCursor;
    }
    return chats.filter(chat =>
      this.includesNetwork(chat.network) &&
      Boolean(chat.isArchived ?? chat.archived) === archived
    );
  }

  mapMessage(message, chatId) {
    const attachments = (Array.isArray(message.attachments) ? message.attachments : []).map((attachment, index) => {
      const mediaURL = safeMediaURL(attachment?.id) || safeMediaURL(attachment?.srcURL);
      return {
        id: String(attachment?.id || `${message.id}:${index}`),
        kind: attachmentKind(attachment),
        path: mediaURL ? `/api/services/beeper/attachment?url=${encodeURIComponent(mediaURL)}&mimeType=${encodeURIComponent(attachment?.mimeType || "")}` : undefined,
        contentType: attachment?.mimeType || undefined,
        filename: attachment?.fileName || undefined,
        transcription: typeof attachment?.transcription === "string"
          ? attachment.transcription
          : attachment?.transcription?.transcription || undefined,
        size: attachment?.fileSize || undefined,
        width: attachment?.size?.width,
        height: attachment?.size?.height,
        caption: typeof message.text === "string" && message.text ? message.text : undefined,
      };
    });
    return {
      id: String(message.id),
      conversationId: `beeper:${chatId}`,
      sentAt: timestamp(message.timestamp),
      direction: message.isSender ? "outgoing" : "incoming",
      sender: message.senderName || undefined,
      text: typeof message.text === "string" ? message.text : "",
      attachments,
      reactions: (message.reactions || []).map(reaction => ({
        emoji: reaction.reactionKey || "",
        author: reaction.participantID || "Beeper user",
        isOwn: false,
      })),
      edited: Boolean(message.editedTimestamp),
      deleted: Boolean(message.isDeleted),
      previews: (message.links || []).map(link => ({
        title: link.title || link.url || "Link",
        description: link.summary,
        url: link.originalURL || link.url,
      })),
    };
  }

  mapChat(chat) {
    const last = chat.preview ? this.mapMessage(chat.preview, chat.id) : undefined;
    const imageURL = chat.imgURL || chat.avatarURL || chat.avatarUrl;
    return {
      id: `beeper:${chat.id}`,
      serviceId: "beeper",
      network: chat.network || undefined,
      avatarPath: imageURL ? "/api/services/beeper/avatar?chatId=" + encodeURIComponent(chat.id) : undefined,
      remoteId: String(chat.id),
      kind: chat.type === "group" ? "group" : "direct",
      title: chat.title || chat.network || "Chat",
      isNoteToSelf: false,
      isArchived: Boolean(chat.isArchived ?? chat.archived),
      isFavourite: Boolean(chat.isFavorite ?? chat.isFavourite ?? chat.favorite ?? chat.isPinned ?? chat.pinned),
      isMuted: Boolean(chat.isMuted ?? chat.muted),
      unreadCount: Number(chat.unreadCount || 0),
      typingNames: [],
      lastMessage: last,
      expiration: 0,
      isBlocked: false,
      isMessageRequest: false,
      isIdentityChanged: false,
      isInvited: false,
      members: [],
      adminIds: [],
      permissions: {},
    };
  }

  async sendAttachment(req, res, url, json) {
    const chatId = String(url.searchParams.get("chatId") || "").trim();
    const type = String(url.searchParams.get("type") || "image");
    const filename = String(url.searchParams.get("filename") || (type === "voice-note" ? "voice-note.webm" : type === "sticker" ? "sticker.webp" : "image"))
      .replaceAll("/", "_").replaceAll(String.fromCharCode(92), "_").replaceAll(String.fromCharCode(13), "_").replaceAll(String.fromCharCode(10), "_").replaceAll('"', "_").slice(0, 255);
    const caption = String(url.searchParams.get("caption") || "").slice(0, 4000);
    const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    const validImage = contentType.startsWith("image/") && /^[a-z0-9.+-]+$/.test(contentType.slice(6));
    const validAudio = contentType.startsWith("audio/") && /^[a-z0-9.+-]+$/.test(contentType.slice(6));
    if (!chatId || chatId.length > 500) return json(res, 400, { error: "Invalid Beeper chat" });
    if (!["image", "voice-note", "sticker"].includes(type)) return json(res, 400, { error: "Unsupported attachment type" });
    if ((type === "voice-note" && !validAudio) || (type !== "voice-note" && !validImage)) {
      return json(res, 415, { error: type === "voice-note" ? "Choose an audio recording" : "Choose an image to send" });
    }
    if (!this.isConfigured()) return json(res, 503, { error: "Beeper API is not configured" });

    let attachmentType = type;
    if (type === "voice-note") {
      try {
        const chat = await this.request(`/v1/chats/${encodeURIComponent(chatId)}`);
        const attachmentCaps = chat?.capabilities?.attachments || chat?.chat?.capabilities?.attachments || {};
        const mimeSupport = (messageType) => {
          const capability = attachmentCaps[messageType];
          if (!capability) return null;
          const mimeTypes = capability.mimeTypes || {};
          const level = mimeTypes[contentType] ?? mimeTypes[`${contentType.split("/")[0]}/*`] ?? mimeTypes["*/*"];
          return Number.isFinite(Number(level)) ? Number(level) : null;
        };
        const voiceSupport = mimeSupport("org.matrix.msc3245.voice");
        const audioSupport = mimeSupport("m.audio");
        if (voiceSupport !== null && voiceSupport >= 1) {
          attachmentType = "voice-note";
        } else if (audioSupport !== null && audioSupport >= 1) {
          attachmentType = "audio";
        } else if (voiceSupport !== null || audioSupport !== null) {
          return json(res, 415, { error: "This Beeper chat does not support sending this audio format." });
        } else {
          // Older Beeper API versions may omit capability metadata; ordinary audio is the broader fallback.
          attachmentType = "audio";
        }
      } catch (error) {
        return json(res, error.status || 502, { error: error.message || "Could not check audio support for this Beeper chat" });
      }
    }

    let bytes;
    try {
      bytes = await readLimitedBody(req, type === "voice-note" ? 12 * 1024 * 1024 : MAX_UPLOAD_BYTES);
    } catch (error) {
      if (error.status === 413) {
        return json(res, 413, { error: type === "voice-note" ? "Voice note is too large (12 MB maximum)" : error.message });
      }
      throw error;
    }
    if (!bytes.length) return json(res, 400, { error: "The selected media is empty" });

    const safeName = filename || (type === "voice-note" ? "voice-note.webm" : type === "sticker" ? "sticker.webp" : "image");
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: contentType }), safeName);
    form.append("fileName", safeName);
    form.append("mimeType", contentType);

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 120_000);
      let uploadResponse;
      try {
        uploadResponse = await fetch(new URL("/v1/assets/upload", this.baseUrl), {
          method: "POST",
          headers: { authorization: `Bearer ${this.accessToken}` },
          body: form,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
      const upload = await uploadResponse.json().catch(() => ({}));
      if (!uploadResponse.ok || !upload.uploadID) {
        return json(res, 502, { error: `Beeper upload failed (HTTP ${uploadResponse.status})` });
      }

      const attachment = {
        uploadID: upload.uploadID,
        fileName: upload.fileName || safeName,
        mimeType: upload.mimeType || contentType,
        type: attachmentType,
        ...(upload.width || upload.height ? { size: { width: upload.width || 0, height: upload.height || 0 } } : {}),
      };
      const message = await this.request(`/v1/chats/${encodeURIComponent(chatId)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          attachment,
          ...(caption.trim() ? { text: caption.trim() } : {}),
        }),
      });
      return json(res, 200, { message });
    } catch (error) {
      return json(res, error.status || 502, { error: error.message || "Beeper could not send the attachment" });
    }
  }

  async serveAvatar(res, chatId, json) {
    if (!chatId || chatId.length > 500) return json(res, 400, { error: "Invalid Beeper chat" });
    try {
      const payload = await this.request("/v1/chats/" + encodeURIComponent(chatId));
      const chat = payload?.chat || payload;
      const source = safeAvatarURL(chat?.imgURL || chat?.avatarURL || chat?.avatarUrl);
      if (!source) return json(res, 404, { error: "Beeper avatar unavailable" });

      const target = new URL("/v1/assets/serve", this.baseUrl);
      target.searchParams.set("url", source);
      const response = await fetch(target, {
        headers: { authorization: "Bearer " + this.accessToken, accept: "image/*" },
      });
      if (!response.ok || !response.body) return json(res, 404, { error: "Beeper avatar unavailable" });
      const contentType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(contentType)) {
        return json(res, 415, { error: "Unsupported Beeper avatar format" });
      }
      const length = Number(response.headers.get("content-length") || 0);
      if (length > 8 * 1024 * 1024) return json(res, 413, { error: "Beeper avatar is too large" });
      const headers = {
        "content-type": contentType,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
      };
      if (length) headers["content-length"] = String(length);
      res.writeHead(200, headers);
      Readable.fromWeb(response.body).pipe(res);
    } catch {
      if (!res.headersSent) return json(res, 502, { error: "Beeper avatar could not be loaded" });
      res.destroy();
    }
  }

  async serveAttachment(res, source, mimeTypeHint, json) {
    const mediaURL = safeMediaURL(source);
    if (!mediaURL) return json(res, 400, { error: "Invalid Beeper media URL" });
    if (!this.isConfigured()) return json(res, 503, { error: "Beeper API is not configured" });

    const target = new URL("/v1/assets/serve", this.baseUrl);
    target.searchParams.set("url", mediaURL);
    try {
      const response = await fetch(target, {
        headers: {
          authorization: `Bearer ${this.accessToken}`,
          accept: "application/octet-stream",
        },
      });
      if (!response.ok || !response.body) {
        return json(res, response.status === 404 ? 404 : 502, { error: "Beeper media is unavailable" });
      }
      let contentType = response.headers.get("content-type") || "application/octet-stream";
      const mimeType = String(mimeTypeHint || "").trim().toLowerCase();
      if (contentType === "application/octet-stream" && /^(image|video|audio)\/[a-z0-9.+-]+$/.test(mimeType)) {
        contentType = mimeType;
      }
      if (!/^(image|video|audio)\//i.test(contentType)) {
        return json(res, 415, { error: "Unsupported Beeper media type" });
      }
      const headers = {
        "content-type": contentType,
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      };
      const length = response.headers.get("content-length");
      if (length) headers["content-length"] = length;
      res.writeHead(200, headers);
      Readable.fromWeb(response.body).pipe(res);
    } catch {
      if (!res.headersSent) return json(res, 502, { error: "Beeper media could not be loaded" });
      res.destroy();
    }
  }

  async transcribeAttachment(input, res, json) {
    if (!this.isConfigured()) return json(res, 503, { error: "Beeper API is not configured" });
    if (!this.whisperUrl) return json(res, 503, { error: "Local Whisper transcription is not configured" });

    const sourcePath = String(input?.path || "");
    let source;
    let pathMime = "";
    try {
      const parsed = new URL(sourcePath, "http://dumbtalk.local");
      if (!sourcePath.startsWith("/") || parsed.pathname !== "/api/services/beeper/attachment") {
        return json(res, 400, { error: "Invalid Beeper audio attachment" });
      }
      source = safeMediaURL(parsed.searchParams.get("url"));
      pathMime = parsed.searchParams.get("mimeType") || "";
    } catch {
      return json(res, 400, { error: "Invalid Beeper audio attachment" });
    }
    if (!source) return json(res, 400, { error: "Invalid Beeper audio attachment" });

    const mimeHint = String(input?.contentType || pathMime || "").split(";")[0].trim().toLowerCase();
    if (!/^audio\/[a-z0-9.+-]+$/.test(mimeHint)) return json(res, 415, { error: "This attachment is not an audio recording" });

    try {
      const assetUrl = new URL("/v1/assets/serve", this.baseUrl);
      assetUrl.searchParams.set("url", source);
      const asset = await fetch(assetUrl, {
        headers: { authorization: `Bearer ${this.accessToken}`, accept: "application/octet-stream" },
      });
      if (!asset.ok || !asset.body) return json(res, 502, { error: "Beeper audio could not be downloaded" });

      const chunks = [];
      let size = 0;
      for await (const chunk of asset.body) {
        size += chunk.length;
        if (size > 12 * 1024 * 1024) {
          return json(res, 413, { error: "Voice note is too large to transcribe (12 MB maximum)" });
        }
        chunks.push(Buffer.from(chunk));
      }
      if (!size) return json(res, 400, { error: "The audio recording is empty" });

      const filename = String(input?.filename || "voice-note.audio")
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .slice(0, 120) || "voice-note.audio";
      const form = new FormData();
      form.append("file", new Blob(chunks, { type: mimeHint }), filename);
      form.append("response_format", "json");
      form.append("language", "auto");
      form.append("temperature", "0");

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 180_000);
      let response;
      try {
        response = await fetch(new URL("/inference", this.whisperUrl), {
          method: "POST",
          body: form,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
      const raw = await response.text();
      if (!response.ok) return json(res, 502, { error: "Local Whisper could not transcribe this audio" });
      let result = {};
      try { result = raw ? JSON.parse(raw) : {}; } catch {}
      const text = typeof result.text === "string"
        ? result.text.trim()
        : Array.isArray(result.transcription)
          ? result.transcription.map(segment => segment.text || "").join("").trim()
          : "";
      if (!text) return json(res, 422, { error: "Whisper did not detect any speech in this recording" });
      return json(res, 200, { text });
    } catch (error) {
      if (error.name === "AbortError") return json(res, 504, { error: "Transcription took too long. Try again with a shorter recording." });
      return json(res, 502, { error: "Local Whisper service is unavailable" });
    }
  }

  async handle(req, res, url, { body, json }) {
    if (url.pathname === "/api/services/beeper/status" && req.method === "GET") {
      return json(res, 200, await this.statusPayload());
    }
    if (url.pathname === "/api/services/beeper/enable" && req.method === "POST") {
      if (!this.isConfigured()) return json(res, 409, { error: "Set BEEPER_API_URL and BEEPER_ACCESS_TOKEN in .env, then restart DumbTalk." });
      this.enabled = true;
      await this.persistEnabled(true);
      return json(res, 200, { enabled: true });
    }
    if (url.pathname === "/api/services/beeper/disconnect" && req.method === "POST") {
      this.enabled = false;
      await this.persistEnabled(false);
      return json(res, 200, { enabled: false });
    }
    if (!this.enabled) return json(res, 409, { error: "Beeper is disabled in DumbTalk" });
    if (url.pathname === "/api/services/beeper/transcribe" && req.method === "POST") {
      try {
        return await this.transcribeAttachment(await body(req), res, json);
      } catch (error) {
        return json(res, error.status || 400, { error: error.message || "Could not transcribe this audio" });
      }
    }
    if (url.pathname === "/api/services/beeper/avatar" && req.method === "GET") {
      return this.serveAvatar(res, String(url.searchParams.get("chatId") || ""), json);
    }
    if (url.pathname === "/api/services/beeper/attachment/send" && req.method === "POST") {
      return this.sendAttachment(req, res, url, json);
    }
    if (url.pathname === "/api/services/beeper/attachment" && req.method === "GET") {
      return this.serveAttachment(
        res,
        url.searchParams.get("url"),
        url.searchParams.get("mimeType"),
        json,
      );
    }
    if (url.pathname === "/api/services/beeper/conversations" && req.method === "GET") {
      const archived = url.searchParams.get("archived") === "true";
      const chats = await this.listChats(archived);
      return json(res, 200, { conversations: chats.map(chat => this.mapChat(chat)), archivedCount: archived ? chats.length : 0 });
    }
    if (url.pathname === "/api/services/beeper/messages" && req.method === "GET") {
      const chatId = url.searchParams.get("chatId");
      if (!chatId) return json(res, 400, { error: "Missing chatId" });
      const query = new URLSearchParams({ limit: "100" });
      const cursor = url.searchParams.get("cursor");
      if (cursor) {
        query.set("cursor", cursor);
        query.set("direction", "before");
      }
      const payload = await this.request(`/v1/chats/${encodeURIComponent(chatId)}/messages?${query}`);
      const items = itemsOf(payload);
      return json(res, 200, {
        messages: items.map(message => this.mapMessage(message, chatId)),
        hasMore: Boolean(payload?.hasMore),
        readThrough: items.length ? timestamp(items.at(-1).timestamp) : 0,
        cursor: payload?.oldestCursor || null,
        typingNames: [],
      });
    }
    if (url.pathname === "/api/services/beeper/read" && req.method === "POST") {
      const input = await body(req);
      if (!input.chatId) return json(res, 400, { error: "Missing chatId" });
      await this.request(`/v1/chats/${encodeURIComponent(input.chatId)}/read`, { method: "POST", body: JSON.stringify({}) });
      return json(res, 200, { read: true });
    }
    if (url.pathname === "/api/services/beeper/conversation" && req.method === "POST") {
      const input = await body(req);
      const chatId = String(input.chatId || "").trim();
      const hasArchive = typeof input.archived === "boolean";
      const hasFavourite = typeof input.favourite === "boolean";
      const hasMute = typeof input.muted === "boolean";
      if (!chatId || chatId.length > 2048 || (!hasArchive && !hasFavourite && !hasMute)) {
        return json(res, 400, { error: "A chat and at least one chat change are required" });
      }
      if (hasArchive) {
        await this.request(`/v1/chats/${encodeURIComponent(chatId)}/archive`, {
          method: "POST",
          body: JSON.stringify({ archived: input.archived }),
        });
      }
      const fields = {};
      if (hasFavourite) fields.isPinned = input.favourite;
      if (hasMute) fields.isMuted = input.muted;
      if (Object.keys(fields).length) {
        await this.request(`/v1/chats/${encodeURIComponent(chatId)}`, {
          method: "PATCH",
          body: JSON.stringify(fields),
        });
      }
      return json(res, 200, { archived: input.archived, favourite: input.favourite, muted: input.muted });
    }
    if (url.pathname === "/api/services/beeper/send" && req.method === "POST") {
      const input = await body(req);
      if (!input.chatId || typeof input.text !== "string" || !input.text.trim()) {
        return json(res, 400, { error: "A chat and message are required" });
      }
      const sent = await this.request(`/v1/chats/${encodeURIComponent(input.chatId)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          text: input.text,
          ...(input.replyToMessageID ? { replyToMessageID: input.replyToMessageID } : {}),
        }),
      });
      return json(res, 200, { message: sent });
    }
    return json(res, 404, { error: "Unknown Beeper route" });
  }
}
