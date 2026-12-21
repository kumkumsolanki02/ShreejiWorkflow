const test = require("node:test");
const assert = require("node:assert/strict");

const {
  extractEsicEmployerCodes,
  extractEsicEmployerCodeCandidates,
  matchedLocationEmployerCodes,
} = require("../src/services/statutoryDocumentService");

const CODE_A = "16000500390001102";
const CODE_B = "38160500390011102";

test("reads labeled ESIC employer codes and ignores 10-digit IP numbers", () => {
  const text = `
    Monthly Contribution Details Employer Code :${CODE_A} Employer Name :SHRIJEE
    1 1214729826 RAMESH KUMAR
    Employer Code :${CODE_B}
  `;
  assert.deepEqual(extractEsicEmployerCodes(text), [CODE_A, CODE_B]);
  assert.equal(extractEsicEmployerCodeCandidates(text).includes("1214729826"), false);
});

test("matches a location to the transaction text for that employer code only", () => {
  const slotOne = "Employer's Code No: " + CODE_A + " Employer's Name: SHRIJEE CARETAKER COMPANY";
  const slotTwo = "User Login: " + CODE_B + " Employer's Code No: " + CODE_B;
  assert.deepEqual(matchedLocationEmployerCodes(slotOne, [CODE_A], [CODE_A, CODE_B]), [CODE_A]);
  assert.deepEqual(matchedLocationEmployerCodes(slotTwo, [CODE_A], [CODE_A, CODE_B]), []);
  assert.deepEqual(matchedLocationEmployerCodes(slotTwo, [CODE_B], [CODE_A, CODE_B]), [CODE_B]);
  assert.deepEqual(matchedLocationEmployerCodes(slotOne, [CODE_A, CODE_B], [CODE_A, CODE_B]), [CODE_A]);
});

test("accepts a near OCR misread only when it is closest to that location code", () => {
  const noisy = "Employer Code 38160600380011102";
  assert.deepEqual(matchedLocationEmployerCodes(noisy, [CODE_B], [CODE_A, CODE_B]), [CODE_B]);
  assert.deepEqual(matchedLocationEmployerCodes(noisy, [CODE_A], [CODE_A, CODE_B]), []);
});

test("a location with both employer codes matches both transaction receipts", () => {
  const both = "Code " + CODE_B + " and later " + CODE_A;
  assert.deepEqual(
    matchedLocationEmployerCodes(both, [CODE_A, CODE_B], [CODE_A, CODE_B]).sort(),
    [CODE_A, CODE_B].sort(),
  );
});
