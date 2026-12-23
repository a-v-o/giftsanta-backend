import test from "node:test";
import assert from "node:assert/strict";
import { createDerangement } from "../src/matching.js";

test("creates a complete matching with no self-assignment", () => {
  for (let participantCount = 2; participantCount <= 30; participantCount += 1) {
    const participantIds = Array.from({ length: participantCount }, (_, index) => `member-${index}`);
    const assignments = createDerangement(participantIds);

    assert.equal(assignments.length, participantCount);
    assert.deepEqual(
      new Set(assignments.map(assignment => assignment.recipientId)),
      new Set(participantIds),
    );
    assert.ok(assignments.every(assignment => assignment.giverId !== assignment.recipientId));
  }
});

test("rejects fewer than two or duplicate participants", () => {
  assert.throws(() => createDerangement(["only-member"]), RangeError);
  assert.throws(() => createDerangement(["same", "same"]), RangeError);
});
