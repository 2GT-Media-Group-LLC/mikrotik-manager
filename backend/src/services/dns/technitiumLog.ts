// Technitium DNS Server query log entries (#636), turned into the shape
// adguardLog.ts counts. Technitium keeps its query log in an app (Query Logs
// (Sqlite), MySQL, PostgreSQL or SQL Server), read through its /api/logs/query.
// Like AdGuard Home's, its log has the addresses each name answered with.

import type { QueryLogItem } from './adguardLog';

/** A /api/logs/query entry, the fields used. */
export interface TechnitiumEntry {
  timestamp?: string;
  clientIpAddress?: string;
  responseType?: string;
  qname?: string;
  qtype?: string;
  /** "A 104.20.23.154, A 172.66.147.243", or "CNAME github.com., A 57.166.80.144"; null when there's none. */
  answer?: string | null;
}

/** Blocked, by Technitium's response type: Blocked, UpstreamBlocked, UpstreamBlockedCached. */
export const isTechnitiumBlocked = (responseType: string | undefined) => typeof responseType === 'string' && /Blocked/.test(responseType);

/** The answer records, "TYPE value" each, separated by commas. */
export function technitiumAnswers(answer: string | null | undefined): { type: string; value: string }[] {
  if (typeof answer !== 'string' || !answer.trim()) return [];
  return answer.split(',').flatMap((part) => {
    const m = /^\s*([A-Z0-9]+)\s+(\S+)\s*$/.exec(part);
    return m ? [{ type: m[1], value: m[2] }] : [];
  });
}

export function fromTechnitium(entries: TechnitiumEntry[]): QueryLogItem[] {
  return entries.map((e) => ({
    time: e.timestamp,
    client: e.clientIpAddress,
    question: { name: e.qname, type: e.qtype },
    answer: technitiumAnswers(e.answer),
    // In AdGuard's terms, which summarise() reads: Filtered* is blocked.
    reason: isTechnitiumBlocked(e.responseType) ? 'FilteredBlackList' : 'NotFilteredNotFound',
  }));
}
