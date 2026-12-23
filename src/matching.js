import { randomInt } from "node:crypto";

export function createDerangement(participantIds, chooseIndex = randomInt) {
  if (participantIds.length < 2) {
    throw new RangeError("At least two participants are required");
  }
  if (new Set(participantIds).size !== participantIds.length) {
    throw new RangeError("Participant IDs must be unique");
  }

  const recipients = [...participantIds];
  for (let index = recipients.length - 1; index > 0; index -= 1) {
    const swapIndex = chooseIndex(index);
    if (!Number.isInteger(swapIndex) || swapIndex < 0 || swapIndex >= index) {
      throw new RangeError("Random index is outside the allowed range");
    }
    [recipients[index], recipients[swapIndex]] = [recipients[swapIndex], recipients[index]];
  }

  return participantIds.map((giverId, index) => ({
    giverId,
    recipientId: recipients[index],
  }));
}
