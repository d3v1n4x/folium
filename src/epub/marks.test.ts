import { expect, it } from "vitest";
import { order } from "./marks";

it("lists highlights in reading order, not in the order they were made", () => {
  const marks = [
    "epubcfi(/6/10!/4/2,/1:0,/1:4)",
    "epubcfi(/6/4!/4/12,/1:0,/1:4)",
    "epubcfi(/6/4!/4/2,/1:30,/1:34)",
    "epubcfi(/6/4!/4/2,/1:4,/1:9)",
  ].map((cfi) => ({ cfi }));
  expect([...marks].sort(order)).toEqual([marks[3], marks[2], marks[1], marks[0]]);
});
