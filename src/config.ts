function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`Falta a variável de ambiente ${name}.`);
    process.exit(1);
  }
  return value;
}

function list(name: string): string[] {
  return (process.env[name] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  /** Segredo que vai no caminho da URL do MCP e do webhook. */
  token: required('TOKEN'),
  evolutionUrl: required('EVOLUTION_URL').replace(/\/+$/, ''),
  evolutionApiKey: required('EVOLUTION_API_KEY'),
  instance: required('EVOLUTION_INSTANCE'),
  /** JIDs (123@g.us) ou nomes exatos dos grupos liberados. Conversas privadas entram todas. */
  allowedGroups: list('GRUPOS'),
  /** Números ou nomes de conversas privadas que não devem ser guardadas. */
  ignored: list('IGNORAR'),
  /** Seus identificadores extras (número ou LID), além do dono da instância. */
  myIds: list('MEUS_IDS'),
  dbPath: process.env.DB_PATH ?? './data/mensagens.db',
  retentionDays: Number(process.env.RETENCAO_DIAS ?? 30),
  /** URL pública deste app; com CONFIGURAR_WEBHOOK=sim ele aponta o webhook da instância pra cá. */
  publicUrl: process.env.PUBLIC_URL?.trim().replace(/\/+$/, ''),
  setupWebhook: process.env.CONFIGURAR_WEBHOOK === 'sim',
};

if (config.token.length < 24) {
  console.error('TOKEN precisa ter pelo menos 24 caracteres (é ele que protege a URL).');
  process.exit(1);
}
