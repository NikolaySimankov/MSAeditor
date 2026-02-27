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

export interface IXResidueOverlayProps {
  alignment: Alignment;
  /** Pre-sorted sequence strings (same order as on screen). */
  sortedSequences: string[];
  /** Original-alignment row index for each sorted display row. */
  sortedOrigIndices: number[];
  /** Cell dimensions in pixels — must match the canvas rendering. */
  residueWidth: number;
  residueHeight: number;
  /** Redux virtualization IDs for scroll offset. */
  xVirtId: string;
  yVirtId: string;
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface IXCell {
  cellX: number; // px relative to overlay top-left (viewport coords)
  cellY: number;
  displayRow: number;
  displayCol: number;
}

interface IMotifPosition {
  /** Residue from the TARGET sequence at this column (may be gap/X). */
  targetLetter: string;
  /** Residue from the CLOSEST sequence at this column. */
  closestLetter: string;
  /** True when both are the same non-gap, non-X letter. */
  isMatch: boolean;
  /** True when this is the X position being filled. */
  isXPos: boolean;
}

interface IClosestResult {
  /** The residue the closest sequence has at the X column. */
  residue: string;
  /** Per-position data for each column in [col-5 … col+5]. */
  positions: IMotifPosition[];
  /** Index within `positions` for the X being filled. */
  xPosInWindow: number;
  seqId: string;
}

interface IPopupState extends IXCell {
  closest: IClosestResult | undefined;
  consensusResidue: string | undefined;
}

/** Replacement applied by the user, stored locally so the canvas never re-renders. */
interface IReplacement {
  displayRow: number;
  displayCol: number;
  residue: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Find the closest sequence to the target row at `col` using a ±5 context window.
 * Scores by counting exact letter matches in the window (excluding the X position).
 * Returns per-position breakdown for the popup display.
 */
function findClosestSequence(
  sequences: string[],
  targetRowIdx: number,
  col: number,
  alignment: Alignment
): IClosestResult | undefined {
  const WINDOW = 5;
  const seqLen = sequences[0]?.length ?? 0;
  const winStart = Math.max(0, col - WINDOW);
  const winEnd   = Math.min(seqLen - 1, col + WINDOW);

  const targetSeq = sequences[targetRowIdx];
  let bestScore  = -1;
  let bestRowIdx = -1;

  for (let r = 0; r < sequences.length; r++) {
    if (r === targetRowIdx) continue;
    const seq = sequences[r];
    let matches = 0;
    for (let p = winStart; p <= winEnd; p++) {
      if (p === col) continue;
      const tL = targetSeq[p]?.toUpperCase();
      const sL = seq[p]?.toUpperCase();
      if (!tL || tL === "-" || tL === "." || tL === "X") continue;
      if (!sL || sL === "-" || sL === ".") continue;
      if (tL === sL) matches++;
    }
    if (matches > bestScore) { bestScore = matches; bestRowIdx = r; }
  }

  if (bestRowIdx === -1) return undefined;
  const bestSeq = sequences[bestRowIdx];
  const residue = bestSeq[col]?.toUpperCase();
  if (!residue || residue === "-" || residue === "." || residue === "X") return undefined;

  // Build per-position breakdown
  const positions: IMotifPosition[] = [];
  for (let p = winStart; p <= winEnd; p++) {
    const tL = targetSeq[p]?.toUpperCase() ?? "-";
    const sL = bestSeq[p]?.toUpperCase()  ?? "-";
    const isXPos = p === col;
    const isMatch = !isXPos && tL !== "-" && tL !== "." && tL !== "X"
                    && sL !== "-" && sL !== "." && tL === sL;
    positions.push({ targetLetter: tL, closestLetter: sL, isMatch, isXPos });
  }
  const xPosInWindow = col - winStart;

  const allSeqs = alignment.getSequences();
  const seqObj  = allSeqs[bestRowIdx];
  const seqId   =
    (seqObj?.annotations?.[DEFAULT_ANNOTATION_FIELDS.ID] as string | undefined) ??
    (seqObj?.annotations?.[DEFAULT_ANNOTATION_FIELDS.ACTUAL_ID] as string | undefined) ??
    `seq${bestRowIdx + 1}`;

  return { residue, positions, xPosInWindow, seqId };
}

// ─── Component ────────────────────────────────────────────────────────────────

export function XResidueOverlay(props: IXResidueOverlayProps) {
  const {
    alignment, sortedSequences, sortedOrigIndices,
    residueWidth, residueHeight, xVirtId, yVirtId,
  } = props;

  const overlayRef = useRef<HTMLDivElement>(null);

  // Local replacement state — no parent dispatch, canvas never re-renders
  const [replacements, setReplacements] = useState<IReplacement[]>([]);
  const [hoveredCell, setHoveredCell]   = useState<IXCell | null>(null);
  const [popup, setPopup]               = useState<IPopupState | null>(null);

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

  // ── Reset replacements when alignment changes (new file loaded) ────────────
  useEffect(() => { setReplacements([]); }, [alignment]);

  // ── Cell coords from client position ──────────────────────────────────────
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
  const isUnresolvedX = useCallback(
    (displayRow: number, displayCol: number): boolean => {
      const raw = sortedSequences[displayRow]?.[displayCol]?.toUpperCase();
      if (raw !== "X") return false;
      // Check if the user already replaced it locally
      return !replacements.some(r => r.displayRow === displayRow && r.displayCol === displayCol);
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
  const handleCellClick = useCallback(
    (e: React.MouseEvent, cell: IXCell) => {
      e.stopPropagation();
      const closest = findClosestSequence(sortedSequences, cell.displayRow, cell.displayCol, alignment);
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
  const applyReplacement = useCallback(
    (residue: string) => {
      if (!popup) return;
      setReplacements(prev => {
        // Remove any existing replacement for this cell, then add new one
        const filtered = prev.filter(r => !(r.displayRow === popup.displayRow && r.displayCol === popup.displayCol));
        return [...filtered, { displayRow: popup.displayRow, displayCol: popup.displayCol, residue }];
      });
      setPopup(null);
    },
    [popup]
  );

  // ── Compute visible cell ranges for label rendering ───────────────────────
  const overlayEl = overlayRef.current;
  const viewW   = overlayEl?.clientWidth  ?? 0;
  const viewH   = overlayEl?.clientHeight ?? 0;
  const seqLen  = sortedSequences[0]?.length ?? 0;
  const numRows = sortedSequences.length;

  const firstVisCol = Math.max(0, Math.floor(scrollX / residueWidth));
  const lastVisCol  = Math.min(seqLen  - 1, Math.ceil((scrollX + viewW) / residueWidth));
  const firstVisRow = Math.max(0, Math.floor(scrollY / residueHeight));
  const lastVisRow  = Math.min(numRows - 1, Math.ceil((scrollY + viewH) / residueHeight));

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
            top:  r.displayRow * residueHeight - scrollY,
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
        return (
          <div
            className="x-popup"
            style={{
              position: "absolute",
              left: Math.max(0, Math.min(popup.cellX, maxLeft)),
              top: popup.cellY + residueHeight + 6,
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
                  <span
                    className="x-popup-residue x-popup-residue-closest"
                    title={`Replace X with ${popup.closest.residue}`}
                  >
                    {popup.closest.residue}
                  </span>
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
