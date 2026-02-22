/**
 * Motif search sidebar.
 *
 * The user types a short amino-acid motif (e.g. "VELQS").
 * A sliding window of that length is moved across every column of the MSA.
 * At each window position the score is the sum of the positional residue
 * frequencies for the query letters (the same frequencies that drive the
 * sequence logo).  This means that conservative mutations at a column
 * are automatically accounted for — e.g. "MVQFS", "MIQFS", "MIQYS" will
 * all score highly at the same region if those residues are frequent there.
 *
 * Results are ranked by descending score and the top hits are shown with
 * the consensus sub-sequence and per-position frequency breakdown.
 */
import React, { useMemo, useState, useCallback } from "react";
import "./SequenceSidebar.scss";
import { Alignment } from "../common/Alignment";
import { DEFAULT_ANNOTATION_FIELDS } from "../common/Annotations";

export interface IMotifHitInfo {
  startPos: number;
  length: number;
}

export interface ISequenceIdMatch {
  seqIdx: number;
  id: string;
  description?: string;
}

export interface ISequenceSidebarProps {
  alignment: Alignment;
  onHitSelect?: (hit: IMotifHitInfo | null) => void;
  onSequenceSelect?: (seqIdx: number | null) => void;
  /** Indices of rows that have been excluded from MSA exports */
  excludedRows?: number[];
  /** Toggle a row's excluded state */
  onRowExcludeToggle?: (seqIdx: number) => void;
}

interface IMotifHit {
  /** 0-based start column in the alignment */
  startPos: number;
  /** average frequency across the motif window (0–1) */
  score: number;
  /** per-position frequency for each query letter */
  perPosition: { queryLetter: string; consensusLetter: string; freq: number }[];
}

const MAX_RESULTS = 50;

/**
 * Slide the query motif across the alignment columns and score every
 * window using the positional letter frequencies (non-gap normalised,
 * same as the logo).
 */
function searchMotif(alignment: Alignment, motif: string): IMotifHit[] {
  const seqLen = alignment.getSequenceLength();
  const motifLen = motif.length;
  if (motifLen === 0 || motifLen > seqLen) return [];

  const lettersSorted = alignment.getAllUpperAlphaLettersInAlignmentSorted();
  const plc = alignment.getPositionalLetterCounts(false, lettersSorted);
  const consensus = alignment.getConsensus().sequence;

  // Pre-compute per-column totals and counts
  const posTotals: number[] = new Array(seqLen);
  const posLetterCounts: { [letter: string]: number }[] = new Array(seqLen);
  for (let p = 0; p < seqLen; p++) {
    const lc = plc.get(p) ?? {};
    posLetterCounts[p] = lc;
    let total = 0;
    for (const k of Object.keys(lc)) total += lc[k];
    posTotals[p] = total;
  }

  const upperMotif = motif.toUpperCase();
  const hits: IMotifHit[] = [];

  for (let start = 0; start <= seqLen - motifLen; start++) {
    let scoreSum = 0;
    const perPosition: IMotifHit["perPosition"] = [];

    for (let i = 0; i < motifLen; i++) {
      const col = start + i;
      const qLetter = upperMotif[i];
      const count = posLetterCounts[col][qLetter] ?? 0;
      const freq = posTotals[col] > 0 ? count / posTotals[col] : 0;
      scoreSum += freq;
      perPosition.push({
        queryLetter: qLetter,
        consensusLetter: consensus[col] ?? "?",
        freq,
      });
    }

    hits.push({
      startPos: start,
      score: scoreSum / motifLen,
      perPosition,
    });
  }

  // Sort descending by score
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, MAX_RESULTS);
}

/** Colour a frequency value from red (0) through yellow to green (1) */
function freqColor(f: number): string {
  // 0 → hsl(0,70%,45%)  red
  // 1 → hsl(130,70%,35%) green
  const h = Math.round(f * 130);
  const l = Math.round(45 - f * 10);
  return `hsl(${h}, 70%, ${l}%)`;
}

const MAX_ID_RESULTS = 100;

function searchSequenceIds(
  alignment: Alignment,
  idQuery: string
): ISequenceIdMatch[] {
  const sequences = alignment.getSequences();
  const lowerQuery = idQuery.toLowerCase();
  const results: ISequenceIdMatch[] = [];

  for (let i = 0; i < sequences.length; i++) {
    const seq = sequences[i];
    const id = seq.annotations[DEFAULT_ANNOTATION_FIELDS.ID] ?? "";
    const actualId = seq.annotations[DEFAULT_ANNOTATION_FIELDS.ACTUAL_ID] ?? "";
    const desc = (seq.annotations[DEFAULT_ANNOTATION_FIELDS.DESCRIPTION] as string) ?? "";
    if (
      id.toLowerCase().includes(lowerQuery) ||
      actualId.toLowerCase().includes(lowerQuery)
    ) {
      results.push({
        seqIdx: i,
        id: id,
        description: desc || undefined,
      });
      if (results.length >= MAX_ID_RESULTS) break;
    }
  }
  return results;
}

export function SequenceSidebar(props: ISequenceSidebarProps) {
  const {
    alignment,
    onHitSelect, onSequenceSelect,
    excludedRows = [],
    onRowExcludeToggle,
  } = props;
  const [query, setQuery] = useState("");
  const [idQuery, setIdQuery] = useState("");
  const [selectedStartPos, setSelectedStartPos] = useState<number | null>(null);
  const [selectedSeqIdx, setSelectedSeqIdx] = useState<number | null>(null);

  const idMatches = useMemo(() => {
    const q = idQuery.trim();
    if (q.length === 0) return [];
    return searchSequenceIds(alignment, q);
  }, [alignment, idQuery]);

  const hits = useMemo(() => {
    const q = query.trim();
    if (q.length < 2) return [];
    return searchMotif(alignment, q);
  }, [alignment, query]);

  const handleIdInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setIdQuery(e.target.value);
      setSelectedSeqIdx(null);
      onSequenceSelect?.(null);
    },
    [onSequenceSelect]
  );

  const handleIdResultClick = useCallback(
    (match: ISequenceIdMatch) => {
      const isDeselect = selectedSeqIdx === match.seqIdx;
      if (isDeselect) {
        setSelectedSeqIdx(null);
        onSequenceSelect?.(null);
      } else {
        setSelectedSeqIdx(match.seqIdx);
        onSequenceSelect?.(match.seqIdx);
      }
    },
    [selectedSeqIdx, onSequenceSelect]
  );

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setQuery(e.target.value);
      setSelectedStartPos(null);
      onHitSelect?.(null);
    },
    [onHitSelect]
  );

  const handleHitClick = useCallback(
    (hit: IMotifHit) => {
      const isDeselect = selectedStartPos === hit.startPos;
      if (isDeselect) {
        setSelectedStartPos(null);
        onHitSelect?.(null);
      } else {
        setSelectedStartPos(hit.startPos);
        onHitSelect?.({
          startPos: hit.startPos,
          length: hit.perPosition.length,
        });
      }
    },
    [selectedStartPos, onHitSelect]
  );

  return (
    <div className="sequence-sidebar">
      <div className="sequence-sidebar-header">
        <span className="sequence-sidebar-title">Search</span>
      </div>

      {/* ---- ID Search ---- */}
      <div className="sequence-sidebar-section-label">ID Search</div>
      <div className="sequence-sidebar-search id-search">
        <input
          type="text"
          placeholder="Search by sequence ID…"
          value={idQuery}
          onChange={handleIdInputChange}
          spellCheck={false}
          autoFocus
        />
      </div>

      {idMatches.length > 0 && (
        <div className="sequence-sidebar-info">
          {idMatches.length >= MAX_ID_RESULTS
            ? `Showing first ${MAX_ID_RESULTS} matches`
            : `${idMatches.length} match${idMatches.length !== 1 ? "es" : ""}`}
        </div>
      )}

      {idMatches.length > 0 && (
        <div className="sequence-sidebar-id-list">
          {idMatches.map((m) => {
            const isExcluded = excludedRows.includes(m.seqIdx);
            return (
              <div
                key={m.seqIdx}
                className={`sequence-sidebar-id-item${
                  selectedSeqIdx === m.seqIdx ? " selected" : ""
                }${isExcluded ? " excluded-row" : ""}`}
                onClick={() => handleIdResultClick(m)}
              >
                <div className="id-item-row">
                  <span className="sequence-sidebar-id-name">{m.id}</span>
                  {onRowExcludeToggle && (
                    <button
                      className={`row-exclude-btn${isExcluded ? " restore" : ""}`}
                      title={isExcluded ? `Restore row ${m.seqIdx + 1}` : `Remove row ${m.seqIdx + 1} from exports`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRowExcludeToggle(m.seqIdx);
                      }}
                    >
                      {isExcluded ? "\u21A9" : "\u2715"}
                    </button>
                  )}
                </div>
                {m.description && (
                  <span className="sequence-sidebar-id-desc">{m.description}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ---- Motif Search ---- */}
      <div className="sequence-sidebar-section-label">Motif Search</div>
      <div className="sequence-sidebar-search">
        <input
          type="text"
          placeholder="Enter motif (e.g. VELQS)…"
          value={query}
          onChange={handleInputChange}
          spellCheck={false}
        />
        {query.trim().length > 0 && query.trim().length < 2 && (
          <div className="sequence-sidebar-hint">
            Type at least 2 residues.
          </div>
        )}
      </div>

      {hits.length > 0 && (
        <div className="sequence-sidebar-info">
          Top {hits.length} matches — score = avg frequency of query letters at
          each position.
        </div>
      )}

      <div className="sequence-sidebar-list">
        {hits.map((hit, idx) => (
          <div
            className={`sequence-sidebar-item${selectedStartPos === hit.startPos ? " selected" : ""}`}
            key={hit.startPos}
            onClick={() => handleHitClick(hit)}
          >
            <div className="sequence-sidebar-item-header">
              <span className="sequence-sidebar-item-pos">
                Pos {hit.startPos + 1}–{hit.startPos + hit.perPosition.length}
              </span>
              <span className="sequence-sidebar-item-score">
                {(hit.score * 100).toFixed(1)}%
              </span>
            </div>

            {/* per-position breakdown */}
            <div className="motif-breakdown">
              <div className="motif-row motif-row-label">
                <span className="motif-cell motif-cell-label">Query</span>
                {hit.perPosition.map((pp, i) => (
                  <span
                    key={i}
                    className="motif-cell"
                    style={{ color: freqColor(pp.freq), fontWeight: 600 }}
                  >
                    {pp.queryLetter}
                  </span>
                ))}
              </div>
              <div className="motif-row motif-row-label">
                <span className="motif-cell motif-cell-label">Cons.</span>
                {hit.perPosition.map((pp, i) => (
                  <span key={i} className="motif-cell">
                    {pp.consensusLetter}
                  </span>
                ))}
              </div>
              <div className="motif-row motif-row-label">
                <span className="motif-cell motif-cell-label">Freq</span>
                {hit.perPosition.map((pp, i) => (
                  <span
                    key={i}
                    className="motif-cell motif-cell-freq"
                    style={{ color: freqColor(pp.freq) }}
                  >
                    {(pp.freq * 100).toFixed(0)}
                  </span>
                ))}
              </div>
            </div>

            <div className="sequence-sidebar-item-bar-container">
              <div
                className="sequence-sidebar-item-bar"
                style={{ width: `${(hit.score * 100).toFixed(1)}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
