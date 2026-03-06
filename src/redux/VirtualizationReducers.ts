import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

//
// Virtualization is done on each axis individually. 
// Synchronization (NOT IMPLEMENTED):
// - If 2+ axes are to be synced and have the same cellSizePx (e.g., 
//   horizontal sync between logo, barplot and main msa viewport), they 
//   should use the same "IGenericAxis" state. 
// - If 2+ axes are to be synced and and have different cellSizePx (e.g.,
//   vertical axis of minimap and main msa viewport), then each should
//   each have their own "IGenericVirtualization" states. In the future
//   this could be added as separate axes and tracked in the virtualization
//   but edge cases make it difficult to synchronize algorithmically (see
//   UPDATE below - I tried and ran into issues).
//
export interface IGenericVirtualizationEditable {
  //ONLY SET BY CALLER - used to enforce only a single controller 
  //container is used for initialization and sizing
  controllerContainerId: string;

  //ONLY SET BY CALLER
  cellCount: number;

  //ONLY SET BY CALLER - the div / viewport size
  containerSizePx: number;

  //ONLY SET BY CALLER - the width of each column or height of each row
  cellSizePx: number;

  //CALCULATED AND SET BY CALLER [will be clamped if out of bounds] 
  worldOffsetPx: number;

  //CALCULATED FROM CALLER-PROVIDED PIXEL OFFSET
  hoveredEvent?: {
    cellIdx: number;
    containerOffsetCellStartPx: number;
    containerOffsetCellMiddlePx: number;
    containerOffsetCellEndPx: number;
  };
}

type CalculatedOffsetsType = ReturnType<typeof calculateOffsets>;
export interface IGenericVirtualizationComplete extends
  IGenericVirtualizationEditable,
  CalculatedOffsetsType { }

export interface IGenericVirtualizations {
  [virtualizationUUID: string]: IGenericVirtualizationComplete
}

//
// Functions for mutating state based on update requests
//
//const updateOffsets = (
//  virtualization: IGenericVirtualization, 
//  baseOffsetsOnAxis?: IGenericAxis,   //adjust other axes to this one
//) => {
//  const {
//    cellCount,
//    axes
//  } = virtualization;
//
//  //default to the first axis if there is nothing being (this should only
//  //happens at initialization)
//  baseOffsetsOnAxis = baseOffsetsOnAxis ? baseOffsetsOnAxis : axes[0];
//
//  //Interpolate between different potential scales. The scales go from zero to
//  //the maxOffset for each virtualized axis
//  const updatedAxisWorldSize = cellCount * baseOffsetsOnAxis.cellSizePx;
//
//  //compute max amount world can be offset - clamp to zero if world smaller than container
//  let updatedAxisMaxOffset = updatedAxisWorldSize - baseOffsetsOnAxis.containerSizePx;
//  updatedAxisMaxOffset = updatedAxisMaxOffset >= 0 
//    ? updatedAxisMaxOffset 
//    : 0;
//  
//  //clamp update if necessary
//  baseOffsetsOnAxis.worldOffsetPx = baseOffsetsOnAxis.worldOffsetPx < 0
//    ? 0
//    : baseOffsetsOnAxis.worldOffsetPx > updatedAxisMaxOffset
//      ? updatedAxisMaxOffset
//      : baseOffsetsOnAxis.worldOffsetPx;
//  
//  //
//  //
//  //
//
//  //
//  // set offsets on all virtualized axes
//  // UPDATE: The problem with multiple axes is that if the updating axis fits 
//  //         into the container as is, then the clamped "updatedAxisMaxOffset" 
//  //         becomes zero and it is unclear how to deal with interpolation with 
//  //         other axes. Switching to a single axis for now - interpolation will
//  //         then be done custom in any axis that need synchronization and have a
//  //         different cellSsize.
//  //
//
//  for (const ax of axes){ //forEach has incorrect typescript error on updatedAxis 
//    const axWorldSizePx = cellCount * ax.cellSizePx;
//    const axMaxOffset = axWorldSizePx - ax.containerSizePx;
//
//    /***********************************
//     * interpolate between scales [0, updatedAxisMaxOffset] and [0, axMaxOffset]
//     *      y = y1 + ((x – x1)/(x2 - x1) * (y2 - y1))
//     *      where: 
//     *        x1 and y1 = 0
//     *        x = updatedAxis.worldOffsetPx
//     *        x2 = updatedAxisMaxOffset
//     *        y2 = axMaxOffset
//     *      y = 0 + ((updatedAxis.worldOffsetPx - 0)/(updatedAxisMaxOffset-0)) * axMaxOffset
//     */
//    ax.worldOffsetPx = (baseOffsetsOnAxis.worldOffsetPx / updatedAxisMaxOffset) * axMaxOffset;
//    //TODO: is there a need to clamp? I don't think so since we clamp the top above..
//  }
//}



/**
 * Calculate all derived virtualization offsets from the editable base props.
 *
 * When the full world render fits inside the viewport container the function
 * returns defaults that render every cell with no offset adjustment.
 * When the world is larger than the container, it computes:
 *   - `firstIdxToRender` / `lastIdxToRender`: the slice of cells visible in
 *     the current scroll window (±1 extra cell for partially-visible leading/
 *     trailing cells).
 *   - `offsetForRenderingIdxsOnly`: the sub-pixel offset applied to the
 *     rendered slice so it visually aligns with the world scroll position.
 *   - `subsetRenderSizePx`: pixel height/width of the rendered cell slice.
 *
 * @param props Editable virtualization state (cell count, sizes, world offset).
 * @returns The full set of computed offset values to be merged into state.
 */
const calculateOffsets = (
  props: IGenericVirtualizationEditable
) => {
  const {
    cellCount,
    cellSizePx,
    containerSizePx,
    worldOffsetPx
  } = props;

  //initialize return object assuming render fully fits into viewport container
  const toReturn = {

    //
    //FIXED PROPERTIES
    //

    //for virtualizaitons that fully render all ids and then shift
    //within the viewport
    worldOffsetPx: worldOffsetPx, //FIXED

    //the size of a full render (if all cells are rendered)
    worldRenderSizePx: cellCount * cellSizePx, //FIXED

    //
    //PROPERTIES ADJUSTED BELOW AS NEEDED
    //

    //the first and last idx to render //adjusted below
    firstIdxToRender: 0,
    lastIdxToRender: cellCount - 1,
    numIdxsToRender: cellCount,

    //for virtualizaitons that render only the idxs in the viewport container
    offsetForRenderingIdxsOnly: 0, //adjusted below

    //the rendered size if everything doesn't fit into the container viewport
    //later this is adjusted to equal:
    //    (lastIdxToRender-firstIdxToRender+1) * cellSize
    subsetRenderSizePx: cellCount * cellSizePx,
  }

  if (toReturn.worldRenderSizePx > containerSizePx) {
    //the viewport isn't large enough to fit the entire virtualization 
    //without offsetting - do some math
    const startInMiddleOfCell = worldOffsetPx % cellSizePx !== 0;
    const endInMiddleOfCell =
      (worldOffsetPx + containerSizePx) % cellSizePx !== 0;

    let firstRenderedCellIdx = Math.ceil(worldOffsetPx / cellSizePx);
    let numCellsToRender = Math.floor(containerSizePx / cellSizePx);
    if (startInMiddleOfCell && (firstRenderedCellIdx - 1) >= 0) {
      numCellsToRender += 1;
      firstRenderedCellIdx -= 1;
    }
    if (
      endInMiddleOfCell && (firstRenderedCellIdx + numCellsToRender + 1) <
      cellCount
    ) {
      numCellsToRender += 1;
    }

    //edge case: screen height < 1 line or width < 1 column. Show at least one in that case.
    numCellsToRender = (
      (numCellsToRender < 1) && (cellCount > 0)
    )
      ? 1
      : numCellsToRender;

    //update return object
    toReturn.offsetForRenderingIdxsOnly = -( //wrong?
      worldOffsetPx % cellSizePx
    );
    toReturn.subsetRenderSizePx = cellSizePx * numCellsToRender;
    toReturn.firstIdxToRender = firstRenderedCellIdx;
    toReturn.lastIdxToRender = firstRenderedCellIdx + numCellsToRender - 1;
    toReturn.numIdxsToRender = numCellsToRender;
  }
  return toReturn;
}

//
// Functions for mutating state based on update requests
//

/**
 * Clamp the world offset to the valid scroll range and then recompute all
 * derived offset properties in-place on the given virtualization object.
 *
 * The maximum allowed offset is `max(0, worldRenderSizePx - containerSizePx)`.
 * Any value outside this range is clamped before offsets are recalculated.
 *
 * @param virtualization The complete virtualization state to mutate in-place.
 */
const checkAndFixWorldOffset = (
  virtualization: IGenericVirtualizationComplete
) => {
  const {
    cellCount,
    cellSizePx,
    containerSizePx,
    worldOffsetPx
  } = virtualization;
  const axisWorldSize = cellCount * cellSizePx;

  //compute max amount world can be offset - clamp to zero if world smaller 
  //than container
  let axisMaxOffset = axisWorldSize - containerSizePx;
  axisMaxOffset = axisMaxOffset >= 0
    ? axisMaxOffset
    : 0;

  //clamp update if necessary
  virtualization.worldOffsetPx = worldOffsetPx < 0
    ? 0
    : worldOffsetPx > axisMaxOffset
      ? axisMaxOffset
      : worldOffsetPx;

  //attach offsets
  const offsets = calculateOffsets(virtualization);
  virtualization.worldOffsetPx = offsets.worldOffsetPx;
  virtualization.worldRenderSizePx = offsets.worldRenderSizePx;
  virtualization.firstIdxToRender = offsets.firstIdxToRender;
  virtualization.lastIdxToRender = offsets.lastIdxToRender;
  virtualization.numIdxsToRender = offsets.numIdxsToRender;
  virtualization.offsetForRenderingIdxsOnly = offsets.offsetForRenderingIdxsOnly;
  virtualization.subsetRenderSizePx = offsets.subsetRenderSizePx;
}


//
// define the reducers
//
const genericReducers = {

  //
  //initialization of a new alignment
  //
  /**
   * Initialize a brand-new virtualization entry in the Redux store.
   * If a virtualization with the same ID already exists it is overwritten.
   *
   * @param action.payload.virtualizationId Unique string key for this axis.
   * @param action.payload.virtualization   Initial editable properties.
   */
  initializeNewVirtualization: (
    state: IGenericVirtualizations,
    action: PayloadAction<{
      virtualizationId: string;
      virtualization: IGenericVirtualizationEditable;
    }>
  ) => {
    const {
      virtualizationId,
      virtualization
    } = action.payload;

    const newCompleteVirtualization = {
      ...virtualization,
      ...calculateOffsets(virtualization)
    };

    state[virtualizationId] = newCompleteVirtualization;
  },

  //
  // update cell (row/column) count
  //
  /**
   * Update the number of cells (rows or columns) in a virtualization.
   * Triggers an offset recalculation so the viewport remains valid.
   *
   * @param action.payload.virtualizationId The virtualization to update.
   * @param action.payload.cellCount        The new total cell count.
   */
  setCellCount: (
    state: IGenericVirtualizations,
    action: PayloadAction<{
      virtualizationId: string;
      cellCount: number;
    }>
  ) => {
    const {
      virtualizationId,
      cellCount
    } = action.payload;

    if (state[virtualizationId].cellCount !== cellCount) {
      state[virtualizationId].cellCount = cellCount;
      checkAndFixWorldOffset(state[virtualizationId]);
    }
  },

  //
  // update cell size (height/width)
  //
  /**
   * Update the pixel size of each individual cell (column width or row height).
   * The world offset is scaled proportionally so the same relative position
   * remains visible after the size change.
   *
   * @param action.payload.virtualizationId The virtualization to update.
   * @param action.payload.cellSizePx       New cell size in pixels.
   */
  setCellSize: (
    state: IGenericVirtualizations,
    action: PayloadAction<{
      virtualizationId: string;
      cellSizePx: number;
    }>
  ) => {
    const {
      cellSizePx,
      virtualizationId,
    } = action.payload;

    if (state[virtualizationId].cellSizePx !== cellSizePx) {
      //recalculate world offset keep it in the same position as it was
      //originally even though the cell size is changing
      state[virtualizationId].worldOffsetPx =
        state[virtualizationId].worldOffsetPx /  //original offset
        state[virtualizationId].cellSizePx *     //put into "cell space"
        cellSizePx; //update to new cell size

      state[virtualizationId].cellSizePx = cellSizePx;
      checkAndFixWorldOffset(state[virtualizationId]);
    }
  },

  //
  // update cell size (height/width)
  //
  /**
   * Update the pixel size of the scrollable viewport container.
   * Triggers an offset recalculation so the viewport remains valid.
   *
   * @param action.payload.virtualizationId The virtualization to update.
   * @param action.payload.containerSizePx  New container size in pixels.
   */
  setContainerSize: (
    state: IGenericVirtualizations,
    action: PayloadAction<{
      virtualizationId: string;
      containerSizePx: number;
    }>
  ) => {
    const {
      virtualizationId,
      containerSizePx,
    } = action.payload;

    if (state[virtualizationId].containerSizePx !== containerSizePx) {
      state[virtualizationId].containerSizePx = containerSizePx;
      checkAndFixWorldOffset(state[virtualizationId]);
    }
  },

  //
  // update cell size (height/width)
  //
  /**
   * Scroll the virtualization to a new world offset.
   * The value is clamped to the valid range `[0, worldRenderSizePx - containerSizePx]`
   * before being stored.
   *
   * @param action.payload.virtualizationId The virtualization to scroll.
   * @param action.payload.worldOffsetPx    Target scroll position in pixels.
   */
  setWorldOffset: (
    state: IGenericVirtualizations,
    action: PayloadAction<{
      virtualizationId: string;
      worldOffsetPx: number;
    }>
  ) => {
    const {
      virtualizationId,
      worldOffsetPx,
    } = action.payload;
    if (state[virtualizationId].worldOffsetPx !== worldOffsetPx) {
      state[virtualizationId].worldOffsetPx = worldOffsetPx;
      checkAndFixWorldOffset(state[virtualizationId]);
    }
  },

  //
  //
  //
  /**
   * Record the hovered cell based on a mouse offset within the container.
   * When `mouseContainerOffsetPx` is `undefined` the hover state is cleared.
   * Computes `cellIdx`, `containerOffsetCellStartPx`, `containerOffsetCellMiddlePx`,
   * and `containerOffsetCellEndPx` so consumers can position tooltips and
   * highlight overlays without repeating the math.
   *
   * @param action.payload.virtualizationId   The virtualization to update.
   * @param action.payload.mouseContainerOffsetPx Mouse position (px) inside
   *   the viewport container, or `undefined` to clear the hover state.
   */
  setHoveredOffset: (
    state: IGenericVirtualizations,
    action: PayloadAction<{
      virtualizationId: string;
      mouseContainerOffsetPx?: number;
    }>
  ) => {
    const {
      virtualizationId,
      mouseContainerOffsetPx,
    } = action.payload;

    if (mouseContainerOffsetPx === undefined) {
      state[virtualizationId].hoveredEvent = undefined;
    }
    else { //compute what cell the offset refers to
      const {
        offsetForRenderingIdxsOnly,
        firstIdxToRender,
        lastIdxToRender,
        cellSizePx,
        hoveredEvent
      } = state[virtualizationId];

      const mouseOffsetFromFirstIdx = (
        mouseContainerOffsetPx - offsetForRenderingIdxsOnly
      );
      const numCellsFromStartIdx = Math.floor(mouseOffsetFromFirstIdx / cellSizePx);
      const cellIdxHovered = firstIdxToRender + numCellsFromStartIdx;
      if (cellIdxHovered > lastIdxToRender) {
        //don't allow  hover events outside viewport (matters when small)
        if (hoveredEvent !== undefined) {  //only mutate if changed
          state[virtualizationId].hoveredEvent = undefined;
        }
      }
      else if (!hoveredEvent || hoveredEvent.cellIdx !== cellIdxHovered) { //only mutate if changed
        const startPx = (numCellsFromStartIdx * cellSizePx) + offsetForRenderingIdxsOnly;

        state[virtualizationId].hoveredEvent = {
          cellIdx: cellIdxHovered,
          containerOffsetCellStartPx: startPx,
          containerOffsetCellMiddlePx: startPx + (cellSizePx / 2),
          containerOffsetCellEndPx: startPx + cellSizePx
        };
      }
    }
  }
};


export const alignmentVirtualizationsSlice = createSlice({
  name: "alignment-virtualization",
  initialState: {} as IGenericVirtualizations,
  reducers: genericReducers,
});

export const {
  initializeNewVirtualization,
  setCellCount,
  setCellSize,
  setContainerSize,
  setWorldOffset,
  setHoveredOffset
} = alignmentVirtualizationsSlice.actions;

//example selector usage
//const blah = useSelector((state: IGenericVirtualizations)  =>
//  alignmentVirtualizationsSlice.getSelectors().getAxisParams(
//    state, 'asdf', 'asdf'
//  ), shallowEqual
//);
