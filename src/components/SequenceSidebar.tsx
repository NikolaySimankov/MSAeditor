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
import React, { useMemo, useState, useCallback, useEffect } from "react";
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
  /** Set the entire selection to multiple rows at once (for Shift+click & Select All) */
  onSequenceMultiSelect?: (seqIdxs: number[]) => void;
  /** Currently selected row indices (controlled by parent) */
  selectedRows?: number[];
  /** Indices of rows that have been excluded from MSA exports */
  excludedRows?: number[];
  /** Toggle a row's excluded state */
  onRowExcludeToggle?: (seqIdx: number) => void;
  /** Exclude multiple rows at once (for Remove All) */
  onExcludeMultiple?: (seqIdxs: number[]) => void;
  /** Ref that allows external code to set the motif query (e.g. from text selection) */
  setMotifQueryRef?: React.MutableRefObject<((query: string) => void) | undefined>;

  /* ── Fragment stats panel ── */
  /** Cut positions — Layer A (column indices after which a cut is placed, 0-based). */
  cutPositions?: number[];
  /** Fragment names keyed by cut-column string or "end" — Layer A. */
  fragmentNames?: Record<string, string>;
  /** Cut positions — Layer B (overlapping second cut row). */
  cutPositionsB?: number[];
  /** Fragment names — Layer B. */
  fragmentNamesB?: Record<string, string>;
  /** Total number of alignment columns (needed to derive the last fragment boundary). */
  numColumns?: number;
  /** Called when the user clicks a fragment row — parent should scroll MSA to centre on it. */
  onFragmentSelect?: (startCol: number, endCol: number) => void;
  /** Called when the user double-clicks a fragment row to rename it — Layer A. */
  onFragmentRenamed?: (cutKey: string, newName: string) => void;
  /** Called when the user double-clicks a fragment row to rename it — Layer B. */
  onFragmentRenamedB?: (cutKey: string, newName: string) => void;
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
    onHitSelect, onSequenceSelect, onSequenceMultiSelect,
    selectedRows = [],
    excludedRows = [],
    onRowExcludeToggle,
    onExcludeMultiple,
    setMotifQueryRef,
    cutPositions = [],
    fragmentNames = {},
    cutPositionsB = [],
    fragmentNamesB = {},
    numColumns,
    onFragmentSelect,
    onFragmentRenamed,
    onFragmentRenamedB,
  } = props;

  const [editingFragKey, setEditingFragKey] = React.useState<string | null>(null);
  const [editingFragName, setEditingFragName] = React.useState<string>("");
  const [editingFragKeyB, setEditingFragKeyB] = React.useState<string | null>(null);
  const [editingFragNameB, setEditingFragNameB] = React.useState<string>("");
  const [query, setQuery] = useState("");
  const [idQuery, setIdQuery] = useState("");
  const [selectedStartPos, setSelectedStartPos] = useState<number | null>(null);

  // Track the last-clicked seqIdx for Shift+Click range selection
  const lastClickedRef = React.useRef<number | null>(null);

  // Expose a method for external code to set the motif query
  useEffect(() => {
    if (setMotifQueryRef) {
      setMotifQueryRef.current = (q: string) => {
        setQuery(q);
        setSelectedStartPos(null);
        onHitSelect?.(null);
      };
    }
  }, [setMotifQueryRef, onHitSelect]);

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
      onSequenceSelect?.(null);
    },
    [onSequenceSelect]
  );

  const handleIdResultClick = useCallback(
    (match: ISequenceIdMatch, e: React.MouseEvent) => {
      if (e.shiftKey && onSequenceMultiSelect && lastClickedRef.current !== null) {
        // Shift+Click: select range between last-clicked and this match
        const allIdxs = idMatches.map((m) => m.seqIdx);
        const lastPos = allIdxs.indexOf(lastClickedRef.current);
        const curPos = allIdxs.indexOf(match.seqIdx);
        if (lastPos !== -1 && curPos !== -1) {
          const from = Math.min(lastPos, curPos);
          const to = Math.max(lastPos, curPos);
          const rangeIdxs = allIdxs.slice(from, to + 1);
          // Merge with existing selection (union)
          const merged = Array.from(new Set([...selectedRows, ...rangeIdxs]));
          onSequenceMultiSelect(merged);
        }
        // Don't update lastClickedRef on shift-click so anchor stays
        return;
      }

      // Normal click: toggle this single row
      const isDeselect = selectedRows.includes(match.seqIdx);
      if (isDeselect) {
        if (onSequenceMultiSelect) {
          onSequenceMultiSelect(selectedRows.filter((r) => r !== match.seqIdx));
        } else {
          onSequenceSelect?.(null);
        }
      } else {
        // Replace selection with this one row
        onSequenceSelect?.(match.seqIdx);
      }
      lastClickedRef.current = match.seqIdx;
    },
    [idMatches, selectedRows, onSequenceSelect, onSequenceMultiSelect]
  );

  // Select all currently visible ID search results
  const handleSelectAll = useCallback(() => {
    if (!onSequenceMultiSelect || idMatches.length === 0) return;
    const allIdxs = idMatches.map((m) => m.seqIdx);
    const merged = Array.from(new Set([...selectedRows, ...allIdxs]));
    onSequenceMultiSelect(merged);
  }, [idMatches, selectedRows, onSequenceMultiSelect]);

  // Exclude all currently visible ID search results from the MSA
  const handleRemoveAll = useCallback(() => {
    if (idMatches.length === 0) return;
    const toExclude = idMatches.map((m) => m.seqIdx);
    if (onExcludeMultiple) {
      onExcludeMultiple(toExclude);
    } else if (onRowExcludeToggle) {
      for (const idx of toExclude) {
        if (!excludedRows.includes(idx)) {
          onRowExcludeToggle(idx);
        }
      }
    }
  }, [idMatches, excludedRows, onExcludeMultiple, onRowExcludeToggle]);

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

  // ── Fragment stats ──────────────────────────────────────────────────────────
  /** Build fragment stats for an arbitrary (cuts, names) pair. */
  const buildFragmentStats = useCallback((
    cuts: number[],
    names: Record<string, string>
  ) => {
    const totalCols = numColumns ?? alignment.getSequenceLength();
    if (cuts.length === 0) return [];

    const sortedCuts = [...new Set(cuts)].sort((a, b) => a - b);
    const frags: Array<{ cutKey: string; name: string; startCol: number; endCol: number }> = [];
    let start = 0;
    let fragNum = 1;
    for (const cut of sortedCuts) {
      if (cut >= start && cut < totalCols - 1) {
        const cutKey = String(cut);
        frags.push({
          cutKey,
          name: names[cutKey] ?? `Fragment ${fragNum}`,
          startCol: start,
          endCol: cut,
        });
        start = cut + 1;
        fragNum++;
      }
    }
    frags.push({
      cutKey: "end",
      name: names["end"] ?? `Fragment ${fragNum}`,
      startCol: start,
      endCol: totalCols - 1,
    });

    const seqLen = alignment.getSequenceLength();
    const lettersSorted = alignment.getAllUpperAlphaLettersInAlignmentSorted();
    const plc = alignment.getPositionalLetterCounts(false, lettersSorted);
    const colMaxFreq: number[] = new Array(seqLen).fill(0);
    for (let p = 0; p < seqLen; p++) {
      const lc = plc.get(p) ?? {};
      let total = 0;
      let maxCount = 0;
      for (const k of Object.keys(lc)) {
        total += lc[k];
        if (lc[k] > maxCount) maxCount = lc[k];
      }
      colMaxFreq[p] = total > 0 ? maxCount / total : 0;
    }

    return frags.map((frag) => {
      let sum = 0;
      const len = frag.endCol - frag.startCol + 1;
      for (let c = frag.startCol; c <= frag.endCol; c++) sum += colMaxFreq[c] ?? 0;
      const conservation = len > 0 ? sum / len : 0;
      return { ...frag, width: len, conservation };
    });
  }, [alignment, numColumns]);

  const fragmentStats = useMemo(
    () => buildFragmentStats(cutPositions, fragmentNames),
    [buildFragmentStats, cutPositions, fragmentNames]
  );

  const fragmentStatsB = useMemo(
    () => buildFragmentStats(cutPositionsB, fragmentNamesB),
    [buildFragmentStats, cutPositionsB, fragmentNamesB]
  );

  const commitFragRename = useCallback(() => {
    if (editingFragKey !== null && onFragmentRenamed) {
      onFragmentRenamed(editingFragKey, editingFragName);
    }
    setEditingFragKey(null);
  }, [editingFragKey, editingFragName, onFragmentRenamed]);

  const commitFragRenameB = useCallback(() => {
    if (editingFragKeyB !== null && onFragmentRenamedB) {
      onFragmentRenamedB(editingFragKeyB, editingFragNameB);
    }
    setEditingFragKeyB(null);
  }, [editingFragKeyB, editingFragNameB, onFragmentRenamedB]);

  const fragConservationColor = (c: number) => {
    // 0 → red, 1 → green (same palette as motif freq)
    const h = Math.round(c * 130);
    const l = Math.round(45 - c * 10);
    return `hsl(${h}, 70%, ${l}%)`;
  };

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
          <span>
            {idMatches.length >= MAX_ID_RESULTS
              ? `Showing first ${MAX_ID_RESULTS} matches`
              : `${idMatches.length} match${idMatches.length !== 1 ? "es" : ""}`}
          </span>
          <span className="id-search-actions">
            {onSequenceMultiSelect && (
              <button
                className="id-action-btn select-all-btn"
                title="Select all matching sequences"
                onClick={handleSelectAll}
              >
                Select All
              </button>
            )}
            {(onExcludeMultiple || onRowExcludeToggle) && (
              <button
                className="id-action-btn remove-all-btn"
                title="Remove all matching sequences from MSA"
                onClick={handleRemoveAll}
              >
                Remove All
              </button>
            )}
          </span>
        </div>
      )}

      {idMatches.length > 0 && (
        <div className="sequence-sidebar-id-list">
          {idMatches.map((m) => {
            const isExcluded = excludedRows.includes(m.seqIdx);
            return (
              <div
                key={m.seqIdx}
                className={`sequence-sidebar-id-item${selectedRows.includes(m.seqIdx) ? " selected" : ""
                  }${isExcluded ? " excluded-row" : ""}`}
                onClick={(e) => handleIdResultClick(m, e)}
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

      {/* ---- Fragment Stats ---- */}
      {(fragmentStats.length > 0 || fragmentStatsB.length > 0) && (
        <>
          <div className="sequence-sidebar-section-label">
            Fragments
            <span className="frag-panel-hint"> — click to focus · double-click to rename</span>
          </div>

          {/* ── Layer A ── */}
          {fragmentStats.length > 0 && (
            <>
              <div className="frag-layer-label frag-layer-label-a">▶ Row A</div>
              <div className="fragment-stats-list">
                {fragmentStats.map((frag) => {
                  const isExcluded = frag.name.trim().toUpperCase() === "X";
                  const isEditing = editingFragKey === frag.cutKey;
                  return (
                    <div
                      key={frag.cutKey}
                      className={`fragment-stats-item${isExcluded ? " frag-excluded" : ""}`}
                      title={
                        isExcluded
                          ? "This fragment is named X and will not be exported"
                          : `Cols ${frag.startCol + 1}–${frag.endCol + 1} · click to focus · double-click to rename`
                      }
                      onClick={() => { if (!isEditing) onFragmentSelect?.(frag.startCol, frag.endCol); }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingFragKey(frag.cutKey);
                        setEditingFragName(frag.name);
                      }}
                    >
                      <div
                        className="frag-swatch"
                        style={{
                          background: isExcluded
                            ? "#aaa"
                            : fragmentStats.indexOf(frag) % 2 === 0
                            ? "#1565c0"
                            : "#2e7d32",
                        }}
                      />
                      <div className="frag-info">
                        <div className="frag-name-row">
                          {isEditing ? (
                            <input
                              className="frag-name-input"
                              value={editingFragName}
                              autoFocus
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setEditingFragName(e.target.value)}
                              onBlur={commitFragRename}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === "Escape") commitFragRename();
                              }}
                            />
                          ) : (
                            <span className={`frag-name${isExcluded ? " frag-name-excluded" : ""}`}>
                              {frag.name}
                            </span>
                          )}
                        </div>
                        <div className="frag-stats-row">
                          <span className="frag-stat">cols {frag.startCol + 1}–{frag.endCol + 1}</span>
                          <span className="frag-stat-sep">·</span>
                          <span className="frag-stat">{frag.width} residues</span>
                          <span className="frag-stat-sep">·</span>
                          <span
                            className="frag-stat frag-conservation"
                            style={{ color: fragConservationColor(frag.conservation) }}
                          >
                            {(frag.conservation * 100).toFixed(0)}% conserved
                          </span>
                        </div>
                        <div className="frag-bar-track">
                          <div
                            className="frag-bar-fill"
                            style={{
                              width: `${(frag.conservation * 100).toFixed(1)}%`,
                              background: fragConservationColor(frag.conservation),
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* ── Layer B ── */}
          {fragmentStatsB.length > 0 && (
            <>
              <div className="frag-layer-label frag-layer-label-b">▶ Row B</div>
              <div className="fragment-stats-list fragment-stats-list-b">
                {fragmentStatsB.map((frag) => {
                  const isExcluded = frag.name.trim().toUpperCase() === "X";
                  const isEditing = editingFragKeyB === frag.cutKey;
                  return (
                    <div
                      key={frag.cutKey}
                      className={`fragment-stats-item fragment-stats-item-b${isExcluded ? " frag-excluded" : ""}`}
                      title={
                        isExcluded
                          ? "This fragment is named X and will not be exported"
                          : `Cols ${frag.startCol + 1}–${frag.endCol + 1} · click to focus · double-click to rename`
                      }
                      onClick={() => { if (!isEditing) onFragmentSelect?.(frag.startCol, frag.endCol); }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingFragKeyB(frag.cutKey);
                        setEditingFragNameB(frag.name);
                      }}
                    >
                      <div
                        className="frag-swatch"
                        style={{
                          background: isExcluded
                            ? "#aaa"
                            : fragmentStatsB.indexOf(frag) % 2 === 0
                            ? "#6a1b9a"   /* purple — matches Layer B cut row */
                            : "#00695c",  /* teal */
                        }}
                      />
                      <div className="frag-info">
                        <div className="frag-name-row">
                          {isEditing ? (
                            <input
                              className="frag-name-input"
                              value={editingFragNameB}
                              autoFocus
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setEditingFragNameB(e.target.value)}
                              onBlur={commitFragRenameB}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === "Escape") commitFragRenameB();
                              }}
                            />
                          ) : (
                            <span className={`frag-name${isExcluded ? " frag-name-excluded" : ""}`}>
                              {frag.name}
                            </span>
                          )}
                        </div>
                        <div className="frag-stats-row">
                          <span className="frag-stat">cols {frag.startCol + 1}–{frag.endCol + 1}</span>
                          <span className="frag-stat-sep">·</span>
                          <span className="frag-stat">{frag.width} residues</span>
                          <span className="frag-stat-sep">·</span>
                          <span
                            className="frag-stat frag-conservation"
                            style={{ color: fragConservationColor(frag.conservation) }}
                          >
                            {(frag.conservation * 100).toFixed(0)}% conserved
                          </span>
                        </div>
                        <div className="frag-bar-track">
                          <div
                            className="frag-bar-fill frag-bar-fill-b"
                            style={{
                              width: `${(frag.conservation * 100).toFixed(1)}%`,
                              background: fragConservationColor(frag.conservation),
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
