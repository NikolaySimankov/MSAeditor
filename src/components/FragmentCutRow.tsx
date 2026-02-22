/**
 * FragmentCutRow
 *
 * A thin horizontally-virtualised row that sits between the consensus and
 * the positional-axis rows.  Click anywhere on it to place or remove a
 * "cut" (a vertical split that divides the MSA into named fragments).
 * Double-click on a fragment label to rename it inline.
 */
import "./FragmentCutRow.scss";
import React, { useCallback, useMemo, useState } from "react";
import {
  IControllerRole,
  IResponderRole,
  IVirtualizedHorizontalContents,
  ScrollbarOptions,
  VirtualizationStrategy,
} from "./virtualization/VirtualizationTypes";
import { VirtualizedHorizontalViewer } from "./virtualization/VirtualizedMatrixViewerHook";

export interface IFragment {
  name: string;
  /** 0-based, inclusive */
  startCol: number;
  /** 0-based, inclusive */
  endCol: number;
}

export interface IFragmentCutRowProps {
  numColumns: number;
  residueWidth: number;
  rowHeightPx: number;
  /** Column indices *after* which a cut is placed (0-based).
   *  E.g. cutPositions=[3] → fragment-0 = cols 0–3, fragment-1 = cols 4+ */
  cutPositions: number[];
  /** Names parallel to the derived fragment list. */
  fragmentNames: string[];
  horizontalVirtualization: IControllerRole | IResponderRole;
  onFragmentRenamed: (fragmentIdx: number, newName: string) => void;
}

export function FragmentCutRow(props: IFragmentCutRowProps) {
  const {
    numColumns,
    residueWidth,
    rowHeightPx,
    cutPositions,
    fragmentNames,
    horizontalVirtualization,
    onFragmentRenamed,
  } = props;

  const [editingIdx, setEditingIdx] = useState<number | null>(null);

  const totalWidth = numColumns * residueWidth;

  /* ── derived: sorted unique cuts ─────────────────────────────────────── */
  const sortedCuts = useMemo(
    () => [...new Set(cutPositions)].sort((a, b) => a - b),
    [cutPositions]
  );

  /* ── derived: fragment list ───────────────────────────────────────────── */
  const fragments: IFragment[] = useMemo(() => {
    const frags: IFragment[] = [];
    let start = 0;
    for (const cut of sortedCuts) {
      if (cut >= start && cut < numColumns - 1) {
        frags.push({
          name: fragmentNames[frags.length] ?? `Fragment ${frags.length + 1}`,
          startCol: start,
          endCol: cut,
        });
        start = cut + 1;
      }
    }
    frags.push({
      name: fragmentNames[frags.length] ?? `Fragment ${frags.length + 1}`,
      startCol: start,
      endCol: numColumns - 1,
    });
    return frags;
  }, [sortedCuts, numColumns, fragmentNames]);

  /* ── SVG element (pure visual – pointer-events: none) ────────────────── */
  const svgEl = useMemo(() => {
    const bgs = fragments.map((frag, idx) => (
      <rect
        key={`bg-${idx}`}
        x={frag.startCol * residueWidth}
        y={0}
        width={(frag.endCol - frag.startCol + 1) * residueWidth}
        height={rowHeightPx}
        className={`fcut-bg ${idx % 2 === 0 ? "fcut-bg-even" : "fcut-bg-odd"}`}
      />
    ));

    const cuts = sortedCuts.map((cut) => {
      const x = (cut + 1) * residueWidth;
      return (
        <g key={`cut-${cut}`}>
          <line x1={x} y1={0} x2={x} y2={rowHeightPx} className="fcut-line" />
          <text
            x={x}
            y={rowHeightPx / 2 + 5}
            textAnchor="middle"
            className="fcut-scissors"
          >
            ✂
          </text>
        </g>
      );
    });

    return (
      <svg
        className="fcut-svg"
        width={totalWidth}
        height={rowHeightPx}
      >
        {bgs}
        {cuts}
      </svg>
    );
  }, [
    fragments,
    sortedCuts,
    totalWidth,
    rowHeightPx,
    residueWidth,
  ]);

  /* ── HTML label overlays ───────────────────────────────────────────────
   *  Wrappers are pointer-events:none so clicks fall through to the row.
   *  Only the <input> (when editing) gets pointer-events:auto.
   */
  const labelEls = useMemo(
    () =>
      fragments.map((frag, idx) => {
        const left = frag.startCol * residueWidth;
        const width = (frag.endCol - frag.startCol + 1) * residueWidth;
        return (
          <div
            key={`label-${idx}`}
            className="fcut-label-wrapper"
            style={{ left, width, height: rowHeightPx, pointerEvents: "auto", cursor: "text" }}
            title={`Cols ${frag.startCol + 1}\u2013${frag.endCol + 1} \u2022 double-click to rename`}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setEditingIdx(idx);
            }}
          >
            {editingIdx === idx ? (
              <input
                className="fcut-name-input"
                style={{ pointerEvents: "auto" }}
                value={frag.name}
                onChange={(e) => onFragmentRenamed(idx, e.target.value)}
                onBlur={() => setEditingIdx(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "Escape")
                    setEditingIdx(null);
                }}
                autoFocus
              />
            ) : (
              <span className="fcut-name">
                {frag.name}
              </span>
            )}
          </div>
        );
      }),
    [fragments, residueWidth, rowHeightPx, editingIdx, onFragmentRenamed]
  );

  /* ── VirtualizedHorizontalViewer callback ────────────────────────────── */
  const getContent = useCallback(
    (_params: IVirtualizedHorizontalContents) => (
      <div
        className="fragment-cut-row-inner"
        style={{ position: "relative", width: totalWidth, height: rowHeightPx }}
      >
        {svgEl}
        {labelEls}
      </div>
    ),
    [svgEl, labelEls, totalWidth, rowHeightPx]
  );

  return (
    <VirtualizedHorizontalViewer
      horizontalParams={{
        ...horizontalVirtualization,
        scrollbar: ScrollbarOptions.NeverOn,
        virtualizationStrategy: VirtualizationStrategy.ShiftOnlyFullyRendered,
        hoverTracker: undefined,
      }}
      getContentForColumns={getContent}
    />
  );
}
