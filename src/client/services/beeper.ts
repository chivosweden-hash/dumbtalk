import { api, widgetToken } from '../api/client';
import type {
  ConversationPage,
  MessagePage,
  MessagingService,
  ServiceCapabilities,
  ServiceSetupStep,
  ServiceStatus,
  UniversalAttachment,
  UniversalConversation,
  UniversalMessage,
  UniversalSearchResult,
  UniversalSettings,
  UniversalSticker,
} from './contracts';

const ROOT = '/api/services/beeper';
const cursors = new Map<string, string>();

type BeeperStatus = ServiceStatus & { configured: boolean; accountsAvailable?: boolean };
type BeeperMessagePage = MessagePage & { cursor?: string | null };

function chatId(conversation: UniversalConversation) {
  return conversation.remoteId;
}

function messageId(message: UniversalMessage) {
  return message.id.replace(/^beeper:/, '');
}

function info(title: string, instructions: string): ServiceSetupStep {
  return { kind: 'info', title, instructions };
}

async function sendMedia(conversation: UniversalConversation, blob: Blob, type: 'image' | 'voice-note' | 'sticker', filename: string, caption = '') {
  const query = new URLSearchParams({
    chatId: chatId(conversation),
    filename,
    caption,
    type,
  });
  const response = await fetch(`${ROOT}/attachment/send?${query}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${widgetToken()}`,
      'content-type': blob.type || (type === 'voice-note' ? 'audio/webm' : 'image/webp'),
    },
    body: blob,
  });
  const result = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(result.error || `Beeper upload failed (${response.status})`);
}

export const beeperService: MessagingService = {
  id: 'beeper',
  label: 'Beeper',

  async getStatus() {
    return api<BeeperStatus>(`${ROOT}/status`);
  },

  async beginSetup() {
    const status = await api<BeeperStatus>(`${ROOT}/status`);
    if (!status.configured) {
      return info(
        'Set up Beeper on your server',
        'Add BEEPER_API_URL and BEEPER_ACCESS_TOKEN to DumbTalk’s .env file, then restart the container. Keep the Beeper API private.',
      );
    }
    if (!status.accountsAvailable) {
      return info(
        'Add supported accounts to Beeper',
        status.accountLabel || 'Connect the selected networks to the Beeper Server first, then reopen this screen.',
      );
    }
    await api(`${ROOT}/enable`, { method: 'POST', body: JSON.stringify({}) });
    return {
      kind: 'complete',
      title: 'Beeper enabled',
      instructions: 'Selected Beeper chats will appear in the DumbTalk inbox.',
    };
  },

  async advanceSetup(step) {
    return step;
  },

  async disconnect() {
    await api(`${ROOT}/disconnect`, { method: 'POST', body: JSON.stringify({}) });
  },

  async listConversations(options): Promise<ConversationPage> {
    return api(`${ROOT}/conversations?archived=${options.archived ? 'true' : 'false'}`);
  },

  async listMessages(conversation, options): Promise<MessagePage> {
    const key = chatId(conversation);
    const cursor = options?.before ? cursors.get(key) : undefined;
    const query = new URLSearchParams({ chatId: key });
    if (cursor) query.set('cursor', cursor);
    const page = await api<BeeperMessagePage>(`${ROOT}/messages?${query}`);
    if (page.cursor) cursors.set(key, page.cursor);
    return page;
  },

  async markRead(conversation) {
    await api(`${ROOT}/read`, {
      method: 'POST',
      body: JSON.stringify({ chatId: chatId(conversation) }),
    });
  },

  async getMessageDetails(_conversation, message) {
    return message;
  },

  async setTyping() {},

  async sendText(conversation, text, replyTo) {
    const result = await api<{ message?: { id?: string } }>(`${ROOT}/send`, {
      method: 'POST',
      body: JSON.stringify({
        chatId: chatId(conversation),
        text,
        ...(replyTo ? { replyToMessageID: messageId(replyTo) } : {}),
      }),
    });
    return {
      id: `beeper:${result.message?.id || Date.now()}`,
      conversationId: conversation.id,
      sentAt: Date.now(),
      direction: 'outgoing',
      text,
      attachments: [],
      reactions: [],
    };
  },

  async react() {},
  async updateConversation(conversation, update) {
    const changes: { archived?: boolean; favourite?: boolean; muted?: boolean } = {};
    if (update.archived !== undefined) changes.archived = update.archived;
    if (update.favourite !== undefined) changes.favourite = update.favourite;
    if (update.muted !== undefined) changes.muted = update.muted;
    if (Object.keys(changes).length === 0) return;
    await api(`${ROOT}/conversation`, {
      method: 'POST',
      body: JSON.stringify({ chatId: chatId(conversation), ...changes }),
    });
  },
  async searchMessages(): Promise<UniversalSearchResult[]> { return []; },

  createDirect(address, title): UniversalConversation {
    return {
      id: `beeper:new:${address}`,
      serviceId: 'beeper',
      remoteId: address,
      kind: 'direct',
      title: title || address,
      isNoteToSelf: false,
      isArchived: false,
      isFavourite: false,
      isMuted: false,
      unreadCount: 0,
      typingNames: [],
      expiration: 0,
      isBlocked: false,
      isMessageRequest: false,
      isIdentityChanged: false,
      isInvited: false,
      members: [],
      adminIds: [],
      permissions: {},
    };
  },

  async createGroup() { throw new Error('Group creation is not supported by this Beeper integration yet'); },

  async getSettings(): Promise<UniversalSettings> {
    return { sendReadReceipts: true, sendTypingIndicators: false, linkPreviews: true, defaultExpiration: 0 };
  },

  async updateSettings(settings) { return settings; },

  async sendAttachment(conversation, file, caption = '') {
    await sendMedia(conversation, file, 'image', file.name || 'image', caption);
  },
  async forwardMessage() { throw new Error('Forwarding is not supported by this Beeper integration yet'); },
  async listStickers(): Promise<UniversalSticker[]> {
    const result = await api<{ stickers: UniversalSticker[] }>('/api/stickers');
    return result.stickers || [];
  },
  async sendSticker(conversation, sticker) {
    if (!sticker.path.startsWith('/api/sticker/')) throw new Error('Invalid DumbTalk sticker path');
    const response = await fetch(sticker.path, {
      headers: { authorization: `Bearer ${widgetToken()}` },
    });
    if (!response.ok) throw new Error('Could not load this sticker from DumbTalk');
    const blob = await response.blob();
    await sendMedia(conversation, blob, 'sticker', 'sticker.webp');
  },
  async editMessage() { throw new Error('Editing messages is not supported by this Beeper integration yet'); },
  async deleteMessage() { throw new Error('Deleting messages is not supported by this Beeper integration yet'); },
  async pinMessage() { throw new Error('Pins are not supported by this Beeper integration yet'); },

  async capabilities(): Promise<ServiceCapabilities> {
    return {
      reactions: false,
      edits: false,
      deletes: false,
      pins: false,
      polls: false,
      voiceNotes: true,
      viewOnce: false,
      groups: false,
      identities: false,
      blocking: false,
      messageRequests: false,
      disappearingMessages: false,
      search: false,
      compose: false,
      settings: false,
      attachments: true,
      forwarding: false,
      stickers: true,
      muting: true,
    };
  },

  async listPinnedMessages(): Promise<UniversalMessage[]> { return []; },
  async sendVoiceNote(conversation, recording) {
    const mimeType = recording.type || 'audio/webm';
    const extension = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : mimeType.includes('mpeg') ? 'mp3' : 'webm';
    await sendMedia(conversation, recording, 'voice-note', `voice-note.${extension}`);
  },
  async transcribeVoiceNote(attachment: UniversalAttachment) {
    if (!attachment.path) throw new Error('This voice note has no downloadable audio');
    const result = await api<{ text: string }>(`${ROOT}/transcribe`, {
      method: 'POST',
      body: JSON.stringify({
        path: attachment.path,
        contentType: attachment.contentType,
        filename: attachment.filename,
      }),
    });
    return result.text;
  },
  async createPoll() { throw new Error('Polls are not supported by this Beeper integration yet'); },
  async votePoll() { throw new Error('Polls are not supported by this Beeper integration yet'); },
  async closePoll() { throw new Error('Polls are not supported by this Beeper integration yet'); },
  async setBlocked() { throw new Error('Blocking is not supported by this Beeper integration yet'); },
  async respondToMessageRequest() { throw new Error('Message requests are not supported by this Beeper integration yet'); },
  async updateGroup() { throw new Error('Group management is not supported by this Beeper integration yet'); },
  async leaveGroup() { throw new Error('Leaving groups is not supported by this Beeper integration yet'); },
  async openViewOnce() { throw new Error('View-once media is not supported by this Beeper integration yet'); },
  async getSafetyNumber() { throw new Error('Safety numbers are not supported by this Beeper integration'); },
  async trustSafetyNumber() { throw new Error('Safety numbers are not supported by this Beeper integration'); },
};
