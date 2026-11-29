// The helper's cards for questions about the map (design.md §7): a list of topics that
// opens each one, and the card for something the map doesn't cover. The web draws the
// same two (frontend/components/map/Chat.tsx).

import { fireEvent, render, screen } from "@testing-library/react-native";
import { OffMap, TopicsList } from "@/helper/GuideCards";
import { ThemeProvider } from "@/theme/theme";

const wrap = (ui: React.ReactElement) => render(<ThemeProvider>{ui}</ThemeProvider>);

describe("TopicsList", () => {
  it("shows each topic with its status and minutes, and opens the one tapped", async () => {
    const onOpen = jest.fn();
    await wrap(<TopicsList topicIds={["mg-gridfs", "mg-what", "not-a-topic"]} statuses={new Map([["mg-what", "done"]])} onOpen={onOpen} />);
    expect(screen.getByText("Storing files")).toBeTruthy();
    expect(screen.getByText("New · 15 min")).toBeTruthy();
    expect(screen.getByText("Done · 20 min")).toBeTruthy();
    expect(screen.queryByText("not-a-topic")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Open Storing files" }));
    expect(onOpen).toHaveBeenCalledWith("mg-gridfs");
  });
});

describe("OffMap", () => {
  it("is labelled as not on the map, and asks once", async () => {
    const onAsk = jest.fn();
    await wrap(<OffMap query="Atlas Device Sync" subjectId="mongodb" onAsk={onAsk} />);
    expect(screen.getByText("Not on your map")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Ask for it to be added" }));
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Asked. Thanks." })).toBeDisabled();
  });
});
