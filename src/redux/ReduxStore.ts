import {
  configureStore,
  ThunkAction,
  Action
} from "@reduxjs/toolkit";

import {
  useSelector as useReduxSelector,
  useDispatch as useReduxDispatch,
  type TypedUseSelectorHook,
} from "react-redux";

/*
 *
 *
 * main store
 *
 *
 */
import { alignmentVirtualizationsSlice } from './VirtualizationReducers'
export const reduxStore = configureStore({
  reducer: {
    virtualizations: alignmentVirtualizationsSlice.reducer,
  }
});

/**
 * Typed dispatch hook. Use this instead of the plain `useDispatch` hook so
 * that dispatched thunks and action creators are properly typed.
 */
export const useAppDispatch = () => useReduxDispatch<ReduxDispatch>()

/**
 * Typed selector hook. Use this instead of the plain `useSelector` hook to
 * get full type inference on the Redux state shape.
 */
export const useAppSelector: TypedUseSelectorHook<ReduxState> = useReduxSelector

/* Types */
export type ReduxStore = typeof reduxStore
export type ReduxState = ReturnType<typeof reduxStore.getState>
export type ReduxDispatch = typeof reduxStore.dispatch
export type ReduxThunkAction<ReturnType = void> = ThunkAction<
  ReturnType,
  ReduxState,
  unknown,
  Action
>