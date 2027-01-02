import { createRef } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { PreviewFastViewStage } from "./PreviewFastViewStage";

it("switches to the desktop layout and back without reloading the page", async () => {
  const boxRef = createRef<HTMLDivElement>();
  const stage = (desktopView: boolean) => (
    <div style={{ position: "relative", width: 640, height: 400 }}>
      <PreviewFastViewStage
        boxRef={boxRef}
        top={0}
        viewport={{ _tag: "fill" }}
        desktopView={desktopView}
        frame={
          <iframe
            sandbox="allow-same-origin"
            title="Page"
            srcDoc="<p>Hi</p>"
            className="absolute inset-0 h-full w-full"
          />
        }
      />
    </div>
  );
  await using screen = await render(stage(false), { router: false });
  const frame = page.getByTitle("Page").element() as HTMLIFrameElement;
  await expect.poll(() => frame.contentDocument?.body.textContent).toBe("Hi");
  const pageWindow = frame.contentWindow!;
  Object.assign(pageWindow, { stillRunning: true });
  expect(pageWindow.innerWidth).toBe(640);

  await screen.rerender(stage(true));
  await expect.poll(() => pageWindow.innerWidth).toBe(1280);
  expect(pageWindow.innerHeight).toBe(800);
  const shown = frame.getBoundingClientRect();
  expect([shown.width, shown.height]).toEqual([640, 400]);

  await screen.rerender(stage(false));
  await expect.poll(() => pageWindow.innerWidth).toBe(640);
  expect(frame.contentWindow).toHaveProperty("stillRunning", true);
});
