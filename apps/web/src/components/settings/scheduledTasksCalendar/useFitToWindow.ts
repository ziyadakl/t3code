import { useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

/** Room left under the calendar, matching the page container's bottom padding. */
const FIT_BOTTOM_GAP_PX = 16;
const MIN_FIT_HEIGHT_PX = 360;

/**
 * Owner 2026-12-20: "the top section ... should not take up so much space that the bottom
 * section needs to scroll to be found". The root is sized to the room left in the settings
 * scroller: the calendar takes the rest and scrolls inside itself; an open task list takes up
 * to 60%. Outside the settings scroller the layout keeps its natural height.
 */
export function useFitToWindow<T extends HTMLElement>(listOpen: boolean) {
  const rootRef = useRef<T>(null);
  const [height, setHeight] = useState<number | undefined>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The height follows the settings scroller's measured size.
  useLayoutEffect(() => {
    const element = rootRef.current;
    const scroller = element?.closest<HTMLElement>("[data-settings-page-scroll]");
    if (!element || !scroller) return;
    const measure = () => {
      const top =
        element.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop;
      setHeight(
        Math.max(MIN_FIT_HEIGHT_PX, Math.floor(scroller.clientHeight - top - FIT_BOTTOM_GAP_PX)),
      );
    };
    measure();
    return observeResize(scroller, measure);
  }, []);
  const fitted = height !== undefined;
  const layout = {
    rootStyle: fitted ? { height } : undefined,
    rootClass: fitted ? "flex flex-col overflow-hidden" : "flex flex-col",
    topClass: fitted ? "min-h-0 flex-1" : "",
    listClass: fitted ? (listOpen ? "flex max-h-[60%] min-h-0 shrink-0 flex-col" : "shrink-0") : "",
  };
  return [rootRef, layout] as const;
}
