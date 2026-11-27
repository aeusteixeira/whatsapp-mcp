import { config } from './config.js';
import { getChat, privateChats } from './db.js';
import { fetchGroups, fetchOwnerJid, type Group } from './evolution.js';

/** "5511999999999:12@s.whatsapp.net" -> "5511999999999" */
export function userPart(jid: string | null | undefined): string {
  return (jid ?? '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

/** Minúsculo e sem acento, pra "famil" achar "Família". */
export function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

const myIds = new Set(config.myIds.map(userPart));
let allowed = new Map<string, string>();

export function isMe(jid: string | null | undefined): boolean {
  const id = userPart(jid);
  return id !== '' && myIds.has(id);
}

export function isAllowedGroup(jid: string): boolean {
  return allowed.has(jid);
}

export function allowedGroups(): Group[] {
  return [...allowed].map(([jid, name]) => ({ jid, name }));
}

export function isPrivateJid(jid: string): boolean {
  return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');
}

/** Conversa privada que o usuário pediu pra não guardar (por número ou nome). */
export function isIgnored(jid: string, name: string | null, phone: string | null): boolean {
  return config.ignored.some((entry) => {
    const digits = entry.replace(/\D/g, '');
    if (digits.length >= 8) {
      return userPart(jid).endsWith(digits) || (phone ?? '').endsWith(digits);
    }
    return name !== null && fold(name) === fold(entry);
  });
}

export function chatName(jid: string): string {
  if (allowed.has(jid)) {
    return allowed.get(jid)!;
  }
  const chat = getChat(jid);
  const number = chat?.phone ?? userPart(jid);
  return chat?.name ? `${chat.name} (${number})` : number;
}

export type ResolvedChat = { jid: string; name: string; isGroup: boolean };

/**
 * Acha a conversa pelo JID, número ou nome (sem acento, aceita parte do nome).
 * Grupos só se estiverem liberados; privadas, só as que já apareceram aqui.
 */
export function resolveChat(input: string): ResolvedChat | null {
  const wanted = input.trim();
  const candidates: ResolvedChat[] = [
    ...allowedGroups().map((group) => ({ jid: group.jid, name: group.name, isGroup: true })),
    ...privateChats()
      .filter((chat) => !isIgnored(chat.jid, chat.name, chat.phone))
      .map((chat) => ({ jid: chat.jid, name: chatName(chat.jid), isGroup: false })),
  ];

  const exact = candidates.find((chat) => chat.jid === wanted);
  if (exact) {
    return exact;
  }

  const digits = wanted.replace(/\D/g, '');
  if (digits.length >= 8) {
    const byNumber = candidates.find(
      (chat) => !chat.isGroup && (userPart(chat.jid).endsWith(digits) || chat.name.includes(digits)),
    );
    if (byNumber) {
      return byNumber;
    }
  }

  const folded = fold(wanted);
  const plain = (chat: ResolvedChat) => fold(chat.name.replace(/\s*\(\d+\)$/, ''));
  return (
    candidates.find((chat) => plain(chat) === folded) ??
    candidates.find((chat) => plain(chat).includes(folded)) ??
    null
  );
}

/** Recarrega os grupos liberados e o número do dono. Chamado na subida e a cada 10 minutos. */
export async function refreshIdentity(): Promise<void> {
  try {
    const owner = await fetchOwnerJid();
    if (owner) {
      myIds.add(userPart(owner));
    }
  } catch (error) {
    console.warn('Não consegui ler o dono da instância:', (error as Error).message);
  }

  const next = new Map<string, string>();
  let groups: Group[] = [];
  try {
    groups = await fetchGroups(true);
  } catch (error) {
    console.warn('Não consegui listar os grupos:', (error as Error).message);
  }

  for (const entry of config.allowedGroups) {
    if (entry.endsWith('@g.us')) {
      next.set(entry, groups.find((group) => group.jid === entry)?.name ?? entry);
      continue;
    }
    const match = groups.find((group) => fold(group.name) === fold(entry));
    if (match) {
      next.set(match.jid, match.name);
    } else {
      console.warn(`Grupo "${entry}" do GRUPOS não foi encontrado na instância.`);
    }
  }

  // Sem conseguir falar com a Evolution, mantém o que já estava liberado.
  if (next.size || !allowed.size) {
    allowed = next;
  }
}
