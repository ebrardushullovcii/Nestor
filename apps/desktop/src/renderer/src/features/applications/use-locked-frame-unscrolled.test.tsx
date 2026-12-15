// @vitest-environment jsdom

import { useRef } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useLockedFrameUnscrolled } from "./use-locked-frame-unscrolled";

afterEach(cleanup);

function Screen() {
  const header = useRef<HTMLDivElement>(null);
  useLockedFrameUnscrolled(header);
  return (
    <main data-testid="main" style={{ overflow: "hidden" }}>
      <div data-testid="owner" style={{ overflowY: "auto" }}>
        <div>
          <div ref={header}>Applications</div>
          <div data-testid="content" style={{ overflow: "hidden" }}>
            <div data-testid="pane" style={{ overflow: "hidden" }} />
          </div>
        </div>
      </div>
    </main>
  );
}

it("undoes a scroll of the hidden frames around Applications, never of its panes or scroll owner", () => {
  const { getByTestId } = render(<Screen />);
  for (const [id, reset] of [
    ["main", true],
    ["content", true],
    ["owner", false],
    ["pane", false],
  ] as const) {
    const node = getByTestId(id);
    node.scrollTop = 260;
    fireEvent.scroll(node);
    expect(node.scrollTop, id).toBe(reset ? 0 : 260);
  }
});
