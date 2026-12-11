import { onIncoming } from './agent.js';
import { isMyMessage, saveMessage, upsertChat, type StoredMessage } from './db.js';
import { isAllowedGroup, isIgnored, isMe, isPrivateJid, learnGroupName, userPart } from './identity.js';

type Parsed = { text: string; type: string; context: Record<string, any> | null } | null;

/** Tira o texto de uma mensagem do Baileys. Devolve null pro que não interessa (reação, edição, sistema). */
function parseContent(message: Record<string, any> | undefined): Parsed {
  if (!message) {
    return null;
  }
  const inner =
    message.ephemeralMessage?.message ??
    message.viewOnceMessage?.message ??
    message.viewOnceMessageV2?.message ??
    message.documentWithCaptionMessage?.message;
  if (inner) {
    return parseContent(inner);
  }

  if (typeof message.conversation === 'string') {
    return { text: message.conversation, type: 'texto', context: message.messageContextInfo ?? null };
  }
  if (message.extendedTextMessage) {
    return { text: message.extendedTextMessage.text ?? '', type: 'texto', context: message.extendedTextMessage.contextInfo ?? null };
  }

  const media: Array<[string, string]> = [
    ['imageMessage', 'imagem'],
    ['videoMessage', 'vídeo'],
    ['audioMessage', 'áudio'],
    ['documentMessage', 'documento'],
    ['stickerMessage', 'figurinha'],
    ['locationMessage', 'localização'],
    ['contactMessage', 'contato'],
    ['pollCreationMessage', 'enquete'],
    ['pollCreationMessageV3', 'enquete'],
  ];
  for (const [key, label] of media) {
    const part = message[key];
    if (part) {
      const detail = part.caption ?? part.fileName ?? part.name ?? part.displayName ?? '';
      return { text: `[${label}]${detail ? ' ' + detail : ''}`, type: label, context: part.contextInfo ?? null };
    }
  }
  return null;
}

/** Telefone de verdade quando o WhatsApp manda o chat como LID. */
function phoneOf(key: Record<string, any>): string | null {
  const alt = key.remoteJidAlt ?? key.senderPn ?? null;
  return alt ? userPart(alt) || null : null;
}

/** Recebe o evento messages.upsert da Evolution e guarda grupos liberados e conversas privadas. */
export async function handleWebhook(payload: Record<string, any>): Promise<void> {
  const event = String(payload.event ?? '').toLowerCase().replace('_', '.');
  if (event !== 'messages.upsert') {
    return;
  }

  const items: Record<string, any>[] = Array.isArray(payload.data) ? payload.data : [payload.data];
  for (const data of items) {
    const key = data?.key;
    const chatJid: string | undefined = key?.remoteJid;
    if (!key?.id || !chatJid) {
      continue;
    }

    const isGroup = chatJid.endsWith('@g.us');
    const fromMe = Boolean(key.fromMe);
    if (isGroup) {
      // Grupo novo fica registrado (só JID e nome) pra aparecer em listar_conversas e poder ser liberado.
      upsertChat(chatJid, true, null, null);
      await learnGroupName(chatJid);
      if (!isAllowedGroup(chatJid)) {
        continue;
      }
    } else if (!isPrivateJid(chatJid) || isMe(chatJid)) {
      continue;
    }

    const parsed = parseContent(data.message);
    if (!parsed) {
      continue;
    }

    const phone = isGroup ? null : phoneOf(key);
    const contactName: string | null = !isGroup && !fromMe ? (data.pushName ?? null) : null;
    if (!isGroup && isIgnored(chatJid, contactName, phone)) {
      continue;
    }
    upsertChat(chatJid, isGroup, contactName, phone);

    const context = parsed.context ?? data.contextInfo ?? null;
    const mentioned: string[] = context?.mentionedJid ?? [];
    const quotedId: string | null = context?.stanzaId ?? null;
    const sender: string | null = fromMe ? null : isGroup ? (key.participant ?? key.participantAlt ?? null) : chatJid;

    const record: StoredMessage = {
      id: key.id,
      chat_jid: chatJid,
      sender_jid: sender,
      sender_name: fromMe ? 'Eu' : (data.pushName ?? null),
      from_me: fromMe ? 1 : 0,
      text: parsed.text,
      type: parsed.type,
      ts: Number(data.messageTimestamp) || Math.floor(Date.now() / 1000),
      quoted_id: quotedId,
      mentions_me: mentioned.some(isMe) ? 1 : 0,
      reply_to_me: quotedId && (isMe(context?.participant) || isMyMessage(quotedId)) ? 1 : 0,
    };
    saveMessage(record);
    onIncoming(record);
  }
}
