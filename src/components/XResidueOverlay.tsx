/**
 * XResidueOverlay
 *
 * Transparent div over the MSA canvas. pointer-events:none everywhere except:
 *   – the single cell hotspot when hovering an X  (pointer-events:auto for click)
 *   – the replacement popup                        (pointer-events:auto)
 *
 * Three responsibilities:
 * 1. Render bold X labels at the correct cell size (matching residueHeight/Width)
 *    that cover the canvas-drawn X so it is clearly visible.
 * 2. After the user picks a replacement, render a coloured replacement label
 *    over that cell — the canvas underneath is NOT touched, so no MSA re-render.
 * 3. On click show a popup with:
 *    – The closest sequence option: scored by counting exact letter matches
 *      in the ±5 context (positions that are the same letter), ranked by
 *      match count; shows the full 11-AA window and the sequence ID.
 *    – The consensus option: consensus residue at that column.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alignment } from "../common/Alignment";
import { DEFAULT_ANNOTATION_FIELDS } from "../common/Annotations";
import { reduxStore } from "../redux/ReduxStore";
import "./XResidueOverlay.scss";

/** A user-applied replacement, keyed in display space (row, col). Exported so parent can own the state. */
export interface IReplacement {
  displayRow: number;
  displayCol: number;
  residue: string;
}

export interface IXResidueOverlayProps {
  alignment: Alignment;
  sortedSequences: string[];
  sortedOrigIndices: number[];
  residueWidth: number;
  residueHeight: number;
  xVirtId: string;
  yVirtId: string;
  /** Replacements applied so far — lifted state owned by AlignmentViewerHook. */
  replacements: IReplacement[];
  /** Called when a replacement is applied so the parent can update state. */
  onReplacementsChange: (next: IReplacement[]) => void;
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface IXCell {
  cellX: number;
  cellY: number;
  displayRow: number;
  displayCol: number;
}

interface IMotifPosition {
  targetLetter: string;
  closestLetter: string;
  isMatch: boolean;
  isXPos: boolean;
}

interface IClosestResult {
  residue: string;
  positions: IMotifPosition[];
  xPosInWindow: number;
  seqId: string;
  /** 0–100 robustness score: starts at 100, subtracts penalties for mismatches/X/gaps (d=1→25% … d=5→5%), floored at 0 */
  robustness: number;
}

interface IPopupState extends IXCell {
  closest: IClosestResult | undefined;
  consensusResidue: string | undefined;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Mismatch penalty for the ±5 context window.
 * penalty(d) = (6 - d) × 5%  →  d=1→25%, d=2→20%, d=3→15%, d=4→10%, d=5→5%
 * Applies to: mismatches, X in the target, and gaps in the candidate.
 */
function getMismatchPenalty(distance: number): number {
  const d = Math.abs(distance);
  if (d === 0 || d > 5) return 0;
  return (6 - d) * 5; // percent points (e.g. 25 for d=1)
}

/**
 * Compute the robustness score (0–100) for a candidate sequence.
 * Starts at 100 and subtracts the mismatch penalty for every context position
 * that is a mismatch, an X in the target, or a gap in the candidate.
 * Gaps in the TARGET are skipped (no penalty — nothing to compare against).
 * Floored at 0.
 */
function computeRobustness(
  targetSeq: string,
  candidateSeq: string,
  col: number,
  winStart: number,
  winEnd: number
): number {
  let score = 100;

  for (let p = winStart; p <= winEnd; p++) {
    if (p === col) continue;
    const tL = targetSeq[p]?.toUpperCase();
    const sL = candidateSeq[p]?.toUpperCase();
    // Skip positions where the TARGET is gapped — nothing to compare against
    if (!tL || tL === "-" || tL === ".") continue;
    // Gap in the candidate counts as a mismatch (penalise truncated sequences)
    const candidateIsGap = !sL || sL === "-" || sL === ".";
    // X in the target always counts as a mismatch
    const isMatch = !candidateIsGap && tL !== "X" && tL === sL;
    if (!isMatch) score -= getMismatchPenalty(p - col);
  }

  return Math.max(0, Math.round(score));
}

/**
 * Find the closest sequence to the target row at `col` using a ±5 context window.
 * Ranks candidates by weighted score (exponential distance weights).
 *
 * Fix 1: Scores ALL candidates, sorts by score descending, then picks the
 *   highest-scoring one that has a VALID residue (not gap/X) at `col`.
 *   Previously the single best-scoring candidate was immediately rejected
 *   if it had a gap at `col`, returning undefined even when runners-up
 *   had perfectly good residues there.
 *
 * Fix 2: Uses `sortedOrigIndices` to map the display-space row index back
 *   to the original alignment index before looking up the sequence ID.
 *   Previously `allSeqs[bestRowIdx]` used the display-order index against
 *   the original-order array, yielding the wrong sequence name whenever
 *   the user had sorted or filtered the alignment.
 */
export function findClosestSequence(
  sequences: string[],
  sortedOrigIndices: number[],
  targetRowIdx: number,
  col: number,
  alignment: Alignment
): IClosestResult | undefined {
  const WINDOW = 5;
  const seqLen = sequences[0]?.length ?? 0;
  const winStart = Math.max(0, col - WINDOW);
  const winEnd = Math.min(seqLen - 1, col + WINDOW);

  const targetSeq = sequences[targetRowIdx];

  // Score every candidate and collect them all
  const scored: { score: number; rowIdx: number }[] = [];
  for (let r = 0; r < sequences.length; r++) {
    if (r === targetRowIdx) continue;
    const score = computeRobustness(targetSeq, sequences[r], col, winStart, winEnd);
    scored.push({ score, rowIdx: r });
  }

  // Sort descending by score, then pick the best one with a valid residue at col
  scored.sort((a, b) => b.score - a.score);

  let bestRowIdx = -1;
  let bestScore = 0;
  for (const { score, rowIdx } of scored) {
    const res = sequences[rowIdx][col]?.toUpperCase();
    if (res && res !== "-" && res !== "." && res !== "X") {
      bestRowIdx = rowIdx;
      bestScore = score;
      break;
    }
  }

  if (bestRowIdx === -1) return undefined;

  const bestSeq = sequences[bestRowIdx];
  const residue = bestSeq[col].toUpperCase();

  // Build per-position breakdown
  const positions: IMotifPosition[] = [];
  for (let p = winStart; p <= winEnd; p++) {
    const tL = targetSeq[p]?.toUpperCase() ?? "-";
    const sL = bestSeq[p]?.toUpperCase() ?? "-";
    const isXPos = p === col;
    const isMatch = !isXPos && tL !== "-" && tL !== "." && tL !== "X"
      && sL !== "-" && sL !== "." && tL === sL;
    positions.push({ targetLetter: tL, closestLetter: sL, isMatch, isXPos });
  }
  const xPosInWindow = col - winStart;

  // Map display-space index → original alignment index for correct seqId lookup
  const origIdx = sortedOrigIndices[bestRowIdx] ?? bestRowIdx;
  const allSeqs = alignment.getSequences();
  const seqObj = allSeqs[origIdx];
  const seqId =
    (seqObj?.annotations?.[DEFAULT_ANNOTATION_FIELDS.ID] as string | undefined) ??
    (seqObj?.annotations?.[DEFAULT_ANNOTATION_FIELDS.ACTUAL_ID] as string | undefined) ??
    `seq${origIdx + 1}`;

  return { residue, positions, xPosInWindow, seqId, robustness: bestScore };
}

// ─── Robustness colour helper ─────────────────────────────────────────────────

/**
 * Maps a 0–100 robustness score to an RGB colour on the gradient:
 *   0%  → red    #bf360c
 *   50% → orange #f57c00
 *  100% → green  #2e7d32
 * Uses two linear segments (0→50 and 50→100) for a warm traffic-light look.
 */
function robustnessToColor(score: number): { bg: string; border: string; text: string } {
  const s = Math.max(0, Math.min(100, score));

  let r: number, g: number, b: number;
  if (s <= 50) {
    // red #bf360c → orange #f57c00
    const t = s / 50;
    r = Math.round(0xbf + t * (0xf5 - 0xbf));
    g = Math.round(0x36 + t * (0x7c - 0x36));
    b = Math.round(0x0c + t * (0x00 - 0x0c));
  } else {
    // orange #f57c00 → green #2e7d32
    const t = (s - 50) / 50;
    r = Math.round(0xf5 + t * (0x2e - 0xf5));
    g = Math.round(0x7c + t * (0x7d - 0x7c));
    b = Math.round(0x00 + t * (0x32 - 0x00));
  }

  const hex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  // Darken by ~15% for border / hover
  const darken = (c: number) => Math.max(0, Math.round(c * 0.75));
  const border = `#${darken(r).toString(16).padStart(2, "0")}${darken(g).toString(16).padStart(2, "0")}${darken(b).toString(16).padStart(2, "0")}`;
  return { bg: hex, border, text: "#fff" };
}

/**
 * Returns true when `col` is part of a run of 4 or more consecutive X residues
 * in the given sequence. Such positions are too ambiguous to fill reliably.
 */
export function isInXXXXRun(seq: string, col: number): boolean {
  const up = seq.toUpperCase();
  let runStart = col;
  while (runStart > 0 && up[runStart - 1] === "X") runStart--;
  let runEnd = col;
  while (runEnd < up.length - 1 && up[runEnd + 1] === "X") runEnd++;
  return (runEnd - runStart + 1) >= 4;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * Transparent overlay rendered on top of the MSA canvas that enables
 * interactive filling of ambiguous `X` residues.
 *
 * The overlay has `pointer-events: none` everywhere except:
 *  - The hotspot div placed over each unresolved `X` cell (so hover and click
 *    events fire without blocking scroll or other interactions).
 *  - The replacement popup (so the user can click its buttons).
 *
 * Coordinate mapping:
 * The component maintains scroll synchronization with the Redux virtualization
 * state so that label positions always match the underlying canvas.
 *
 * @see `IReplacement` for the shape of applied replacements.
 * @see `findClosestSequence` for the closest-sequence scoring algorithm.
 */
export function XResidueOverlay(props: IXResidueOverlayProps) {
  const {
    alignment, sortedSequences, sortedOrigIndices,
    residueWidth, residueHeight, xVirtId, yVirtId,
    replacements, onReplacementsChange,
  } = props;

  const overlayRef = useRef<HTMLDivElement>(null);

  const [hoveredCell, setHoveredCell] = useState<IXCell | null>(null);
  const [popup, setPopup] = useState<IPopupState | null>(null);

  // ── Scroll sync ────────────────────────────────────────────────────────────
  const [scrollState, setScrollState] = useState({ scrollX: 0, scrollY: 0 });
  useEffect(() => {
    const sync = () => {
      const sx = reduxStore.getState().virtualizations[xVirtId]?.worldOffsetPx ?? 0;
      const sy = reduxStore.getState().virtualizations[yVirtId]?.worldOffsetPx ?? 0;
      setScrollState(prev => (prev.scrollX === sx && prev.scrollY === sy) ? prev : { scrollX: sx, scrollY: sy });
    };
    const unsub = reduxStore.subscribe(sync);
    sync();
    return unsub;
  }, [xVirtId, yVirtId]);
  const { scrollX, scrollY } = scrollState;

  // ── Cell coords from client position ──────────────────────────────────────
  /**
   * Convert a pointer position in client (viewport) coordinates to the
   * corresponding alignment cell (displayRow, displayCol) and the cell's
   * top-left position relative to the overlay element.
   *
   * Returns `null` when the pointer is outside the overlay, beyond the
   * sequence dimensions, or when the overlay ref is not yet mounted.
   */
  const getCellFromClient = useCallback(
    (clientX: number, clientY: number): IXCell | null => {
      const el = overlayRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const xInView = clientX - rect.left;
      const yInView = clientY - rect.top;
      if (xInView < 0 || yInView < 0 || xInView > rect.width || yInView > rect.height) return null;

      const displayCol = Math.floor((xInView + scrollX) / residueWidth);
      const displayRow = Math.floor((yInView + scrollY) / residueHeight);
      if (displayRow < 0 || displayCol < 0) return null;
      if (displayRow >= sortedSequences.length) return null;
      if (displayCol >= (sortedSequences[0]?.length ?? 0)) return null;

      return {
        displayRow, displayCol,
        cellX: displayCol * residueWidth - scrollX,
        cellY: displayRow * residueHeight - scrollY,
      };
    },
    [scrollX, scrollY, residueWidth, residueHeight, sortedSequences]
  );

  // ── Check if a cell still has an unresolved X ─────────────────────────────
  /**
   * Returns `true` when the cell at `(displayRow, displayCol)` contains an
   * ambiguous `X` residue that has not yet been filled by the user and is not
   * part of a run of four or more consecutive `X` characters (which are
   * considered too ambiguous to fill reliably).
   */
  const isUnresolvedX = useCallback(
    (displayRow: number, displayCol: number): boolean => {
      const seq = sortedSequences[displayRow];
      const raw = seq?.[displayCol]?.toUpperCase();
      if (raw !== "X") return false;
      // Already replaced by the user
      if (replacements.some(r => r.displayRow === displayRow && r.displayCol === displayCol)) return false;
      // Part of a XXXX+ run — not fillable
      if (seq && isInXXXXRun(seq, displayCol)) return false;
      return true;
    },
    [sortedSequences, replacements]
  );

  // ── Document-level mouse tracker (no event interception) ──────────────────
  useEffect(() => {
    if (popup) return;
    const onMove = (e: MouseEvent) => {
      const cell = getCellFromClient(e.clientX, e.clientY);
      if (!cell || !isUnresolvedX(cell.displayRow, cell.displayCol)) {
        setHoveredCell(null);
        return;
      }
      setHoveredCell(cell);
    };
    const onLeave = () => setHoveredCell(null);
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseleave", onLeave);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseleave", onLeave);
    };
  }, [popup, getCellFromClient, isUnresolvedX]);

  // ── Click on hovered X cell ────────────────────────────────────────────────
  /**
   * Open the replacement popup for the X cell that was clicked.
   *
   * Computes the closest candidate sequence and the consensus residue at the
   * clicked column, then stores that information in `popup` state so the
   * popup can render the two replacement options.
   *
   * Stops event propagation so the click does not bubble to the underlying
   * canvas or trigger an outside-click handler prematurely.
   */
  const handleCellClick = useCallback(
    (e: React.MouseEvent, cell: IXCell) => {
      e.stopPropagation();
      const closest = findClosestSequence(sortedSequences, sortedOrigIndices, cell.displayRow, cell.displayCol, alignment);
      const cons = alignment.getConsensus().sequence[cell.displayCol]?.toUpperCase();
      const consensusResidue = cons && cons !== "-" && cons !== "." && cons !== "X" ? cons : undefined;
      setPopup({ ...cell, closest, consensusResidue });
      setHoveredCell(null);
    },
    [sortedSequences, alignment]
  );

  // ── Outside-click closes popup ────────────────────────────────────────────
  useEffect(() => {
    if (!popup) return;
    const handler = (e: MouseEvent) => {
      const popupEl = overlayRef.current?.querySelector(".x-popup");
      if (popupEl?.contains(e.target as Node)) return;
      setPopup(null);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [popup]);

  // ── Apply replacement locally (no parent callback) ────────────────────────
  /**
   * Record the chosen replacement residue for the currently open popup cell
   * and close the popup.
   *
   * Any previous replacement for the same `(displayRow, displayCol)` is
   * removed before the new one is added, ensuring at most one replacement
   * per cell. The updated list is passed to `onReplacementsChange` so the
   * parent (AlignmentViewerHook) can own and persist the state.
   *
   * @param residue The single-letter amino acid code chosen by the user.
   */
  const applyReplacement = useCallback(
    (residue: string) => {
      if (!popup) return;
      const filtered = replacements.filter(r => !(r.displayRow === popup.displayRow && r.displayCol === popup.displayCol));
      onReplacementsChange([...filtered, { displayRow: popup.displayRow, displayCol: popup.displayCol, residue }]);
      setPopup(null);
    },
    [popup, replacements, onReplacementsChange]
  );

  // ── Compute visible cell ranges for label rendering ───────────────────────
  const overlayEl = overlayRef.current;
  const viewW = overlayEl?.clientWidth ?? 0;
  const viewH = overlayEl?.clientHeight ?? 0;
  const seqLen = sortedSequences[0]?.length ?? 0;
  const numRows = sortedSequences.length;

  const firstVisCol = Math.max(0, Math.floor(scrollX / residueWidth));
  const lastVisCol = Math.min(seqLen - 1, Math.ceil((scrollX + viewW) / residueWidth));
  const firstVisRow = Math.max(0, Math.floor(scrollY / residueHeight));
  const lastVisRow = Math.min(numRows - 1, Math.ceil((scrollY + viewH) / residueHeight));

  // X label positions (only unresolved X cells)
  const xLabels: { key: string; x: number; y: number }[] = [];
  for (let row = firstVisRow; row <= lastVisRow; row++) {
    const seq = sortedSequences[row];
    if (!seq) continue;
    for (let col = firstVisCol; col <= lastVisCol; col++) {
      if (isUnresolvedX(row, col)) {
        xLabels.push({
          key: `${row}-${col}`,
          x: col * residueWidth - scrollX,
          y: row * residueHeight - scrollY,
        });
      }
    }
  }

  // Visible replacement labels
  const visibleReplacements = replacements.filter(r =>
    r.displayRow >= firstVisRow && r.displayRow <= lastVisRow &&
    r.displayCol >= firstVisCol && r.displayCol <= lastVisCol
  );

  // Font size to match the canvas: fill the cell height
  const labelFontSize = Math.floor(residueHeight * 0.82);

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div
      ref={overlayRef}
      className="x-residue-overlay"
      style={{ position: "absolute", inset: 0, zIndex: 10, pointerEvents: "none" }}
    >
      {/* Bold X labels — same size as canvas residues */}
      {xLabels.map(({ key, x, y }) => (
        <div
          key={key}
          className="x-bold-label"
          style={{
            position: "absolute",
            left: x, top: y,
            width: residueWidth, height: residueHeight,
            fontSize: labelFontSize,
            lineHeight: `${residueHeight}px`,
          }}
        >
          X
        </div>
      ))}

      {/* Replacement labels — cover the canvas X after user fills it */}
      {visibleReplacements.map(r => (
        <div
          key={`repl-${r.displayRow}-${r.displayCol}`}
          className="x-replacement-label"
          style={{
            position: "absolute",
            left: r.displayCol * residueWidth - scrollX,
            top: r.displayRow * residueHeight - scrollY,
            width: residueWidth, height: residueHeight,
            fontSize: labelFontSize,
            lineHeight: `${residueHeight}px`,
          }}
        >
          {r.residue}
        </div>
      ))}

      {/* Hover highlight — pointer-events:auto so click fires */}
      {hoveredCell && !popup && (
        <div
          className="x-hover-highlight"
          style={{
            position: "absolute",
            left: hoveredCell.cellX, top: hoveredCell.cellY,
            width: residueWidth, height: residueHeight,
            pointerEvents: "auto",
            cursor: "pointer",
          }}
          onClick={(e) => handleCellClick(e, hoveredCell)}
        >
          <div className="x-hover-tooltip">Click to fill X</div>
        </div>
      )}

      {/* Replacement popup */}
      {popup && (() => {
        const maxLeft = (overlayEl?.clientWidth ?? 400) - 310;
        // Estimated popup height (title + two options + cancel)
        const POPUP_EST_HEIGHT = 320;
        const spaceBelow = viewH - (popup.cellY + residueHeight);
        const popupTop = spaceBelow >= POPUP_EST_HEIGHT
          ? popup.cellY + residueHeight + 6          // default: below the cell
          : Math.max(0, popup.cellY - POPUP_EST_HEIGHT - 6); // flip: above the cell
        return (
          <div
            className="x-popup"
            style={{
              position: "absolute",
              left: Math.max(0, Math.min(popup.cellX, maxLeft)),
              top: popupTop,
              pointerEvents: "auto",
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="x-popup-title">
              Fill X at position {popup.displayCol + 1}
            </div>

            {/* ── Closest sequence option — motif-breakdown style ── */}
            {popup.closest ? (
              <div className="x-option x-option-closest">
                <div className="x-option-header">
                  <span className="x-option-label">Closest sequence</span>
                  <div className="x-option-header-right">
                    <span
                      className="x-robustness-badge"
                      title="Weighted context match score (±5 residues, exponential distance weighting)"
                      style={(() => {
                        const c = robustnessToColor(popup.closest.robustness);
                        return { background: c.bg, borderColor: c.border };
                      })()}
                    >
                      {popup.closest.robustness}%
                    </span>
                    <span
                      className="x-popup-residue x-popup-residue-closest"
                      title={`Replace X with ${popup.closest.residue}`}
                    >
                      {popup.closest.residue}
                    </span>
                  </div>
                </div>

                {/* Sequence ID */}
                <div className="x-option-seqid" title={popup.closest.seqId}>
                  {popup.closest.seqId}
                </div>

                {/* Motif breakdown grid — mirrors the sidebar motif search style */}
                <div className="motif-breakdown x-motif-breakdown">
                  {/* Row: Target (X sequence) */}
                  <div className="motif-row">
                    <span className="motif-cell motif-cell-label">Query</span>
                    {popup.closest.positions.map((pos, i) => (
                      <span
                        key={i}
                        className={`motif-cell${pos.isXPos ? " x-motif-cell-xpos" : ""}`}
                        style={{ fontWeight: pos.isXPos ? 900 : 600 }}
                      >
                        {pos.targetLetter}
                      </span>
                    ))}
                  </div>
                  {/* Row: Closest sequence */}
                  <div className="motif-row">
                    <span className="motif-cell motif-cell-label">Closest</span>
                    {popup.closest.positions.map((pos, i) => (
                      <span
                        key={i}
                        className={`motif-cell${pos.isXPos ? " x-motif-cell-xpos x-motif-cell-fill" : ""}${pos.isMatch ? " x-motif-cell-match" : ""}`}
                        style={{ fontWeight: pos.isXPos ? 900 : 400 }}
                      >
                        {pos.closestLetter}
                      </span>
                    ))}
                  </div>
                  {/* Row: Match indicators */}
                  <div className="motif-row">
                    <span className="motif-cell motif-cell-label">Match</span>
                    {popup.closest.positions.map((pos, i) => (
                      <span
                        key={i}
                        className="motif-cell motif-cell-freq"
                        style={{
                          color: pos.isXPos ? "#bf360c" : pos.isMatch ? "#2e7d32" : "#bbb",
                          fontWeight: pos.isXPos ? 900 : 400,
                        }}
                      >
                        {pos.isXPos ? "↑" : pos.isMatch ? "│" : "·"}
                      </span>
                    ))}
                  </div>
                </div>

                <button
                  className="x-option-apply"
                  style={(() => {
                    const c = robustnessToColor(popup.closest.robustness);
                    return { background: c.bg, borderColor: c.border };
                  })()}
                  onClick={() => applyReplacement(popup.closest!.residue)}
                >
                  Replace X → {popup.closest.residue}
                </button>
              </div>
            ) : (
              <div className="x-popup-none">No close sequence found</div>
            )}

            {/* ── Consensus option ── */}
            {popup.consensusResidue ? (
              <div className="x-option x-option-consensus">
                <div className="x-option-header">
                  <span className="x-option-label">Consensus</span>
                  <span className="x-popup-residue x-popup-residue-consensus">
                    {popup.consensusResidue}
                  </span>
                </div>
                <button
                  className="x-option-apply x-option-apply-consensus"
                  onClick={() => applyReplacement(popup.consensusResidue!)}
                >
                  Replace X → {popup.consensusResidue}
                </button>
              </div>
            ) : (
              <div className="x-popup-none">No consensus available</div>
            )}

            <button className="x-popup-cancel" onClick={() => setPopup(null)}>
              Cancel
            </button>
          </div>
        );
      })()}
    </div>
  );
}
