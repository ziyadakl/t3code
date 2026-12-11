import { describe, expect, it } from "vite-plus/test";

import { commentBoxPlacement, pickedElementBox } from "./serverElementPick.logic";

const rect = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
});

describe("pickedElementBox", () => {
  it("maps page px through the letterboxed stream frame into the container", () => {
    // A 4:3 frame in a wide canvas is centered with 100px bars; the canvas sits 40px down.
    expect(
      pickedElementBox({
        pick: {
          payload: "",
          label: "div",
          rect: { x: 100, y: 50, width: 200, height: 80 },
          viewport: { width: 800, height: 600 },
        },
        canvas: { rect: rect(20, 140, 1000, 600), width: 1600, height: 1200 },
        container: rect(20, 100, 1000, 640),
      }),
    ).toEqual({ left: 200, top: 90, width: 200, height: 80 });
  });
});

describe("commentBoxPlacement", () => {
  const container = { width: 1000, height: 640 };
  it("goes below the element, else above it, else on the bottom edge", () => {
    expect(commentBoxPlacement({ left: 200, top: 90, width: 200, height: 80 }, container)).toEqual({
      left: 200,
      top: 178,
    });
    expect(commentBoxPlacement({ left: 900, top: 500, width: 90, height: 60 }, container)).toEqual({
      left: 672,
      bottom: 148,
    });
    expect(commentBoxPlacement({ left: 0, top: 0, width: 1000, height: 640 }, container)).toEqual({
      left: 8,
      bottom: 8,
    });
  });
});
