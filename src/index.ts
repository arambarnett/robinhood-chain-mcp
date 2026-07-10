#!/usr/bin/env node
/**
 * Robinhood Chain intelligence MCP server — entrypoint.
 *
 * Two transports from one binary:
 *
 *   stdio (default)            node dist/index.js
 *   Streamable HTTP (remote)   MCP_TRANSPORT=http node dist/index.js
 *                              → POST /mcp  (stateless JSON mode)
 *
 * Read-only by construction: public Blockscout GETs and RPC eth_call only.
 * No keys, no signing, no positions, no money.
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express from 'express';
import { RobinhoodChainAdapter } from './adapters/robinhoodChain.js';
import { buildServer } from './server.js';
import { rateLimit } from './rateLimit.js';

const transportMode = process.env.MCP_TRANSPORT ?? (process.argv.includes('--http') ? 'http' : 'stdio');
const adapter = new RobinhoodChainAdapter();

async function mainStdio(): Promise<void> {
  const server = buildServer(adapter);
  await server.connect(new StdioServerTransport());
  console.error(`Robinhood Chain MCP server running on stdio (adapter: ${adapter.name})`);
}

async function mainHttp(): Promise<void> {
  const app = express();
  app.set('trust proxy', true); // Fly / Cloudflare set X-Forwarded-For
  app.use(express.json({ limit: '256kb' }));

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true, service: 'robinhood-chain-mcp', adapter: adapter.name });
  });

  app.post('/mcp', rateLimit, async (req, res) => {
    // Stateless mode: a fresh server + transport per request, so any
    // instance behind the proxy can serve any request.
    const server = buildServer(adapter);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('MCP request failed:', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  });

  app.all('/mcp', (_req, res) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed. POST JSON-RPC to /mcp.' },
      id: null,
    });
  });

  const port = Number(process.env.PORT ?? 8080);
  app.listen(port, () => {
    console.error(`Robinhood Chain MCP server listening on :${port}/mcp (streamable HTTP, stateless)`);
  });
}

(transportMode === 'http' ? mainHttp() : mainStdio()).catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
