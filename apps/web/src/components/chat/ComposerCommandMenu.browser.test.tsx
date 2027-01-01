import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ComposerCommandMenu, type ComposerCommandItem } from "./ComposerCommandMenu";
import { createComposerMenuHighlight } from "./composerMenuHighlight";

const UNAVAILABLE = "Pull requests are not available for this project.";

function Composer() {
  const composerFormRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(true);
  const [highlight] = useState(createComposerMenuHighlight);
  return (
    <div>
      <button type="button">Conversation</button>
      <form ref={composerFormRef}>
        <textarea aria-label="Message" defaultValue="#" />
      </form>
      {open && (
        <ComposerCommandMenu
          listId="composer-suggestions"
          composerFormRef={composerFormRef}
          items={[]}
          resolvedTheme="light"
          isLoading={false}
          triggerKind="pull-request"
          emptyStateText={UNAVAILABLE}
          highlight={highlight}
          searchKey="#"
          onSelect={() => {}}
          onDismiss={() => setOpen(false)}
        />
      )}
    </div>
  );
}

it("closes on a click outside the drawer and the composer, and stays open on clicks inside them", async () => {
  await using _ = await render(<Composer />);
  const notice = page.getByText(UNAVAILABLE);

  await notice.click();
  await page.getByRole("textbox", { name: "Message" }).click();
  await expect.element(notice).toBeVisible();

  await page.getByRole("button", { name: "Conversation" }).click();
  await expect.element(notice).not.toBeInTheDocument();
});

const LONG = "A description long enough to be cut off in a narrow menu row";
const items: ComposerCommandItem[] = Array.from({ length: 30 }, (_, index) => ({
  id: `command:${index}`,
  type: "slash-command",
  command: "model",
  label: `/command-${index}`,
  description: `${LONG} ${index}`,
}));

function Menu(props: { activeItemId: string | null; loading?: boolean }) {
  const composerFormRef = useRef<HTMLFormElement>(null);
  const [highlight] = useState(() => {
    const store = createComposerMenuHighlight();
    store.setState({ highlightedItemId: props.activeItemId, highlightedSearchKey: "/" });
    return store;
  });
  return (
    <div className="w-80">
      {/* The composer editor holds focus, as in the app: a menu that mounts while focus is elsewhere keeps its tooltip closed. */}
      <input aria-label="Composer" aria-controls="suggestions" autoFocus />
      <ComposerCommandMenu
        listId="suggestions"
        composerFormRef={composerFormRef}
        items={props.loading ? [] : items}
        resolvedTheme="light"
        isLoading={props.loading ?? false}
        triggerKind="slash-command"
        highlight={highlight}
        searchKey="/"
        onSelect={() => {}}
        onDismiss={() => {}}
      />
    </div>
  );
}

const tooltipText = () =>
  document.querySelector('[data-slot="tooltip-popup"]:not([data-ending-style])')?.textContent ??
  null;
const viewport = () => document.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;

it("opens the description beside the menu, clear of the other rows", async () => {
  const size = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(size.width, size.height),
  };
  await using _screen = await render(<Menu activeItemId="command:3" />);
  await vi.waitFor(() => expect(tooltipText()).toBe(`${LONG} 3`));

  const menu = viewport().getBoundingClientRect();
  const row = document
    .querySelector('[data-composer-item-id="command:3"]')!
    .getBoundingClientRect();
  await vi.waitFor(() => {
    const popup = document
      .querySelector('[data-slot="tooltip-popup"]:not([data-ending-style])')!
      .getBoundingClientRect();
    expect(popup.left).toBeGreaterThanOrEqual(menu.right);
    expect(popup.top).toBeCloseTo(row.top, -1);
  });
});
