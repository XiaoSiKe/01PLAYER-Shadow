import { createContext, useContext } from 'react';

export const Handedness = createContext('right');

export function useSwipeDirection() {
  return useContext(Handedness) === 'left' ? -1 : 1;
}
