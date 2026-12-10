import { useMemo, useState } from "react";
import type { BuildResult } from "../pipeline/solvedTable";
import { SEP, type Cohort, type SolvedRow } from "../types";

/** One sample across every RNA-seq analysis: tagged variants, FRASER2 splicing outliers, OUTRIDER expression
 *  outliers. Opened from the table or a plot; prev / next step through the samples of the current view. */

interface Props {
  sample: string;
  results: Record<Cohort, BuildResult>;
  cohort: Cohort;
  tissue: string;
  padjCutoff: number;
  outriderCutoff: number;
  geneSets: Record<string, string[]>;
  /** Samples to step through with prev / next (the current table's samples, in order). */
  siblings: string[];
  /** Every sample the page knows, for the search box. */
  allSamples: string[];
  onSelect: (sample: string) => void;
  onClose: () => void;
}

type Tab = "variants" | "splicing" | "expression";

const fmtP = (v: string) => v.split(";").map((p) => { const n = Number(p.trim()); return isNaN(n) ? p.trim() : n === 0 ? "0" : n >= 0.001 ? n.toPrecision(2) : n.toExponential(1); }).join("; ");
const fmt2 = (v: string) => v.split(";").map((p) => { const n = Number(p.trim()); return isNaN(n) ? p.trim() : n.toFixed(2); }).join("; ");

export default function SamplePanel(p: Props) {
  const [tab, setTab] = useState<Tab>("variants");
  const [query, setQuery] = useState("");

  const home = (Object.keys(p.results) as Cohort[]).find((c) => p.results[c].rows.some((r) => r.Sample_ID === p.sample));
  const res = p.results[home ?? p.cohort];
  const rows = res.rows.filter((r) => r.Sample_ID === p.sample && (!p.tissue || r.Tissue === p.tissue));
  const status = res.seqrStatus.get(p.sample) ?? "";
  const geneSetOf = (g: string) => Object.entries(p.geneSets).filter(([, genes]) => genes.includes(g)).map(([k]) => k).join(SEP);

  // outliers for this sample, with per-tissue rank context
  const splicing = useMemo(() => res.fraserOutliers.filter((o) => o.wgsSampleId === p.sample && (!p.tissue || o.tissue === p.tissue)).sort((a, b) => a.padjust - b.padjust), [res, p.sample, p.tissue]);
  const expression = useMemo(() => res.outriderOutliers.filter((o) => o.wgsSampleId === p.sample && (!p.tissue || o.tissue === p.tissue)).sort((a, b) => a.padjust - b.padjust), [res, p.sample, p.tissue]);
  const rank = (tissue: string, key: "count" | "outriderCount") => {
    const inTissue = res.sampleOutliers.filter((s) => s.tissue === tissue).sort((a, b) => b[key] - a[key]);
    const i = inTissue.findIndex((s) => s.wgsSampleId === p.sample);
    return i < 0 ? "" : `rank ${i + 1} of ${inTissue.length}`;
  };
  const tissues = [...new Set([...rows.map((r) => r.Tissue), ...splicing.map((o) => o.tissue), ...expression.map((o) => o.tissue)])].sort();

  const idx = p.siblings.indexOf(p.sample);
  const prev = idx > 0 ? p.siblings[idx - 1] : null;
  const next = idx >= 0 && idx < p.siblings.length - 1 ? p.siblings[idx + 1] : null;

  return (
    <section className="card sample-panel">
      <div className="card-head">
        <div className="row" style={{ gap: 12 }}>
          <button className="quiet" onClick={() => prev && p.onSelect(prev)} disabled={!prev} title={prev ? `Previous: ${prev}` : ""}>‹</button>
          <h2 style={{ margin: 0 }}>{p.sample}</h2>
          <button className="quiet" onClick={() => next && p.onSelect(next)} disabled={!next} title={next ? `Next: ${next}` : ""}>›</button>
          <span className="muted small">
            seqr status: {status ? status.toLowerCase() : "none"}{tissues.length ? ` · tissue: ${tissues.join(", ")}` : ""}
          </span>
        </div>
        <div className="row">
          <input
            type="text" list="all-samples" placeholder="go to sample…" value={query} style={{ width: 180 }}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && p.allSamples.includes(query.trim())) { p.onSelect(query.trim()); setQuery(""); } }}
          />
          <datalist id="all-samples">{p.allSamples.map((s) => <option key={s} value={s} />)}</datalist>
          <button className="quiet" onClick={p.onClose} title="Close">✕</button>
        </div>
      </div>

      <nav className="tabs" style={{ marginBottom: 10 }}>
        {([
          ["variants", `Tagged variants (${rows.length})`],
          ["splicing", `Splicing · FRASER2 (${splicing.length})`],
          ["expression", `Expression · OUTRIDER (${expression.length})`],
        ] as [Tab, string][]).map(([id, label]) => (
          <button key={id} className={tab === id ? "active" : undefined} onClick={() => setTab(id)}>{label}</button>
        ))}
      </nav>

      {tab === "variants" && (rows.length ? (
        <table className="mini">
          <thead><tr><th>Gene</th><th>HGVSc</th><th>Tissue</th><th>Consequence</th><th>FRASER2</th><th>OUTRIDER</th><th>TPM / median</th></tr></thead>
          <tbody>
            {rows.map((r: SolvedRow, i) => (
              <tr key={i}>
                <td>{r.Solved_gene}</td><td>{r.hgvsc || "—"}</td><td>{r.Tissue}</td><td className="wrap">{r.Seqr_variant_consequence}</td>
                <td>{r.FRASER2_sig_outlier_count ? `${r.FRASER2_sig_outlier_count} · ΔPSI ${fmt2(r.delta_psi)}` : "—"}</td>
                <td>{r.OUTRIDER_sig_outlier_count ? `z ${fmt2(r.outrider_zscore)} · padj ${fmtP(r.outrider_padj)}` : "—"}</td>
                <td>{r.TPM_in_sample ? `${fmt2(r.TPM_in_sample)} / ${fmt2(r.Median_TPM_in_tissue_cohort)}` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted small">No tagged variants for this sample{p.tissue ? ` in ${p.tissue}` : ""}.</p>)}

      {tab === "splicing" && (
        <>
          <p className="muted small" style={{ margin: "0 0 6px" }}>
            Significant junctions at padj &lt; {p.padjCutoff}, all genes. {tissues.map((t) => `${t}: ${rank(t, "count")}`).filter((s) => !s.endsWith(": ")).join(" · ")}
          </p>
          {splicing.length ? (
            <table className="mini">
              <thead><tr><th>Tissue</th><th>Gene</th><th>Gene set</th><th>ΔPSI</th><th>Padj</th></tr></thead>
              <tbody>
                {splicing.map((o, i) => (
                  <tr key={i}><td>{o.tissue}</td><td>{o.gene}</td><td className="muted">{geneSetOf(o.gene)}</td><td>{fmt2(o.deltaPsiText)}</td><td>{fmtP(o.padjustText)}</td></tr>
                ))}
              </tbody>
            </table>
          ) : <p className="muted small">No significant splicing outliers.</p>}
        </>
      )}

      {tab === "expression" && (
        <>
          <p className="muted small" style={{ margin: "0 0 6px" }}>
            Significant expression outliers at padj ≤ {p.outriderCutoff}, all genes. {tissues.map((t) => `${t}: ${rank(t, "outriderCount")}`).filter((s) => !s.endsWith(": ")).join(" · ")}
          </p>
          {expression.length ? (
            <table className="mini">
              <thead><tr><th>Tissue</th><th>Gene</th><th>Gene set</th><th>z-score</th><th>Padj</th><th>Counts raw / normalised</th></tr></thead>
              <tbody>
                {expression.map((o, i) => (
                  <tr key={i}><td>{o.tissue}</td><td>{o.gene}</td><td className="muted">{geneSetOf(o.gene)}</td><td>{fmt2(o.zScoreText)}</td><td>{fmtP(o.padjustText)}</td><td>{o.rawCounts} / {fmt2(o.normCounts)}</td></tr>
                ))}
              </tbody>
            </table>
          ) : <p className="muted small">No significant expression outliers{Object.keys(res.stats.outrider).length ? "" : " (no OUTRIDER table loaded)"}.</p>}
        </>
      )}
    </section>
  );
}
