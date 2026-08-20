import type {
  CategoryItem,
  Country,
  Language,
  ReferenceReadService,
  State,
} from "@mia/contracts";
import type { ReferenceRepo } from "./repo";

/**
 * KV-cached reference reads (plan §3): versioned keys + 24h TTL. Admin writes
 * bump the version key, orphaning every cached entry at once — no per-key
 * invalidation, and stale keys expire via TTL.
 */

const CACHE_TTL_SECONDS = 24 * 60 * 60;
const VERSION_KEY = "ref:version";

/**
 * Isolate-local memo on top of the KV cache.
 *
 * Reference data is the most-read, least-changed data here: the country/state/
 * category lists are identical for every visitor and move maybe once a month,
 * yet each read cost two KV operations (version + payload) and a single page
 * asks for several of them.
 *
 * Why 30s is safe for the version memo: KV needs up to ~60s to propagate a
 * write across PoPs, so an isolate that memoizes the version for 30s is never
 * staler than a cold isolate reading a not-yet-propagated key. The memo adds
 * no new staleness class. The one isolate that MUST see its own bump right
 * away is the writer, and `invalidate()` patches the memo in place.
 *
 * The payload memo is keyed by VERSION, so an admin edit invalidates it for
 * free: the version moves, the memo key no longer matches, and the next read
 * goes to KV. That is why it can outlive the version memo, the only staleness
 * it can add is the version memo's own window.
 */
const VERSION_MEMO_MS = 30_000;
const PAYLOAD_MEMO_MS = 60_000;

export interface ReferenceKV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

type Entity = "languages" | "countries" | "states" | "categories";

export class ReferenceService implements ReferenceReadService {
  private versionMemo: { value: number; at: number } | null = null;
  /** In-flight version read, shared by every caller that arrives during it. */
  private versionInflight: Promise<number> | null = null;
  /** Bumped by `invalidate()`: a read that started before the bump must not
   * overwrite the writer's memo when it lands. */
  private versionEpoch = 0;
  /** Version-keyed payload memo, `ref:v{n}:{entity}` to parsed value. Four
   * entities and one live version, so it stays tiny without cap logic. */
  private payloadMemo = new Map<string, { value: unknown; at: number }>();

  constructor(
    private repo: ReferenceRepo,
    private kv: ReferenceKV,
  ) {}

  // ── Cached public reads ───────────────────────────────────────────────
  listLanguages(): Promise<Language[]> {
    return this.cached("languages", () => this.repo.listLanguages());
  }

  listCountries(): Promise<Country[]> {
    return this.cached("countries", () => this.repo.listCountries());
  }

  async listStates(countryId?: number): Promise<State[]> {
    const states = await this.cached("states", () => this.repo.listStates());
    return countryId === undefined ? states : states.filter((s) => s.countryId === countryId);
  }

  listCategories(): Promise<CategoryItem[]> {
    return this.cached("categories", () => this.repo.listCategories());
  }

  /** Called by every admin write. Public exactly so admin-router can use it. */
  async invalidate(): Promise<void> {
    const version = await this.currentVersion();
    const next = version + 1;
    await this.kv.put(VERSION_KEY, String(next));
    // The writer's own isolate jumps straight to the new version instead of
    // waiting out VERSION_MEMO_MS. Every payload memo entry is keyed on the
    // old version, so dropping them costs nothing and keeps the map bounded.
    // Clearing the in-flight read serves the same guarantee: awaiting it would
    // hand the writer the value from before its own bump.
    this.versionEpoch += 1;
    this.versionInflight = null;
    this.versionMemo = { value: next, at: Date.now() };
    this.payloadMemo.clear();
  }

  private currentVersion(): Promise<number> {
    const now = Date.now();
    if (this.versionMemo && now - this.versionMemo.at < VERSION_MEMO_MS) {
      return Promise.resolve(this.versionMemo.value);
    }
    // Single flight: the memo is only written after the await, so the several
    // lists a page loads in parallel would each miss it and read the same
    // counter. They share this promise instead.
    this.versionInflight ??= this.loadVersion();
    return this.versionInflight;
  }

  private async loadVersion(): Promise<number> {
    const epoch = this.versionEpoch;
    try {
      const raw = await this.kv.get(VERSION_KEY);
      const version = raw === null ? 0 : Number(raw);
      const value = Number.isFinite(version) ? version : 0;
      // A bump that landed while this read was in flight already wrote a newer
      // memo, so leave it alone.
      if (this.versionEpoch === epoch) this.versionMemo = { value, at: Date.now() };
      return value;
    } finally {
      if (this.versionEpoch === epoch) this.versionInflight = null;
    }
  }

  private async cached<T>(entity: Entity, load: () => Promise<T>): Promise<T> {
    let key: string | undefined;
    try {
      const version = await this.currentVersion();
      key = `ref:v${version}:${entity}`;
      const memo = this.payloadMemo.get(key);
      if (memo && Date.now() - memo.at < PAYLOAD_MEMO_MS) return memo.value as T;
      const hit = await this.kv.get(key);
      if (hit !== null) {
        const parsed = JSON.parse(hit) as T;
        this.payloadMemo.set(key, { value: parsed, at: Date.now() });
        return parsed;
      }
    } catch (error) {
      // Cache read problems must never take reads down — fall through to D1.
      console.error(`Reference cache read failed for ${entity}:`, error);
    }

    const fresh = await load();
    if (key !== undefined) {
      this.payloadMemo.set(key, { value: fresh, at: Date.now() });
      try {
        await this.kv.put(key, JSON.stringify(fresh), { expirationTtl: CACHE_TTL_SECONDS });
      } catch (error) {
        console.error(`Reference cache write failed for ${entity}:`, error);
      }
    }
    return fresh;
  }
}
