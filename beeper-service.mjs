const DEFAULT_NETWORKS = ["instagram"];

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

export class BeeperService {
  constructor({
    baseUrl = process.env.BEEPER_API_URL || "",
    accessToken = process.env.BEEPER_ACCESS_TOKEN || "",
    networks = process.env.BEEPER_NETWORKS || "",
    enabled = true,
    persistEnabled = async () => {},
  } = {}) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, "");
    this.accessToken = accessToken;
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
      return { ready: true, connected: false, configured: false, accountLabel: "Needs VPS setup" };
    }
    try {
      const accounts = await this.accounts();
      return {
        ready: true,
        connected: this.enabled && accounts.length > 0,
        configured: true,
        accountLabel: accounts.length
          ? accounts.map(account => account.network || account.bridge?.provider || account.accountID).join(", ")
          : `No ${[...this.networks].join(", ")} account`,
      };
    } catch (error) {
      return { ready: false, connected: false, configured: true, error: error.message };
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
    const attachments = (message.attachments || []).map((attachment, index) => ({
      id: attachment.id || String(index),
      kind: attachment.type === "img" ? "image"
        : attachment.type === "video" ? "video"
          : attachment.type === "audio" ? "audio" : "file",
      contentType: attachment.mimeType,
      filename: attachment.fileName,
      size: attachment.fileSize,
      width: attachment.size?.width,
      height: attachment.size?.height,
      path: attachment.srcURL,
    }));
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
    return {
      id: `beeper:${chat.id}`,
      serviceId: "beeper",
      remoteId: String(chat.id),
      kind: chat.type === "group" ? "group" : "direct",
      title: chat.title || chat.network || "Chat",
      isNoteToSelf: false,
      isArchived: Boolean(chat.isArchived ?? chat.archived),
      isFavourite: Boolean(chat.isFavorite ?? chat.isFavourite ?? chat.favorite),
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
