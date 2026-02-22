import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import "./App.scss";
import { downloadFullViewportSVG } from "./common/FileExporter"
import { 
  AlignmentViewer, 
  IBarplotExposedProps
} from "./components/AlignmentViewerHook";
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
interface IEditSnapshot {
  cutPositions: number[];
  fragmentNames: string[];
  excludedRows: number[];
}
interface IEditHistory {
  past: IEditSnapshot[];
  present: IEditSnapshot;
  future: IEditSnapshot[];
}
type EditAction =
  | { type: "TOGGLE_CUT"; afterCol: number }
  | { type: "RENAME_FRAGMENT"; fragIdx: number; name: string }
  | { type: "TOGGLE_ROW_EXCLUDED"; rowIdx: number }
  | { type: "UNDO" }
  | { type: "REDO" };

function editReducer(state: IEditHistory, action: EditAction): IEditHistory {
  const applyPresent = (next: IEditSnapshot): IEditHistory => ({
    past: [...state.past, state.present],
    present: next,
    future: [],
  });
  switch (action.type) {
    case "TOGGLE_CUT": {
      const prev = state.present.cutPositions;
      const next = prev.includes(action.afterCol)
        ? prev.filter((c) => c !== action.afterCol)
        : [...prev, action.afterCol];
      return applyPresent({ ...state.present, cutPositions: next });
    }
    case "RENAME_FRAGMENT": {
      const names = [...state.present.fragmentNames];
      names[action.fragIdx] = action.name;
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
  }
}
const initialEditHistory: IEditHistory = {
  past: [],
  present: { cutPositions: [], fragmentNames: [], excludedRows: [] },
  future: [],
};

export default function App(){
  const triggerShowSearch = React.useRef<() => void | undefined>();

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

  // Always add sidebar-open class since sidebar is permanently visible
  useEffect(() => {
    const root = document.getElementById('root');
    if (root) {
      root.classList.add('sidebar-open');
    }
    return () => {
      root?.classList.remove('sidebar-open');
    };
  }, []);

  const [highlightColumnRange, setHighlightColumnRange] = useState<
    { startCol: number; endCol: number } | undefined
  >(undefined);

  const [highlightRowRange, setHighlightRowRange] = useState<
    { startRow: number; endRow: number } | undefined
  >(undefined);

  // Edit history (cuts, fragment names, excluded rows)
  const [editHistory, dispatchEdit] = useReducer(editReducer, initialEditHistory);
  const { cutPositions, fragmentNames, excludedRows } = editHistory.present;
  const canUndo = editHistory.past.length > 0;
  const canRedo = editHistory.future.length > 0;

  const handleCutToggle = useCallback((afterCol: number) => {
    dispatchEdit({ type: "TOGGLE_CUT", afterCol });
  }, []);

  const handleFragmentRenamed = useCallback((fragIdx: number, name: string) => {
    dispatchEdit({ type: "RENAME_FRAGMENT", fragIdx, name });
  }, []);

  const handleToggleRowExcluded = useCallback((rowIdx: number) => {
    dispatchEdit({ type: "TOGGLE_ROW_EXCLUDED", rowIdx });
  }, []);

  const handleUndo = useCallback(() => dispatchEdit({ type: "UNDO" }), []);
  const handleRedo = useCallback(() => dispatchEdit({ type: "REDO" }), []);

  const hideSettingsFn = useCallback(()=>{
    setState({
      ...state,
      showSettings: false
    });
  }, [
    state
  ]);

  const settings = useAV2Settings({
    requestSettingsClose: hideSettingsFn,
    useUrlAndLocalstorage: true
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
    barplots
  } = settings.currentlySelectedProperties;

  //const colorScheme = aaColorScheme;

  // ── Display alignment: filter out excluded rows ────────────────────────────
  const { displayAlignment, origToDisplayIdx } = useMemo(() => {
    if (!alignment || excludedRows.length === 0) {
      // No exclusions → identity mapping
      const identity = new Map<number, number>();
      const seqs = alignment?.getSequences() ?? [];
      seqs.forEach((_, i) => identity.set(i, i));
      return { displayAlignment: alignment, origToDisplayIdx: identity };
    }
    const excludedSet = new Set(excludedRows);
    const allSeqs = alignment.getSequences(); // input order
    const kept: typeof allSeqs = [];
    const mapping = new Map<number, number>();
    allSeqs.forEach((seq, origIdx) => {
      if (!excludedSet.has(origIdx)) {
        mapping.set(origIdx, kept.length);
        kept.push(seq);
      }
    });
    const filtered = new Alignment({
      name: alignment.getName(),
      sequencesAsInput: kept,
      supressParseTime: true,
    });
    return { displayAlignment: filtered, origToDisplayIdx: mapping };
  }, [alignment, excludedRows]);

  const handleSequenceSelect = useCallback((seqIdx: number | null) => {
    if (seqIdx === null) {
      setHighlightRowRange(undefined);
      return;
    }
    // Store the original index for the highlight
    setHighlightRowRange({ startRow: seqIdx, endRow: seqIdx });
    // Scroll to the mapped index in the display alignment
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

  // Map highlight row range from original indices to display indices
  const displayHighlightRowRange = useMemo(() => {
    if (!highlightRowRange) return undefined;
    const startDisplay = origToDisplayIdx.get(highlightRowRange.startRow);
    const endDisplay = origToDisplayIdx.get(highlightRowRange.endRow);
    if (startDisplay === undefined || endDisplay === undefined) return undefined;
    return { startRow: startDisplay, endRow: endDisplay };
  }, [highlightRowRange, origToDisplayIdx]);

  //
  // MSA editing: save / export helpers
  //
  const buildFastaForColumns = useCallback((
    startCol: number, endCol: number, excludedSet: Set<number>
  ) => {
    if (!alignment) return "";
    const sequences = alignment.getSequences(sortBy);
    const lines: string[] = [];
    sequences.forEach((seq, seqIdx) => {
      if (excludedSet.has(seqIdx)) return;
      const id =
        seq.annotations[DEFAULT_ANNOTATION_FIELDS.ACTUAL_ID] ||
        seq.annotations[DEFAULT_ANNOTATION_FIELDS.ID] ||
        `seq${seqIdx + 1}`;
      const subSeq = seq.sequence.slice(startCol, endCol + 1);
      lines.push(`>${id}\n${subSeq}`);
    });
    return lines.join("\n");
  }, [alignment, sortBy]);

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

  const handleSave = useCallback(async () => {
    if (!alignment) return;
    const excludedSet = new Set(excludedRows);
    const numCols = alignment.getSequenceLength();
    const content = buildFastaForColumns(0, numCols - 1, excludedSet);
    const filename = `${alignment.getName().replace(/\.[^.]+$/, "")}.fa`;

    // Try File System Access API to let user choose save location
    if (typeof (window as any).showSaveFilePicker === "function") {
      try {
        const fileHandle = await (window as any).showSaveFilePicker({
          suggestedName: filename,
          types: [{
            description: "FASTA file",
            accept: { "text/plain": [".fa", ".fasta", ".a2m"] },
          }],
        });
        const writable = await fileHandle.createWritable();
        await writable.write(content);
        await writable.close();
        return;
      } catch (err: any) {
        if (err?.name === "AbortError") return;
      }
    }
    downloadText(content, filename);
  }, [alignment, excludedRows, buildFastaForColumns, downloadText]);

  const handleExportFragments = useCallback(async () => {
    if (!alignment) return;
    const numCols = alignment.getSequenceLength();
    const excludedSet = new Set(excludedRows);
    const sortedCuts = [...new Set(cutPositions)].sort((a, b) => a - b);

    // Build fragment boundaries (same logic as FragmentCutRow)
    const frags: Array<{ name: string; startCol: number; endCol: number }> = [];
    let fragStart = 0;
    for (const cut of sortedCuts) {
      if (cut >= fragStart && cut < numCols - 1) {
        frags.push({
          name: fragmentNames[frags.length] ?? `Fragment_${frags.length + 1}`,
          startCol: fragStart,
          endCol: cut,
        });
        fragStart = cut + 1;
      }
    }
    frags.push({
      name: fragmentNames[frags.length] ?? `Fragment_${frags.length + 1}`,
      startCol: fragStart,
      endCol: numCols - 1,
    });

    // Base name: input file name without extension
    const baseName = alignment.getName().replace(/\.[^.]+$/, "");

    // Build filename for each fragment: baseName_fragmentName.fa
    const buildFilename = (fragName: string) => {
      const safeName = fragName.replace(/[^a-zA-Z0-9_\-. ]/g, "_");
      return `${baseName}_${safeName}.fa`;
    };

    // Try File System Access API to write directly to a user-chosen folder
    if (typeof (window as any).showDirectoryPicker === "function") {
      try {
        const dirHandle: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({
          mode: "readwrite",
        });
        for (const frag of frags) {
          const content = buildFastaForColumns(frag.startCol, frag.endCol, excludedSet);
          const filename = buildFilename(frag.name);
          const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
          const writable = await (fileHandle as any).createWritable();
          await writable.write(content);
          await writable.close();
        }
        return; // success — no fallback needed
      } catch (err: any) {
        // User cancelled the picker or API error — fall through to download
        if (err?.name === "AbortError") return;
      }
    }

    // Fallback: bundle all fragment files into a ZIP and download
    const zip = new JSZip();
    const folderName = `${baseName}_fragments`;
    const folder = zip.folder(folderName)!;
    for (const frag of frags) {
      const content = buildFastaForColumns(frag.startCol, frag.endCol, excludedSet);
      folder.file(buildFilename(frag.name), content);
    }
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${folderName}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [alignment, excludedRows, cutPositions, fragmentNames, buildFastaForColumns, downloadText]);

  // Remove / restore the currently highlighted row
  const handleRemoveHighlightedRow = useCallback(() => {
    if (highlightRowRange !== undefined) {
      handleToggleRowExcluded(highlightRowRange.startRow);
    }
  }, [highlightRowRange, handleToggleRowExcluded]);

  //
  // settings box and main app rendering
  //
  const logoSvgId = alignment ? `logo-${alignment.getUUID()}` : "logoplot";

  const barplotsProps: IBarplotExposedProps[] = useMemo(()=>{
    return !alignment ? [] : barplots.map((bp)=>{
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

  const renderedAlignment = useMemo(()=>{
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
            mainViewportVisibleChanged={(newIdxs)=>{
              if(!shallowEqual(state.mainViewportVisibleIdxs, newIdxs)){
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
            showLogo={showLogo}
            logoOptions={{
              svgId: logoSvgId,
              logoType: logoType
            }}
            barplots={barplotsProps}
            highlightColumnRange={highlightColumnRange}
            highlightRowRange={displayHighlightRowRange}
            showFragmentCutRow={true}
            cutPositions={cutPositions}
            fragmentNames={fragmentNames}
            onCutToggle={handleCutToggle}
            onFragmentRenamed={handleFragmentRenamed}
          ></AlignmentViewer>
        </div>
      )
  }, [
    displayAlignment,
    barplotsProps,
    logoType,
    highlightColumnRange,
    displayHighlightRowRange,
    positionsToStyle,
    residueColoring,
    logoSvgId,
    showAnnotations,
    showLogo,
    sortBy,
    state,
    aaColorScheme,
    alignmentType,
    zoomLevel,
    cutPositions,
    fragmentNames,
    handleCutToggle,
    handleFragmentRenamed,
  ]);

  //
  // the full settings box
  //
  const renderedSettingsBox = useMemo(()=>{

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
        <div style={{display: alignment && !showSettings ? "none" : undefined}}>
          {settings.element}
        </div>

        <div className="app-header">
          <div className="settings-box">
            <form>
              <div className="settings-header">
                <h2>{`AlignmentViewer 2.0`}</h2>

                <div className="settings-alignment-description">
                  {alignmentDescription}
                </div>

                <a
                  className="github-link"
                  href="https://github.com/sanderlab/AlignmentViewer2.0"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Github Repository"
                >
                  <img
                    alt="Alignment Viewer 2.0 GitHub Repo"
                    width="16"
                    height="16"
                    src={`${process.env.PUBLIC_URL}/github-mark.svg`}
                  /> 
                </a>
    
                <button
                  className={`download button-link${!alignment ? " hide" : ""}`}
                  type="button"
                  title="Download Full Viewport"
                  onClick={()=>{
                    if (alignment){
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
                            title: bp.dataSeriesSet.map(ds=>ds.description).join("/")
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
                  title="Show Search"
                  onClick={() => {
                    if(triggerShowSearch.current) triggerShowSearch.current();
                  }}
                >
                  <img
                    alt="Show Search"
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
                  onClick={()=>{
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

                {alignment && highlightRowRange !== undefined && (
                  <>
                    <span className="toolbar-separator" />
                    <button
                      id="remove-row-button"
                      className="button-link toolbar-btn remove-row-btn"
                      type="button"
                      title={
                        excludedRows.includes(highlightRowRange.startRow)
                          ? `Restore row ${highlightRowRange.startRow + 1}`
                          : `Remove row ${highlightRowRange.startRow + 1} from MSA`
                      }
                      onClick={handleRemoveHighlightedRow}
                    >
                      {excludedRows.includes(highlightRowRange.startRow) ? "\u21A9 Restore Row" : "\u2715 Remove Row"}
                    </button>
                  </>
                )}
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
    highlightRowRange,
    canUndo,
    canRedo,
    handleSave,
    handleExportFragments,
    handleUndo,
    handleRedo,
    handleRemoveHighlightedRow,
  ]);
  
  return (
    <>
      { renderedSettingsBox }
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
          onHitSelect={handleMotifHitSelect}
          onSequenceSelect={handleSequenceSelect}
          excludedRows={excludedRows}
          onRowExcludeToggle={handleToggleRowExcluded}
        />
      )}
    </>
  );
};