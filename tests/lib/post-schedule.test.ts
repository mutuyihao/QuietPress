import { expect, it } from "vitest";
import {
  defaultPublicationScan,
  localScheduleInput,
  readLocalSchedule,
} from "@/lib/post-schedule";

it("round-trips the browser wall time in the active time zone", () => {
  const instant = readLocalSchedule("2099-01-01T12:34");
  expect(instant).toBe(new Date(2099, 0, 1, 12, 34).toISOString());
  expect(localScheduleInput(instant)).toBe("2099-01-01T12:34");
  expect(readLocalSchedule("2099-02-30T12:34")).toBe("");
  expect(localScheduleInput("bad value")).toBe("");
});

it("uses the first noon UTC on or after the scheduled instant, crossing years", () => {
  expect(defaultPublicationScan("2099-12-31T12:00:00.000Z")).toBe(
    "2099-12-31T12:00:00.000Z",
  );
  expect(defaultPublicationScan("2099-12-31T12:00:00.001Z")).toBe(
    "2100-01-01T12:00:00.000Z",
  );
});
