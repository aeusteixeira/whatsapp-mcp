import { timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config } from './config.js';
import { pruneOldMessages } from './db.js';
import { setupWebhook } from './evolution.js';
import { allowedGroups, refreshIdentity } from './identity.js';
import { buildMcpServer } from './mcp.js';
import { handleWebhook } from './webhook.js';

const expected = Buffer.from(config.token);

function checkToken(req: Request, res: Response, next: NextFunction): void {
  const given = Buffer.from(String(req.params.token ?? ''));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    res.status(404).end();
    return;
  }
  next();
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '5mb' }));

app.get('/health', (_req, res) => {
  res.json({ ok: true, grupos: allowedGroups().length });
});

app.post('/webhook/:token', checkToken, async (req, res) => {
  try {
    await handleWebhook(req.body ?? {});
  } catch (error) {
    console.error('Erro no webhook:', error);
  }
  res.status(200).json({ ok: true });
});

// MCP sem sessão: cada requisição sobe um servidor novo, então não guarda estado entre chamadas.
app.post('/mcp/:token', checkToken, async (req, res) => {
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('Erro no MCP:', error);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Erro interno' }, id: null });
    }
  }
});

app.all('/mcp/:token', checkToken, (_req, res) => {
  res.status(405).set('Allow', 'POST').end();
});

await refreshIdentity();
setInterval(() => void refreshIdentity(), 60 * 60_000);

pruneOldMessages();
setInterval(pruneOldMessages, 6 * 3600_000);

if (config.setupWebhook) {
  if (!config.publicUrl) {
    console.warn('CONFIGURAR_WEBHOOK=sim precisa do PUBLIC_URL.');
  } else {
    try {
      await setupWebhook(`${config.publicUrl}/webhook/${config.token}`);
      console.log('Webhook da instância apontado pra este app.');
    } catch (error) {
      console.error('Não consegui configurar o webhook:', (error as Error).message);
    }
  }
}

app.listen(config.port, () => {
  const names = allowedGroups().map((group) => group.name).join(', ') || 'nenhum';
  console.log(`whatsapp-mcp ouvindo na porta ${config.port}. Grupos liberados: ${names}`);
});
