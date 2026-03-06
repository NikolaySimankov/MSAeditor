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
import { useSelector } from "react-redux";
import {
  IControllerRole,
  IResponderRole,
  IVirtualizedHorizontalContents,
  ScrollbarOptions,
  VirtualizationStrategy,
} from "./virtualization/VirtualizationTypes";
import { VirtualizedHorizontalViewer } from "./virtualization/VirtualizedMatrixViewerHook";

/** Sentinel key used for the final (rightmost) fragment in fragmentNames. */
export const FRAGMENT_END_KEY = "end";

export interface IFragment {
  name: string;
  /** 0-based, inclusive */
  startCol: number;
  /** 0-based, inclusive */
  endCol: number;
  /** Key used to look up / store this fragment's name. */
  cutKey: string;
}

export interface IFragmentCutRowProps {
  numColumns: number;
  residueWidth: number;
  rowHeightPx: number;
  /** Column indices *after* which a cut is placed (0-based).
   *  E.g. cutPositions=[3] → fragment-0 = cols 0–3, fragment-1 = cols 4+ */
  cutPositions: number[];
  /**
   * Names keyed by cut boundary: the cut-column number (as a string) for every
   * non-last fragment, and the string "end" for the final fragment.
   * This survives cut insertion/removal without index drift.
   */
  fragmentNames: Record<string, string>;
  horizontalVirtualization: IControllerRole | IResponderRole;
  onFragmentRenamed: (cutKey: string, newName: string) => void;
  /** Visual identity of this row — drives colour palette and border. */
  layerId?: "A" | "B";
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
    layerId = "A",
  } = props;

  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>("");

  const totalWidth = numColumns * residueWidth;

  // Track the horizontal scroll offset and visible container width from Redux
  // so we can keep fragment labels visible within whatever portion of the
  // fragment is currently on-screen.
  const virtId = horizontalVirtualization.virtualizationId;
  const worldOffset = useSelector(
    (state: any) => (state.virtualizations?.[virtId]?.worldOffsetPx ?? 0) as number
  );
  const containerSize = useSelector(
    (state: any) => (state.virtualizations?.[virtId]?.containerSizePx ?? totalWidth) as number
  );

  /* ── derived: sorted unique cuts ─────────────────────────────────────── */
  const sortedCuts = useMemo(
    () => [...new Set(cutPositions)].sort((a, b) => a - b),
    [cutPositions]
  );

  /* ── derived: fragment list ───────────────────────────────────────────── */
  const fragments: IFragment[] = useMemo(() => {
    const frags: IFragment[] = [];
    let start = 0;
    let fragNum = 1;
    for (const cut of sortedCuts) {
      if (cut >= start && cut < numColumns - 1) {
        const cutKey = String(cut);
        frags.push({
          cutKey,
          name: fragmentNames[cutKey] ?? `Fragment ${fragNum}`,
          startCol: start,
          endCol: cut,
        });
        start = cut + 1;
        fragNum++;
      }
    }
    frags.push({
      cutKey: FRAGMENT_END_KEY,
      name: fragmentNames[FRAGMENT_END_KEY] ?? `Fragment ${fragNum}`,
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
        className={`fcut-bg ${idx % 2 === 0 ? "fcut-bg-even" : "fcut-bg-odd"} fcut-layer-${layerId.toLowerCase()}`}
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
   *  Each wrapper spans the full fragment width (absolute coords).
   *  The inner label is re-centered on the *visible* sub-range of the
   *  fragment so the name stays on-screen while scrolling.
   */
  const labelEls = useMemo(
    () =>
      fragments.map((frag, idx) => {
        const fragLeft  = frag.startCol * residueWidth;
        const fragRight = (frag.endCol + 1) * residueWidth;
        const fragWidth = fragRight - fragLeft;

        // Visible sub-range of this fragment in content coordinates
        const visLeft  = Math.max(fragLeft,  worldOffset);
        const visRight = Math.min(fragRight, worldOffset + containerSize);

        // Center of the visible portion, expressed as an offset from fragLeft
        // Falls back to geometric center when the fragment is fully off-screen.
        const labelCenterInFrag =
          visRight > visLeft
            ? (visLeft + visRight) / 2 - fragLeft
            : fragWidth / 2;

        return (
          <div
            key={`label-${frag.cutKey}`}
            className="fcut-label-wrapper"
            style={{ left: fragLeft, width: fragWidth, height: rowHeightPx }}
            title={`Cols ${frag.startCol + 1}–${frag.endCol + 1} • double-click to rename`}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setEditingKey(frag.cutKey);
              setEditingName(frag.name);
            }}
          >
            {editingKey === frag.cutKey ? (
              <input
                className="fcut-name-input"
                style={{
                  position: "absolute",
                  left: labelCenterInFrag,
                  transform: "translateX(-50%)",
                  pointerEvents: "auto",
                }}
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                onBlur={() => {
                  onFragmentRenamed(frag.cutKey, editingName);
                  setEditingKey(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "Escape") {
                    onFragmentRenamed(frag.cutKey, editingName);
                    setEditingKey(null);
                  }
                }}
                autoFocus
              />
            ) : (
              <span
                className="fcut-name"
                style={{
                  position: "absolute",
                  left: labelCenterInFrag,
                  transform: "translateX(-50%)",
                }}
              >
                {frag.name}
              </span>
            )}
          </div>
        );
      }),
    [fragments, residueWidth, rowHeightPx, editingKey, editingName, worldOffset, containerSize]
  );

  /* ── VirtualizedHorizontalViewer callback ────────────────────────────── */
  const getContent = useCallback(
    (_params: IVirtualizedHorizontalContents) => (
      <div
        className={`fragment-cut-row-inner fcut-layer-${layerId.toLowerCase()}`}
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
