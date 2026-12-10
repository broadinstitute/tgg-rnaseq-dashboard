import { isBlank } from "../data/csv";
import { loadFraserSignificant, fraserKey, summarizeFraser, type FraserSummary } from "./fraser";
import { loadOutriderSignificant, summarizeOutrider, type OutriderOutlier } from "./outrider";
import { filterSolved, individualsWithStatus, loadGeneMap, loadRnaSamples } from "./metadata";
import { parseTpmMatrix, tpmColumns } from "./tpm";
import { combineVariants, loadAllVariants, loadPriorityVariants, pairKey, uniquePairs } from "./variants";
import { COHORT_STATUSES, DEFAULT_OUTRIDER_CUTOFF, DEFAULT_PADJ_CUTOFF, SEP, type FraserOutlier, type BuildStats, type Cohort, type Row, type SampleOutlierCount, type SolvedRow, type TpmMatrix } from "../types";
import { ALL_TISSUES } from "../data/detect";

export interface PipelineInputs {
  allVariants: Row[];
  priorityVariants: Row[];
  seqrMetadata: Row[];
  rnaMetadata: Row[];
  geneMap: Row[];
  /** Restricted gene sets (label -> symbols). The untagged cohort keeps only genes in at least one set. */
  geneSets?: Record<string, string[]>;
  /** tissue -> FRASER2 results rows (transcriptome-wide). */
  fraser: Record<string, Row[]>;
  /** tissue -> OUTRIDER results rows (optional). */
  outrider?: Record<string, Row[]>;
  /** OUTRIDER padjust cutoff (<=). */
  outriderCutoff?: number;
  /** tissue -> TPM matrix text (genes x samples CSV, or a .gct), or an already parsed matrix. */
  tpm: Record<string, string | TpmMatrix>;
  padjCutoff?: number;
  /** Which individuals get rows: solved (default) or unsolved. */
  cohort?: Cohort;
}

export interface BuildResult {
  rows: SolvedRow[];
  stats: BuildStats;
  /** Every sample in each tissue's FRASER2 run with its significant-junction count; solved ones flagged. */
  sampleOutliers: SampleOutlierCount[];
  /** Significant FRASER2 / OUTRIDER outliers with a mapped WGS ID (all genes), for the sample panel. */
  fraserOutliers: FraserOutlier[];
  outriderOutliers: OutriderOutlier[];
  /** seqr status of every individual in the metadata (any status), to explain why a sample has no rows. */
  seqrStatus: Map<string, string>;
  /** Individuals with at least one seqr-tagged variant. */
  taggedIds: Set<string>;
}

export function buildSolvedTable(inputs: PipelineInputs): BuildResult {
  const padjCutoff = inputs.padjCutoff ?? DEFAULT_PADJ_CUTOFF;
  const outriderCutoff = inputs.outriderCutoff ?? DEFAULT_OUTRIDER_CUTOFF;
  const cohort: Cohort = inputs.cohort ?? "solved";

  // seqr variants: union of both tables, one row per (sample, hgvsc, consequence)
  const allV = loadAllVariants(inputs.allVariants);
  const priorityV = loadPriorityVariants(inputs.priorityVariants);
  const pairsAll = uniquePairs(allV);
  const pairsPriority = uniquePairs(priorityV);
  const variants = combineVariants(allV, priorityV);

  // solved RNA-seq samples
  const rnaAll = loadRnaSamples(inputs.rnaMetadata);
  const solvedStatus = individualsWithStatus(inputs.seqrMetadata, COHORT_STATUSES[cohort]);
  const rna = filterSolved(rnaAll, solvedStatus);
  const solvedIds = new Set(rna.map((r) => r.wgsSampleId));
  const geneMap = loadGeneMap(inputs.geneMap);
  const geneSets = Object.entries(inputs.geneSets ?? {}).map(([label, genes]) => ({ label, genes: new Set(genes) }));
  const geneSetOf = (gene: string) => geneSets.filter((s) => s.genes.has(gene)).map((s) => s.label).join(SEP);

  // A FRASER2 table labelled "all" covers every tissue: its rows are assigned to the tissue of their RNA
  // sample. A tissue-specific table, when present, takes precedence for that tissue.
  const fraserByTissue: Record<string, Row[]> = { ...inputs.fraser };
  const combined = fraserByTissue[ALL_TISSUES];
  delete fraserByTissue[ALL_TISSUES];
  if (combined) {
    const tissueOfRna = new Map(rnaAll.map((r) => [r.sampleId, r.tissue]));
    for (const t of new Set(rnaAll.map((r) => r.tissue))) {
      if (fraserByTissue[t]) continue;
      const subset = combined.filter((row) => tissueOfRna.get(row.sampleID) === t);
      if (subset.length) fraserByTissue[t] = subset;   // a tissue absent from the run stays omitted
    }
  }

  // FRASER2 per tissue
  const stats: BuildStats = {
    allVariantPairs: pairsAll.size,
    priorityVariantPairs: pairsPriority.size,
    sharedPairs: [...pairsAll].filter((k) => pairsPriority.has(k)).length,
    rnaSamples: rnaAll.length,
    solvedRnaSamples: rna.length,
    rnaByTissue: rnaAll.reduce((acc, r) => {
      const t = (acc[r.tissue] ??= { total: 0, inCohort: 0 });
      t.total++;
      if (solvedIds.has(r.wgsSampleId)) t.inCohort++;
      return acc;
    }, {} as Record<string, { total: number; inCohort: number }>),
    fraser: {},
    outrider: {},
    rows: 0,
    rowsWithOutliers: 0,
    samplesWithOutliers: 0,
    rnaTissues: [...new Set(rna.map((r) => r.tissue))].sort(),
    warnings: [],
  };
  const fraserTissues = Object.keys(fraserByTissue);
  const tpmTissues = Object.keys(inputs.tpm).filter((t) => !!inputs.tpm[t]);
  for (const t of new Set([...fraserTissues, ...tpmTissues])) {
    if (!stats.rnaTissues.includes(t)) {
      stats.warnings.push(`Tissue "${t}" has FRASER2/TPM input but no solved RNA-seq sample has imputed_tissue "${t}" (known: ${stats.rnaTissues.join(", ") || "none"}).`);
    }
    if (fraserTissues.includes(t) && !tpmTissues.includes(t)) stats.warnings.push(`Tissue "${t}": FRASER2 given but no TPM matrix; TPM columns stay blank.`);
    if (tpmTissues.includes(t) && !fraserTissues.includes(t)) stats.warnings.push(`Tissue "${t}": TPM matrix given but no FRASER2 results; its rows are omitted.`);
  }
  const outliers = Object.entries(fraserByTissue).flatMap(([tissue, rows]) => {
    const r = loadFraserSignificant(rows, tissue, rnaAll, geneMap, padjCutoff);
    stats.fraser[tissue] = r.stats;
    return r.outliers;
  });
  const fraserSummary = summarizeFraser(outliers);

  // OUTRIDER per tissue (optional); the table carries gene symbols already
  const outriderPerSample: Record<string, Map<string, number>> = {};
  const outriderOutliers: OutriderOutlier[] = Object.entries(inputs.outrider ?? {}).flatMap(([tissue, rows]) => {
    const r = loadOutriderSignificant(rows, tissue, rnaAll, outriderCutoff);
    outriderPerSample[tissue] = r.stats.perSample;
    stats.outrider[tissue] = { total: r.stats.total, significant: r.stats.significant, wgsMapped: r.stats.wgsMapped };
    if (r.stats.significant > 0 && r.stats.wgsMapped === 0) {
      const example = rows.find((x) => x.sampleID)?.sampleID ?? "?";
      stats.warnings.push(`OUTRIDER (${tissue}): ${r.stats.significant} significant rows, but none of their sampleIDs (e.g. "${example}") match a sample_id in the RNA-seq metadata, so no expression outliers were attached.`);
    }
    return r.outliers;
  });
  const outriderSummary = summarizeOutrider(outriderOutliers);

  // per-sample outlier counts for ranking (every sample in the run, not only solved ones)
  const rnaById = new Map(rnaAll.map((r) => [r.sampleId, r]));
  const sampleOutliers: SampleOutlierCount[] = [];
  for (const [tissue, st] of Object.entries(stats.fraser)) {
    for (const [rnaSampleId, count] of st.perSample) {
      const wgs = rnaById.get(rnaSampleId)?.wgsSampleId ?? null;
      sampleOutliers.push({ tissue, rnaSampleId, wgsSampleId: wgs, inCohort: !!wgs && solvedIds.has(wgs), count, outriderCount: outriderPerSample[tissue]?.get(rnaSampleId) ?? 0 });
    }
  }

  // TPM per tissue
  const matrices = new Map<string, TpmMatrix>();
  for (const [tissue, m] of Object.entries(inputs.tpm)) {
    if (typeof m === "string") { if (m) matrices.set(tissue, parseTpmMatrix(m)); }
    else matrices.set(tissue, m);
  }

  // untagged cohort: unsolved individuals with no seqr-tagged variant at all; their rows come from FRASER2
  const tagged = new Set(variants.map((v) => v.sample));
  if (cohort === "untagged") {
    for (const id of [...solvedIds]) if (tagged.has(id)) solvedIds.delete(id);
    for (const s of sampleOutliers) s.inCohort = !!s.wgsSampleId && solvedIds.has(s.wgsSampleId);
  }

  // per (sample, gene): the variants and consequences tagged in that gene
  const solved = variants.filter((v) => solvedIds.has(v.sample) && !isBlank(v.gene));
  const perGene = new Map<string, { hgvsc: Set<string>; consequences: Set<string> }>();
  for (const v of solved) {
    const k = pairKey(v.sample, v.gene);
    let g = perGene.get(k);
    if (!g) perGene.set(k, (g = { hgvsc: new Set(), consequences: new Set() }));
    g.hgvsc.add(v.hgvsc);
    if (!isBlank(v.consequence)) g.consequences.add(v.consequence);
  }

  // per (sample, hgvsc): genes in order of first appearance (all_v before priority_v)
  const genesByVariant = new Map<string, { sample: string; hgvsc: string; genes: string[] }>();
  for (const v of solved) {
    const k = pairKey(v.sample, v.hgvsc);
    let e = genesByVariant.get(k);
    if (!e) genesByVariant.set(k, (e = { sample: v.sample, hgvsc: v.hgvsc, genes: [] }));
    if (!e.genes.includes(v.gene)) e.genes.push(v.gene);
  }

  // tissues per solved individual; tissues without FRASER2 results are omitted entirely
  const tissuesBySample = new Map<string, Set<string>>();
  for (const r of rna) {
    if (!fraserTissues.includes(r.tissue)) continue;
    let t = tissuesBySample.get(r.wgsSampleId);
    if (!t) tissuesBySample.set(r.wgsSampleId, (t = new Set()));
    t.add(r.tissue);
  }
  const omitted = stats.rnaTissues.filter((t) => !fraserTissues.includes(t));
  if (omitted.length) stats.warnings.push(`Omitted tissues without FRASER2 results: ${omitted.join(", ")}.`);

  // one row per (sample, tissue, hgvsc). A variant the two seqr tables assign to different genes lists
  // every gene; outlier counts, junction values and consequences are pooled over those genes, and TPM
  // values are given per gene in the same order.
  const rows: SolvedRow[] = [];
  if (cohort === "untagged") {
    // one row per (sample, tissue, gene) with a significant outlier, from the FRASER2 summary
    // genes with a FRASER2 or an OUTRIDER outlier
    for (const key of new Set([...fraserSummary.keys(), ...outriderSummary.keys()])) {
      const hit = fraserSummary.get(key);
      const ohit = outriderSummary.get(key);
      const [sample, tissue, gene] = key.split("\u0000");
      if (!solvedIds.has(sample) || !tissuesBySample.get(sample)?.has(tissue)) continue;
      const geneSet = geneSetOf(gene);
      if (geneSets.length && !geneSet) continue;   // restricted to constrained / disease-associated genes
      const tpm = tpmColumns(sample, tissue, gene, rna, matrices);
      rows.push({
        Sample_ID: sample,
        Solved_status: solvedStatus.get(sample) ?? "",
        Solved_gene: gene,
        hgvsc: "",
        Tissue: tissue,
        FRASER2_sig_outlier_count: hit?.count ?? 0,
        "Seqr_tagged_variants (N>0)": 0,
        Seqr_variant_consequence: "",
        TPM_in_sample: tpm.inSample,
        Median_TPM_in_tissue_cohort: tpm.cohortMedian,
        delta_psi: hit?.deltaPsi ?? "",
        "p-value": hit?.pValue ?? "",
        OUTRIDER_sig_outlier_count: ohit?.count ?? 0,
        outrider_zscore: ohit?.zScore ?? "",
        outrider_padj: ohit?.padj ?? "",
        Gene_set: geneSet,
      });
    }
  }
  for (const { sample, hgvsc, genes } of genesByVariant.values()) {
    const hgvscAll = new Set(genes.flatMap((g) => [...perGene.get(pairKey(sample, g))!.hgvsc]));
    const consequences = new Set(genes.flatMap((g) => [...perGene.get(pairKey(sample, g))!.consequences]));
    for (const tissue of [...(tissuesBySample.get(sample) ?? [])].sort()) {
      const hits = genes.map((g) => fraserSummary.get(fraserKey(sample, tissue, g))).filter((h): h is FraserSummary => !!h);
      const ohits = genes.map((g) => outriderSummary.get(fraserKey(sample, tissue, g))).filter((h): h is NonNullable<typeof h> => !!h);
      const tpm = genes.map((g) => tpmColumns(sample, tissue, g, rna, matrices));
      rows.push({
        Sample_ID: sample,
        Solved_status: solvedStatus.get(sample) ?? "",
        Solved_gene: genes.join(SEP),
        hgvsc,
        Tissue: tissue,
        FRASER2_sig_outlier_count: hits.reduce((n, h) => n + h.count, 0),
        "Seqr_tagged_variants (N>0)": hgvscAll.size,
        Seqr_variant_consequence: [...consequences].sort().join(SEP),
        TPM_in_sample: tpm.map((t) => t.inSample).filter(Boolean).join(SEP),
        Median_TPM_in_tissue_cohort: tpm.map((t) => t.cohortMedian).filter(Boolean).join(SEP),
        delta_psi: hits.map((h) => h.deltaPsi).join(SEP),
        "p-value": hits.map((h) => h.pValue).join(SEP),
        OUTRIDER_sig_outlier_count: ohits.reduce((n, h) => n + h.count, 0),
        outrider_zscore: ohits.map((h) => h.zScore).join(SEP),
        outrider_padj: ohits.map((h) => h.padj).join(SEP),
        Gene_set: genes.map(geneSetOf).filter(Boolean).join(SEP),
      });
    }
  }

  rows.sort(
    (a, b) =>
      a.Sample_ID.localeCompare(b.Sample_ID) ||
      a.Tissue.localeCompare(b.Tissue) ||
      a.Solved_gene.localeCompare(b.Solved_gene) ||
      a.hgvsc.localeCompare(b.hgvsc),
  );
  stats.rows = rows.length;
  stats.rowsWithOutliers = rows.filter((r) => r.FRASER2_sig_outlier_count > 0).length;
  stats.samplesWithOutliers = new Set(rows.filter((r) => r.FRASER2_sig_outlier_count > 0).map((r) => r.Sample_ID)).size;
  const seqrStatus = new Map<string, string>();
  for (const r of inputs.seqrMetadata) if (!isBlank(r.individual_id)) seqrStatus.set(r.individual_id, (r.solved_status ?? "").trim());
  return { rows, stats, sampleOutliers, fraserOutliers: outliers, outriderOutliers, seqrStatus, taggedIds: tagged };
}
