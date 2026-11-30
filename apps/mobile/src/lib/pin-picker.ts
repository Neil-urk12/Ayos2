import { router } from 'expo-router';
import { useEffect, useRef } from 'react';

import { MAP_CENTER, type LatLng } from './location';

/**
 * FR-04: "or from a pin the user moves on the map". New report opens the pick-location screen
 * with openPinPicker; that screen sends the chosen spot back with submitPin, and New report
 * receives it through useOnPinPicked. Kept in memory: only one picker is open at a time.
 */

let start: LatLng = MAP_CENTER;
const listeners = new Set<(position: LatLng) => void>();

/** Opens the full-screen picker, centred on `from` (the current pin, GPS fix or default area). */
export function openPinPicker(from: LatLng | null) {
  start = from ?? MAP_CENTER;
  router.push('/pick-location');
}

/** Where the picker opens. */
export function pinPickerStart(): LatLng {
  return start;
}

/** Sends the chosen spot to New report. */
export function submitPin(position: LatLng) {
  listeners.forEach((listener) => listener(position));
}

/** Calls `onPicked` each time the user confirms a spot in the picker. */
export function useOnPinPicked(onPicked: (position: LatLng) => void) {
  const latest = useRef(onPicked);
  useEffect(() => {
    latest.current = onPicked;
  });
  useEffect(() => {
    const listener = (position: LatLng) => latest.current(position);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
}
