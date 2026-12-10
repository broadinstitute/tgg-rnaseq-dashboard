/** Mirrors tests/test_solved_table.py so the TypeScript port and the Python pipeline agree. */
import { describe, expect, it } from "vitest";
import { parseTable } from "../data/csv";
import { allSolved, exampleInputs, fibroFraserTsv, fibroTpmCsv, fraserHeader, muscleFraserTsv, muscleTpmCsv, rnaMetadataCsv } from "../example/exampleInputs";
import { parseTpmMatrix } from "./tpm";
import { buildSolvedTable } from "./solvedTable";
import { OUTPUT_COLUMNS } from "../types";

const inputs = exampleInputs;
const muscleFraser = parseTable(muscleFraserTsv);
const muscleTpm = muscleTpmCsv;

describe("buildSolvedTable", () => {
  it("builds one row per (sample, tissue, hgvsc) with tissue-specific values", () => {
    const { rows, stats } = buildSolvedTable(inputs(allSolved));
    expect(Object.keys(rows[0])).toEqual(OUTPUT_COLUMNS);

    const keys = rows.map((r) => `${r.Sample_ID}|${r.Tissue}|${r.hgvsc}`).sort();
    expect(keys).toEqual(
      [
        "ABG05|muscle|ENST1:c.1A>G", "ABG05|muscle|ENST1:c.2A>G", "ABG05|muscle|ENST2:c.9A>G",
        "ABG06|fibroblasts|ENST5:c.5A>G", "ABG06|muscle|ENST5:c.5A>G",
        "MNG01|muscle|ENST2:c.3A>G", "MNG01|muscle|ENST2:c.9A>G",
      ].sort(),
    );

    const find = (s: string, t: string, h: string) => rows.find((r) => r.Sample_ID === s && r.Tissue === t && r.hgvsc === h)!;

    // ENST1:c.2A>G is TNNI1 in all_v and TNNI1-AS1 in the priority table: both genes on one row,
    // evidence pooled across them (TNNI1-AS1 has no TPM row, so TPM lists TNNI1 only).
    const both = find("ABG05", "muscle", "ENST1:c.2A>G");
    expect(both.Solved_gene).toBe("TNNI1; TNNI1-AS1");
    expect(both["Seqr_tagged_variants (N>0)"]).toBe(2);
    expect(both.Seqr_variant_consequence).toBe("intron_variant; missense_variant; splice_donor_variant");
    expect(both.FRASER2_sig_outlier_count).toBe(2);
    expect(both.TPM_in_sample).toBe("10");

    const tnni1 = find("ABG05", "muscle", "ENST1:c.1A>G");
    expect(tnni1.Solved_gene).toBe("TNNI1");
    expect(tnni1.Solved_status).toBe("Solved");
    expect(find("MNG01", "muscle", "ENST2:c.3A>G").Solved_status).toBe("Partially solved");
    expect(find("ABG06", "muscle", "ENST5:c.5A>G").Solved_status).toBe("Probably solved");
    expect(tnni1["Seqr_tagged_variants (N>0)"]).toBe(2);
    expect(tnni1.Seqr_variant_consequence).toBe("missense_variant; splice_donor_variant");
    expect(tnni1.FRASER2_sig_outlier_count).toBe(2);
    expect(tnni1.delta_psi).toBe("-0.9; 0.4");
    expect(tnni1["p-value"]).toBe("1e-05; 0.01");
    expect(tnni1.TPM_in_sample).toBe("10");
    expect(tnni1.Median_TPM_in_tissue_cohort).toBe("30"); // median of 10, 20, 40, 50

    const samd11 = find("MNG01", "muscle", "ENST2:c.3A>G");
    expect(samd11.FRASER2_sig_outlier_count).toBe(0);
    expect(samd11.Seqr_variant_consequence).toBe("intron_variant; missense_variant");

    const ttnFib = find("ABG06", "fibroblasts", "ENST5:c.5A>G");
    expect(ttnFib.TPM_in_sample).toBe("9");
    expect(ttnFib.Median_TPM_in_tissue_cohort).toBe("9");
    const ttnMus = find("ABG06", "muscle", "ENST5:c.5A>G");
    expect(ttnMus.TPM_in_sample).toBe("10");
    expect(ttnMus.Median_TPM_in_tissue_cohort).toBe("9"); // median of 7, 8, 10, 11
    expect(ttnMus.FRASER2_sig_outlier_count).toBe(0); // DMD outliers, not TTN

    expect(stats.allVariantPairs).toBe(4);
    expect(stats.fraser.muscle).toMatchObject({ total: 5, significant: 4, geneMapped: 4, wgsMapped: 4 });
    expect(stats.priorityVariantPairs).toBe(5);
    expect(stats.sharedPairs).toBe(2);
    expect(stats.rowsWithOutliers).toBe(2);
    expect(stats.samplesWithOutliers).toBe(1); // both outlier rows are ABG05
    // sample ranking: muscle run has ABG05 (2 sig), MNG01 (1), ABG06_R2 (1); fibroblasts ABG06_R1 (1)
    const { sampleOutliers } = buildSolvedTable(inputs(allSolved));
    const muscle = sampleOutliers.filter((s) => s.tissue === "muscle").sort((a, b) => b.count - a.count);
    expect(muscle.map((s) => [s.rnaSampleId, s.count, s.inCohort])).toEqual([["ABG05", 2, true], ["MNG01", 1, true], ["ABG06_R2", 1, true]]);
    expect(stats.rnaTissues).toEqual(["fibroblasts", "muscle", "whole_blood"]);
    expect(stats.rnaSamples).toBe(6);   // BAD01 (exclude = yes) is dropped
    expect(rows.some((r) => r.Tissue === "whole_blood")).toBe(false); // no FRASER2 for whole_blood
    expect(stats.warnings).toEqual(["Omitted tissues without FRASER2 results: whole_blood."]);
  });

  it("warns about tissue labels that match nothing and about missing partner tables", () => {
    const { stats } = buildSolvedTable({ ...inputs(allSolved), fraser: { Muscle: muscleFraser }, tpm: { muscle: muscleTpm } });
    expect(stats.warnings.some((w) => w.includes('"Muscle" has FRASER2/TPM input but no solved RNA-seq sample'))).toBe(true);
    expect(stats.warnings.some((w) => w.includes('"muscle": TPM matrix given but no FRASER2'))).toBe(true);
    expect(stats.warnings.some((w) => w.includes("Omitted tissues without FRASER2 results: fibroblasts, muscle, whole_blood"))).toBe(true);
  });

  it("builds the unsolved cohort: only Unsolved individuals get rows, and they are the highlighted samples", () => {
    const statuses = { ABG05: "Solved", MNG01: "Unsolved", ABG06: "Unsolved", OTHER: "Unsolved", ZZZ: "Solved" };
    const { rows, sampleOutliers } = buildSolvedTable({ ...inputs(statuses), cohort: "unsolved" });
    expect(new Set(rows.map((r) => r.Sample_ID))).toEqual(new Set(["MNG01", "ABG06"]));
    expect(rows.every((r) => r.Solved_status === "Unsolved")).toBe(true);
    const muscle = Object.fromEntries(sampleOutliers.filter((s) => s.tissue === "muscle").map((s) => [s.rnaSampleId, s.inCohort]));
    expect(muscle).toEqual({ ABG05: false, MNG01: true, ABG06_R2: true });
  });

  it("builds the untagged cohort: unsolved individuals without tagged variants, one row per outlier gene", () => {
    // OTHER is unsolved and has no seqr variants; give it a muscle outlier in TTN (ENSG5)
    const muscle = parseTable(muscleFraserTsv + "chr1\t11\t12\t+\tOTHER\tENSG5\t0.004\t0.6\t1e-5\n");
    const statuses = { ABG05: "Solved", MNG01: "Unsolved", ABG06: "Unsolved", OTHER: "Unsolved", ZZZ: "Solved" };
    const { rows, sampleOutliers } = buildSolvedTable({ ...inputs(statuses), fraser: { muscle, fibroblasts: parseTable(fibroFraserTsv) }, cohort: "untagged" });
    // MNG01 and ABG06 are unsolved but tagged, so only OTHER qualifies
    expect(rows.map((r) => [r.Sample_ID, r.Tissue, r.Solved_gene, r.FRASER2_sig_outlier_count, r.delta_psi, r.TPM_in_sample])).toEqual([
      ["OTHER", "muscle", "TTN", 1, "0.6", "11"],
    ]);
    expect(rows[0].hgvsc).toBe("");
    const muscleFlags = Object.fromEntries(sampleOutliers.filter((s) => s.tissue === "muscle").map((s) => [s.rnaSampleId, s.inCohort]));
    expect(muscleFlags).toEqual({ ABG05: false, MNG01: false, ABG06_R2: false, OTHER: true });
  });

  it("restricts the untagged cohort to constrained / disease-associated genes and names the set", () => {
    const muscle = parseTable(muscleFraserTsv +
      "chr1\t11\t12\t+\tOTHER\tENSG5\t0.004\t0.6\t1e-5\n" +      // TTN: in both sets
      "chr1\t13\t14\t+\tOTHER\tENSG1\t0.01\t0.3\t1e-4\n" +       // TNNI1: disease-associated only
      "chr1\t15\t16\t+\tOTHER\tENSG2\t0.02\t0.2\t1e-3\n");       // SAMD11: in neither -> dropped
    const statuses = { ABG05: "Solved", MNG01: "Unsolved", ABG06: "Unsolved", OTHER: "Unsolved", ZZZ: "Solved" };
    const geneSets = { constrained: ["TTN"], "disease-associated": ["TTN", "TNNI1"] };
    const { rows } = buildSolvedTable({ ...inputs(statuses), fraser: { muscle, fibroblasts: parseTable(fibroFraserTsv) }, geneSets, cohort: "untagged" });
    expect(rows.map((r) => [r.Solved_gene, r.Gene_set]).sort()).toEqual([["TNNI1", "disease-associated"], ["TTN", "constrained; disease-associated"]]);
    // other cohorts are not filtered, but still report the set
    const solved = buildSolvedTable({ ...inputs(allSolved), geneSets });
    expect(solved.rows.find((r) => r.Solved_gene === "SAMD11")!.Gene_set).toBe("");
    expect(solved.rows.find((r) => r.hgvsc === "ENST5:c.5A>G")!.Gene_set).toBe("constrained; disease-associated");
  });

  it("excludes unsolved individuals", () => {
    const { rows } = buildSolvedTable(inputs({ ABG05: "Solved", MNG01: "Unsolved", ABG06: "Solved" }));
    expect(new Set(rows.map((r) => r.Sample_ID))).toEqual(new Set(["ABG05", "ABG06"]));
  });

  it("treats blank TPM cells as missing, not zero, and merges duplicate genes ignoring NaN", () => {
    const tpm = `gene,ABG05,MNG01,ABG06_R2,OTHER
TNNI1,10,,40,50
DMD,5,,2,
DMD,,6,,
TTN,7,8,10,11
`;
    const { rows } = buildSolvedTable({ ...inputs(allSolved), tpm: { muscle: tpm, fibroblasts: fibroTpmCsv } });
    const tnni1 = rows.find((r) => r.Sample_ID === "ABG05" && r.hgvsc === "ENST1:c.1A>G")!;
    expect(tnni1.TPM_in_sample).toBe("10");
    expect(tnni1.Median_TPM_in_tissue_cohort).toBe("40"); // median of 10, 40, 50 (blank skipped)
    const samd11 = rows.find((r) => r.Sample_ID === "MNG01" && r.hgvsc === "ENST2:c.3A>G")!;
    expect(samd11.TPM_in_sample).toBe(""); // SAMD11 absent from this matrix
    // duplicate DMD rows: 5/NaN -> 5, NaN/6 -> 6, 2/NaN -> 2, NaN/NaN -> NaN
    const matrix = parseTpmMatrix(tpm);
    expect(matrix.genes.get("DMD")).toEqual([5, 6, 2, NaN]);
  });

  it("matches tissue labels case-insensitively", () => {
    const rnaUpper = rnaMetadataCsv.replace(/muscle/g, "Muscle").replace(/fibroblasts/g, "FIBROBLASTS");
    const { rows, stats } = buildSolvedTable({ ...inputs(allSolved), rnaMetadata: parseTable(rnaUpper) });
    expect(new Set(rows.map((r) => r.Tissue))).toEqual(new Set(["muscle", "fibroblasts"]));
    expect(stats.warnings.filter((w) => w.includes("no solved RNA-seq sample"))).toEqual([]);
  });

  it("splits a FRASER2 table labelled 'all' by each RNA sample's tissue", () => {
    const combined = parseTable(muscleFraserTsv + fibroFraserTsv.split("\n").slice(1).join("\n"));
    const { rows, stats } = buildSolvedTable({ ...inputs(allSolved), fraser: { all: combined } });
    const ref = buildSolvedTable(inputs(allSolved));
    expect(rows).toEqual(ref.rows);
    expect(stats.fraser.muscle.significant).toBe(4);
    expect(stats.fraser.fibroblasts.significant).toBe(1);
    expect(stats.warnings).toEqual(ref.stats.warnings);
  });

  it("counts a junction overlapping two genes under each gene", () => {
    // ABG06_R2 junction annotated to DMD and TTN (ENSG4;ENSG5): TTN is ABG06's solved gene
    const muscle = parseTable(muscleFraserTsv.replace("ABG06_R2\tENSG4\t", "ABG06_R2\tENSG4;ENSG5.3\t"));
    const { rows } = buildSolvedTable({ ...inputs(allSolved), fraser: { muscle, fibroblasts: parseTable(fibroFraserTsv) } });
    const ttn = rows.find((r) => r.Sample_ID === "ABG06" && r.Tissue === "muscle" && r.hgvsc === "ENST5:c.5A>G")!;
    expect(ttn.FRASER2_sig_outlier_count).toBe(1);
    expect(ttn.delta_psi).toBe("-0.5");
  });

  it("adds OUTRIDER expression outliers per gene and per sample", () => {
    const { rows, sampleOutliers } = buildSolvedTable(inputs(allSolved));
    const tnni1 = rows.find((r) => r.Sample_ID === "ABG05" && r.hgvsc === "ENST1:c.1A>G")!;
    expect(tnni1.OUTRIDER_sig_outlier_count).toBe(1);        // padj 0.001 <= 0.05
    expect(tnni1.outrider_zscore).toBe("-4.2");
    expect(tnni1.outrider_padj).toBe("0.001");
    const samd11 = rows.find((r) => r.Sample_ID === "ABG05" && r.hgvsc === "ENST2:c.9A>G")!;
    expect(samd11.OUTRIDER_sig_outlier_count).toBe(0);       // padj 0.5 above the cutoff
    const abg05 = sampleOutliers.find((s) => s.tissue === "muscle" && s.rnaSampleId === "ABG05")!;
    expect(abg05.outriderCount).toBe(1);
    // a looser OUTRIDER cutoff picks up SAMD11 without touching FRASER2
    const loose = buildSolvedTable({ ...inputs(allSolved), outriderCutoff: 0.5 }).rows.find((r) => r.Sample_ID === "ABG05" && r.hgvsc === "ENST2:c.9A>G")!;
    expect(loose.OUTRIDER_sig_outlier_count).toBe(1);
    expect(loose.FRASER2_sig_outlier_count).toBe(0);
  });

  it("untagged cohort includes genes with only an OUTRIDER outlier", () => {
    const statuses = { ABG05: "Solved", MNG01: "Unsolved", ABG06: "Unsolved", OTHER: "Unsolved", ZZZ: "Solved" };
    const geneSets = { constrained: ["TTN"], "disease-associated": ["TTN"] };
    const { rows } = buildSolvedTable({ ...inputs(statuses), geneSets, cohort: "untagged" });
    const ttn = rows.find((r) => r.Sample_ID === "OTHER" && r.Solved_gene === "TTN")!;
    expect(ttn.FRASER2_sig_outlier_count).toBe(0);
    expect(ttn.OUTRIDER_sig_outlier_count).toBe(1);
    expect(ttn.outrider_zscore).toBe("3.8");
  });

  it("honours the padjust cutoff: ABG05 TNNI1 has junctions at 1e-5, 0.01 and 0.5", () => {
    const count = (padjCutoff: number) =>
      buildSolvedTable({ ...inputs(allSolved), padjCutoff }).rows
        .find((r) => r.Sample_ID === "ABG05" && r.hgvsc === "ENST1:c.1A>G")!.FRASER2_sig_outlier_count;
    expect(count(0.001)).toBe(1);
    expect(count(0.05)).toBe(2);
    expect(count(0.3)).toBe(2);
    expect(count(0.6)).toBe(3);
  });

  it("fails loudly when FRASER2 uses Ensembl IDs and no gene map is available", () => {
    expect(() => buildSolvedTable({ ...inputs(allSolved), geneMap: [] })).toThrow(/no GENCODE gene map/);
  });

  it("accepts FRASER2 files that already hold gene symbols", () => {
    const symbolFraser = parseTable(fraserHeader + "chr1\t1\t2\t+\tABG05\tTNNI1\t1e-05\t-0.9\t1e-9\n");
    const { rows } = buildSolvedTable({ ...inputs(allSolved), fraser: { muscle: symbolFraser } });
    expect(rows.find((r) => r.Sample_ID === "ABG05" && r.hgvsc === "ENST1:c.1A>G")!.FRASER2_sig_outlier_count).toBe(1);
  });
});
