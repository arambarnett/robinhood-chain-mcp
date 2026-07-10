/**
 * GraphAdapter — the seam between the 4 MCP tools and any entity graph.
 *
 * The MCP layer (tools, transports, rate limiting, signature) is vertical-
 * agnostic. Everything domain-specific lives behind this interface, so the
 * same server can front:
 *
 *   - Robinhood Chain tokens, wallets, and feeds (RobinhoodChainAdapter)
 *   - a prediction-market graph, restaurant intelligence, S&P supply-chain
 *     dependence, an inbox relationship graph… (write ~150 lines
 *     implementing this interface)
 *
 * Method-to-tool mapping:
 *
 *   lookupEntity  → lookup_entity        resolve free text to a canonical entity
 *   connections   → entity_connections   typed relationship neighborhood
 *   relatedItems  → related_markets      items (markets/tickers/venues/threads)
 *                                        exposed to an entity
 *   signals       → entity_signals       score + sentiment + recent events
 */

/** Thrown by adapters when a slug/query resolves to nothing. */
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export interface EntityAttribute {
  key: string;
  value: string;
  /** Where the fact came from (connector, filing, review…). */
  source?: string;
  /** 0-1 */
  confidence?: number;
}

export interface EntityRecord {
  slug: string;
  displayName: string;
  entityType: string;
  category?: string;
  subcategory?: string;
  tags?: string[];
  bio?: string;
  attributes?: EntityAttribute[];
  externalIds?: Record<string, string>;
}

export interface GraphNode {
  slug: string;
  displayName: string;
  entityType?: string;
}

export interface GraphEdge {
  source: string;
  target: string;
  relationshipType: string;
  /** 0-1 */
  confidence?: number;
  validFrom?: string;
  validUntil?: string;
  note?: string;
}

export interface Neighborhood {
  entity: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * A thing (not an entity) that an entity is exposed to: a prediction market,
 * a ticker, a menu/venue, an email thread — whatever the vertical trades in.
 */
export interface RelatedItem {
  id: string;
  title: string;
  /** e.g. "prediction_market" | "equity" | "index" | "venue" | "thread" */
  kind: string;
  /** e.g. "Polymarket", "Kalshi", "NYSE" */
  venue?: string;
  /** e.g. "about" | "supplier_exposure" | "indirect" */
  exposureType?: string;
  /** 0-1 exposure strength */
  strength?: number;
  reasons?: string[];
  /** Vertical-specific payload (prices, hours, participants…). */
  data?: Record<string, unknown>;
}

export interface SignalEvent {
  at: string;
  title: string;
  /** 0-1 */
  impact?: number;
}

export interface SignalReport {
  entity: string;
  score?: { value: number; label?: string; asOf?: string };
  /** window → score, e.g. { "1h": 0.2, "24h": -0.4 } */
  sentiment?: Record<string, number>;
  events?: SignalEvent[];
}

export interface ConnectionOptions {
  /** Traversal depth, 1 (default) or 2. */
  depth?: number;
  /** Max connected nodes. */
  limit?: number;
}

export interface RelatedItemOptions {
  /** Max items. */
  limit?: number;
}

export interface GraphAdapter {
  /** Short id used in logs, e.g. "marketmotion-api" | "sqlite-fixture". */
  readonly name: string;

  /** Resolve a name/ticker/topic to the best-matching canonical entity. */
  lookupEntity(query: string): Promise<EntityRecord>;

  /** Typed relationship neighborhood of a canonical entity. */
  connections(slug: string, opts?: ConnectionOptions): Promise<Neighborhood>;

  /** Items (markets, tickers, venues…) exposed to the entity or topic. */
  relatedItems(slug: string, opts?: RelatedItemOptions): Promise<RelatedItem[]>;

  /** Current signal picture: score, sentiment windows, recent events. */
  signals(slug: string): Promise<SignalReport>;
}
