import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import "./App.scss";
import { downloadFullViewportSVG } from "./common/FileExporter"
import {
  AlignmentViewer,
  IBarplotExposedProps
} from "./components/AlignmentViewerHook";
import { IReplacement, findClosestSequence, isInXXXXRun } from "./components/XResidueOverlay";
import { shallowEqual } from "react-redux";
import useAV2Settings from "./components/settings/Settings";
import { SequenceSidebar, IMotifHitInfo } from "./components/SequenceSidebar";
import { reduxStore } from "./redux/ReduxStore";
import { setWorldOffset } from "./redux/VirtualizationReducers";
import { DEFAULT_ANNOTATION_FIELDS } from "./common/Annotations";
import { SequenceSorter } from "./common/AlignmentSorter";
import { Alignment } from "./common/Alignment";
import JSZip from "jszip";

// ──────────────────────────────────────────────────────────────────────────────
// Edit-history reducer (cut positions, fragment names, excluded rows)
// ──────────────────────────────────────────────────────────────────────────────
/** Which cut-row layer is currently active for click interactions. */
export type CutLayerId = "A" | "B";

interface IEditSnapshot {
  /** Layer A cut positions (the original / primary row). */
  cutPositions: number[];
  /** Keys are cut-column strings (e.g. "42") or "end" for the last fragment. */
  fragmentNames: Record<string, string>;
  /** Layer B cut positions (the second, overlapping row). */
  cutPositionsB: number[];
  fragmentNamesB: Record<string, string>;
  excludedRows: number[];
  xReplacements: IReplacement[];
}
interface IEditHistory {
  past: IEditSnapshot[];
  present: IEditSnapshot;
  future: IEditSnapshot[];
}
type EditAction =
  | { type: "TOGGLE_CUT"; afterCol: number; layer: CutLayerId }
  | { type: "RENAME_FRAGMENT"; cutKey: string; name: string; layer: CutLayerId }
  | { type: "TOGGLE_ROW_EXCLUDED"; rowIdx: number }
  | { type: "UNDO" }
  | { type: "REDO" }
  | { type: "RESET" }
  | { type: "RESET_LAYER_B" }
  | { type: "SET_X_REPLACEMENTS"; replacements: IReplacement[] };

/**
 * Pure reducer that manages the edit history (undo/redo stack) for cut
 * positions, fragment names, excluded rows, and X-residue replacements.
 *
 * Supported actions:
 * - `TOGGLE_CUT`         – add or remove a cut after a given column on layer A or B.
 * - `RENAME_FRAGMENT`    – rename the fragment that starts at a given cut key.
 * - `TOGGLE_ROW_EXCLUDED`– add or remove a row from the exclusion list.
 * - `UNDO`               – revert to the previous snapshot.
 * - `REDO`               – reapply the next snapshot.
 * - `RESET`              – restore the initial (empty) history state.
 * - `RESET_LAYER_B`      – clear all layer-B cuts and names while keeping layer A.
 * - `SET_X_REPLACEMENTS` – replace the current set of X-residue substitutions.
 *
 * @param state  Current history state.
 * @param action One of the `EditAction` union members.
 * @returns Updated history with past/present/future stacks maintained.
 */
function editReducer(state: IEditHistory, action: EditAction): IEditHistory {
  const applyPresent = (next: IEditSnapshot): IEditHistory => ({
    past: [...state.past, state.present],
    present: next,
    future: [],
  });
  switch (action.type) {
    case "TOGGLE_CUT": {
      if (action.layer === "B") {
        const prev = state.present.cutPositionsB;
        const next = prev.includes(action.afterCol)
          ? prev.filter((c) => c !== action.afterCol)
          : [...prev, action.afterCol];
        return applyPresent({ ...state.present, cutPositionsB: next });
      }
      const prev = state.present.cutPositions;
      const next = prev.includes(action.afterCol)
        ? prev.filter((c) => c !== action.afterCol)
        : [...prev, action.afterCol];
      return applyPresent({ ...state.present, cutPositions: next });
    }
    case "RENAME_FRAGMENT": {
      if (action.layer === "B") {
        const names = { ...state.present.fragmentNamesB, [action.cutKey]: action.name };
        return applyPresent({ ...state.present, fragmentNamesB: names });
      }
      const names = { ...state.present.fragmentNames, [action.cutKey]: action.name };
      return applyPresent({ ...state.present, fragmentNames: names });
    }
    case "TOGGLE_ROW_EXCLUDED": {
      const prev = state.present.excludedRows;
      const next = prev.includes(action.rowIdx)
        ? prev.filter((r) => r !== action.rowIdx)
        : [...prev, action.rowIdx];
      return applyPresent({ ...state.present, excludedRows: next });
    }
    case "UNDO":
      if (state.past.length === 0) return state;
      return {
        past: state.past.slice(0, -1),
        present: state.past[state.past.length - 1],
        future: [state.present, ...state.future],
      };
    case "REDO":
      if (state.future.length === 0) return state;
      return {
        past: [...state.past, state.present],
        present: state.future[0],
        future: state.future.slice(1),
      };
    case "RESET":
      return initialEditHistory;
    case "RESET_LAYER_B":
      return applyPresent({ ...state.present, cutPositionsB: [], fragmentNamesB: {} });
    case "SET_X_REPLACEMENTS":
      return applyPresent({ ...state.present, xReplacements: action.replacements });
  }
}
const initialEditHistory: IEditHistory = {
  past: [],
  present: {
    cutPositions: [],
    fragmentNames: {},
    cutPositionsB: [],
    fragmentNamesB: {},
    excludedRows: [],
    xReplacements: [],
  },
  future: [],
};

/**
 * Root application component for the MSA Editor.
 *
 * Responsibilities:
 * - Load and display a multiple sequence alignment via `AlignmentViewer`.
 * - Manage the edit history (cut positions, fragment names, excluded rows,
 *   X-residue replacements) with undo/redo via `editReducer`.
 * - Render the settings panel, sequence sidebar, positional axis, barplots,
 *   and fragment-cut rows.
 * - Handle keyboard shortcuts (Ctrl+Z / Ctrl+Y for undo/redo, Ctrl+F for
 *   search).
 * - Export the edited alignment as a ZIP archive containing per-fragment
 *   FASTA files and a CSV annotation spreadsheet.
 */
export default function App() {
  const triggerShowSearch = React.useRef<() => void | undefined>();
  const triggerSetMotifQuery = React.useRef<((query: string) => void) | undefined>();

  //local state
  const [state, setState] = useState({
    showSettings: true,
    mainViewportVisibleIdxs: undefined as undefined | {
      seqIdxStart: number, seqIdxEnd: number,
      posIdxStart: number, posIdxEnd: number
    }
  });

  const {
    showSettings,
  } = state;

  // ── Sidebar width (resizable) ──
  const [sidebarWidth, setSidebarWidth] = useState(380);

  // Keep #root margin-right in sync with the sidebar width
  useEffect(() => {
    const root = document.getElementById('root');
    if (root) {
      root.classList.add('sidebar-open');
      root.style.marginRight = `${sidebarWidth}px`;
    }
    return () => {
      if (root) {
        root.classList.remove('sidebar-open');
        root.style.marginRight = '';
      }
    };
  }, [sidebarWidth]);

  const [highlightColumnRange, setHighlightColumnRange] = useState<
    { startCol: number; endCol: number } | undefined
  >(undefined);

  const [selectedRows, setSelectedRows] = useState<number[]>([]);

  // Toggle visibility of %Identity and ID annotation columns
  const [showDetailAnnotations, setShowDetailAnnotations] = useState(true);

  // Confirmation popup for row removal via double-click
  const [pendingRemoveRow, setPendingRemoveRow] = useState<number | null>(null);

  const [duplicateFragWarning, setDuplicateFragWarning] = useState<{
    duplicates: string[];
    proceed: () => void;
  } | null>(null);

  // Edit history (cuts, fragment names, excluded rows)
  const [editHistory, dispatchEdit] = useReducer(editReducer, initialEditHistory);
  const { cutPositions, fragmentNames, cutPositionsB, fragmentNamesB, excludedRows, xReplacements } = editHistory.present;
  const canUndo = editHistory.past.length > 0;
  const canRedo = editHistory.future.length > 0;

  /** X-residue replacements filled by the user — used during save/export. */

  // Autofill-X threshold (robustness % the user must set)
  const [autofillThreshold, setAutofillThreshold] = useState<number>(95);

  /** Which cut-row layer receives click interactions. */
  const [activeLayer, setActiveLayer] = useState<CutLayerId>("A");
  /** Whether the second (B) cut row is visible at all. */
  const [showRowB, setShowRowB] = useState<boolean>(false);

  /** Warning shown when the loaded session's alignment checksum doesn't match. */
  const [sessionChecksumWarning, setSessionChecksumWarning] = useState<{
    proceed: () => void;
  } | null>(null);

  /** Hide the settings panel. Passed to `useAV2Settings` as the close callback. */
  const hideSettingsFn = useCallback(() => {
    setState({
      ...state,
      showSettings: false
    });
  }, [
    state
  ]);

  /**
   * Ref to the `loadAlignmentFromFile` function returned by the settings hook.
   * Allows `handleOpenZip` (defined before the hook call) to always invoke
   * the latest version of the function without creating a circular dependency.
   */
  const loadAlignmentFromFileRef = useRef<((file: File) => void) | undefined>(undefined);

  /**
   * Holds a session parsed from an opened ZIP file. Applied once the
   * alignment finishes loading (see the useEffect registered after applySession).
   */
  const pendingZipSessionRef = useRef<any>(null);

  /**
   * Open a previously exported ZIP archive and recover both the input
   * alignment (`input.aln-fasta`) and the editor session (`saved.msawork`).
   * The session is stored in a ref and applied automatically once the
   * alignment finishes loading (via `pendingZipSessionRef`).
   */
  const handleOpenZip = useCallback(async (file: File) => {
    try {
      const zip = await JSZip.loadAsync(file);

      // Extract input alignment
      const inputEntry = zip.file("input.aln-fasta");
      if (!inputEntry) {
        alert("Invalid ZIP: 'input.aln-fasta' not found.");
        return;
      }
      const inputContent = await inputEntry.async("string");

      // Extract session (if present) to recover the original alignmentName
      let alignmentName = "input.aln-fasta"; // fallback
      const sessionEntry = zip.file("saved.msawork");
      if (sessionEntry) {
        try {
          const session = JSON.parse(await sessionEntry.async("string"));
          pendingZipSessionRef.current = session;
          if (session.alignmentName) {
            alignmentName = session.alignmentName;
          }
        } catch {
          console.warn("Could not parse saved.msawork from ZIP.");
        }
      }

      const alignmentFile = new File([inputContent], alignmentName, { type: "text/plain" });

      // Trigger alignment loading; ZIP-session effect will apply the session afterwards.
      loadAlignmentFromFileRef.current?.(alignmentFile);
    } catch (err) {
      alert("Could not open ZIP file: " + (err as Error).message);
    }
  }, []); // stable — uses refs, no direct deps

  const settings = useAV2Settings({
    requestSettingsClose: hideSettingsFn,
    useUrlAndLocalstorage: true,
    onZipFile: handleOpenZip,
  });

  const {
    alignment,
    alignmentLoading,
    aaColorScheme,
    alignmentType,
    showLogo,
    logoType,
    positionsToStyle,
    residueColoring,
    showAnnotations,
    sortBy,
    zoomLevel,
    barplots,
    keepMsaFormat,
    keepFragmentsWithLongX,
    saveXFilledOnly,
  } = settings.currentlySelectedProperties;

  /** Programmatic alignment loader exposed by the settings hook. */
  const { loadAlignmentFromFile } = settings;
  // Keep the ref current so handleOpenZip (defined above) always calls the latest function.
  loadAlignmentFromFileRef.current = loadAlignmentFromFile;

  //const colorScheme = aaColorScheme;

  // When a new alignment is loaded its object reference changes — reset all
  // edits (cuts, fragment names, excluded rows) so nothing carries over.
  const prevAlignmentRef = React.useRef<typeof alignment>(undefined);
  useEffect(() => {
    if (alignment && alignment !== prevAlignmentRef.current) {
      dispatchEdit({ type: "RESET" });
    }
    prevAlignmentRef.current = alignment;
  }, [alignment]);

  /** Toggle a cut position on the currently active layer (A or B). */
  const handleCutToggle = useCallback((afterCol: number) => {
    dispatchEdit({ type: "TOGGLE_CUT", afterCol, layer: activeLayer });
  }, [activeLayer]);

  /** Toggle a cut position specifically on layer B (regardless of active layer). */
  const handleCutToggleB = useCallback((afterCol: number) => {
    dispatchEdit({ type: "TOGGLE_CUT", afterCol, layer: "B" });
  }, []);

  /** Add or remove a row from the exclusion list. Excluded rows are hidden from the display alignment and from exported FASTA files. */
  const handleToggleRowExcluded = useCallback((rowIdx: number) => {
    dispatchEdit({ type: "TOGGLE_ROW_EXCLUDED", rowIdx });
  }, []);

  /** Revert the last edit; no-op when the undo stack is empty. */
  const handleUndo = useCallback(() => dispatchEdit({ type: "UNDO" }), []);
  /** Reapply the next edit; no-op when the redo stack is empty. */
  const handleRedo = useCallback(() => dispatchEdit({ type: "REDO" }), []);

  // ── Display alignment: filter excluded rows + strip all-gap columns ──────────
  const {
    displayAlignment,
    origToDisplayIdx,
    displayColMap,        // displayCol → original col index
    origToDisplayColIdx,  // original col → display col index (for cut remapping)
  } = useMemo(() => {
    const allSeqs = alignment?.getSequences() ?? [];
    const numCols = alignment?.getSequenceLength() ?? 0;

    // ── Step 1: filter excluded rows ──────────────────────────────────────
    const excludedSet = new Set(excludedRows);
    const kept: typeof allSeqs = [];
    const rowMapping = new Map<number, number>(); // orig → display
    const displayToOrig: number[] = [];           // display → orig

    allSeqs.forEach((seq, origIdx) => {
      if (!excludedSet.has(origIdx)) {
        rowMapping.set(origIdx, kept.length);
        displayToOrig.push(origIdx);
        kept.push(seq);
      }
    });

    if (!alignment || kept.length === 0) {
      const identity = new Map<number, number>();
      allSeqs.forEach((_, i) => identity.set(i, i));
      const colMap = Array.from({ length: numCols }, (_, i) => i);
      return {
        displayAlignment: alignment,
        origToDisplayIdx: identity,
        displayColMap: colMap,
        origToDisplayColIdx: colMap,
      };
    }

    // ── Step 2: find columns that are 100% gaps in the kept set ──────────
    const gapOnlyCols = new Set<number>();
    for (let c = 0; c < numCols; c++) {
      const allGap = kept.every(seq => {
        const ch = seq.sequence[c];
        return ch === "-" || ch === "." || ch === undefined;
      });
      if (allGap) gapOnlyCols.add(c);
    }

    // ── Step 3: build column mapping ──────────────────────────────────────
    // displayColMap[displayCol] = originalCol
    const displayColMap: number[] = [];
    const origToDisplayColIdx: number[] = new Array(numCols).fill(-1);
    for (let c = 0; c < numCols; c++) {
      if (!gapOnlyCols.has(c)) {
        origToDisplayColIdx[c] = displayColMap.length;
        displayColMap.push(c);
      }
    }

    // ── Step 4: strip gap-only columns from each kept sequence ────────────
    // Also stamp the original row index onto each sequence's annotations so
    // it survives any sort order applied by AlignmentViewerHook.
    // Apply any X-residue overrides chosen by the user.
    const strippedSeqs: typeof kept = kept.map((seq, displayIdx) => {
      const origRowIdx = displayToOrig[displayIdx];
      const residues = displayColMap.map((origCol) => seq.sequence[origCol] ?? "-");
      return {
        ...seq,
        annotations: {
          ...seq.annotations,
          __origRowIdx__: origRowIdx,
        },
        sequence: residues.join(""),
      };
    });

    const filtered = new Alignment({
      name: alignment.getName(),
      sequencesAsInput: strippedSeqs,
      supressParseTime: true,
    });

    return {
      displayAlignment: filtered,
      origToDisplayIdx: rowMapping,
      displayColMap,
      origToDisplayColIdx,
    };
  }, [alignment, excludedRows]);

  /**
   * Scroll the MSA viewport vertically so that the given original-index row
   * is centred in the visible area.
   *
   * @param seqIdx Original (pre-filter) row index in the full alignment.
   */
  const scrollToRow = useCallback((seqIdx: number) => {
    const displayIdx = origToDisplayIdx.get(seqIdx);
    if (!displayAlignment || displayIdx === undefined) return;
    const virtId = `y_viewport_virtualization_${displayAlignment.getUUID()}`;
    const virtState = reduxStore.getState().virtualizations[virtId];
    if (virtState) {
      const midPx = (displayIdx + 0.5) * virtState.cellSizePx;
      const targetOffset = midPx - virtState.containerSizePx / 2;
      reduxStore.dispatch(setWorldOffset({
        virtualizationId: virtId,
        worldOffsetPx: Math.max(0, targetOffset),
      }));
    }
  }, [displayAlignment, origToDisplayIdx]);

  // ── Autofill X handler ──────────────────────────────────────────────────
  const handleAutofillX = useCallback(() => {
    if (!displayAlignment) return;
    const sequences = displayAlignment.getSequences(sortBy).map(s => s.sequence);
    const sortedOrigIndices = displayAlignment.getSequences(sortBy).map((seq, idx) => {
      const orig = seq.annotations["__origRowIdx__"];
      return typeof orig === "number" ? orig : idx;
    });
    const seqLen = sequences[0]?.length ?? 0;
    const numRows = sequences.length;
    const newReplacements: IReplacement[] = [...xReplacements];
    const existingSet = new Set(xReplacements.map(r => `${r.displayRow},${r.displayCol}`));

    for (let row = 0; row < numRows; row++) {
      const seq = sequences[row];
      for (let col = 0; col < seqLen; col++) {
        if (seq[col]?.toUpperCase() !== "X") continue;
        if (existingSet.has(`${row},${col}`)) continue;
        if (isInXXXXRun(seq, col)) continue;

        const result = findClosestSequence(sequences, sortedOrigIndices, row, col, displayAlignment);
        if (result && result.robustness >= autofillThreshold) {
          newReplacements.push({ displayRow: row, displayCol: col, residue: result.residue });
          existingSet.add(`${row},${col}`);
        }
      }
    }

    if (newReplacements.length !== xReplacements.length) {
      dispatchEdit({ type: "SET_X_REPLACEMENTS", replacements: newReplacements });
    }
  }, [displayAlignment, sortBy, xReplacements, autofillThreshold]);

  /**
   * Scroll the MSA viewport horizontally so that a fragment's column range is
   * centred in the visible area.
   *
   * @param startCol Inclusive start column of the fragment (display space).
   * @param endCol   Inclusive end column of the fragment (display space).
   */
  const handleFragmentSelect = useCallback((startCol: number, endCol: number) => {
    if (!displayAlignment) return;
    const virtId = `x_viewport_virtualization_${displayAlignment.getUUID()}`;
    const virtState = reduxStore.getState().virtualizations[virtId];
    if (virtState) {
      const midCol = (startCol + endCol) / 2;
      const midPx = (midCol + 0.5) * virtState.cellSizePx;
      const targetOffset = midPx - virtState.containerSizePx / 2;
      reduxStore.dispatch(setWorldOffset({
        virtualizationId: virtId,
        worldOffsetPx: Math.max(0, targetOffset),
      }));
    }
  }, [displayAlignment]);

  /**
   * Replace the current row selection with the single clicked row.
   * Passing `null` clears the selection.
   */
  const handleSequenceSelect = useCallback((seqIdx: number | null) => {
    if (seqIdx === null) {
      setSelectedRows([]);
      return;
    }
    setSelectedRows([seqIdx]);
  }, []);

  /** Replace the entire row selection with the supplied array of indices. */
  const handleSequenceMultiSelect = useCallback((seqIdxs: number[]) => {
    setSelectedRows(seqIdxs);
  }, []);

  /**
   * Extend the current row selection to include all rows from the last
   * selected row (anchor) to `seqIdx`, inclusive, then union with the
   * existing selection.
   */
  const handleRowShiftClick = useCallback((seqIdx: number) => {
    setSelectedRows(prev => {
      if (prev.length === 0) return [seqIdx];
      // Build contiguous range from min(anchor, clicked) to max(anchor, clicked)
      const anchor = prev[prev.length - 1]; // last selected = anchor
      const from = Math.min(anchor, seqIdx);
      const to = Math.max(anchor, seqIdx);
      const range: number[] = [];
      for (let i = from; i <= to; i++) range.push(i);
      // Union with existing selection
      const merged = Array.from(new Set([...prev, ...range]));
      return merged;
    });
  }, []);

  /**
   * Respond to a motif hit selection in the sequence sidebar.
   * Highlights the matched column range in the MSA and scrolls the
   * horizontal viewport to centre on it. Passing `null` clears the highlight.
   */
  const handleMotifHitSelect = useCallback((hit: IMotifHitInfo | null) => {
    if (!hit) {
      setHighlightColumnRange(undefined);
      return;
    }
    setHighlightColumnRange({
      startCol: hit.startPos,
      endCol: hit.startPos + hit.length - 1,
    });

    // Scroll MSA to center on the selected columns
    if (displayAlignment) {
      const virtId = `x_viewport_virtualization_${displayAlignment.getUUID()}`;
      const virtState = reduxStore.getState().virtualizations[virtId];
      if (virtState) {
        const midCol = (hit.startPos + hit.startPos + hit.length - 1) / 2;
        const midPx = (midCol + 0.5) * virtState.cellSizePx;
        const targetOffset = midPx - virtState.containerSizePx / 2;
        reduxStore.dispatch(setWorldOffset({
          virtualizationId: virtId,
          worldOffsetPx: Math.max(0, targetOffset),
        }));
      }
    }
  }, [displayAlignment]);

  /**
   * Map the display-space highlighted row indices back from original alignment
   * indices. Returns `undefined` when no rows are selected.
   */
  const displayHighlightRows = useMemo(() => {
    if (selectedRows.length === 0) return undefined;
    const mapped: number[] = [];
    for (const origIdx of selectedRows) {
      const d = origToDisplayIdx.get(origIdx);
      if (d !== undefined) mapped.push(d);
    }
    return mapped.length > 0 ? mapped : undefined;
  }, [selectedRows, origToDisplayIdx]);

  //
  // MSA editing: save / export helpers
  //
  /**
   * Minimum number of non-gap residues a sequence must have in the exported
   * column range to be included in an exported FASTA file. Sequences with
   * fewer residues are silently skipped and counted in the console log.
   */
  const MIN_RESIDUES_FOR_EXPORT = 30;

  /**
   * Extract a FASTA-formatted string for a column range of the alignment.
   *
   * Steps:
   * 1. Iterates all sequences in the chosen `sortBy` order.
   * 2. Skips rows in `excludedSet`.
   * 3. Slices columns `[startCol, endCol]` (inclusive).
   * 4. Optionally applies X-residue `appliedReplacements`.
   * 5. Strips gap characters unless `keepMsaFormat` is enabled.
   * 6. Skips sequences with 6+ consecutive Xs (unless `keepFragmentsWithLongX`).
   * 7. Skips sequences shorter than `MIN_RESIDUES_FOR_EXPORT` non-gap residues.
   *
   * @param startCol            Inclusive start column (original alignment space).
   * @param endCol              Inclusive end column (original alignment space).
   * @param excludedSet         Set of original row indices to exclude from output.
   * @param appliedReplacements Optional X-residue replacements to bake into the output.
   * @returns A FASTA string (`>id\nsequence\n...`).
   */
  const buildFastaForColumns = useCallback((
    startCol: number, endCol: number, excludedSet: Set<number>,
    appliedReplacements?: IReplacement[]
  ) => {
    if (!alignment) return "";
    const sequences = alignment.getSequences(sortBy);
    const lines: string[] = [];
    let skipped = 0;
    sequences.forEach((seq, seqIdx) => {
      if (excludedSet.has(seqIdx)) return;
      const id =
        seq.annotations[DEFAULT_ANNOTATION_FIELDS.ACTUAL_ID] ||
        seq.annotations[DEFAULT_ANNOTATION_FIELDS.ID] ||
        `seq${seqIdx + 1}`;

      // Extract the column slice; optionally strip gap characters
      let rawSlice = seq.sequence.slice(startCol, endCol + 1);

      // Apply user X-replacements if provided
      if (appliedReplacements && appliedReplacements.length > 0) {
        const arr = rawSlice.split("");
        for (const r of appliedReplacements) {
          if (r.displayRow === seqIdx && r.displayCol >= startCol && r.displayCol <= endCol) {
            arr[r.displayCol - startCol] = r.residue;
          }
        }
        rawSlice = arr.join("");
      }

      const subSeq = keepMsaFormat
        ? rawSlice
        : rawSlice.replace(/[-\.]/g, "");

      // Exclude sequences with >5 consecutive Xs unless keepFragmentsWithLongX is true
      if (!keepFragmentsWithLongX && /X{6,}/i.test(subSeq)) {
        skipped++;
        return;
      }

      // Skip sequences that are entirely gaps or too short to be meaningful
      const residueCount = rawSlice.replace(/[-\.]/g, "").length;
      if (residueCount < MIN_RESIDUES_FOR_EXPORT) {
        skipped++;
        return;
      }

      lines.push(`>${id}\n${subSeq}`);
    });

    if (skipped > 0) {
      console.info(
        `[Export] Skipped ${skipped} sequence(s) with fewer than ` +
        `${MIN_RESIDUES_FOR_EXPORT} non-gap residues in the exported region.`
      );
    }

    return lines.join("\n");
  }, [alignment, sortBy, keepMsaFormat]);

  /**
   * Build a FASTA string for the full input alignment (all sequences, gap
   * characters preserved). Used to create the `input.aln-fasta` entry inside
   * the exported ZIP so that the ZIP can be reopened by the tool.
   */
  const buildFullInputFasta = useCallback((): string => {
    if (!alignment) return "";
    const sequences = alignment.getSequences();
    return sequences.map((seq, seqIdx) => {
      const id =
        seq.annotations[DEFAULT_ANNOTATION_FIELDS.ACTUAL_ID] ||
        seq.annotations[DEFAULT_ANNOTATION_FIELDS.ID] ||
        `seq${seqIdx + 1}`;
      return `>${id}\n${seq.sequence}`; // always with gaps (MSA format)
    }).join("\n");
  }, [alignment]);

  /**
   * Trigger a browser download of a plain-text string as a file.
   *
   * @param text     The text content to write to the file.
   * @param filename The suggested filename for the download.
   */
  const downloadText = useCallback((text: string, filename: string) => {
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, []);

  /** Fast non-cryptographic checksum: sum of char codes of all sequence strings. */
  const computeAlignmentChecksum = useCallback((): number => {
    if (!alignment) return 0;
    let sum = 0;
    for (const seq of alignment.getSequences()) {
      for (let i = 0; i < seq.sequence.length; i++) {
        sum = (sum + seq.sequence.charCodeAt(i)) & 0xffffffff;
      }
    }
    return sum;
  }, [alignment]);

  const handleSaveSession = useCallback(() => {
    if (!alignment) return;
    const session = {
      version: 1,
      alignmentName: alignment.getName(),
      alignmentChecksum: computeAlignmentChecksum(),
      editState: editHistory.present,
      viewState: {
        showRowB,
        activeLayer,
        autofillThreshold,
      },
    };
    const baseName = alignment.getName().replace(/\.[^.]+$/, "");
    downloadText(JSON.stringify(session, null, 2), `${baseName}.msawork`);
  }, [alignment, computeAlignmentChecksum, editHistory.present, showRowB, activeLayer, autofillThreshold, downloadText]);

  const applySession = useCallback((session: any) => {
    const es = session.editState;
    dispatchEdit({ type: "RESET" });
    // Restore cut positions layer A
    for (const col of (es.cutPositions ?? [])) {
      dispatchEdit({ type: "TOGGLE_CUT", afterCol: col, layer: "A" });
    }
    // Restore cut positions layer B
    for (const col of (es.cutPositionsB ?? [])) {
      dispatchEdit({ type: "TOGGLE_CUT", afterCol: col, layer: "B" });
    }
    // Restore fragment names A
    for (const [key, name] of Object.entries(es.fragmentNames ?? {})) {
      dispatchEdit({ type: "RENAME_FRAGMENT", cutKey: key, name: name as string, layer: "A" });
    }
    // Restore fragment names B
    for (const [key, name] of Object.entries(es.fragmentNamesB ?? {})) {
      dispatchEdit({ type: "RENAME_FRAGMENT", cutKey: key, name: name as string, layer: "B" });
    }
    // Restore excluded rows
    for (const rowIdx of (es.excludedRows ?? [])) {
      dispatchEdit({ type: "TOGGLE_ROW_EXCLUDED", rowIdx });
    }
    // Restore X replacements
    if (es.xReplacements?.length) {
      dispatchEdit({ type: "SET_X_REPLACEMENTS", replacements: es.xReplacements });
    }
    // Restore view state
    const vs = session.viewState ?? {};
    if (vs.showRowB) setShowRowB(true);
    if (vs.activeLayer) setActiveLayer(vs.activeLayer);
    if (typeof vs.autofillThreshold === "number") setAutofillThreshold(vs.autofillThreshold);
  }, []);

  const handleLoadSession = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const session = JSON.parse(e.target?.result as string);
        if (!session?.version || !session?.editState) {
          alert("Invalid session file.");
          return;
        }
        const currentChecksum = computeAlignmentChecksum();
        if (currentChecksum !== session.alignmentChecksum) {
          setSessionChecksumWarning({ proceed: () => applySession(session) });
        } else {
          applySession(session);
        }
      } catch {
        alert("Could not parse session file.");
      }
    };
    reader.readAsText(file);
  }, [computeAlignmentChecksum, applySession]);

  // Apply any pending ZIP session once the alignment finishes loading.
  // Runs after the RESET effect so the session is applied to a clean edit slate.
  useEffect(() => {
    if (pendingZipSessionRef.current && alignment) {
      const session = pendingZipSessionRef.current;
      pendingZipSessionRef.current = null;
      applySession(session);
    }
  }, [alignment, applySession]);

  /**
   * Save the full (non-fragmented) alignment as a FASTA file.
   *
   * When X-replacements have been recorded two versions are saved inside a ZIP:
   *  - `*_original.fa`: the alignment as-is (no X replacements applied).
   *  - `*.fa`:          the alignment with every user replacement applied.
   *
   * If `saveXFilledOnly` is enabled only the filled version is included.
   * When there are no replacements a single `.fa` file is downloaded directly
   * (no ZIP wrapper).
   */
  const handleSave = useCallback(async () => {
    if (!alignment) return;
    const excludedSet = new Set(excludedRows);
    const numCols = alignment.getSequenceLength();
    const baseName = alignment.getName().replace(/\.[^.]+$/, "");
    const contentOriginal = buildFastaForColumns(0, numCols - 1, excludedSet);
    const contentFilled = xReplacements.length > 0
      ? buildFastaForColumns(0, numCols - 1, excludedSet, xReplacements)
      : null;
    const filename = `${baseName}.fa`;

    // Build zip with original and/or filled versions
    const hasFilled = contentFilled !== null;

    if (!hasFilled) {
      // No X replacements — download plain file without any suffix
      downloadText(contentOriginal, filename);
      return;
    }

    // Has replacements — bundle both into a ZIP
    const zipSave = new JSZip();
    if (!saveXFilledOnly) {
      zipSave.file(filename.replace(/\.fa$/, "_original.fa"), contentOriginal);
    }
    zipSave.file(filename, contentFilled!);
    const zipBlob = await zipSave.generateAsync({ type: "blob" });
    const zipName = filename.replace(/\.fa$/, "_sequences.zip");
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement("a");
    a.href = url; a.download = zipName;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [alignment, excludedRows, xReplacements, saveXFilledOnly, buildFastaForColumns, downloadText]);

  /**
   * Export each fragment (defined by the layer-A and layer-B cut rows) as a
   * separate FASTA file, bundled together with a TSV cleavage-site table.
   *
   * When the File System Access API is available the user is prompted for a
   * folder and files are written directly to disk; otherwise everything is
   * bundled into a ZIP archive and downloaded via a blob URL.
   *
   * Fragment names that match the letter "X" (case-insensitive) are treated as
   * exclusion markers and are omitted from the output. Fragments where every
   * non-excluded sequence contains 6+ consecutive Xs are also skipped unless
   * `keepFragmentsWithLongX` is enabled.
   *
   * If duplicate fragment names are detected the user is shown a confirmation
   * dialog (via `setDuplicateFragWarning`) before the export proceeds.
   */
  const handleExportFragments = useCallback(async () => {
    if (!alignment) return;
    const numCols = alignment.getSequenceLength();
    const excludedSet = new Set(excludedRows);
    const baseName = alignment.getName().replace(/\.[^.]+$/, "");

    /** Build fragment list from any (cuts, names) pair — same logic as FragmentCutRow. */
    const buildFrags = (cuts: number[], names: Record<string, string>) => {
      const sortedCuts = [...new Set(cuts)].sort((a, b) => a - b);
      const frags: Array<{ name: string; startCol: number; endCol: number }> = [];
      let fragStart = 0;
      let fragNum = 1;
      for (const cut of sortedCuts) {
        if (cut >= fragStart && cut < numCols - 1) {
          frags.push({
            name: names[String(cut)] ?? `Fragment_${fragNum}`,
            startCol: fragStart,
            endCol: cut,
          });
          fragStart = cut + 1;
          fragNum++;
        }
      }
      frags.push({
        name: names["end"] ?? `Fragment_${fragNum}`,
        startCol: fragStart,
        endCol: numCols - 1,
      });
      return frags;
    };

    const fragsA = buildFrags(cutPositions, fragmentNames);
    const fragsB = showRowB ? buildFrags(cutPositionsB, fragmentNamesB) : [];

    const allFragNames = [...fragsA, ...fragsB].map(f => f.name.trim()).filter(n => n.toUpperCase() !== "X");
    const nameCounts = allFragNames.reduce((acc, n) => { acc[n] = (acc[n] ?? 0) + 1; return acc; }, {} as Record<string, number>);
    const duplicateNames = Object.keys(nameCounts).filter(n => nameCounts[n] > 1);
    if (duplicateNames.length > 0) {
      setDuplicateFragWarning({ duplicates: duplicateNames, proceed: () => doExport() });
      return;
    }
    await doExport();
    async function doExport() {

      const buildFilename = (fragName: string) =>
        `${baseName}_${fragName.replace(/[^a-zA-Z0-9_\-. ]/g, "_")}${keepMsaFormat ? ".aln-fasta" : ".fa"}`;

      const isExcludedByName = (name: string) => name.trim().toUpperCase() === "X";

      /**
       * Build a TSV cleavage-site table.
       *
       * Columns: filename | FragA/FragB | FragB/FragC | …
       * Rows: one per non-excluded sequence (gaps stripped).
       *   Cell = last-5-residues-of-left-frag / first-residue-of-right-frag
       *   Blank when the sequence has no non-gap residues on either side of the cut.
       *
       * "X" fragments and fragments excluded by name are still used as neighbours
       * (the cut is between real fragments too), but their own column is shown.
       * Cuts between two fragments that are both X-excluded have no column.
       */
      /**
       * Build a single TSV cleavage-site table combining Row A and (optionally) Row B.
       * Row A cut-site columns come first, then Row B columns.
       * Each data row is one sequence; the filename column uses baseName.
       */
      const buildCleavageSiteTable = (
        fragsA: Array<{ name: string; startCol: number; endCol: number }>,
        fragsB: Array<{ name: string; startCol: number; endCol: number }>
      ): string => {
        type CutPair = {
          header: string;
          leftFrag: typeof fragsA[0];
          rightFrag: typeof fragsA[0];
        };

        const makePairs = (frags: typeof fragsA): CutPair[] => {
          const pairs: CutPair[] = [];
          for (let i = 0; i < frags.length - 1; i++) {
            const left = frags[i];
            const right = frags[i + 1];
            if (isExcludedByName(left.name) && isExcludedByName(right.name)) continue;
            pairs.push({ header: `${left.name}/${right.name}`, leftFrag: left, rightFrag: right });
          }
          return pairs;
        };

        const pairsA = makePairs(fragsA);
        const pairsB = makePairs(fragsB);
        const allPairs = [...pairsA, ...pairsB];
        if (allPairs.length === 0) return "";

        const sequences = alignment!.getSequences(sortBy);
        const tsv: string[][] = [];
        tsv.push(["filename", ...allPairs.map(p => p.header)]);

        sequences.forEach((seq, seqIdx) => {
          if (excludedSet.has(seqIdx)) return;

          // Apply X replacements to the full sequence string
          let fullSeq = seq.sequence;
          if (xReplacements.length > 0) {
            const arr = fullSeq.split("");
            for (const r of xReplacements) {
              if (r.displayRow === seqIdx) arr[r.displayCol] = r.residue;
            }
            fullSeq = arr.join("");
          }

          const cells: string[] = [seq.annotations[DEFAULT_ANNOTATION_FIELDS.ID] ?? baseName];
          let hasAnyData = false;

          for (const { leftFrag, rightFrag } of allPairs) {
            const leftResidues = fullSeq.slice(leftFrag.startCol, leftFrag.endCol + 1).replace(/[-\.]/g, "");
            const rightResidues = fullSeq.slice(rightFrag.startCol, rightFrag.endCol + 1).replace(/[-\.]/g, "");
            const last5 = leftResidues.slice(-5);
            const first1 = rightResidues.slice(0, 1);

            if (last5.length !== 5 || first1.length !== 1) {
              cells.push("");
            } else {
              cells.push(`${last5}/${first1}`);
              hasAnyData = true;
            }
          }

          if (hasAnyData) tsv.push(cells);
        });

        if (tsv.length <= 1) return "";
        return tsv.map(row => row.join("\t")).join("\n");
      };

      /** Returns true if every non-excluded sequence in the range has 3+ consecutive X. */
      const fragmentHasLongX = (startCol: number, endCol: number): boolean => {
        if (keepFragmentsWithLongX) return false; // user wants to keep them
        const sequences = alignment!.getSequences(sortBy);
        return sequences.every((seq, seqIdx) => {
          if (excludedSet.has(seqIdx)) return true; // excluded rows don't count
          const slice = seq.sequence.slice(startCol, endCol + 1).replace(/[-\.]/g, "");
          return /X{6,}/i.test(slice);
        });
      };

      // ── Direct-folder path (File System Access API) ──────────────────────
      if (typeof (window as any).showDirectoryPicker === "function") {
        try {
          const dirHandle: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({ mode: "readwrite" });

          const writeFrags = async (
            frags: Array<{ name: string; startCol: number; endCol: number }>,
            folder: FileSystemDirectoryHandle
          ) => {
            for (const frag of frags) {
              if (isExcludedByName(frag.name)) continue;
              if (fragmentHasLongX(frag.startCol, frag.endCol)) continue;
              const origContent = buildFastaForColumns(frag.startCol, frag.endCol, excludedSet);
              const filledContent = xReplacements.length > 0
                ? buildFastaForColumns(frag.startCol, frag.endCol, excludedSet, xReplacements)
                : null;
              const writeFasta = async (cnt: string, fname: string) => {
                const fh = await folder.getFileHandle(fname, { create: true });
                const writable = await (fh as any).createWritable();
                await writable.write(cnt); await writable.close();
              };
              if (!filledContent) {
                // No replacements — plain filename, no suffix
                await writeFasta(origContent, buildFilename(frag.name));
              } else {
                if (!saveXFilledOnly) {
                  await writeFasta(origContent, buildFilename(frag.name + "_original"));
                }
                await writeFasta(filledContent, buildFilename(frag.name));
              }
            }
          };

          await writeFrags(fragsA, dirHandle);
          await writeFrags(fragsB, dirHandle);

          // Write combined cleavage-site table
          const table = buildCleavageSiteTable(fragsA, fragsB);
          if (table) {
            const fh = await dirHandle.getFileHandle(`${baseName}_cleavage_sites.tsv`, { create: true });
            const writable = await (fh as any).createWritable();
            await writable.write(table); await writable.close();
          }
          // Write input alignment for later recovery
          const inputFastaFh = await dirHandle.getFileHandle("input.aln-fasta", { create: true });
          const inputFastaWritable = await (inputFastaFh as any).createWritable();
          await inputFastaWritable.write(buildFullInputFasta()); await inputFastaWritable.close();
          // Write session file for later recovery
          const dirSession = {
            version: 1,
            alignmentName: alignment!.getName(),
            alignmentChecksum: computeAlignmentChecksum(),
            editState: editHistory.present,
            viewState: { showRowB, activeLayer, autofillThreshold },
          };
          const msaworkFh = await dirHandle.getFileHandle("saved.msawork", { create: true });
          const msaworkWritable = await (msaworkFh as any).createWritable();
          await msaworkWritable.write(JSON.stringify(dirSession, null, 2)); await msaworkWritable.close();
          return;
        } catch (err: any) {
          if (err?.name === "AbortError") return;
        }
      }

      // ── ZIP fallback ─────────────────────────────────────────────────────
      const zip = new JSZip();
      const folderName = `${baseName}_fragments`;
      // Files are placed at the root of the ZIP (no subfolder).

      const addFragsToZip = (
        frags: Array<{ name: string; startCol: number; endCol: number }>
      ) => {
        for (const frag of frags) {
          if (isExcludedByName(frag.name)) continue;
          if (fragmentHasLongX(frag.startCol, frag.endCol)) continue;
          const origContent = buildFastaForColumns(frag.startCol, frag.endCol, excludedSet);
          const filledContent = xReplacements.length > 0
            ? buildFastaForColumns(frag.startCol, frag.endCol, excludedSet, xReplacements)
            : null;
          if (!filledContent) {
            // No replacements — plain filename, no suffix
            zip.file(buildFilename(frag.name), origContent);
          } else {
            if (!saveXFilledOnly) {
              zip.file(buildFilename(frag.name + "_original"), origContent);
            }
            zip.file(buildFilename(frag.name), filledContent);
          }
        }
      };

      addFragsToZip(fragsA);
      addFragsToZip(fragsB);

      // Add combined cleavage-site table to ZIP
      const table = buildCleavageSiteTable(fragsA, fragsB);
      if (table) zip.file(`${baseName}_cleavage_sites.tsv`, table);

      // Save the full input alignment (with gaps) for later recovery
      zip.file("input.aln-fasta", buildFullInputFasta());

      // Save session file into the ZIP
      const session = {
        version: 1,
        alignmentName: alignment!.getName(),
        alignmentChecksum: computeAlignmentChecksum(),
        editState: editHistory.present,
        viewState: { showRowB, activeLayer, autofillThreshold },
      };
      zip.file("saved.msawork", JSON.stringify(session, null, 2));

      const blob = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${folderName}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } // end doExport
  }, [
    alignment,
    excludedRows,
    cutPositions,
    fragmentNames,
    cutPositionsB,
    fragmentNamesB,
    showRowB,
    sortBy,
    buildFastaForColumns,
    buildFullInputFasta,
    keepFragmentsWithLongX,
    keepMsaFormat,
    setDuplicateFragWarning,
  ]);

  /**
   * Toggle the exclusion state of every currently selected row.
   * If all selected rows are already excluded they are restored; otherwise
   * newly included rows are added to the exclusion list.
   */
  const handleRemoveSelectedRows = useCallback(() => {
    for (const rowIdx of selectedRows) {
      handleToggleRowExcluded(rowIdx);
    }
  }, [selectedRows, handleToggleRowExcluded]);

  /**
   * Add multiple rows to the exclusion list in a single operation.
   * Rows that are already excluded are silently skipped.
   *
   * @param rowIdxs Array of original row indices to exclude.
   */
  const handleExcludeMultiple = useCallback((rowIdxs: number[]) => {
    for (const rowIdx of rowIdxs) {
      if (!excludedRows.includes(rowIdx)) {
        handleToggleRowExcluded(rowIdx);
      }
    }
  }, [excludedRows, handleToggleRowExcluded]);

  /**
   * Forward a text selection from the MSA canvas to the sidebar's motif
   * search box. Called when the user drags/selects letters on the alignment.
   */
  const handleTextSelected = useCallback((text: string) => {
    if (triggerSetMotifQuery.current) {
      triggerSetMotifQuery.current(text);
    }
  }, []);

  //
  // settings box and main app rendering
  //
  const logoSvgId = alignment ? `logo-${alignment.getUUID()}` : "logoplot";

  const barplotsProps: IBarplotExposedProps[] = useMemo(() => {
    return !alignment ? [] : barplots.map((bp) => {
      return {
        svgId: `${bp.key}-barplot-${alignment?.getUUID()}`,
        dataSeriesSet: [bp],
        heightPx: 75
      }
    });
  }, [
    alignment,
    barplots
  ]);

  // Remap cut positions from original column space → display column space
  // (gap-only columns have been stripped, so indices shift)
  const displayCutPositions = useMemo(() =>
    cutPositions
      .map(c => origToDisplayColIdx[c] ?? -1)
      .filter(c => c >= 0),
    [cutPositions, origToDisplayColIdx]
  );
  const displayCutPositionsB = useMemo(() =>
    cutPositionsB
      .map(c => origToDisplayColIdx[c] ?? -1)
      .filter(c => c >= 0),
    [cutPositionsB, origToDisplayColIdx]
  );

  // Remap fragment names from original column space → display column space
  // (fragment names are keyed by column numbers, so we must remap the keys)
  const displayFragmentNames = useMemo(() => {
    const remapped: Record<string, string> = {};
    for (const [key, name] of Object.entries(fragmentNames)) {
      if (key === "end") {
        remapped["end"] = name;
      } else {
        const origCol = parseInt(key);
        const displayCol = origToDisplayColIdx[origCol];
        if (displayCol !== undefined && displayCol >= 0) {
          remapped[String(displayCol)] = name;
        }
      }
    }
    return remapped;
  }, [fragmentNames, origToDisplayColIdx]);

  const displayFragmentNamesB = useMemo(() => {
    const remapped: Record<string, string> = {};
    for (const [key, name] of Object.entries(fragmentNamesB)) {
      if (key === "end") {
        remapped["end"] = name;
      } else {
        const origCol = parseInt(key);
        const displayCol = origToDisplayColIdx[origCol];
        if (displayCol !== undefined && displayCol >= 0) {
          remapped[String(displayCol)] = name;
        }
      }
    }
    return remapped;
  }, [fragmentNamesB, origToDisplayColIdx]);

  // When the viewer fires onCutToggle it gives us a display-space column;
  // translate back to original-space before storing in the reducer.
  const handleCutToggleDisplay = useCallback((displayCol: number) => {
    const origCol = displayColMap[displayCol] ?? displayCol;
    dispatchEdit({ type: "TOGGLE_CUT", afterCol: origCol, layer: activeLayer });
  }, [activeLayer, displayColMap]);

  const handleCutToggleBDisplay = useCallback((displayCol: number) => {
    const origCol = displayColMap[displayCol] ?? displayCol;
    dispatchEdit({ type: "TOGGLE_CUT", afterCol: origCol, layer: "B" });
  }, [displayColMap]);

  // Sidebar fires cut-toggle with original-space columns (from fragmentStats which
  // use origToDisplayColIdx-remapped cuts) — but since the sidebar works from
  // displayCutPositions, its values are already in display space. Translate back.
  const handleSidebarCutToggleA = useCallback((displayCol: number) => {
    const origCol = displayColMap[displayCol] ?? displayCol;
    dispatchEdit({ type: "TOGGLE_CUT", afterCol: origCol, layer: "A" });
  }, [displayColMap]);

  const handleSidebarCutToggleB = useCallback((displayCol: number) => {
    const origCol = displayColMap[displayCol] ?? displayCol;
    dispatchEdit({ type: "TOGGLE_CUT", afterCol: origCol, layer: "B" });
  }, [displayColMap]);

  const handleFragmentRenamed = useCallback((displayKey: string, name: string) => {
    const cutKey = displayKey === "end" ? "end" : String(displayColMap[parseInt(displayKey)] ?? parseInt(displayKey));
    dispatchEdit({ type: "RENAME_FRAGMENT", cutKey, name, layer: "A" });
  }, [displayColMap]);

  const handleFragmentRenamedB = useCallback((displayKey: string, name: string) => {
    const cutKey = displayKey === "end" ? "end" : String(displayColMap[parseInt(displayKey)] ?? parseInt(displayKey));
    dispatchEdit({ type: "RENAME_FRAGMENT", cutKey, name, layer: "B" });
  }, [displayColMap]);

  const handleSidebarFragmentRenamed = useCallback((displayKey: string, name: string) => {
    const cutKey = displayKey === "end" ? "end" : String(displayColMap[parseInt(displayKey)] ?? parseInt(displayKey));
    dispatchEdit({ type: "RENAME_FRAGMENT", cutKey, name, layer: "A" });
  }, [displayColMap]);

  const handleSidebarFragmentRenamedB = useCallback((displayKey: string, name: string) => {
    const cutKey = displayKey === "end" ? "end" : String(displayColMap[parseInt(displayKey)] ?? parseInt(displayKey));
    dispatchEdit({ type: "RENAME_FRAGMENT", cutKey, name, layer: "B" });
  }, [displayColMap]);

  const renderedAlignment = useMemo(() => {
    return !displayAlignment
      ? undefined
      : (
        <div className="app-content">
          <AlignmentViewer
            alignment={displayAlignment}
            alignmentType={alignmentType}
            aaColorScheme={aaColorScheme}
            residueColoring={residueColoring}
            positionsToStyle={positionsToStyle}
            triggerShowSearch={triggerShowSearch}
            mainViewportVisibleChanged={(newIdxs) => {
              if (!shallowEqual(state.mainViewportVisibleIdxs, newIdxs)) {
                setState({
                  ...state,
                  mainViewportVisibleIdxs: newIdxs
                })
              }
            }}
            zoomLevel={zoomLevel}
            sortBy={sortBy}
            disableSearch={false}
            disableSearchKeyboardShortcut={false}
            showQuery={false}
            showConsensus={true}
            showAnnotations={showAnnotations}
            showDetailAnnotations={showDetailAnnotations}
            showLogo={showLogo}
            logoOptions={{
              svgId: logoSvgId,
              logoType: logoType
            }}
            barplots={barplotsProps}
            highlightColumnRange={highlightColumnRange}
            highlightRows={displayHighlightRows}
            showFragmentCutRow={true}
            cutPositions={displayCutPositions}
            fragmentNames={displayFragmentNames}
            onCutToggle={handleCutToggleDisplay}
            onFragmentRenamed={handleFragmentRenamed}
            cutPositionsB={showRowB ? displayCutPositionsB : undefined}
            fragmentNamesB={showRowB ? displayFragmentNamesB : undefined}
            onCutToggleB={showRowB ? handleCutToggleBDisplay : undefined}
            onFragmentRenamedB={showRowB ? handleFragmentRenamedB : undefined}
            xReplacements={xReplacements}
            onXReplacementsChange={(next) => dispatchEdit({ type: "SET_X_REPLACEMENTS", replacements: next })}
            activeLayer={activeLayer}
            onRowClick={handleSequenceSelect}
            onRowShiftClick={handleRowShiftClick}
            onRowDoubleClick={(seqIdx: number) => setPendingRemoveRow(seqIdx)}
            onTextSelected={handleTextSelected}
          ></AlignmentViewer>
        </div>
      )
  }, [
    displayAlignment,
    barplotsProps,
    logoType,
    highlightColumnRange,
    displayHighlightRows,
    positionsToStyle,
    residueColoring,
    logoSvgId,
    showAnnotations,
    showDetailAnnotations,
    showLogo,
    sortBy,
    state,
    aaColorScheme,
    alignmentType,
    zoomLevel,
    cutPositions,
    fragmentNames,
    fragmentNamesB,
    displayCutPositions,
    displayCutPositionsB,
    showRowB,
    activeLayer,
    xReplacements,
    handleCutToggleDisplay,
    handleCutToggleBDisplay,
    handleFragmentRenamed,
    handleFragmentRenamedB,
    handleSidebarFragmentRenamed,
    handleSidebarFragmentRenamedB,
    handleSequenceSelect,
    handleRowShiftClick,
    handleTextSelected,
  ]);

  //
  // the full settings box
  //
  const renderedSettingsBox = useMemo(() => {

    const alignmentDescription = alignment ? (
      <>
        <h3><strong>Alignment:</strong> {alignment.getName()}</h3>
        <h4>
          {`${alignment.getSequenceCount()} sequences (rows) and ${alignment.getSequenceLength()} positions (columns)`}
          {alignment.getNumberRemovedDuplicateSequences() > 0 ||
            alignment.getNumberDuplicateSequencesInAlignment() > 0 ? (
            <span className="duplicates-removed">
              {alignment.getNumberRemovedDuplicateSequences() > 0
                ? `${"\u2605"} ${alignment.getNumberRemovedDuplicateSequences()} duplicate sequences removed`
                : `${"\u2605"} contains ${alignment.getNumberDuplicateSequencesInAlignment()} duplicate sequences`}
            </span>
          ) : null}
        </h4>
      </>
    ) : (
      <></>
    );

    //
    // settings
    //
    return (
      <>
        {settings.dropZoneElement}
        <div style={{ display: alignment && !showSettings ? "none" : undefined }}>
          {settings.element}
        </div>

        <div className="app-header">
          <div className="settings-box">
            <form>
              <div className="settings-header">
                <h2>{`MSAEditor`}</h2>

                <div className="settings-alignment-description">
                  {alignmentDescription}
                </div>

                <a
                  className="github-link"
                  href="https://github.com/NikolaySimankov/MSAeditor"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Github Repository"
                >
                  <img
                    alt="MSAEditor GitHub Repo"
                    width="16"
                    height="16"
                    src={`${process.env.PUBLIC_URL}/github-mark.svg`}
                  />
                </a>

                <button
                  className={`download button-link${!alignment ? " hide" : ""}`}
                  type="button"
                  title="Download Full Viewport"
                  onClick={() => {
                    if (alignment) {
                      downloadFullViewportSVG({
                        alignment: alignment,
                        sortBy: sortBy,
                        alignmentType: alignmentType,
                        aaColorScheme: aaColorScheme,
                        positionsToStyle: positionsToStyle,
                        residueColoring: residueColoring,
                        logoSvgId: logoSvgId,
                        barplots: barplotsProps.map(bp => {
                          return {
                            svgId: bp.svgId,
                            title: bp.dataSeriesSet.map(ds => ds.description).join("/")
                          };
                        }),
                        includePositionAxis: true,
                        includeMetadata: true,
                        startSeqIdx: state.mainViewportVisibleIdxs?.seqIdxStart,
                        endSeqIdx: state.mainViewportVisibleIdxs?.seqIdxEnd,
                      });

                      //downloadLogoSVG({
                      //  svgId: logoSvgId,
                      //  alignment: alignment,
                      //  alignmentType: style.alignmentType,
                      //  colorScheme: style.selectedColorScheme,
                      //  positionsToStyle: positionsToStyle,
                      //  positionalAxis: {
                      //    numPos: alignment.getSequenceLength(),
                      //    posHeight: 10, posWidth: 7,
                      //    spaceBtwBarplotAndPositionalAxis: 5
                      //  }
                      //})

                      //downloadBarplotSVG({
                      //  alignment: alignment,
                      //  svgId: barplots[0].svgId,
                      //  positionalAxis: {
                      //    numPos: alignment.getSequenceLength(),
                      //    posHeight: 10, posWidth: 7,
                      //    spaceBtwBarplotAndPositionalAxis: 5
                      //  }
                      //})
                    }
                  }}
                >
                  <img
                    alt="Download Alignment"
                    width="16"
                    height="16"
                    src={`${process.env.PUBLIC_URL}/download.svg`}
                  />
                </button>

                <button
                  id="search-button"
                  className="search-button button-link"
                  type="button"
                  title="Browse"
                  onClick={() => {
                    const fileInput = document.getElementById("file-loader") as HTMLInputElement | null;
                    fileInput?.click();
                  }}
                >
                  <img
                    alt="Browse"
                    width="16"
                    height="16"
                    src={`${process.env.PUBLIC_URL}/search.svg`}
                  />
                </button>

                <button
                  id="settings-toggle-button"
                  className="button-link settings-toggle"
                  type="button"
                  style={{ paddingRight: 0 }}
                  title={showSettings ? "Hide Settings" : "Show Settings"}
                  onClick={() => {
                    setState({
                      ...state,
                      showSettings: !showSettings,
                    });
                  }}
                >
                  <img
                    alt="Show Settings Box"
                    width="16"
                    height="16"
                    src={`${process.env.PUBLIC_URL}/settings.svg`}
                  />
                </button>



                {/* Editing toolbar */}
                <span className="toolbar-separator" />

                <button
                  id="save-button"
                  className={`button-link toolbar-btn${!alignment ? " hide" : ""}`}
                  type="button"
                  title="Save MSA as FASTA"
                  onClick={handleSave}
                >
                  &#128190;
                </button>

                <button
                  id="export-fragments-button"
                  className={`button-link toolbar-btn${(!alignment || cutPositions.length === 0) ? " disabled-btn" : ""}`}
                  type="button"
                  title={cutPositions.length === 0
                    ? "No cut positions — click the cut-row to define fragment boundaries first"
                    : `Export ${cutPositions.length + 1} fragment(s) as FASTA files`}
                  onClick={handleExportFragments}
                  disabled={cutPositions.length === 0 || !alignment}
                >
                  &#9986; Export
                </button>

                {alignment && (
                  <>
                    <span className="toolbar-separator" />
                    <span className="toolbar-label">Active row:</span>
                    <button
                      className={`button-link toolbar-btn layer-btn${activeLayer === "A" ? " layer-btn-active" : ""}`}
                      type="button"
                      title="Edit Row A (primary cut row)"
                      onClick={() => setActiveLayer("A")}
                    >
                      Row A
                    </button>
                    {showRowB ? (
                      <>
                        <button
                          className={`button-link toolbar-btn layer-btn${activeLayer === "B" ? " layer-btn-active layer-btn-active-b" : ""}`}
                          type="button"
                          title="Edit Row B (secondary overlapping cut row)"
                          onClick={() => setActiveLayer("B")}
                        >
                          Row B
                        </button>
                        <button
                          className="button-link toolbar-btn layer-btn-remove"
                          type="button"
                          title="Remove Row B and clear its cuts"
                          onClick={() => {
                            setShowRowB(false);
                            setActiveLayer("A");
                            dispatchEdit({ type: "RESET_LAYER_B" });
                          }}
                        >
                          ✕ B
                        </button>
                      </>
                    ) : (
                      <button
                        className="button-link toolbar-btn layer-btn-add"
                        type="button"
                        title="Add a second overlapping cut row (Row B)"
                        onClick={() => { setShowRowB(true); setActiveLayer("B"); }}
                      >
                        + Row B
                      </button>
                    )}
                  </>
                )}

                <span className="toolbar-separator" />

                <button
                  id="undo-button"
                  className={`button-link toolbar-btn${!canUndo ? " disabled-btn" : ""}`}
                  type="button"
                  title="Undo"
                  onClick={handleUndo}
                  disabled={!canUndo}
                >
                  &#8630;
                </button>

                <button
                  id="redo-button"
                  className={`button-link toolbar-btn${!canRedo ? " disabled-btn" : ""}`}
                  type="button"
                  title="Redo"
                  onClick={handleRedo}
                  disabled={!canRedo}
                >
                  &#8631;
                </button>

                {/* Autofill X with threshold */}
                {alignment && (
                  <>
                    <span className="toolbar-separator" />
                    <div className="autofill-x-group">
                      <label className="autofill-x-label" title="Minimum robustness score (50–100%) for auto-filling X residues">
                        Threshold:
                        <input
                          type="range"
                          className="autofill-x-slider"
                          min={50}
                          max={100}
                          step={1}
                          value={autofillThreshold}
                          onChange={(e) => setAutofillThreshold(Number(e.target.value))}
                        />
                        <span className="autofill-x-value">{autofillThreshold}%</span>
                      </label>
                      <button
                        className="button-link toolbar-btn autofill-x-btn"
                        type="button"
                        title={`Auto-fill all X residues whose closest-sequence robustness ≥ ${autofillThreshold}%`}
                        onClick={handleAutofillX}
                      >
                        Autofill X
                      </button>
                    </div>
                  </>
                )}

                <span className="toolbar-separator" />

                <button
                  id="toggle-annotations-button"
                  className={`button-link toolbar-btn${!alignment ? " hide" : ""}`}
                  type="button"
                  title={showDetailAnnotations ? "Hide ID & %Identity columns" : "Show ID & %Identity columns"}
                  onClick={() => setShowDetailAnnotations(prev => !prev)}
                >
                  {showDetailAnnotations ? "\uD83D\uDCCB Hide Annotations" : "\uD83D\uDCCB Show Annotations"}
                </button>


              </div>
            </form>
          </div>
        </div>
      </>
    );
  }, [
    alignment,
    alignmentType,
    barplotsProps,
    aaColorScheme,
    positionsToStyle,
    residueColoring,
    logoSvgId,
    showSettings,
    settings.dropZoneElement,
    settings.element,
    sortBy,
    state,
    cutPositions,
    excludedRows,
    canUndo,
    canRedo,
    activeLayer,
    showRowB,
    showDetailAnnotations,
    autofillThreshold,
    handleSave,
    handleExportFragments,
    handleUndo,
    handleRedo,
    handleAutofillX,
  ]);

  return (
    <>
      {renderedSettingsBox}
      <div className={`fullscreen-loading-indicator ${alignmentLoading ? "" : "hidden"}`}>
        <div className="loader" />

        {
          //spinners from https://github.com/n3r4zzurr0/svg-spinners
        }
        {
          //<svg xmlns="http://www.w3.org/2000/svg" style={{margin: "auto", background: "#fff", display: "block"}} width="200px" height="200px" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid">
          //  <g transform="translate(20 20)">
          //    <rect x="-15" y="-15" width="30" height="30" fill="#e15b64">
          //      <animateTransform attributeName="transform" type="scale" repeatCount="indefinite" calcMode="spline" dur="1s" values="1;1;0.2;1;1" keyTimes="0;0.2;0.5;0.8;1" keySplines="0.5 0.5 0.5 0.5;0 0.1 0.9 1;0.1 0 1 0.9;0.5 0.5 0.5 0.5" begin="-0.4s"></animateTransform>
          //    </rect></g>
          //  <g transform="translate(50 20)">
          //    <rect x="-15" y="-15" width="30" height="30" fill="#f47e60">
          //      <animateTransform attributeName="transform" type="scale" repeatCount="indefinite" calcMode="spline" dur="1s" values="1;1;0.2;1;1" keyTimes="0;0.2;0.5;0.8;1" keySplines="0.5 0.5 0.5 0.5;0 0.1 0.9 1;0.1 0 1 0.9;0.5 0.5 0.5 0.5" begin="-0.3s"></animateTransform>
          //    </rect></g>
          //  <g transform="translate(80 20)">
          //    <rect x="-15" y="-15" width="30" height="30" fill="#f8b26a">
          //      <animateTransform attributeName="transform" type="scale" repeatCount="indefinite" calcMode="spline" dur="1s" values="1;1;0.2;1;1" keyTimes="0;0.2;0.5;0.8;1" keySplines="0.5 0.5 0.5 0.5;0 0.1 0.9 1;0.1 0 1 0.9;0.5 0.5 0.5 0.5" begin="-0.2s"></animateTransform>
          //    </rect></g>
          //  <g transform="translate(20 50)">
          //    <rect x="-15" y="-15" width="30" height="30" fill="#f47e60">
          //      <animateTransform attributeName="transform" type="scale" repeatCount="indefinite" calcMode="spline" dur="1s" values="1;1;0.2;1;1" keyTimes="0;0.2;0.5;0.8;1" keySplines="0.5 0.5 0.5 0.5;0 0.1 0.9 1;0.1 0 1 0.9;0.5 0.5 0.5 0.5" begin="-0.3s"></animateTransform>
          //    </rect></g>
          //  <g transform="translate(50 50)">
          //    <rect x="-15" y="-15" width="30" height="30" fill="#f8b26a">
          //      <animateTransform attributeName="transform" type="scale" repeatCount="indefinite" calcMode="spline" dur="1s" values="1;1;0.2;1;1" keyTimes="0;0.2;0.5;0.8;1" keySplines="0.5 0.5 0.5 0.5;0 0.1 0.9 1;0.1 0 1 0.9;0.5 0.5 0.5 0.5" begin="-0.2s"></animateTransform>
          //    </rect></g>
          //  <g transform="translate(80 50)">
          //    <rect x="-15" y="-15" width="30" height="30" fill="#abbd81">
          //      <animateTransform attributeName="transform" type="scale" repeatCount="indefinite" calcMode="spline" dur="1s" values="1;1;0.2;1;1" keyTimes="0;0.2;0.5;0.8;1" keySplines="0.5 0.5 0.5 0.5;0 0.1 0.9 1;0.1 0 1 0.9;0.5 0.5 0.5 0.5" begin="-0.1s"></animateTransform>
          //    </rect></g>
          //  <g transform="translate(20 80)">
          //    <rect x="-15" y="-15" width="30" height="30" fill="#f8b26a">
          //      <animateTransform attributeName="transform" type="scale" repeatCount="indefinite" calcMode="spline" dur="1s" values="1;1;0.2;1;1" keyTimes="0;0.2;0.5;0.8;1" keySplines="0.5 0.5 0.5 0.5;0 0.1 0.9 1;0.1 0 1 0.9;0.5 0.5 0.5 0.5" begin="-0.2s"></animateTransform>
          //    </rect></g>
          //  <g transform="translate(50 80)">
          //    <rect x="-15" y="-15" width="30" height="30" fill="#abbd81">
          //      <animateTransform attributeName="transform" type="scale" repeatCount="indefinite" calcMode="spline" dur="1s" values="1;1;0.2;1;1" keyTimes="0;0.2;0.5;0.8;1" keySplines="0.5 0.5 0.5 0.5;0 0.1 0.9 1;0.1 0 1 0.9;0.5 0.5 0.5 0.5" begin="-0.1s"></animateTransform>
          //    </rect></g>
          //  <g transform="translate(80 80)">
          //    <rect x="-15" y="-15" width="30" height="30" fill="#849b87">
          //      <animateTransform attributeName="transform" type="scale" repeatCount="indefinite" calcMode="spline" dur="1s" values="1;1;0.2;1;1" keyTimes="0;0.2;0.5;0.8;1" keySplines="0.5 0.5 0.5 0.5;0 0.1 0.9 1;0.1 0 1 0.9;0.5 0.5 0.5 0.5" begin="0s"></animateTransform>
          //    </rect></g>
          //  </svg>
        }
        {
          //<div className="spinner1">
          //<div className="circleHolder">
          //  <div className="circle1 spinner_b2T7z"/>
          //</div>
          //<div className="circleHolder">
          //  <div className="circle2 spinner_b2T7z spinner_YRVVz"/>
          //</div>
          //<div className="circleHolder">
          //  <div className="circle3 spinner_b2T7z spinner_c9oYz"/>
          //</div>
          //</div>
        }
        {
          //<svg width="96" height="96" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
          //  <circle className="spinner_b2T7" cx="4" cy="12" r="3"/>
          //  <circle className="spinner_b2T7 spinner_YRVV" cx="12" cy="12" r="3"/>
          //  <circle className="spinner_b2T7 spinner_c9oY" cx="20" cy="12" r="3"/>
          //</svg>
        }
        {
          //<svg 
          //  width="96" 
          //  height="96" 
          //  viewBox="0 0 24 24"
          //  xmlns="http://www.w3.org/2000/svg">
          //  <rect className="spinner_zWVm" x="1" y="1" width="7.33" height="7.33"/>
          //  <rect className="spinner_gfyD" x="8.33" y="1" width="7.33" height="7.33"/>
          //  <rect className="spinner_T5JJ" x="1" y="8.33" width="7.33" height="7.33"/>
          //  <rect className="spinner_E3Wz" x="15.66" y="1" width="7.33" height="7.33"/>
          //  <rect className="spinner_g2vs" x="8.33" y="8.33" width="7.33" height="7.33"/>
          //  <rect className="spinner_ctYB" x="1" y="15.66" width="7.33" height="7.33"/>
          //  <rect className="spinner_BDNj" x="15.66" y="8.33" width="7.33" height="7.33"/>
          //  <rect className="spinner_rCw3" x="8.33" y="15.66" width="7.33" height="7.33"/>
          //  <rect className="spinner_Rszm" x="15.66" y="15.66" width="7.33" height="7.33"/>
          //</svg>
        }
      </div>
      {/*renderedSettingsBox*/}
      {renderedAlignment}
      {alignment && (
        <SequenceSidebar
          alignment={alignment}
          width={sidebarWidth}
          onWidthChange={setSidebarWidth}
          onHitSelect={handleMotifHitSelect}
          onSequenceSelect={handleSequenceSelect}
          onSequenceMultiSelect={handleSequenceMultiSelect}
          selectedRows={selectedRows}
          excludedRows={excludedRows}
          onRowExcludeToggle={handleToggleRowExcluded}
          onExcludeMultiple={handleExcludeMultiple}
          setMotifQueryRef={triggerSetMotifQuery}
          cutPositions={displayCutPositions}
          fragmentNames={displayFragmentNames}
          cutPositionsB={showRowB ? displayCutPositionsB : undefined}
          fragmentNamesB={showRowB ? displayFragmentNamesB : undefined}
          onCutToggle={handleSidebarCutToggleA}
          onCutToggleB={showRowB ? handleSidebarCutToggleB : undefined}
          numColumns={alignment.getSequenceLength()}
          onFragmentSelect={handleFragmentSelect}
          onFragmentRenamed={handleSidebarFragmentRenamed}
          onFragmentRenamedB={showRowB ? handleSidebarFragmentRenamedB : undefined}
        />
      )}

      {/* Confirmation popup for row removal */}
      {pendingRemoveRow !== null && alignment && (() => {
        const seq = alignment.getSequences(sortBy)[pendingRemoveRow];
        const seqId = seq?.annotations[DEFAULT_ANNOTATION_FIELDS.ID] ?? `Row ${pendingRemoveRow + 1}`;
        const isExcluded = excludedRows.includes(pendingRemoveRow);
        return (
          <div className="confirm-overlay" onClick={() => setPendingRemoveRow(null)}>
            <div className="confirm-dialog" onClick={(e) => e.stopPropagation()}>
              <p>
                {isExcluded
                  ? <>Restore sequence <strong>{seqId}</strong> (row {pendingRemoveRow + 1}) back into the MSA?</>
                  : <>Remove sequence <strong>{seqId}</strong> (row {pendingRemoveRow + 1}) from the MSA?</>}
              </p>
              <div className="confirm-buttons">
                <button
                  className="confirm-btn confirm-yes"
                  onClick={() => {
                    handleToggleRowExcluded(pendingRemoveRow);
                    setPendingRemoveRow(null);
                  }}
                >
                  {isExcluded ? "Restore" : "Remove"}
                </button>
                <button
                  className="confirm-btn confirm-no"
                  onClick={() => setPendingRemoveRow(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {sessionChecksumWarning && (
        <div className="confirm-overlay" onClick={() => setSessionChecksumWarning(null)}>
          <div className="confirm-dialog" onClick={(e) => e.stopPropagation()}>
            <p><strong>Alignment mismatch</strong></p>
            <p>
              The session file was saved with a different alignment than the one
              currently loaded. Cut positions may no longer correspond to the
              correct columns.
            </p>
            <p>Load the session anyway?</p>
            <div className="confirm-buttons">
              <button
                className="confirm-btn confirm-yes confirm-warn"
                onClick={() => {
                  const proceed = sessionChecksumWarning.proceed;
                  setSessionChecksumWarning(null);
                  proceed();
                }}
              >
                Load anyway
              </button>
              <button
                className="confirm-btn confirm-no"
                onClick={() => setSessionChecksumWarning(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {duplicateFragWarning && (
        <div className="confirm-overlay" onClick={() => setDuplicateFragWarning(null)}>
          <div className="confirm-dialog" onClick={(e) => e.stopPropagation()}>
            <p><strong>Duplicate fragment names detected:</strong></p>
            <ul className="duplicate-frags-list">
              {duplicateFragWarning.duplicates.map(name => (
                <li key={name}><strong>{name}</strong></li>
              ))}
            </ul>
            <p>Fragments with the same name will overwrite each other in the export. Export anyway?</p>
            <div className="confirm-buttons">
              <button className="confirm-btn confirm-yes confirm-warn"
                onClick={() => { const p = duplicateFragWarning.proceed; setDuplicateFragWarning(null); p(); }}>
                Export anyway
              </button>
              <button className="confirm-btn confirm-no" onClick={() => setDuplicateFragWarning(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};