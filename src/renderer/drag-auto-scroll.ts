import { type DragEvent, useCallback, useEffect, useRef } from 'react';

const edgeSize = 64;
const maximumSpeed = 14;

export function dragAutoScrollVelocity(pointerY: number, top: number, bottom: number): number {
  const threshold = Math.min(edgeSize, Math.max(0, (bottom - top) / 2));
  if (!threshold) return 0;
  if (pointerY < top + threshold) {
    return -maximumSpeed * Math.min(1, Math.max(0, (top + threshold - pointerY) / threshold));
  }
  if (pointerY > bottom - threshold) {
    return maximumSpeed * Math.min(1, Math.max(0, (pointerY - (bottom - threshold)) / threshold));
  }
  return 0;
}

export function useDragAutoScroll<T extends HTMLElement>() {
  const frame = useRef<number | null>(null);
  const target = useRef<T | null>(null);
  const velocity = useRef(0);

  const stop = useCallback(() => {
    velocity.current = 0;
    target.current = null;
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  const start = useCallback(() => {
    if (frame.current !== null) return;
    const step = () => {
      const element = target.current;
      if (!element || velocity.current === 0) {
        frame.current = null;
        return;
      }
      element.scrollBy({ top: velocity.current, behavior: 'auto' });
      frame.current = window.requestAnimationFrame(step);
    };
    frame.current = window.requestAnimationFrame(step);
  }, []);

  const onDragOverCapture = useCallback((event: DragEvent<T>) => {
    const element = event.currentTarget;
    if (element.scrollHeight <= element.clientHeight) {
      stop();
      return;
    }
    const bounds = element.getBoundingClientRect();
    velocity.current = dragAutoScrollVelocity(event.clientY, bounds.top, bounds.bottom);
    target.current = velocity.current === 0 ? null : element;
    if (velocity.current === 0) {
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
    } else if (frame.current === null) {
      start();
    }
  }, [start, stop]);

  const onDragLeaveCapture = useCallback((event: DragEvent<T>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) stop();
  }, [stop]);

  useEffect(() => {
    window.addEventListener('dragend', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragend', stop);
      window.removeEventListener('drop', stop);
      stop();
    };
  }, [stop]);

  return { onDragOverCapture, onDragLeaveCapture, onDropCapture: stop };
}
