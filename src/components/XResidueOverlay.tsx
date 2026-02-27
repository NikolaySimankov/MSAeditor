/**
 * XResidueOverlay
 *
 * A transparent div layered exactly over the MSA viewport canvas.
 * Uses pointer-events:none by default so ALL normal interactions
 * (scrollbar hover, row selection clicks, text selection) pass through
 * to the MSA canvas unimpeded.
 *
 * Mouse tracking is done via document-level listeners so we never
 * intercept events. Only when the cursor is over an "X" residue do we:
 *   1. Show a pulsing highlight box + "Click to fill X" tooltip
 *   2. Enable pointer-events on just that cell hotspot div for the click
 *
 * Also renders bold black X labels on top of the canvas for every visible
 * X residue so they stand out clearly from other amino acids.
 *
 * Replacement options (shown in popup on click):
 *   - Amino acid from closest sequence (best ±5-residue motif match)
 *   - Consensus amino acid at that column
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alignment } from "../common/Alignment";
import { reduxStore } from "../redux/ReduxStore";
import "./XResidueOverlay.scss";

export interface IXResidueOverlayProps {
  alignment: Alignment;
  sortedSequences: string[];
  sortedOrigIndices: number[];
  residueWidth: number;
  residueHeight: number;
  xVirtId: string;
  yVirtId: string;
  onReplaceX: (origRowIdx: number, displayCol: number, newResidue: string) => void;
}

interface IXCell {
  cellX: number;
  cellY: number;
  displayRow: number;
  displayCol: number;
}

interface IPopupState extends IXCell {
  closestResidue: string | undefined;
  closestSeqId: string | undefined;
  consensusResidue: string | undefined;
}

function findClosestResidue(
  sequences: string[],
  targetRowIdx: number,
  col: number,
  alignment: Alignment
): { residue: string; seqId: string } | undefined {
  const WINDOW = 5;
  const seqLen = sequences[0]?.length ?? 0;
  const start = Math.max(0, col - WINDOW);
  const end = Math.min(seqLen - 1, col + WINDOW);

  const letters = alignment.getAllUpperAlphaLettersInAlignmentSorted();
  const plc = alignment.getPositionalLetterCounts(false, letters);
  const posTotals: number[] = [];
  const posLetterCounts: { [l: string]: number }[] = [];
  for (let p = start; p <= end; p++) {
    const lc = plc.get(p) ?? {};
    posLetterCounts[p] = lc;
    let t = 0;
    for (const k of Object.keys(lc)) t += lc[k];
    posTotals[p] = t;
  }

  const targetSeq = sequences[targetRowIdx];
  let bestScore = -1;
  let bestRowIdx = -1;

  for (let r = 0; r < sequences.length; r++) {
    if (r === targetRowIdx) continue;
    const seq = sequences[r];
    let score = 0;
    let valid = 0;
    for (let p = start; p <= end; p++) {
      if (p === col) continue;
      const tLetter = targetSeq[p]?.toUpperCase();
      const sLetter = seq[p]?.toUpperCase();
      if (!tLetter || tLetter === "-" || tLetter === "." || tLetter === "X") continue;
      if (!sLetter || sLetter === "-" || sLetter === ".") continue;
      const count = posLetterCounts[p]?.[tLetter] ?? 0;
      const total = posTotals[p] ?? 0;
      score += total > 0 ? count / total : 0;
      valid++;
    }
    const norm = valid > 0 ? score / valid : 0;
    if (norm > bestScore) { bestScore = norm; bestRowIdx = r; }
  }

  if (bestRowIdx === -1) return undefined;
  const residue = sequences[bestRowIdx][col]?.toUpperCase();
  if (!residue || residue === "-" || residue === "." || residue === "X") return undefined;

  const allSeqs = alignment.getSequences();
  const seqId =
    allSeqs[bestRowIdx]?.annotations?.["ID"] ??
    allSeqs[bestRowIdx]?.annotations?.["id"] ??
    `seq${bestRowIdx + 1}`;

  return { residue, seqId: String(seqId) };
}

export function XResidueOverlay(props: IXResidueOverlayProps) {
  const {
    alignment, sortedSequences, sortedOrigIndices,
    residueWidth, residueHeight, xVirtId, yVirtId, onReplaceX,
  } = props;

  const overlayRef = useRef<HTMLDivElement>(null);
  const [hoveredCell, setHoveredCell] = useState<IXCell | null>(null);
  const [popup, setPopup] = useState<IPopupState | null>(null);

  // Subscribe to Redux scroll state so X labels reposition on scroll
  const [scrollState, setScrollState] = useState({ scrollX: 0, scrollY: 0 });
  useEffect(() => {
    const sync = () => {
      const xVirt = reduxStore.getState().virtualizations[xVirtId];
      const yVirt = reduxStore.getState().virtualizations[yVirtId];
      const sx = xVirt?.worldOffsetPx ?? 0;
      const sy = yVirt?.worldOffsetPx ?? 0;
      setScrollState(prev =>
        prev.scrollX === sx && prev.scrollY === sy ? prev : { scrollX: sx, scrollY: sy }
      );
    };
    const unsub = reduxStore.subscribe(sync);
    sync(); // initialise immediately
    return unsub;
  }, [xVirtId, yVirtId]);

  const { scrollX, scrollY } = scrollState;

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
      if (displayCol < 0 || displayRow < 0) return null;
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

  // Document-level mouse tracker — does NOT intercept any events
  useEffect(() => {
    if (popup) return;
    const onMove = (e: MouseEvent) => {
      const cell = getCellFromClient(e.clientX, e.clientY);
      if (!cell) { setHoveredCell(null); return; }
      const r = sortedSequences[cell.displayRow]?.[cell.displayCol]?.toUpperCase();
      setHoveredCell(r === "X" ? cell : null);
    };
    const onLeave = () => setHoveredCell(null);
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseleave", onLeave);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseleave", onLeave);
    };
  }, [popup, getCellFromClient, sortedSequences]);

  const handleCellClick = useCallback(
    (e: React.MouseEvent, cell: IXCell) => {
      e.stopPropagation();
      const closest = findClosestResidue(sortedSequences, cell.displayRow, cell.displayCol, alignment);
      const cons = alignment.getConsensus().sequence[cell.displayCol]?.toUpperCase();
      const consensusResidue = cons && cons !== "-" && cons !== "." && cons !== "X" ? cons : undefined;
      setPopup({ ...cell, closestResidue: closest?.residue, closestSeqId: closest?.seqId, consensusResidue });
      setHoveredCell(null);
    },
    [sortedSequences, alignment]
  );

  // Close popup on outside click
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

  const applyReplacement = useCallback(
    (newResidue: string) => {
      if (!popup) return;
      onReplaceX(sortedOrigIndices[popup.displayRow], popup.displayCol, newResidue);
      setPopup(null);
    },
    [popup, sortedOrigIndices, onReplaceX]
  );

  // Visible X positions for bold label rendering
  const overlayEl = overlayRef.current;
  const viewW = overlayEl?.clientWidth ?? 0;
  const viewH = overlayEl?.clientHeight ?? 0;
  const seqLen = sortedSequences[0]?.length ?? 0;
  const numRows = sortedSequences.length;
  const firstVisCol = Math.max(0, Math.floor(scrollX / residueWidth));
  const lastVisCol  = Math.min(seqLen - 1, Math.ceil((scrollX + viewW) / residueWidth));
  const firstVisRow = Math.max(0, Math.floor(scrollY / residueHeight));
  const lastVisRow  = Math.min(numRows - 1, Math.ceil((scrollY + viewH) / residueHeight));

  const xLabels: { key: string; x: number; y: number }[] = [];
  for (let row = firstVisRow; row <= lastVisRow; row++) {
    const seq = sortedSequences[row];
    if (!seq) continue;
    for (let col = firstVisCol; col <= lastVisCol; col++) {
      if (seq[col]?.toUpperCase() === "X") {
        xLabels.push({
          key: `${row}-${col}`,
          x: col * residueWidth - scrollX,
          y: row * residueHeight - scrollY,
        });
      }
    }
  }

  return (
    <div
      ref={overlayRef}
      className="x-residue-overlay"
      style={{ position: "absolute", inset: 0, zIndex: 10, pointerEvents: "none" }}
    >
      {/* Bold X labels — always visible, pointer-events:none */}
      {xLabels.map(({ key, x, y }) => (
        <div
          key={key}
          className="x-bold-label"
          style={{ position: "absolute", left: x, top: y, width: residueWidth, height: residueHeight }}
        >
          X
        </div>
      ))}

      {/* Hover highlight cell — pointer-events:auto only on this cell */}
      {hoveredCell && !popup && (
        <div
          className="x-hover-highlight"
          style={{
            position: "absolute",
            left: hoveredCell.cellX,
            top: hoveredCell.cellY,
            width: residueWidth,
            height: residueHeight,
            pointerEvents: "auto",
            cursor: "pointer",
          }}
          onClick={(e) => handleCellClick(e, hoveredCell)}
        >
          <div className="x-hover-tooltip">Click to fill X</div>
        </div>
      )}

      {/* Replacement popup — pointer-events:auto */}
      {popup && (() => {
        const maxLeft = (overlayEl?.clientWidth ?? 400) - 224;
        return (
          <div
            className="x-popup"
            style={{
              position: "absolute",
              left: Math.min(popup.cellX, maxLeft),
              top: popup.cellY + residueHeight + 4,
              pointerEvents: "auto",
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="x-popup-title">Replace X at col {popup.displayCol + 1}</div>

            {popup.closestResidue ? (
              <button
                className="x-popup-btn x-popup-btn-closest"
                onClick={() => applyReplacement(popup.closestResidue!)}
                title={`From closest sequence: ${popup.closestSeqId}`}
              >
                <span className="x-popup-residue">{popup.closestResidue}</span>
                <span className="x-popup-label">
                  from closest seq{popup.closestSeqId ? ` (${popup.closestSeqId})` : ""}
                </span>
              </button>
            ) : (
              <div className="x-popup-none">No close sequence available</div>
            )}

            {popup.consensusResidue ? (
              <button
                className="x-popup-btn x-popup-btn-consensus"
                onClick={() => applyReplacement(popup.consensusResidue!)}
              >
                <span className="x-popup-residue">{popup.consensusResidue}</span>
                <span className="x-popup-label">from consensus</span>
              </button>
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
