import { useEffect, useState } from 'react';

/** The popup's height in CSS pixels. Browsers allow 600, fewer when the page zoom is raised. */
const FULL_HEIGHT = 580;
const LEAST_HEIGHT = 320;
const SETTLE_MS = 80;

/**
 * The height for the popup: all of it, or as much as the browser shows. What
 * is at its end, such as notices and the queue, would be out of sight otherwise.
 *
 * The browser fits its window to the popup, step by step while that opens. The
 * room is therefore measured when the window has kept its size for a moment.
 */
export function useFittingHeight(): number {
  const [height, setHeight] = useState(FULL_HEIGHT);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const measure = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.documentElement.scrollHeight <= window.innerHeight) return;
        setHeight(Math.max(LEAST_HEIGHT, Math.min(FULL_HEIGHT, window.innerHeight)));
      }, SETTLE_MS);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', measure);
    };
  }, []);

  return height;
}
