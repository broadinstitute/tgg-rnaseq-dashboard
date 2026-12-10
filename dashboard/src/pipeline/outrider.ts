import { isBlank } from "../data/csv";
import { SEP, type RnaSample, type Row } from "../types";

/** One significant OUTRIDER expression outlier (sample × gene). */
export interface OutriderOutlier {
  rnaSampleId: string;
  wgsSampleId: string;
  tissue: string;
  gene: string;
  padjust: number;
  padjustText: string;
  zScoreText: string;
  /** Raw and normalised counts, kept as text for the sample panel. */
  rawCounts: string;
  normCounts: string;
}

export interface OutriderLoadStats {
  total: number;
  significant: number;
  wgsMapped: number;
  /** RNA sample -> number of significant expression outliers (all genes). */
  perSample: Map<string, number>;
}

/** Significant OUTRIDER outliers for one tissue with WGS IDs attached. The table carries gene symbols already. */
export function loadOutriderSignificant(
  rows: Row[],
  tissue: string,
  rna: RnaSample[],
  padjCutoff: number,
): { outliers: OutriderOutlier[]; stats: OutriderLoadStats } {
  const rnaToWgs = new Map(rna.map((r) => [r.sampleId, r.wgsSampleId]));
  const stats: OutriderLoadStats = { total: rows.length, significant: 0, wgsMapped: 0, perSample: new Map() };
  const outliers: OutriderOutlier[] = [];
  for (const r of rows) {
    const padjust = Number(r.padjust);
    if (!(padjust <= padjCutoff)) continue; // NaN also fails
    stats.significant++;
    stats.perSample.set(r.sampleID, (stats.perSample.get(r.sampleID) ?? 0) + 1);
    const gene = (r.symbol ?? "").trim();
    const wgs = rnaToWgs.get(r.sampleID) ?? "";
    if (!isBlank(wgs)) stats.wgsMapped++;
    if (isBlank(gene) || isBlank(wgs)) continue;
    outliers.push({
      rnaSampleId: r.sampleID,
      wgsSampleId: wgs,
      tissue,
      gene,
      padjust,
      padjustText: r.padjust,
      zScoreText: r.zScore ?? "",
      rawCounts: r.rawcounts ?? "",
      normCounts: r.normcounts ?? "",
    });
  }
  return { outliers, stats };
}

export interface OutriderSummary {
  count: number;
  zScore: string;
  padj: string;
}

/** Per (wgs, tissue, gene): outlier count and z-score / padjust of every outlier, most significant first. */
export function summarizeOutrider(outliers: OutriderOutlier[]): Map<string, OutriderSummary> {
  const groups = new Map<string, OutriderOutlier[]>();
  for (const o of outliers) {
    const k = `${o.wgsSampleId}\u0000${o.tissue}\u0000${o.gene}`;
    const g = groups.get(k);
    if (g) g.push(o);
    else groups.set(k, [o]);
  }
  const out = new Map<string, OutriderSummary>();
  for (const [k, g] of groups) {
    g.sort((a, b) => a.padjust - b.padjust);
    out.set(k, { count: g.length, zScore: g.map((o) => o.zScoreText).join(SEP), padj: g.map((o) => o.padjustText).join(SEP) });
  }
  return out;
}
