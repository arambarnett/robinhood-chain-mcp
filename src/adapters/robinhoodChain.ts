/**
 * RobinhoodChainAdapter — live Robinhood Chain (chain id 4663) vertical,
 * read-only, backed by two public surfaces:
 *
 *   - Blockscout REST (robinhoodchain.blockscout.com/api/v2): token universe,
 *     holders, transfers, wallet balances, chain stats
 *   - the chain RPC (rpc.mainnet.chain.robinhood.com): Chainlink
 *     AggregatorV3 latestRoundData() for the official Stock Token feeds
 *
 * SHOWCASE ONLY: nothing here signs, sends, or touches positions, orders,
 * wallets-as-credentials, or money. Public GETs and eth_call only.
 *
 * Freshness doctrine: every response carries `asOf` (when the data was
 * fetched) and `staleSeconds` (age of the cache that served it). Universe
 * cache TTL is 60s. Chainlink stock feeds run 24/5 — off market hours the
 * feed age is reported honestly rather than hidden.
 *
 * The signal nobody else surfaces: tokenized equities trade onchain at a
 * market price (Blockscout exchange rate) while Chainlink publishes the
 * underlying share price × multiplier. The gap between them — `premium_bps`
 * — is the token's tracking error, computed live per query.
 *
 * Mapping:
 *   lookupEntity  → ticker/name/0x-address → token, wallet, or the chain
 *   connections   → token ↔ chain/feed/top holders; wallet ↔ holdings
 *   relatedItems  → "top" → heat board; token → category peers + its feed
 *   signals       → heat 0-100 (volume, holders, transfers, market cap)
 *                   + premium_bps vs the Chainlink feed, components spelled out
 */
import type {
  ConnectionOptions,
  EntityAttribute,
  EntityRecord,
  GraphAdapter,
  GraphEdge,
  GraphNode,
  Neighborhood,
  RelatedItem,
  RelatedItemOptions,
  SignalReport,
} from '../adapter.js';
import { NotFoundError } from '../adapter.js';

const RPC = 'https://rpc.mainnet.chain.robinhood.com';
const BLOCKSCOUT = 'https://robinhoodchain.blockscout.com/api/v2';
const CHAIN_ID = 4663;
const CACHE_TTL_MS = 60_000;
const FULL_INDEX_TTL_MS = 600_000; // the deep crawl refreshes every 10 min
const FULL_INDEX_MAX_PAGES = 20; // 50 tokens/page — the whole chain, not a leaderboard
const CHAIN_SLUG = 'robinhood-chain';

/**
 * Chainlink AggregatorV3 proxies on Robinhood Chain (USD feeds, 8 decimals).
 * Source of truth: docs.chain.link price-feed addresses, network=robinhood
 * (reference-data-directory feeds-robinhood-mainnet.json, pulled 2026-07-10).
 * Stock feeds return underlying share price × corporate-action multiplier.
 */
const FEEDS: Record<string, string> = {
  AAPL: '0x6B22A786bAa607d76728168703a39Ea9C99f2cD0',
  AMD: '0x943A29E7ae51A4798823ca9eEd2ed533B2A22C72',
  AMZN: '0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C',
  ASML: '0xB4106147E8cce40b7d46124090d373A71b70f87D',
  BABA: '0x62Cc8F9b5f56a33c9C8A60c8B92779f523c4E984',
  CLSK: '0x810c12D3a554Bc47fd39597Fe3b3AAC4941F50eF',
  COIN: '0xA3a468A452940B7D6b69991207B508c609a98Ef2',
  CRCL: '0x6652eDf64bA3731C4F2D3ce821A0Fb1f1f6b482a',
  CRWV: '0xe1b3aABCAFAd1c94708dc1367dcfF8Aa4407487C',
  EWY: '0xEFdf54610B62A7753Ec30bDc380847c12D32e1D1',
  GME: '0x27C71df6A64fB476468EdF256CF72c038baB5B67',
  GOOGL: '0xF6f373a037c30F0e5010d854385cA89185AE638b',
  INTC: '0x3f390C5C24628Ac7C489515402235FeAD71D1913',
  IONQ: '0x22EfeC4919baf55F360E0EDee4AbEB26DE4971eb',
  META: '0x7C38C00C30BEe9378381E7B6135d7283356D71b1',
  MSFT: '0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E',
  MSTR: '0x396118bdFB181e6240E74D243F266B061c0edc3D',
  MU: '0x425EEFdCf05ed6526C3cE61Af99429A228a6d596',
  NBIS: '0xE1D87B116Ba0fe898998f1D140339D1fA1E09705',
  NVDA: '0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15',
  ORCL: '0x0e6a64a2B58A6693a531E6c555f3A5d042eEA844',
  PLTR: '0x820ABedFF239034956B7A9d2F0a331f9F075eB4c',
  QQQ: '0x80901d846d5D7B030F26B480776EE3b29374C2ae',
  RGTI: '0x2A045cF1C49c61c166C036d2f06FA2D2d984f765',
  RKLB: '0x045477BF65Aef6f4F2386ad0164579e48381CC74',
  SGOV: '0xa0DF4ee0fFf975306345875E3548Fcc519577A11',
  SLV: '0x209b73908e92Ae021826eD79609845451Ecba2ce',
  SNDK: '0xfb133Fa4B7b385802B693a293606682Df47109A3',
  SPCX: '0xB265810950ba6c5C0Ff821c9963014a56fD8Bffb',
  SPY: '0x319724394D3A0e3669269846abE664Cd621f9f6A',
  TSLA: '0x4A1166a659A55625345e9515b32adECea5547C38',
  TSM: '0x874cF94aa8eC88Fd9560094dD065f2fB3E41Fc2F',
  USAR: '0xA994d3684e8400A6c8078226925779FdeE682DD9',
  USO: '0x75a9c76Ef439e2C7c2E5a34Ab105EcFe3766431c',
  ETH: '0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9',
  BTC: '0xa2c5184bF03d373Dc9dE4876eb4Bce595B460251',
  WBTC: '0x62107b0d3adA75fc1697fD342d99eed947a3aA5E',
  WEETH: '0xf882e1D50352aecB0Ac85378378918BCf40511e7',
  WSTETH: '0x3F5040B50FB37934573B210fE54B53a6F1A792E8',
  LINK: '0xe86e3422Aa9B5e8ee9f3E41a63975bC387A8bce9',
  USDC: '0x9e6f4605992a899eE2999999F3Ec80C41F452546',
  USDG: '0x61B7e5650328764B076A108EFF5fa7282a1B9aD2',
  USDT: '0xbf3550B6fAe1671da7C238Af12e03Ac586BEf3B1',
  USDE: '0xb9fB4e65744E4178894f7C61CF80E8a48A5f224a',
  USDS: '0x2D88D75b625633dCcd65d9d53BfDD3Aea2d8e84f',
};

const STABLES = new Set(['USDC', 'USDG', 'USDT', 'USDE', 'USDS', 'EURC']);
const MAJORS = new Set(['WETH', 'WBTC', 'WEETH', 'WSTETH', 'LBTC', 'LINK', 'ENA', 'VIRTUAL']);

interface BsToken {
  address_hash: string;
  name: string;
  symbol: string;
  decimals?: string;
  holders_count?: string;
  exchange_rate?: string | null;
  circulating_market_cap?: string | null;
  volume_24h?: string | null;
  total_supply?: string | null;
  type: string;
  reputation?: string;
}

interface Universe {
  tokens: BsToken[];
  byAddress: Map<string, BsToken>;
  bySymbol: Map<string, BsToken>;
  stats: Record<string, unknown>;
  fetchedAt: number;
}

interface BsHolder {
  address: { hash: string; is_contract?: boolean; name?: string | null };
  value: string;
}

function categoryOf(t: BsToken): string {
  if (/Robinhood Token/i.test(t.name)) return 'tokenized_equity';
  if (STABLES.has(t.symbol.toUpperCase())) return 'stablecoin';
  if (MAJORS.has(t.symbol.toUpperCase())) return 'crypto';
  return 'community';
}

function num(v: string | number | null | undefined): number {
  const n = typeof v === 'number' ? v : parseFloat(v ?? '');
  return Number.isFinite(n) ? n : 0;
}

/** Log-scaled 0..max score for a raw magnitude against a "hot" ceiling. */
function logScore(value: number, hotAt: number, max: number): number {
  if (value <= 0) return 0;
  return Math.round(Math.min(1, Math.log10(1 + value) / Math.log10(1 + hotAt)) * max);
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return (await res.json()) as T;
}

/** eth_call latestRoundData() on an AggregatorV3 proxy. Prices are positive; skip int256 sign handling. */
async function readFeed(proxy: string): Promise<{ price: number; updatedAt: number } | null> {
  try {
    const res = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_call',
        params: [{ to: proxy, data: '0xfeaf968c' }, 'latest'],
      }),
    });
    const body = (await res.json()) as { result?: string };
    if (!body.result || body.result.length < 2 + 64 * 5) return null;
    const words = body.result.slice(2).match(/.{64}/g)!;
    return { price: Number(BigInt('0x' + words[1])) / 1e8, updatedAt: Number(BigInt('0x' + words[3])) };
  } catch {
    return null;
  }
}

export class RobinhoodChainAdapter implements GraphAdapter {
  readonly name = 'robinhood-chain';
  private universe: Universe | null = null;
  private loading: Promise<Universe> | null = null;
  private fullIndex: { tokens: BsToken[]; fetchedAt: number } | null = null;
  private fullLoading: Promise<{ tokens: BsToken[]; fetchedAt: number }> | null = null;

  /**
   * The ecosystem tier: every ERC-20 the explorer knows (up to
   * FULL_INDEX_MAX_PAGES), refreshed on its own slower clock. The hot
   * universe stays 60s-fresh for lookups; the map wants breadth over speed.
   */
  private async getFullIndex(): Promise<{ tokens: BsToken[]; fetchedAt: number }> {
    if (this.fullIndex && Date.now() - this.fullIndex.fetchedAt < FULL_INDEX_TTL_MS) {
      return this.fullIndex;
    }
    if (!this.fullLoading) {
      this.fullLoading = (async () => {
        const tokens: BsToken[] = [];
        let params: Record<string, unknown> | undefined;
        for (let page = 0; page < FULL_INDEX_MAX_PAGES; page++) {
          const qs = params
            ? '?' + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
            : '';
          let data: { items: BsToken[]; next_page_params?: Record<string, unknown> };
          try {
            data = await getJson(`${BLOCKSCOUT}/tokens${qs}`);
          } catch {
            break; // partial crawl beats no crawl; freshness fields tell the truth
          }
          tokens.push(...data.items.filter((t) => t.type === 'ERC-20' && t.symbol));
          params = data.next_page_params;
          if (!params) break;
        }
        return { tokens, fetchedAt: Date.now() };
      })().finally(() => (this.fullLoading = null));
    }
    this.fullIndex = await this.fullLoading;
    return this.fullIndex;
  }

  private async getUniverse(): Promise<Universe> {
    if (this.universe && Date.now() - this.universe.fetchedAt < CACHE_TTL_MS) {
      return this.universe;
    }
    if (!this.loading) {
      this.loading = this.fetchUniverse().finally(() => (this.loading = null));
    }
    this.universe = await this.loading;
    return this.universe;
  }

  private async fetchUniverse(): Promise<Universe> {
    const [page1, stats] = await Promise.all([
      getJson<{ items: BsToken[]; next_page_params?: Record<string, unknown> }>(`${BLOCKSCOUT}/tokens`),
      getJson<Record<string, unknown>>(`${BLOCKSCOUT}/stats`),
    ]);
    let tokens = page1.items;
    if (page1.next_page_params) {
      const qs = new URLSearchParams(
        Object.entries(page1.next_page_params).map(([k, v]) => [k, String(v)]),
      );
      const page2 = await getJson<{ items: BsToken[] }>(`${BLOCKSCOUT}/tokens?${qs}`).catch(() => ({ items: [] as BsToken[] }));
      tokens = tokens.concat(page2.items);
    }
    tokens = tokens.filter((t) => t.type === 'ERC-20' && t.symbol && t.reputation !== 'scam');
    const byAddress = new Map(tokens.map((t) => [t.address_hash.toLowerCase(), t]));
    const bySymbol = new Map<string, BsToken>();
    for (const t of tokens) {
      const key = t.symbol.toUpperCase();
      // Official tokenized equities win symbol collisions with memecoins.
      const prev = bySymbol.get(key);
      if (!prev || (categoryOf(t) === 'tokenized_equity' && categoryOf(prev) !== 'tokenized_equity')) {
        bySymbol.set(key, t);
      }
    }
    return { tokens, byAddress, bySymbol, stats, fetchedAt: Date.now() };
  }

  /**
   * RAS §7 permissionless indexing: ANY token on the chain resolves by
   * contract address, whether or not it's in the cached top-of-book universe.
   * No allowlist, no special treatment for any issuer or launcher.
   */
  private async fetchTokenByAddress(addr: string): Promise<BsToken | null> {
    return getJson<BsToken>(`${BLOCKSCOUT}/tokens/${addr}`)
      .then((t) => (t && t.symbol ? t : null))
      .catch(() => null);
  }

  private async fetchContractVerification(addr: string): Promise<boolean | null> {
    const contract = await getJson<{ is_verified?: boolean; is_fully_verified?: boolean; source_code?: string | null }>(
      `${BLOCKSCOUT}/smart-contracts/${addr}`,
    ).catch(() => null);
    if (!contract) return null;
    return Boolean(contract.is_verified || contract.is_fully_verified || contract.source_code);
  }

  private async fetchHolderConcentration(
    addr: string,
    totalSupply: number,
  ): Promise<{ top10Pct?: number; top10EoaPct?: number; top10ContractPct?: number } | null> {
    if (!totalSupply) return null;
    const holders = await getJson<{ items: BsHolder[] }>(`${BLOCKSCOUT}/tokens/${addr}/holders`).catch(() => null);
    if (!holders?.items.length) return null;

    const top10 = holders.items.slice(0, 10);
    const pct = (sum: number) => +((sum / totalSupply) * 100).toFixed(2);
    const sumAll = top10.reduce((acc, h) => acc + num(h.value), 0);
    const sumEoa = top10.reduce((acc, h) => acc + (h.address.is_contract ? 0 : num(h.value)), 0);
    const sumContract = top10.reduce((acc, h) => acc + (h.address.is_contract ? num(h.value) : 0), 0);

    return {
      top10Pct: pct(sumAll),
      top10EoaPct: pct(sumEoa),
      top10ContractPct: pct(sumContract),
    };
  }

  /** RAS §2: ticker slug only when this token owns the ticker in the universe; otherwise the address. */
  private slugOf(t: BsToken, u: Universe): string {
    return u.bySymbol.get(t.symbol.toUpperCase()) === t
      ? t.symbol.toLowerCase()
      : t.address_hash.toLowerCase();
  }

  private freshness(u: Universe): { asOf: string; staleSeconds: number } {
    return {
      asOf: new Date(u.fetchedAt).toISOString(),
      staleSeconds: Math.round((Date.now() - u.fetchedAt) / 1000),
    };
  }

  /** Heat 0-100: 24h volume (40) + holders (25) + market cap (20) + priced-by-Chainlink (15). */
  private heat(t: BsToken): { value: number; components: Record<string, number> } {
    const components = {
      volume24h: logScore(num(t.volume_24h), 50_000_000, 40),
      holders: logScore(num(t.holders_count), 50_000, 25),
      marketCap: logScore(num(t.circulating_market_cap), 1_000_000_000, 20),
      oracleBacked: FEEDS[t.symbol.toUpperCase()] ? 15 : 0,
    };
    return { value: Object.values(components).reduce((a, b) => a + b, 0), components };
  }

  private tokenRecord(t: BsToken, u: Universe): EntityRecord {
    const cat = categoryOf(t);
    const { asOf, staleSeconds } = this.freshness(u);
    const attributes: EntityAttribute[] = [
      { key: 'contract', value: t.address_hash, source: 'blockscout' },
      { key: 'price_usd', value: String(num(t.exchange_rate)), source: 'blockscout', confidence: 0.9 },
      { key: 'holders', value: String(num(t.holders_count)), source: 'blockscout' },
      { key: 'volume_24h_usd', value: String(num(t.volume_24h)), source: 'blockscout' },
      { key: 'market_cap_usd', value: String(num(t.circulating_market_cap)), source: 'blockscout' },
      { key: 'as_of', value: asOf },
      { key: 'stale_seconds', value: String(staleSeconds) },
    ];
    const feed = FEEDS[t.symbol.toUpperCase()];
    if (feed) attributes.push({ key: 'chainlink_feed', value: feed, source: 'chainlink' });
    return {
      slug: this.slugOf(t, u),
      displayName: t.name,
      entityType: 'token',
      category: cat,
      tags: [cat, `chain:${CHAIN_ID}`],
      bio:
        cat === 'tokenized_equity'
          ? `Official Robinhood tokenized equity ${t.symbol} on Robinhood Chain. Onchain market price vs the Chainlink underlying feed gives live tracking error (see entity_signals premium_bps).`
          : `${t.name} (${t.symbol}) — ${cat} token on Robinhood Chain.`,
      attributes,
      externalIds: { contract: t.address_hash, explorer: `https://robinhoodchain.blockscout.com/token/${t.address_hash}` },
    };
  }

  private chainRecord(u: Universe): EntityRecord {
    const s = u.stats;
    const { asOf, staleSeconds } = this.freshness(u);
    const gas = (s.gas_prices as Record<string, number> | undefined) ?? {};
    return {
      slug: CHAIN_SLUG,
      displayName: 'Robinhood Chain',
      entityType: 'chain',
      category: 'l2',
      tags: ['arbitrum-orbit', 'evm', `chain:${CHAIN_ID}`],
      bio: 'Permissionless Ethereum L2 (Arbitrum stack, ETH gas) — mainnet since July 2026. Official tokenized equities with Chainlink feeds next to a fast-moving community token economy.',
      attributes: [
        { key: 'chain_id', value: String(CHAIN_ID) },
        { key: 'total_addresses', value: String(s.total_addresses ?? '') , source: 'blockscout' },
        { key: 'total_blocks', value: String(s.total_blocks ?? ''), source: 'blockscout' },
        { key: 'avg_block_time_ms', value: String(s.average_block_time ?? ''), source: 'blockscout' },
        { key: 'gas_gwei_average', value: String(gas.average ?? ''), source: 'blockscout' },
        { key: 'tracked_tokens', value: String(u.tokens.length) },
        { key: 'as_of', value: asOf },
        { key: 'stale_seconds', value: String(staleSeconds) },
      ],
      externalIds: { rpc: RPC, explorer: 'https://robinhoodchain.blockscout.com' },
    };
  }

  /** RAS §5: contract-creation metadata for a token — creator, tx, age. */
  private async fetchLaunch(tokenAddr: string): Promise<{ creator?: string; tx?: string; at?: string } | null> {
    const info = await getJson<{ is_contract?: boolean; creator_address_hash?: string; creation_transaction_hash?: string }>(
      `${BLOCKSCOUT}/addresses/${tokenAddr}`,
    ).catch(() => null);
    if (!info?.creator_address_hash) return null;
    const launch: { creator?: string; tx?: string; at?: string } = {
      creator: info.creator_address_hash,
      tx: info.creation_transaction_hash,
    };
    if (launch.tx) {
      const tx = await getJson<{ timestamp?: string }>(`${BLOCKSCOUT}/transactions/${launch.tx}`).catch(() => null);
      if (tx?.timestamp) launch.at = tx.timestamp;
    }
    return launch;
  }

  private async launchRecord(tokenAddr: string, u: Universe): Promise<EntityRecord> {
    const t = u.byAddress.get(tokenAddr.toLowerCase()) ?? (await this.fetchTokenByAddress(tokenAddr));
    const launch = await this.fetchLaunch(tokenAddr);
    if (!launch) throw new NotFoundError(`No creation record for ${tokenAddr} on Robinhood Chain.`);
    const { asOf, staleSeconds } = this.freshness(u);
    const attributes: EntityAttribute[] = [
      { key: 'token', value: tokenAddr.toLowerCase(), source: 'blockscout' },
      { key: 'creator', value: launch.creator ?? '', source: 'blockscout' },
    ];
    if (launch.tx) attributes.push({ key: 'creation_tx', value: launch.tx, source: 'blockscout' });
    if (launch.at) {
      attributes.push({ key: 'launched_at', value: launch.at, source: 'blockscout' });
      attributes.push({ key: 'age_hours', value: String(Math.max(0, Math.round((Date.now() - Date.parse(launch.at)) / 36e5))) });
    }
    attributes.push({ key: 'as_of', value: asOf }, { key: 'stale_seconds', value: String(staleSeconds) });
    return {
      slug: `launch:${tokenAddr.toLowerCase()}`,
      displayName: `Launch of ${t?.name ?? tokenAddr}`,
      entityType: 'launch',
      category: t ? categoryOf(t) : undefined,
      bio: `Token-creation event on Robinhood Chain${launch.at ? `, ${launch.at}` : ''}. Creator wallet and creation tx from the public explorer.`,
      attributes,
      externalIds: launch.tx ? { creation_tx: `https://robinhoodchain.blockscout.com/tx/${launch.tx}` } : undefined,
    };
  }

  async lookupEntity(query: string): Promise<EntityRecord> {
    const u = await this.getUniverse();
    const q = query.trim();
    if (/^(chain|robinhood|robinhood[- ]chain|4663)$/i.test(q)) return this.chainRecord(u);
    const launchMatch = q.match(/^launch:(0x[0-9a-fA-F]{40})$/i);
    if (launchMatch) return this.launchRecord(launchMatch[1], u);
    if (/^0x[0-9a-fA-F]{40}$/.test(q)) {
      const token = u.byAddress.get(q.toLowerCase()) ?? (await this.fetchTokenByAddress(q));
      if (token) return this.tokenRecord(token, u);
      return this.walletRecord(q, u);
    }
    const sym = u.bySymbol.get(q.toUpperCase());
    if (sym) return this.tokenRecord(sym, u);
    const byName = u.tokens.find((t) => t.name.toLowerCase().includes(q.toLowerCase()));
    if (byName) return this.tokenRecord(byName, u);
    // Beyond the cached universe: explorer full-text search (permissionless).
    const found = await getJson<{ items: Array<{ type: string; address_hash?: string; address?: string }> }>(
      `${BLOCKSCOUT}/search?q=${encodeURIComponent(q)}`,
    ).catch(() => ({ items: [] }));
    const hit = found.items.find((i) => i.type === 'token' && (i.address_hash ?? i.address));
    if (hit) {
      const t = await this.fetchTokenByAddress((hit.address_hash ?? hit.address)!);
      if (t) return this.tokenRecord(t, u);
    }
    throw new NotFoundError(
      `No token, wallet, or chain match for "${query}" on Robinhood Chain. Try a ticker (NVDA, TSLA), a token name, a 0x address, or "chain".`,
    );
  }

  private async walletRecord(address: string, u: Universe): Promise<EntityRecord> {
    const { asOf, staleSeconds } = this.freshness(u);
    const info = await getJson<Record<string, unknown>>(`${BLOCKSCOUT}/addresses/${address}`).catch(() => null);
    if (!info) throw new NotFoundError(`Address ${address} not found on Robinhood Chain.`);
    return {
      slug: address.toLowerCase(),
      displayName: `Wallet ${address.slice(0, 6)}…${address.slice(-4)}`,
      entityType: 'wallet',
      category: info.is_contract ? 'contract' : 'eoa',
      bio: `${info.is_contract ? 'Contract' : 'Externally owned account'} on Robinhood Chain.`,
      attributes: [
        { key: 'address', value: address },
        { key: 'eth_balance_wei', value: String(info.coin_balance ?? '0'), source: 'blockscout' },
        { key: 'transactions', value: String((info as { transactions_count?: string }).transactions_count ?? ''), source: 'blockscout' },
        { key: 'as_of', value: asOf },
        { key: 'stale_seconds', value: String(staleSeconds) },
      ],
      externalIds: { explorer: `https://robinhoodchain.blockscout.com/address/${address}` },
    };
  }

  async connections(slug: string, opts?: ConnectionOptions): Promise<Neighborhood> {
    const u = await this.getUniverse();
    const limit = opts?.limit ?? 12;
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const { asOf } = this.freshness(u);

    if (slug === CHAIN_SLUG) {
      const top = [...u.tokens].sort((a, b) => this.heat(b).value - this.heat(a).value).slice(0, limit);
      for (const t of top) {
        nodes.push({ slug: t.symbol.toLowerCase(), displayName: t.name, entityType: 'token' });
        edges.push({ source: CHAIN_SLUG, target: t.symbol.toLowerCase(), relationshipType: 'hosts', note: `as of ${asOf}` });
      }
      return { entity: CHAIN_SLUG, nodes, edges };
    }

    const isAddr = /^0x[0-9a-fA-F]{40}$/.test(slug);
    const t = u.bySymbol.get(slug.toUpperCase())
      ?? (isAddr ? u.byAddress.get(slug.toLowerCase()) ?? (await this.fetchTokenByAddress(slug)) : undefined);

    if (!t && isAddr) {
      const balances = await getJson<Array<{ token: BsToken; value: string }>>(
        `${BLOCKSCOUT}/addresses/${slug}/token-balances`,
      ).catch(() => []);
      for (const b of balances.slice(0, limit)) {
        if (!b.token?.symbol) continue;
        const ts = this.slugOf(b.token, u);
        nodes.push({ slug: ts, displayName: b.token.name, entityType: 'token' });
        edges.push({ source: slug.toLowerCase(), target: ts, relationshipType: 'holds', note: `as of ${asOf}` });
      }
      return { entity: slug.toLowerCase(), nodes, edges };
    }

    if (!t) throw new NotFoundError(`Unknown entity "${slug}".`);
    const tslug = this.slugOf(t, u);
    nodes.push({ slug: CHAIN_SLUG, displayName: 'Robinhood Chain', entityType: 'chain' });
    edges.push({ source: tslug, target: CHAIN_SLUG, relationshipType: 'deployed_on' });
    const feed = FEEDS[t.symbol.toUpperCase()];
    if (feed) {
      nodes.push({ slug: `feed:${t.symbol.toLowerCase()}`, displayName: `Chainlink ${t.symbol}/USD`, entityType: 'price_feed' });
      edges.push({ source: tslug, target: `feed:${t.symbol.toLowerCase()}`, relationshipType: 'priced_by', confidence: 1, note: feed });
    }
    if (categoryOf(t) === 'tokenized_equity') {
      nodes.push({ slug: `equity:${t.symbol.toLowerCase()}`, displayName: `${t.symbol} (underlying listed equity)`, entityType: 'equity' });
      edges.push({ source: tslug, target: `equity:${t.symbol.toLowerCase()}`, relationshipType: 'tracks', note: 'total-return multiplier per Robinhood docs' });
    }
    const launch = await this.fetchLaunch(t.address_hash);
    if (launch?.creator) {
      const c = launch.creator;
      nodes.push({ slug: `launch:${t.address_hash.toLowerCase()}`, displayName: `Launch${launch.at ? ` (${launch.at.slice(0, 10)})` : ''}`, entityType: 'launch' });
      edges.push({ source: `launch:${t.address_hash.toLowerCase()}`, target: tslug, relationshipType: 'launched', note: launch.tx });
      nodes.push({ slug: c.toLowerCase(), displayName: `Deployer ${c.slice(0, 6)}…${c.slice(-4)}`, entityType: 'wallet' });
      edges.push({ source: tslug, target: c.toLowerCase(), relationshipType: 'created_by', confidence: 1 });
    }
    const holders = await getJson<{ items: BsHolder[] }>(
      `${BLOCKSCOUT}/tokens/${t.address_hash}/holders`,
    ).catch(() => ({ items: [] }));
    for (const h of holders.items.slice(0, Math.max(0, limit - nodes.length))) {
      const a = h.address.hash;
      nodes.push({ slug: a.toLowerCase(), displayName: `Wallet ${a.slice(0, 6)}…${a.slice(-4)}`, entityType: 'wallet' });
      edges.push({ source: tslug, target: a.toLowerCase(), relationshipType: 'held_by', note: `top holder as of ${asOf}` });
    }
    return { entity: tslug, nodes, edges };
  }

  async relatedItems(slug: string, opts?: RelatedItemOptions): Promise<RelatedItem[]> {
    const u = await this.getUniverse();
    const limit = opts?.limit ?? 10;
    const { asOf, staleSeconds } = this.freshness(u);

    // "ecosystem" (optionally "ecosystem:<category>") walks the FULL chain
    // index — every ERC-20 the explorer knows, not just the hot universe.
    const eco = slug.match(/^ecosystem(?::(\w+))?$/);
    if (slug === 'top' || slug === 'trending' || slug === CHAIN_SLUG || eco) {
      let pool = u.tokens;
      let ecoAsOf = asOf;
      let ecoStale = staleSeconds;
      if (eco) {
        const full = await this.getFullIndex();
        pool = eco[1] ? full.tokens.filter((t) => categoryOf(t) === eco[1]) : full.tokens;
        ecoAsOf = new Date(full.fetchedAt).toISOString();
        ecoStale = Math.round((Date.now() - full.fetchedAt) / 1000);
      }
      return [...pool]
        .map((t) => ({ t, h: this.heat(t) }))
        .sort((a, b) => b.h.value - a.h.value)
        .slice(0, limit)
        .map(({ t, h }) => ({
          id: this.slugOf(t, u),
          title: t.name,
          kind: 'token',
          venue: 'Robinhood Chain',
          exposureType: categoryOf(t),
          strength: h.value / 100,
          reasons: [`heat ${h.value}/100`, `holders ${num(t.holders_count)}`, `24h vol $${Math.round(num(t.volume_24h)).toLocaleString('en-US')}`],
          data: { address: t.address_hash, priceUsd: num(t.exchange_rate), heat: h.value, components: h.components, asOf: ecoAsOf, staleSeconds: ecoStale },
        }));
    }

    const t = u.bySymbol.get(slug.toUpperCase());
    if (!t) throw new NotFoundError(`Unknown entity "${slug}".`);
    const cat = categoryOf(t);
    const items: RelatedItem[] = [];
    const feed = FEEDS[t.symbol.toUpperCase()];
    if (feed) {
      items.push({
        id: `feed:${t.symbol.toLowerCase()}`,
        title: `Chainlink ${t.symbol}/USD feed`,
        kind: 'price_feed',
        venue: 'Chainlink on Robinhood Chain',
        exposureType: 'priced_by',
        strength: 1,
        data: { proxy: feed, schedule: cat === 'tokenized_equity' ? '24/5' : '24/7', asOf, staleSeconds },
      });
    }
    for (const peer of u.tokens.filter((p) => categoryOf(p) === cat && p.symbol !== t.symbol).slice(0, limit - items.length)) {
      const h = this.heat(peer);
      items.push({
        id: peer.symbol.toLowerCase(),
        title: peer.name,
        kind: 'token',
        venue: 'Robinhood Chain',
        exposureType: `same_category:${cat}`,
        strength: h.value / 100,
        data: { priceUsd: num(peer.exchange_rate), heat: h.value, asOf, staleSeconds },
      });
    }
    return items;
  }

  async signals(slug: string): Promise<SignalReport> {
    const u = await this.getUniverse();
    const { asOf, staleSeconds } = this.freshness(u);

    if (slug === CHAIN_SLUG) {
      const s = u.stats;
      const gas = (s.gas_prices as Record<string, number> | undefined) ?? {};
      const activity = logScore(num(s.total_addresses as string), 5_000_000, 60) + logScore(u.tokens.length, 500, 40);
      return {
        entity: CHAIN_SLUG,
        score: { value: activity, label: activity >= 60 ? 'active' : 'early', asOf },
        sentiment: {
          total_addresses: num(s.total_addresses as string),
          avg_block_time_ms: num(s.average_block_time as string),
          gas_gwei_average: gas.average ?? 0,
          tracked_tokens: u.tokens.length,
          stale_seconds: staleSeconds,
        },
        events: [{ at: asOf, title: `Chain stats refreshed — ${num(s.total_addresses as string).toLocaleString('en-US')} addresses, ${u.tokens.length} tracked tokens`, impact: 0.3 }],
      };
    }

    const t = u.bySymbol.get(slug.toUpperCase())
      ?? u.byAddress.get(slug.toLowerCase())
      ?? (/^0x[0-9a-fA-F]{40}$/.test(slug) ? await this.fetchTokenByAddress(slug) : null);
    if (!t) throw new NotFoundError(`Unknown entity "${slug}". Signals cover tokens and "robinhood-chain".`);
    const h = this.heat(t);
    const label = h.value >= 70 ? 'hot' : h.value >= 40 ? 'active' : 'quiet';
    const sentiment: Record<string, number> = {
      market_price_usd: num(t.exchange_rate),
      volume_24h_usd: num(t.volume_24h),
      holders: num(t.holders_count),
      ...Object.fromEntries(Object.entries(h.components).map(([k, v]) => [`component_${k}`, v])),
      stale_seconds: staleSeconds,
    };
    const events = [];
    const feedAddr = FEEDS[t.symbol.toUpperCase()];
    if (feedAddr) {
      const feed = await readFeed(feedAddr);
      if (feed) {
        const market = num(t.exchange_rate);
        sentiment.feed_price_usd = feed.price;
        sentiment.feed_age_seconds = Math.max(0, Math.round(Date.now() / 1000 - feed.updatedAt));
        if (market > 0 && feed.price > 0) {
          sentiment.premium_bps = Math.round(((market - feed.price) / feed.price) * 10_000);
        }
        events.push({
          at: new Date(feed.updatedAt * 1000).toISOString(),
          title: `Chainlink ${t.symbol}/USD updated onchain: $${feed.price}${sentiment.premium_bps !== undefined ? ` — token trades ${sentiment.premium_bps >= 0 ? '+' : ''}${sentiment.premium_bps} bps vs feed` : ''}`,
          impact: Math.min(1, Math.abs(sentiment.premium_bps ?? 0) / 100),
        });
      }
    }
    const counters = await getJson<{ transfers_count?: string }>(`${BLOCKSCOUT}/tokens/${t.address_hash}/counters`).catch(() => null);
    if (counters?.transfers_count) sentiment.transfers_total = num(counters.transfers_count);

    // Risk picture — disclosed heuristics, computable by anyone from public data.
    const riskFlags: string[] = [];
    if (!feedAddr) riskFlags.push('no_oracle');
    if (!num(t.exchange_rate)) riskFlags.push('unpriced');
    const mcap = num(t.circulating_market_cap);
    if (mcap > 0 && mcap < 10_000) riskFlags.push('micro_cap');
    if (num(t.holders_count) < 25) riskFlags.push('few_holders');

    const [contractVerified, concentration] = await Promise.all([
      this.fetchContractVerification(t.address_hash),
      this.fetchHolderConcentration(t.address_hash, num(t.total_supply)),
    ]);
    if (contractVerified !== null) {
      sentiment.contract_verified = contractVerified ? 1 : 0;
      if (!contractVerified && categoryOf(t) === 'community') riskFlags.push('unverified_contract');
    }
    if (concentration) {
      if (concentration.top10Pct !== undefined) sentiment.top10_holder_pct = concentration.top10Pct;
      if (concentration.top10EoaPct !== undefined) sentiment.top10_eoa_holder_pct = concentration.top10EoaPct;
      if (concentration.top10ContractPct !== undefined) sentiment.top10_contract_holder_pct = concentration.top10ContractPct;
      if ((concentration.top10EoaPct ?? 0) >= 60) riskFlags.push('top10_eoa_concentration_high');
      events.push({
        at: asOf,
        title: `Top-holder concentration: top10 ${concentration.top10Pct ?? 0}%${concentration.top10EoaPct !== undefined ? `, EOA top10 ${concentration.top10EoaPct}%` : ''}`,
        impact: Math.min(1, (concentration.top10EoaPct ?? concentration.top10Pct ?? 0) / 100),
      });
    }

    const launch = await this.fetchLaunch(t.address_hash);
    if (launch?.at) {
      const ageHours = Math.max(0, Math.round((Date.now() - Date.parse(launch.at)) / 36e5));
      sentiment.age_hours = ageHours;
      if (ageHours < 24) riskFlags.push('launched_lt_24h');
      events.push({ at: launch.at, title: `Token launched onchain by ${launch.creator?.slice(0, 10)}…`, impact: 0.3 });
    }
    if (mcap > 0 && num(t.volume_24h) > 0) sentiment.turnover_24h = +(num(t.volume_24h) / mcap).toFixed(3);
    sentiment.risk_flag_count = riskFlags.length;
    if (riskFlags.length) {
      events.push({ at: asOf, title: `Risk flags: ${riskFlags.join(', ')}`, impact: Math.min(1, riskFlags.length / 5) });
    }
    return { entity: this.slugOf(t, u), score: { value: h.value, label, asOf }, sentiment, events };
  }
}
