// A generic in-memory BM25 section index (Video Support REQ-016 AC2).
//
// The FTS5 core that browser page search grew is here, taking pre-built
// `{ key, label, text }` sections, so page search and transcript search share
// one implementation: `porter unicode61` stemming, OR-ed query terms, `bm25()`
// ranking and `snippet()`. Each index is its own in-memory database, so
// document frequencies stay independent per document.
import { DatabaseSync } from 'node:sqlite'

export interface IndexSection {
  /** Unique within the index; `read(key)` returns the section's text. */
  key: string
  label: string
  text: string
  /** Tie-break order for equal ranks (a start line or start time). Default: insertion order. */
  order?: number
  /** A partition searched only when asked for (for example one speaker's text). Default: the main one. */
  group?: string
}

export interface SectionHit {
  key: string
  label: string
  snippet: string
  /** bm25 rank relative to the best hit: 1 for the best, smaller for worse. */
  score: number
}

/** The query's word tokens, quoted and OR-ed for FTS5; null when it has none. */
export function orQuery(query: string): string | null {
  const tokens = query.match(/[\p{L}\p{N}_]+/gu) ?? []
  return tokens.length ? tokens.map(token => `"${token.replace(/"/g, '""')}"`).join(' OR ') : null
}

export class SectionIndex {
  private readonly db: DatabaseSync
  /** The index's in-memory size, for callers that bound their caches by bytes. */
  readonly bytes: number

  constructor(sections: Iterable<IndexSection>) {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec("CREATE VIRTUAL TABLE sections USING fts5(key UNINDEXED,label UNINDEXED,ord UNINDEXED,grp UNINDEXED,text,tokenize='porter unicode61'); BEGIN;")
      const insert = db.prepare('INSERT INTO sections VALUES (?,?,?,?,?)')
      let position = 0
      for (const section of sections) {
        insert.run(section.key, section.label, section.order ?? position, section.group ?? '', section.text)
        position++
      }
      db.exec('COMMIT')
      this.bytes = Number((db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count)
        * Number((db.prepare('PRAGMA page_size').get() as { page_size: number }).page_size)
    } catch (error) {
      db.close()
      throw error
    }
    this.db = db
  }

  /** The best `limit` sections for `query` (terms OR-ed), best first. */
  search(query: string, options: { limit?: number; group?: string; snippetTokens?: number } = {}): SectionHit[] {
    const match = orQuery(query)
    if (!match) return []
    const rows = this.db.prepare(
      "SELECT key,label,bm25(sections) rank,snippet(sections,4,'','',' … ',?) snippet FROM sections WHERE sections MATCH ? AND grp = ? ORDER BY rank,CAST(ord AS REAL),rowid LIMIT ?",
    ).all(options.snippetTokens ?? 32, match, options.group ?? '', options.limit ?? 5) as unknown as { key: string; label: string; rank: number; snippet: string }[]
    const best = rows[0]?.rank ?? 0
    return rows.map(row => ({ key: row.key, label: row.label, snippet: row.snippet, score: best < 0 ? row.rank / best : 1 }))
  }

  read(key: string): string | null {
    const row = this.db.prepare('SELECT text FROM sections WHERE key=?').get(key) as { text: string } | undefined
    return row?.text ?? null
  }

  close(): void {
    this.db.close()
  }
}
