import { expect, test } from "vitest";
import { sendElsewhere, type MapAsset } from "./mapAssets";
import { afterTeamChange, emptyTeam, type TeamDraft } from "./teamDraft";

const OTHERS = ["DEN", "CHI"];
/** Players 1 and "Typed" go to CHI, 2 to DEN. The rights have no choice yet, so they go to DEN, the first. */
const OKC: TeamDraft = {
  ...emptyTeam(0, "OKC"),
  rosterIds: [1, 2],
  agreedIds: [1, 2],
  minimumIds: [1],
  manualText: "Typed\nid:3",
  pickIds: ["p"],
  rightsIds: ["r"],
  cash: { DEN: "1", CHI: "2" },
  to: { "id:1": "CHI", "id:2": "DEN", "Typed|": "CHI", "id:3": "DEN", "pick:p": "CHI" },
};

test("what was going to a team that is swapped goes to the new one, without the old consent", () => {
  const after = afterTeamChange(OKC, OTHERS, "CHI", "MIA");
  expect(after.to).toEqual({ "id:1": "MIA", "id:2": "DEN", "Typed|": "MIA", "id:3": "DEN", "pick:p": "MIA", "rights:r": "DEN" });
  expect(after.cash).toEqual({ DEN: "1", MIA: "2" });
  expect(after.agreedIds).toEqual([2]);
  expect(after.rosterIds).toEqual([1, 2]);
});

test("what was going to a team that leaves is out of the trade, not sent to another", () => {
  const after = afterTeamChange(OKC, OTHERS, "CHI", null);
  expect(after).toMatchObject({ rosterIds: [2], agreedIds: [2], minimumIds: [], manualText: "id:3", pickIds: [], rightsIds: ["r"] });
  expect(after.cash).toEqual({ DEN: "1" });
  expect(after.to).toEqual({ "id:2": "DEN", "id:3": "DEN", "rights:r": "DEN" });
});

test("an asset without a chosen team leaves with the one it was going to", () => {
  const after = afterTeamChange(OKC, OTHERS, "DEN", null);
  expect(after).toMatchObject({ rosterIds: [1], manualText: "Typed", pickIds: ["p"], rightsIds: [] });
});

test("sending a player to another team in the map takes back the consent", () => {
  const asset = { key: "id:1", kind: "player", to: "CHI" } as MapAsset;
  expect(sendElsewhere(OKC, asset, "DEN")).toMatchObject({ agreedIds: [2], to: { "id:1": "DEN" } });
});
