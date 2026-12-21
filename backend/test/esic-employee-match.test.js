const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseEsicMemberRows,
  buildEmployeeIndexes,
  resolveEsicRowEmployee,
  highlightRectsForEsic,
} = require("../src/services/statutoryDocumentService");

test("reads the last ESIC contribution row when wages are printed before the name", () => {
  const text = [
    "SANJAY KUMAR 18 2416617983 115.00 - - 15255.00",
    "27 SHIV KUMAR 19 1325041303 Print Date: 14-Nov-2026",
  ].join(" ");
  const rows = parseEsicMemberRows(text);
  const shiv = rows.find((row) => row.ip === "1325041303");
  assert.ok(shiv);
  assert.equal(shiv.pdfName, "SHIV KUMAR");
  assert.equal(shiv.status, "paid");
  assert.equal(shiv.wages, 15255);
});

test("reads a trailing Left Service row that ends at the IP", () => {
  const text = "KUNDAN SINGH 249 1606460594 0.00 Left Service - 0.00 0 PRABHU SINGH 250 1606210359 Print Date: 14-Nov-2026";
  const rows = parseEsicMemberRows(text);
  const left = rows.find((row) => row.ip === "1606210359");
  assert.ok(left);
  assert.equal(left.status, "left_service");
});

test("matches an ESIC row only when the IP equals the employee ESIC number", () => {
  const bhiwani = {
    _id: "bhiwani-pawan",
    name: "PAWAN KUMAR",
    esicNumber: "2416641292",
    locationId: "bhiwani",
  };
  const other = {
    _id: "other-pawan",
    name: "PAWAN",
    esicNumber: "201984158",
    locationId: "other",
  };
  const indexes = buildEmployeeIndexes([bhiwani, other]);

  const exact = resolveEsicRowEmployee({ ip: "2416641292", pdfName: "PAWAN" }, indexes);
  assert.equal(String(exact.employee._id), "bhiwani-pawan");

  const sameNameDifferentIp = resolveEsicRowEmployee({ ip: "2019984158", pdfName: "PAWAN KUMAR" }, indexes);
  assert.equal(sameNameDifferentIp, null);
});

test("highlights only the ESIC row whose IP belongs to the location employee", () => {
  const items = [
    { str: "PAWAN KUMAR", x: 40, y: 500, width: 80, height: 10 },
    { str: "2019984158", x: 140, y: 500, width: 70, height: 10 },
    { str: "PAWAN", x: 40, y: 460, width: 50, height: 10 },
    { str: "2416641292", x: 140, y: 460, width: 70, height: 10 },
  ];
  const rects = highlightRectsForEsic(
    items,
    [{ name: "PAWAN KUMAR", esicNumber: "2416641292" }],
    595,
    ["2416641292"],
  );
  assert.equal(rects.length, 1);
  assert.equal(Math.round(rects[0].y), 458);
});
