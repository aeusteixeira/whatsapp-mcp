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
  /**
   * Modo robô: o número é do assistente, não de uma pessoa. Ele reage e responde sozinho
   * nos grupos liberados (pelo Claude) e cria pendências no GitHub. Desligado, é o MCP de sempre.
   */
  bot: {
    enabled: process.env.ROBO === 'sim',
    /** Nome com que o time chama o robô ("Hub", "Assistente"...). */
    name: process.env.ROBO_NOME?.trim() || 'Hub',
    model: process.env.ROBO_MODELO?.trim() || 'claude-opus-5-5',
    /** "mencao" (padrão): o Claude só roda quando chamam o robô; o resto ganha reação por regra. "tudo": toda mensagem. */
    trigger: process.env.ROBO_GATILHO === 'tudo' ? 'tudo' : 'mencao',
    /** Quem pode pedir implementação: número ou LID (o nome do WhatsApp qualquer um troca). */
    authorized: list('ROBO_AUTORIZADOS'),
    /** Segundos esperando a conversa assentar antes de agir (junta mensagens em rajada). */
    debounceSeconds: Number(process.env.ROBO_ESPERA ?? 8),
    /** Teto de rodadas do Claude por grupo por hora: segura custo e loop. */
    maxRunsPerHour: Number(process.env.ROBO_LIMITE_HORA ?? 40),
    githubToken: process.env.GITHUB_TOKEN?.trim() ?? '',
    /** Grupo → repositório das pendências: "hubfisco=dono/repo,mestre oficina=dono/outro" (palavra do nome do grupo). */
    repos: list('ROBO_REPOS')
      .map((entry) => {
        const [word, repo] = entry.split('=').map((part) => part.trim());
        return { word: word ?? '', repo: repo ?? '' };
      })
      .filter((entry) => entry.word && /^[\w.-]+\/[\w.-]+$/.test(entry.repo)),
  },
};

if (config.bot.enabled && !process.env.ANTHROPIC_API_KEY?.trim()) {
  console.error('ROBO=sim precisa do ANTHROPIC_API_KEY.');
  process.exit(1);
}

if (config.token.length < 24) {
  console.error('TOKEN precisa ter pelo menos 24 caracteres (é ele que protege a URL).');
  process.exit(1);
}
