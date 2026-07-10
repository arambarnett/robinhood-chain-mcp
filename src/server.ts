/**
 * Robinhood Chain intelligence MCP server — tool definitions.
 *
 * Four read-only tools over an entity graph. The design rule: every tool
 * answers a question a person can act on, in one call.
 *
 *   lookup_entity      — who/what is X? (canonical entity + attributes + provenance)
 *   entity_connections — what is X connected to? (typed relationship neighborhood)
 *   related_markets    — which markets/items move if X moves? (exposure + strength)
 *   entity_signals     — is anything happening around X right now? (score, sentiment, events)
 *
 * The tools are domain-agnostic: all data access goes through a GraphAdapter
 * (see adapter.ts). Swap the adapter to serve a different vertical.
 *
 * Deliberately excluded: arbitrage, LLM report
 * generation (cost per call), and anything that writes.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { type GraphAdapter, NotFoundError } from './adapter.js';

export const SIGNATURE = '— Robinhood Chain graph · a Barnett Labs project · labs.arambarnett.com';

const SERVER_INFO = {
  name: 'robinhood-chain',
  version: '0.1.0',
} as const;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Wrap a payload as an MCP text result, with the one-line signature. */
function ok(payload: unknown): { content: Array<{ type: 'text'; text: string }> } {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return { content: [{ type: 'text', text: `${body}\n\n${SIGNATURE}` }] };
}

function fail(err: unknown): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  const message =
    err instanceof NotFoundError
      ? `${err.message} Try lookup_entity first to resolve the canonical slug.`
      : err instanceof Error
        ? err.message
        : String(err);
  return { content: [{ type: 'text', text: message }], isError: true };
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export function buildServer(adapter: GraphAdapter): McpServer {
  const server = new McpServer(SERVER_INFO);

  server.tool(
    'lookup_entity',
    'Resolve a name, ticker, or topic to a canonical entity in the knowledge graph. Returns entity type, category, tags, and key attributes with source provenance and confidence. Start here — other tools take the returned slug.',
    {
      query: z.string().min(1).describe('Entity name, ticker, or topic — e.g. "Nvidia", "Donald Trump", "BTC"'),
    },
    async ({ query }) => {
      try {
        return ok(await adapter.lookupEntity(query));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.tool(
    'entity_connections',
    'Get the typed relationship neighborhood of an entity: who it supplies, plays for, leads, owns, is allied with, etc. Each edge carries a relationship type, confidence score, and temporal validity. Use depth 2 to find second-order connections (the suppliers of the supplier).',
    {
      slug: z.string().min(1).describe('Canonical entity slug from lookup_entity'),
      depth: z.number().int().min(1).max(2).optional().describe('Traversal depth (default 1, max 2)'),
      limit: z.number().int().min(1).max(100).optional().describe('Max connected nodes (default 25)'),
    },
    async ({ slug, depth, limit }) => {
      try {
        return ok(await adapter.connections(slug, { depth, limit }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.tool(
    'related_markets',
    'Find the markets/items exposed to an entity or topic — prediction markets, tickers, or other tradeable/actionable items depending on the graph. Each item includes an exposure type, a 0-1 strength score, and human-readable reasons — the "connections to make better choices."',
    {
      slug: z.string().min(1).describe('Canonical entity slug from lookup_entity, or a topic like "ai" or "elections"'),
      limit: z.number().int().min(1).max(50).optional().describe('Max items to return (default 15)'),
    },
    async ({ slug, limit }) => {
      try {
        const items = await adapter.relatedItems(slug, { limit });
        return ok({ query: slug, items });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.tool(
    'entity_signals',
    'Get the current signal picture for an entity: signal-quality score, sentiment across time windows, and recent high-impact events with impact scores. Use it to check whether something is moving before acting on a connection.',
    {
      slug: z.string().min(1).describe('Canonical entity slug from lookup_entity'),
    },
    async ({ slug }) => {
      try {
        return ok(await adapter.signals(slug));
      } catch (err) {
        return fail(err);
      }
    },
  );

  return server;
}
