import { config } from './config.js';
import { chatStats, getChat, privateChats, seenGroups, setChatName } from './db.js';
import { fetchGroupName, fetchOwnerJid, type Group } from './evolution.js';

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
    // A mesma pessoa pode ter duas conversas (número e LID): vale a que se mexeu por último.
    const lastTs = (chat: ResolvedChat) => chatStats(chat.jid, 0).last_ts ?? 0;
    const [byNumber] = candidates
      .filter((chat) => !chat.isGroup && (userPart(chat.jid).endsWith(digits) || chat.name.includes(digits)))
      .sort((a, b) => lastTs(b) - lastTs(a));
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

/**
 * Número completo de alguém que ainda não tem conversa aqui, só com dígitos e com DDI, ou null se o texto
 * não é um telefone. Celular ou fixo brasileiro sem DDI ganha o 55; com "+", o número fica como veio.
 */
export function parsePhone(input: string): string | null {
  const wanted = input.trim().replace(/@s\.whatsapp\.net$/, '');
  if (!/^\+?[\d\s().-]+$/.test(wanted)) {
    return null;
  }
  const digits = wanted.replace(/\D/g, '');
  if (!wanted.startsWith('+') && /^[1-9][1-9](9\d{8}|[2-5]\d{7})$/.test(digits)) {
    return `55${digits}`;
  }
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

/**
 * Monta a lista de grupos liberados a partir do GRUPOS: JID entra direto; palavra libera todo grupo
 * que já mandou mensagem e tem ela no nome ("coworka" pega "Coworka Suporte" e "Clientes Coworka").
 */
export function rebuildAllowedGroups(): void {
  const groups: Group[] = seenGroups().map((chat) => ({ jid: chat.jid, name: chat.name ?? chat.jid }));
  const next = new Map<string, string>();
  for (const entry of config.allowedGroups) {
    if (entry.endsWith('@g.us')) {
      next.set(entry, groups.find((group) => group.jid === entry)?.name ?? entry);
      continue;
    }
    for (const group of groups) {
      if (fold(group.name).includes(fold(entry))) {
        next.set(group.jid, group.name);
      }
    }
  }
  allowed = next;
}

const learning = new Set<string>();

/** Busca o nome de um grupo novo, uma vez só, e reavalia o GRUPOS. */
export async function learnGroupName(jid: string): Promise<void> {
  if (learning.has(jid) || getChat(jid)?.name) {
    return;
  }
  learning.add(jid);
  try {
    const name = await fetchGroupName(jid);
    if (name) {
      setChatName(jid, name);
      rebuildAllowedGroups();
    }
  } catch (error) {
    console.warn(`Não consegui ler o nome do grupo ${jid}:`, (error as Error).message);
    // Deixa tentar de novo daqui a 10 minutos, não a cada mensagem.
    setTimeout(() => learning.delete(jid), 10 * 60_000);
    return;
  }
  learning.delete(jid);
}

/** Lê o número do dono da instância. Chamado na subida e a cada hora. */
export async function refreshIdentity(): Promise<void> {
  try {
    const owner = await fetchOwnerJid();
    if (owner) {
      myIds.add(userPart(owner));
    }
  } catch (error) {
    console.warn('Não consegui ler o dono da instância:', (error as Error).message);
  }
  rebuildAllowedGroups();
}
