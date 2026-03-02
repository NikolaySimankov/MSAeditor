import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Provider } from "react-redux";
import { PositionalAxis } from "./PositionalAxisHook";
import {
  SequenceLogo,
  ISequenceLogoProps,
  LogoType,
} from "./SequenceLogoHook";

import { Alignment } from "../common/Alignment";
import { DEFAULT_ANNOTATION_FIELDS } from "../common/Annotations";
import { SequenceSorter, SequenceSorterInstance } from "../common/AlignmentSorter";
import { reduxStore } from "../redux/ReduxStore";
import {
  AlignmentTypes,
  AminoAcidAlignmentTypeInstance,
  AminoAcidColorSchemes,
  AminoacidColorSchemeInstance,
  PositionsToStyle,
  PositionsToStyleInstance,
  ResidueColoring,
  ResidueColoringInstance
} from "../common/MolecularStyles";
import { generateUUIDv4 } from "../common/Utils";
import { getAlignmentFontDetails } from "../common/FontUtils";
import {
  IPositionalBarplotProps,
  PositionalBarplot,
  PreconfiguredPositionalBarplots
} from "./PositionalBarplotHook";
import { ScrollbarOptions } from "./virtualization/VirtualizationTypes";
import {
  IControllerRole,
  IResponderRole,
  VirtualizationRole
} from "./virtualization/VirtualizationTypes";
import {
  AlignmentViewerLayout,
  IAdjustableHeight,
  IAdjustableWidth,
  IFixedHeight,
  IFixedWidth,
  IMetadataContentAndHeight
} from "./layout/AlignmentViewerLayoutHook";
import { ISearchMatchDetails, SequenceSearch } from "./search/SequenceSearchHook";
import { useListenForSearchKeypresses } from "./search/SearchKeysListenerHook";
import { MSABlocksAndLetters } from "./msa-blocks-and-letters/MSABlocksAndLetters";
import { getCachedCanvasGenerators } from "./msa-blocks-and-letters/MSABlockGenerator";
import { AlignmentSpreadsheet, IAlignmentSpreadsheetProps } from "./alignment-metadata/AlignmentSpreadsheetHook";
import { FragmentCutRow } from "./FragmentCutRow";
import { XResidueOverlay, IReplacement, isInXXXXRun } from "./XResidueOverlay";
import { setWorldOffset } from "../redux/VirtualizationReducers";


//
// TYPES / INTERFACES
//
export type IAlignmentViewerProps = {
  alignment: Alignment;
  alignmentType?: AminoAcidAlignmentTypeInstance;
  highlightPositionalMatches?: ISearchMatchDetails;
  highlightColumnRange?: { startCol: number; endCol: number };
  highlightRows?: number[];
  triggerShowSearch?: React.MutableRefObject<(() => void) | undefined>;
  mainViewportVisibleChanged?: (props: {
    seqIdxStart: number,
    seqIdxEnd: number,
    posIdxStart: number,
    posIdxEnd: number
  }) => void;

  /* Fragment cutting — Layer A (primary row) */
  cutPositions?: number[];
  /**
   * Names keyed by cut boundary (cut-column string) or "end" for the last
   * fragment. See FragmentCutRow.FRAGMENT_END_KEY.
   */
  fragmentNames?: Record<string, string>;
  onCutToggle?: (afterCol: number) => void;
  onFragmentRenamed?: (cutKey: string, newName: string) => void;

  /* Fragment cutting — Layer B (secondary overlapping row) */
  cutPositionsB?: number[];
  fragmentNamesB?: Record<string, string>;
  onCutToggleB?: (afterCol: number) => void;
  onFragmentRenamedB?: (cutKey: string, newName: string) => void;

  /** Which layer is currently active (drives cursor on the click overlay). */
  activeLayer?: "A" | "B";

  /* Row interaction on index column */
  onRowClick?: (seqIdx: number) => void;
  onRowShiftClick?: (seqIdx: number) => void;
  onRowDoubleClick?: (seqIdx: number) => void;

  /* Text selection in MSA → motif search */
  onTextSelected?: (text: string) => void;

  /** When true, show %Identity and ID annotation columns alongside the index. */
  showDetailAnnotations?: boolean;

  /** Called whenever the user fills (or un-fills) an X residue. Lifted so
   *  App.tsx can include the replacements in save/export operations. */
  /** Current X replacements from undo/redo history (App.tsx). Synced into internal state. */
  xReplacements?: IReplacement[];
  onXReplacementsChange?: (replacements: IReplacement[]) => void;
} & Partial<Readonly<typeof defaultProps>>;


export type IBarplotExposedProps = Pick<
  IPositionalBarplotProps,
  "svgId" | "dataSeriesSet" | "tooltipPlacement" //TODO remove height prop
>;


//
// DEFAULT PROPS
//
const defaultProps = {
  positionsToStyle: PositionsToStyle.ALL as PositionsToStyleInstance,
  residueColoring: ResidueColoring.LIGHT as ResidueColoringInstance,

  disableSearch: false,
  disableSearchKeyboardShortcut: false,
  canvasGenerators: getCachedCanvasGenerators("primary"),

  zoomLevel: 13 as number,
  sortBy: SequenceSorter.INPUT as SequenceSorterInstance,
  aaColorScheme: AminoAcidColorSchemes.list[0] as AminoacidColorSchemeInstance,

  showAnnotations: true as boolean,
  showConsensus: true as boolean,
  showFragmentCutRow: true as boolean,
  showLogo: true as boolean,
  showQuery: true as boolean,
  showRuler: true as boolean,

  metadataSizing: {
    type: "adjustable-width",
    startingWidth: 350,
    minWidth: 50,
    maxWidth: 800
  } as IAdjustableWidth | IFixedWidth,

  barplotSizing: {
    //type: "fixed-height",
    //height: 75
    type: "adjustable-height",
    startingHeight: 60,
    minHeight: 25,
    maxHeight: 200
  } as IFixedHeight | IAdjustableHeight,

  logoSizing: {
    //type: "fixed-height",
    //height: 150
    type: "adjustable-height",
    startingHeight: 100,
    minHeight: 50,
    maxHeight: 300
  } as IFixedHeight | IAdjustableHeight,

  logoOptions: {
    logoType: LogoType.LETTERS
  } as Pick<
    ISequenceLogoProps,
    "svgId" | "tooltipPlacement" | "logoType"
  >,

  //array of individual barplots. Each barplot can contain multiple
  //dataseries. Note that more than 2 dataseries in a single plot
  //is difficult to understand and more than 3 is pretty much impossible
  barplots: [
    {
      svgId: `shannon-entropy-plus-gaps-${generateUUIDv4()}`,
      dataSeriesSet: [
        PreconfiguredPositionalBarplots.ShannonEntropy,
        PreconfiguredPositionalBarplots.Gaps,
      ],
      tooltipPlacement: undefined
    },
  ] as IBarplotExposedProps[],
};


/**
 * Main react hook for generating the entire alignment viewer visualization.
 * @param props 
 * @returns 
 */
export function AlignmentViewer(props: IAlignmentViewerProps) {
  const {
    canvasGenerators,
    highlightPositionalMatches,
    highlightColumnRange,
    highlightRows,

    alignment,
    aaColorScheme,
    barplots,
    logoOptions,

    disableSearch,
    disableSearchKeyboardShortcut,
    triggerShowSearch,

    mainViewportVisibleChanged,
    metadataSizing,
    logoSizing,
    barplotSizing,
    positionsToStyle,
    residueColoring,
    showAnnotations,
    showConsensus,
    showFragmentCutRow,
    showLogo,
    showQuery,
    showRuler,
    zoomLevel,
  } = {
    ...defaultProps,
    ...props
  };

  const {
    cutPositions = [] as number[],
    fragmentNames = {} as Record<string, string>,
    onCutToggle,
    onFragmentRenamed,
    cutPositionsB = [] as number[],
    fragmentNamesB = {} as Record<string, string>,
    onCutToggleB,
    onFragmentRenamedB,
    xReplacements: xReplacementsProp,
    onXReplacementsChange,
    activeLayer = "A" as "A" | "B",
    onRowClick,
    onRowShiftClick,
    onRowDoubleClick,
    onTextSelected,
    showDetailAnnotations = true,
  } = props;

  const {
    alignmentType = alignment.getPredictedType()
  } = props;

  //error check sort is valid for the alignment type
  //if not, reset.
  let { sortBy } = {
    ...defaultProps,
    ...props
  }
  if (!SequenceSorter.list.includes(sortBy)) {
    console.error(
      `Misconfiguration - invalid sortBy (${sortBy.description}) passed to AlignmentViewer. Setting to input sort order.`
    );
    sortBy = SequenceSorter.INPUT;
  }

  const fontSize = zoomLevel;
  const annotationFontSize = zoomLevel + 3;
  const monoFontSize = getAlignmentFontDetails(fontSize, true);
  const defaultFontSize = getAlignmentFontDetails(fontSize, false);

  const residueWidth = monoFontSize.width;
  const residueHeight = monoFontSize.height > defaultFontSize.height
    ? monoFontSize.height
    : defaultFontSize.height;
  const singleLineHeight = residueHeight;


  //
  // search - listen for key events
  //
  const [showSearch, setShowSearch] = useState<boolean>(false);
  const showSearchFn = useCallback(() => {
    setShowSearch(true);
  }, [])
  useEffect(() => {
    if (triggerShowSearch) {
      triggerShowSearch.current = showSearchFn;
    }
  }, [showSearchFn, triggerShowSearch]);

  useListenForSearchKeypresses({
    disableSearch: disableSearchKeyboardShortcut,
    searchDialogRequested: showSearchFn
  });

  //
  //virtualization 
  //

  //load virtualization states from redux - there are 4 virtualizations
  const alignmentUUID = alignment.getUUID();

  //primary x-axis virtualization - main viewport, logo, positional axis, logo, barplots
  const [
    xViewportResponderVirtualization,
    xViewportControllerVirtualization,
  ]: [IResponderRole, IControllerRole] = useMemo(() => {
    const responder = {
      virtualizationId: `x_viewport_virtualization_${alignmentUUID}`,
      role: VirtualizationRole.Responder
    } as IResponderRole;

    return [responder, {
      ...responder,
      role: VirtualizationRole.Controller,
      cellCount: alignment.getSequenceLength(),
      cellSizePx: residueWidth
    } as IControllerRole]
  }, [alignment, alignmentUUID, residueWidth]);

  //primary y-axis virtualization - main viewport, logo, positional axis, logo, barplots
  const [
    yViewportResponderVirtualization,
    yViewportControllerVirtualization,
  ]: [IResponderRole, IControllerRole] = useMemo(() => {
    const responder = {
      virtualizationId: `y_viewport_virtualization_${alignmentUUID}`,
      role: VirtualizationRole.Responder
    } as IResponderRole;

    return [responder, {
      ...responder,
      role: VirtualizationRole.Controller,
      cellCount: alignment.getSequenceCount(),
      cellSizePx: residueHeight
    } as IControllerRole]
  }, [alignment, alignmentUUID, residueHeight]);

  //
  // state
  //
  const [
    mouseHoveringHorizontalContent,
    setMouseHoveringHorizontalContent
  ] = useState<boolean>(false);
  const [
    mouseHoveringVerticalContent,
    setMouseHoveringVerticalContent
  ] = useState<boolean>(false);


  //hover events
  const handleMouseHoveringHoriz = useCallback(() => {
    setMouseHoveringHorizontalContent(true);
  }, []);
  const handleMouseStoppedHoveringHoriz = useCallback(() => {
    setMouseHoveringHorizontalContent(false);
  }, []);
  const handleMouseHoveringVert = useCallback(() => {
    setMouseHoveringVerticalContent(true);
  }, []);
  const handleMouseStoppedHoveringVert = useCallback(() => {
    setMouseHoveringVerticalContent(false);
  }, []);

  //
  // cache
  //
  const sequences = useMemo(() => {
    return alignment.getSequences(
      sortBy ? sortBy : defaultProps.sortBy
    )
      .map((iseq) => iseq.sequence)
  }, [alignment, sortBy]);

  // Original-row-index for each sorted display row (from __origRowIdx__ annotation,
  // falls back to sequential index when no rows have been excluded).
  const sortedOrigIndices = useMemo(() => {
    return alignment.getSequences(sortBy ? sortBy : defaultProps.sortBy)
      .map((seq, idx) => {
        const orig = seq.annotations["__origRowIdx__"];
        return typeof orig === "number" ? orig : idx;
      });
  }, [alignment, sortBy]);

  const sequenceAnnotations = useMemo(() => {
    return alignment.getSequences(
      sortBy ? sortBy : defaultProps.sortBy
    )
      .map((iseq) => iseq.annotations)
  }, [alignment, sortBy]);

  // ── X-residue replacement state ──────────────────────────────────────────────
  // Source of truth is App.tsx (undo/redo reducer). Internal state mirrors it
  // so the overlay and spreadsheet column re-render on every change incl. undo.
  const [xReplacements, setXReplacements] = useState<IReplacement[]>(
    xReplacementsProp ?? []
  );
  useEffect(() => {
    setXReplacements(xReplacementsProp ?? []);
  }, [xReplacementsProp]);

  const handleXReplacementsChange = useCallback((next: IReplacement[]) => {
    setXReplacements(next);
    onXReplacementsChange?.(next);
  }, [onXReplacementsChange]);

  // Scroll the MSA horizontally to centre on a given display column
  const scrollToDisplayCol = useCallback((displayCol: number) => {
    const virtId = `x_viewport_virtualization_${alignmentUUID}`;
    const virtState = reduxStore.getState().virtualizations[virtId];
    if (!virtState) return;
    const midPx = (displayCol + 0.5) * virtState.cellSizePx;
    const targetOffset = midPx - virtState.containerSizePx / 2;
    reduxStore.dispatch(setWorldOffset({
      virtualizationId: virtId,
      worldOffsetPx: Math.max(0, targetOffset),
    }));
  }, [alignmentUUID]);

  //
  // renders
  //

  //general event listeners
  const attachEventHorizListeners = useCallback((props: {
    content: React.JSX.Element,
    horizContent?: boolean,
    vertContent?: boolean,
    className?: string,
    positionRelative?: boolean,
  }) => {
    return (
      <div
        className={props.className}
        style={props.positionRelative ? { position: "relative", width: "100%", height: "100%" } : undefined}
        onMouseEnter={() => {
          if (props.horizContent) handleMouseHoveringHoriz();
          if (props.vertContent) handleMouseHoveringVert();
        }}
        onMouseLeave={() => {
          if (props.horizContent) handleMouseStoppedHoveringHoriz();
          if (props.vertContent) handleMouseStoppedHoveringVert();
        }}>
        {props.content}
      </div>
    );
  }, [
    handleMouseHoveringHoriz,
    handleMouseHoveringVert,
    handleMouseStoppedHoveringHoriz,
    handleMouseStoppedHoveringVert
  ]);

  //logos – click on the logo row to toggle a fragment cut on the active layer
  const handleLogoClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const handler = activeLayer === "B" ? onCutToggleB : onCutToggle;
      if (!handler) return;
      // Get the current horizontal scroll offset from Redux
      const virtId = `x_viewport_virtualization_${alignmentUUID}`;
      const virtState = reduxStore.getState().virtualizations[virtId];
      const scrollOffsetPx = virtState?.worldOffsetPx ?? 0;

      const rect = e.currentTarget.getBoundingClientRect();
      const xInContainer = e.clientX - rect.left;
      const col = Math.floor((xInContainer + scrollOffsetPx) / residueWidth);
      const afterCol = Math.min(Math.max(0, col), alignment.getSequenceLength() - 2);
      handler(afterCol);
    },
    [activeLayer, onCutToggle, onCutToggleB, residueWidth, alignment, alignmentUUID]
  );

  const renderedSequenceLogo = useMemo(() => {
    return attachEventHorizListeners({
      horizContent: true,
      content: (
        <div
          onClick={handleLogoClick}
          style={{ cursor: onCutToggle ? "crosshair" : undefined }}
        >
          <SequenceLogo
            svgId={logoOptions.svgId}
            alignment={alignment}
            alignmentType={alignmentType}
            aaColorScheme={aaColorScheme}
            positionsToStyle={positionsToStyle}
            glyphWidth={residueWidth}
            logoType={logoOptions.logoType}
            tooltipPlacement={logoOptions.tooltipPlacement}
            horizontalVirtualization={xViewportResponderVirtualization}
          />
        </div>
      )
    });
  }, [
    alignment,
    logoOptions,
    positionsToStyle,
    residueWidth,
    xViewportResponderVirtualization,
    alignmentType,
    aaColorScheme,
    attachEventHorizListeners,
    handleLogoClick,
    onCutToggle,
  ]);

  //barplots
  const renderBarplot = useCallback((
    barplotProps: IBarplotExposedProps
  ) => {
    return attachEventHorizListeners({
      horizContent: true,
      content: (
        <PositionalBarplot
          svgId={barplotProps.svgId}
          alignment={alignment}
          searchDetails={highlightPositionalMatches}
          tooltipPlacement={barplotProps.tooltipPlacement}
          dataSeriesSet={barplotProps.dataSeriesSet}
          positionWidth={residueWidth}
          horizontalVirtualization={xViewportResponderVirtualization}
        ></PositionalBarplot>
      )
    });
  }, [
    alignment,
    attachEventHorizListeners,
    highlightPositionalMatches,
    residueWidth,
    xViewportResponderVirtualization,
  ]);

  //positionaxis
  const renderedPositionAxis = useMemo(() => {
    return attachEventHorizListeners({
      horizContent: true,
      className: "position-box",
      content: (
        <PositionalAxis
          alignmentUUID={alignment.getUUID()}
          horizVirtualization={xViewportResponderVirtualization}
          positions={[...Array(alignment.getSequenceLength()).keys()]}
          fontSize={fontSize}
          residueWidth={residueWidth}
        />
      ),
    })
  }, [
    attachEventHorizListeners,
    alignment,
    fontSize,
    residueWidth,
    xViewportResponderVirtualization
  ]);

  //helper as we use this for both query and consensus
  const renderSingleSequence = useCallback((
    sequenceType: "consensus" | "query"
  ) => {
    return attachEventHorizListeners({
      horizContent: true,
      content: (
        <MSABlocksAndLetters
          canvasGenerator={
            sequenceType === "consensus"
              ? canvasGenerators.consensusApp
              : canvasGenerators.queryApp
          }
          sequenceSet={sequenceType}

          alignment={alignment}
          sortBy={sortBy}
          horizVirtualization={xViewportResponderVirtualization}
          vertVirtualization={"None"}
          highlightPositionalMatches={highlightPositionalMatches}
          highlightColumnRange={highlightColumnRange}
          alignmentType={alignmentType}
          aaColorScheme={aaColorScheme}
          positionsToStyle={positionsToStyle}
          residueColoring={residueColoring}
          fontSize={fontSize}
          residueHeight={residueHeight}
          residueWidth={residueWidth}
          horizontalScrollbar={ScrollbarOptions.NeverOn}
        />
      )
    });
  }, [
    alignment,
    attachEventHorizListeners,
    canvasGenerators.consensusApp,
    canvasGenerators.queryApp,
    sortBy,
    fontSize,
    highlightPositionalMatches,
    highlightColumnRange,
    positionsToStyle,
    residueColoring,
    residueHeight,
    residueWidth,
    alignmentType,
    aaColorScheme,
    xViewportResponderVirtualization
  ]);

  //consensus
  const renderedConsensusSeq: IMetadataContentAndHeight | undefined = useMemo(() => {
    return !showConsensus ? undefined : {
      metadata: "Consensus",
      content: renderSingleSequence("consensus"),
      heightPx: singleLineHeight
    };
  }, [
    renderSingleSequence,
    showConsensus,
    singleLineHeight
  ]);

  //query
  const renderedQuerySeq: IMetadataContentAndHeight | undefined = useMemo(() => {
    return !showQuery ? undefined : {
      metadata: "Query",
      content: renderSingleSequence("query"),
      heightPx: singleLineHeight
    }
  }, [
    renderSingleSequence,
    showQuery,
    singleLineHeight
  ]);

  //fragment cut row(s) — Layer A and optional Layer B, stacked vertically
  const cutRowHeightPx = Math.max(singleLineHeight, 20) * 2;
  const hasCutRows = showFragmentCutRow && (!!onCutToggle || !!onCutToggleB) && (!!onFragmentRenamed || !!onFragmentRenamedB);
  const renderedFragmentCutRow: IMetadataContentAndHeight | undefined = useMemo(() => {
    if (!hasCutRows) return undefined;

    const rowA = (onCutToggle && onFragmentRenamed) ? (
      <FragmentCutRow
        numColumns={alignment.getSequenceLength()}
        residueWidth={residueWidth}
        rowHeightPx={cutRowHeightPx}
        cutPositions={cutPositions}
        fragmentNames={fragmentNames}
        horizontalVirtualization={xViewportResponderVirtualization}
        onFragmentRenamed={onFragmentRenamed}
        layerId="A"
      />
    ) : null;

    const rowB = (onCutToggleB && onFragmentRenamedB) ? (
      <FragmentCutRow
        numColumns={alignment.getSequenceLength()}
        residueWidth={residueWidth}
        rowHeightPx={cutRowHeightPx}
        cutPositions={cutPositionsB}
        fragmentNames={fragmentNamesB}
        horizontalVirtualization={xViewportResponderVirtualization}
        onFragmentRenamed={onFragmentRenamedB}
        layerId="B"
      />
    ) : null;

    const totalRows = (rowA ? 1 : 0) + (rowB ? 1 : 0);
    return {
      metadata: totalRows > 1 ? "Cuts\nA / B" : "Cuts",
      content: (
        <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
          {rowA && (
            <div style={{
              position: "relative",
              height: cutRowHeightPx,
              minHeight: cutRowHeightPx,
              flexShrink: 0,
              overflow: "hidden",
            }}>
              {rowA}
            </div>
          )}
          {rowB && (
            <div style={{
              position: "relative",
              height: cutRowHeightPx,
              minHeight: cutRowHeightPx,
              flexShrink: 0,
              overflow: "hidden",
            }}>
              {rowB}
            </div>
          )}
        </div>
      ),
      heightPx: cutRowHeightPx * totalRows,
    };
  }, [
    hasCutRows,
    alignment,
    residueWidth,
    cutRowHeightPx,
    cutPositions,
    fragmentNames,
    cutPositionsB,
    fragmentNamesB,
    xViewportResponderVirtualization,
    onCutToggle,
    onFragmentRenamed,
    onCutToggleB,
    onFragmentRenamedB,
  ]);

  const closeSearch = useCallback(() => {
    setShowSearch(false);
  }, []);

  // Right-click handler: when user selects text in the MSA and right-clicks,
  // forward the cleaned selection as a motif search query.
  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    if (!onTextSelected) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const raw = sel.toString();
    // Strip gaps, whitespace, non-alpha characters
    const cleaned = raw.replace(/[-.\.\s\d\n\r]/g, "").replace(/[^A-Za-z]/g, "");
    if (cleaned.length >= 2) {
      e.preventDefault();
      onTextSelected(cleaned);
    }
  }, [onTextSelected]);

  //dummy data
  const spreadsheetData = useMemo(() => {
    // Compute %identity for each sequence using positional letter frequencies
    // (same approach as motif search: avg freq of residue at each column)
    const seqLen = alignment.getSequenceLength();
    const lettersSorted = alignment.getAllUpperAlphaLettersInAlignmentSorted();
    const plc = alignment.getPositionalLetterCounts(false, lettersSorted);
    const posTotals: number[] = new Array(seqLen);
    const posLetterCounts: { [letter: string]: number }[] = new Array(seqLen);
    for (let p = 0; p < seqLen; p++) {
      const lc = plc.get(p) ?? {};
      posLetterCounts[p] = lc;
      let total = 0;
      for (const k of Object.keys(lc)) total += lc[k];
      posTotals[p] = total;
    }

    const seqs = alignment.getSequences(sortBy);
    const identities = seqs.map(seq => {
      let scoreSum = 0;
      let validCols = 0;
      for (let p = 0; p < seqLen; p++) {
        const letter = seq.sequence[p]?.toUpperCase();
        if (!letter || letter === '-' || letter === '.') continue;
        const count = posLetterCounts[p][letter] ?? 0;
        const freq = posTotals[p] > 0 ? count / posTotals[p] : 0;
        scoreSum += freq;
        validCols++;
      }
      return validCols > 0 ? scoreSum / validCols : 0;
    });

    const handleCellClick = (rowIdx: number, e: React.MouseEvent) => {
      e.stopPropagation();
      if (e.shiftKey && onRowShiftClick) {
        onRowShiftClick(rowIdx);
      } else {
        onRowClick?.(rowIdx);
      }
    };

    const toreturn: IAlignmentSpreadsheetProps["columns"] = {
      "rownum": {
        key: "rownum",
        initialColumnName: "#",
        initiallyPinned: true,
        rawData: seqs.map((_seq, idx) => idx + 1),
        cellRenderer: (rowIdx: number, data: any) => {
          return (
            <span
              style={{ cursor: "pointer" }}
              onClick={(e) => handleCellClick(rowIdx, e)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onRowDoubleClick?.(rowIdx);
              }}
            >
              {data}
            </span>
          );
        },
      },
      ...(showDetailAnnotations ? {
        "identity": {
          key: "identity",
          initialColumnName: "%Identity",
          initiallyPinned: true,
          rawData: seqs.map((_, idx) => `${(identities[idx] * 100).toFixed(1)}%`),
          cellRenderer: (rowIdx: number, data: any) => {
            return (
              <span
                style={{ cursor: "pointer" }}
                onClick={(e) => handleCellClick(rowIdx, e)}
              >
                {data}
              </span>
            );
          },
        },
        "hasx": {
          key: "hasx",
          initialColumnName: "X?",
          initiallyPinned: true,
          // rawData provides representative strings for auto-width sizing;
          // real computation is in cellRenderer so it reacts to xReplacements.
          rawData: seqs.map((_, idx) => `${(identities[idx] * 100).toFixed(1)}%`),
          cellRenderer: (rowIdx: number, _data: any) => {
            const seq = seqs[rowIdx];
            if (!seq) return null;
            // Find all X positions in this sequence (display space cols)
            const allXCols: number[] = [];
            for (let c = 0; c < seq.sequence.length; c++) {
              if (seq.sequence[c]?.toUpperCase() === "X") allXCols.push(c);
            }
            // Remove cols that are part of long X runs (4+ consecutive) — not fillable
            const fillableXCols = allXCols.filter(
              c => !isInXXXXRun(seq.sequence, c)
            );
            // Remove cols already replaced by the user
            const remainingXCols = fillableXCols.filter(
              c => !xReplacements.some(r => r.displayRow === rowIdx && r.displayCol === c)
            );
            if (remainingXCols.length === 0) {
              return (
                <span style={{ color: "#4caf50", fontWeight: 600, fontSize: 11 }}>
                  No
                </span>
              );
            }
            const nextXCol = remainingXCols[0];
            const count = remainingXCols.length;
            return (
              <span
                title={`${count} unnatural amino acid${count > 1 ? "s" : ""} — click to navigate`}
                style={{
                  color: "#c62828",
                  fontWeight: 700,
                  fontSize: 11,
                  cursor: "pointer",
                  textDecoration: "underline dotted",
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  scrollToDisplayCol(nextXCol);
                }}
              >
                Yes{count > 1 ? ` (${count})` : ""}
              </span>
            );
          },
        },
        "seqid": {
          key: "seqid",
          initialColumnName: "ID",
          initiallyPinned: true,
          rawData: seqs.map(seq => {
            return seq.annotations[DEFAULT_ANNOTATION_FIELDS.ID] ?? "";
          }),
          cellRenderer: (rowIdx: number, data: any) => {
            return (
              <span
                style={{ cursor: "pointer" }}
                onClick={(e) => handleCellClick(rowIdx, e)}
              >
                {data}
              </span>
            );
          },
        },
      } : {}),
    }

    return toreturn;
  }, [alignment, sortBy, showDetailAnnotations, onRowClick, onRowShiftClick, onRowDoubleClick, xReplacements, scrollToDisplayCol]);

  // Compute per-row tooltip strings: "ID — %Identity"
  const rowTooltips = useMemo(() => {
    const seqLen = alignment.getSequenceLength();
    const lettersSorted = alignment.getAllUpperAlphaLettersInAlignmentSorted();
    const plc = alignment.getPositionalLetterCounts(false, lettersSorted);
    const posTotals: number[] = new Array(seqLen);
    const posLetterCounts: { [letter: string]: number }[] = new Array(seqLen);
    for (let p = 0; p < seqLen; p++) {
      const lc = plc.get(p) ?? {};
      posLetterCounts[p] = lc;
      let total = 0;
      for (const k of Object.keys(lc)) total += lc[k];
      posTotals[p] = total;
    }
    const seqs = alignment.getSequences(sortBy);
    return seqs.map((seq) => {
      const id = seq.annotations[DEFAULT_ANNOTATION_FIELDS.ID] ?? "";
      let scoreSum = 0;
      let validCols = 0;
      for (let p = 0; p < seqLen; p++) {
        const letter = seq.sequence[p]?.toUpperCase();
        if (!letter || letter === '-' || letter === '.') continue;
        const count = posLetterCounts[p][letter] ?? 0;
        const freq = posTotals[p] > 0 ? count / posTotals[p] : 0;
        scoreSum += freq;
        validCols++;
      }
      const identity = validCols > 0 ? scoreSum / validCols : 0;
      return `${id}\n%Identity: ${(identity * 100).toFixed(1)}%`;
    });
  }, [alignment, sortBy]);


  //
  // final render
  //
  return (
    <Provider store={reduxStore}>
      <div onContextMenu={handleContextMenu}>
        {!alignment || disableSearch ? undefined :
          <div style={{ display: !showSearch ? "none" : undefined }}>
            <SequenceSearch
              searchVisible={showSearch}
              closePressed={closeSearch}
              mainAlignmentQuerySequence={alignment.getQuery()}
              sortedSequences={sequences}
              sortedSequenceAnnotations={sequenceAnnotations}
              alignmentType={alignmentType}
              aaColorScheme={aaColorScheme}
              residueColoring={residueColoring}
              positionsToStyle={positionsToStyle}
            />
          </div>
        }
        <AlignmentViewerLayout
          showMetadata={showAnnotations}
          showPositionalAxis={showRuler}
          showLogoPlot={showLogo}
          showQuery={showQuery}
          showConsensus={showConsensus}
          showFragmentCutRow={hasCutRows}
          metadataSizing={showDetailAnnotations ? metadataSizing : {
            type: "fixed-width",
            width: 50,
          }}
          logoSizing={logoSizing}
          barplotSizing={barplotSizing}
          titleFontSize={annotationFontSize}

          fragmentCutRow={renderedFragmentCutRow}

          alignmentDetails={{
            metadata: attachEventHorizListeners({
              vertContent: true,
              content: (
                <AlignmentSpreadsheet
                  alignmentUUID={alignmentUUID}
                  rowHeight={residueHeight}
                  fontSize={fontSize}
                  verticalVirtualization={{
                    virtualization: yViewportResponderVirtualization,
                    scrollbar: ScrollbarOptions.NeverOn
                  }}
                  horizScrollbars={ScrollbarOptions.NeverOn}
                  columns={spreadsheetData}
                ></AlignmentSpreadsheet>
              )
            }),
            content: attachEventHorizListeners({
              horizContent: true,
              vertContent: true,
              positionRelative: true,
              content: (
                <>
                  <MSABlocksAndLetters
                    canvasGenerator={
                      canvasGenerators.primaryViewportApp
                    }
                    sequenceSet={"alignment"}
                    alignment={alignment}
                    sortBy={sortBy}
                    vertVirtualization={yViewportControllerVirtualization}
                    horizVirtualization={xViewportControllerVirtualization}
                    highlightPositionalMatches={highlightPositionalMatches}
                    highlightColumnRange={highlightColumnRange}
                    highlightRows={highlightRows}
                    rowTooltips={rowTooltips}
                    alignmentType={alignmentType}
                    aaColorScheme={aaColorScheme}
                    positionsToStyle={positionsToStyle}
                    residueColoring={residueColoring}
                    fontSize={fontSize}
                    residueHeight={residueHeight}
                    residueWidth={residueWidth}
                    verticalScrollbar={
                      mouseHoveringVerticalContent
                        ? ScrollbarOptions.AlwaysOnWhenOverflowed
                        : ScrollbarOptions.OnHoverWhenOverflowed
                    }
                    horizontalScrollbar={
                      mouseHoveringHorizontalContent
                        ? ScrollbarOptions.AlwaysOnWhenOverflowed
                        : ScrollbarOptions.OnHoverWhenOverflowed
                    }
                    matrixRendered={(props) => {
                      if (mainViewportVisibleChanged) {
                        mainViewportVisibleChanged(props)
                      }
                    }}
                  ></MSABlocksAndLetters>
                  <XResidueOverlay
                    alignment={alignment}
                    sortedSequences={sequences}
                    sortedOrigIndices={sortedOrigIndices}
                    residueWidth={residueWidth}
                    residueHeight={residueHeight}
                    xVirtId={`x_viewport_virtualization_${alignmentUUID}`}
                    yVirtId={`y_viewport_virtualization_${alignmentUUID}`}
                    replacements={xReplacements}
                    onReplacementsChange={handleXReplacementsChange}
                  />
                </>
              )
            })
          }}

          consensus={renderedConsensusSeq}

          query={renderedQuerySeq}

          positionalAxis={{
            metadata: "Position",
            content: renderedPositionAxis,
            heightPx: singleLineHeight
          }}

          barplots={!barplots || barplots.length < 1
            ? []
            : barplots.map((barplot) => {
              return {
                metadata: barplot.dataSeriesSet.map(
                  (series) => series.description
                ).join(" / "),
                content: renderBarplot(barplot),
                contentKey: barplot.svgId
              }
            })
          }

          logoPlot={{
            metadata: "Logo",
            content: renderedSequenceLogo
          }}

        />
      </div>
    </Provider>
  );
}
