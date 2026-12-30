import { config } from './config.js';

export type Group = { jid: string; name: string };

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${config.evolutionUrl}${path}`, {
    method,
    headers: { apikey: config.evolutionApiKey, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Evolution respondeu ${response.status} em ${path}: ${text.slice(0, 300)}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

const instance = () => encodeURIComponent(config.instance);

/**
 * Nome de um grupo. Uma chamada por grupo: o fetchAllGroups da Evolution é pesado
 * demais em número com muitos grupos e chegou a derrubar a instância.
 */
export async function fetchGroupName(jid: string): Promise<string | null> {
  const row = await call<{ subject?: string } | null>(
    'GET',
    `/group/findGroupInfos/${instance()}?groupJid=${encodeURIComponent(jid)}`,
  );
  return row?.subject ?? null;
}

/** Número do dono da instância (ex.: 5511999999999@s.whatsapp.net). */
export async function fetchOwnerJid(): Promise<string | null> {
  const rows = await call<Array<Record<string, any>>>(
    'GET',
    `/instance/fetchInstances?instanceName=${instance()}`,
  );
  const row = rows?.[0];
  return row?.ownerJid ?? row?.instance?.owner ?? row?.owner ?? null;
}

export type MessageKey = { id: string; remoteJid: string; fromMe: boolean; participant?: string };

/** "Digitando..." proporcional ao tamanho, pra resposta não sair instantânea. */
function typingDelay(text: string): number {
  return Math.min(1200 + text.length * 35, 7000);
}

export async function sendText(
  chatJid: string,
  text: string,
  options: { quoted?: { key: MessageKey; text: string }; mentioned?: string[] } = {},
): Promise<string | null> {
  const body: Record<string, unknown> = { number: chatJid, text, delay: typingDelay(text) };
  if (options.quoted) {
    body.quoted = { key: options.quoted.key, message: { conversation: options.quoted.text } };
  }
  if (options.mentioned?.length) {
    body.mentioned = options.mentioned;
  }
  const result = await call<{ key?: { id?: string } }>('POST', `/message/sendText/${instance()}`, body);
  return result?.key?.id ?? null;
}

/** JID de um número no WhatsApp (a Evolution acerta o nono dígito), ou null se ele não tem conta. */
export async function lookupNumber(number: string): Promise<string | null> {
  const rows = await call<Array<{ jid?: string; exists?: boolean }>>('POST', `/chat/whatsappNumbers/${instance()}`, {
    numbers: [number],
  });
  const row = rows?.[0];
  return row?.exists && row.jid ? row.jid : null;
}

export async function sendReaction(key: MessageKey, emoji: string): Promise<void> {
  await call('POST', `/message/sendReaction/${instance()}`, { key, reaction: emoji });
}

/** Baixa a mídia de uma mensagem. A Evolution precisa estar guardando as mensagens (padrão). */
export async function fetchMedia(id: string): Promise<{ base64: string; mimetype: string }> {
  const result = await call<{ base64?: string; mimetype?: string }>(
    'POST',
    `/chat/getBase64FromMediaMessage/${instance()}`,
    { message: { key: { id } }, convertToMp4: false },
  );
  if (!result?.base64) {
    throw new Error('A Evolution não devolveu a mídia (ela pode ter expirado).');
  }
  return { base64: result.base64, mimetype: result.mimetype ?? 'application/octet-stream' };
}

/** Aponta o webhook da instância pra este app. Substitui o webhook que estiver lá. */
export async function setupWebhook(url: string): Promise<void> {
  await call('POST', `/webhook/set/${instance()}`, {
    webhook: {
      enabled: true,
      url,
      byEvents: false,
      base64: false,
      events: ['MESSAGES_UPSERT'],
    },
  });
}
