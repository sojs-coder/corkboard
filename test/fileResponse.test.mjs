import assert from "node:assert/strict";
import { test } from "node:test";
import { fileResponse } from "../src/lib/fileResponse.ts";

function response(name, mime, data, query = "preview") {
  return fileResponse({ meta: { name, mime }, data: Buffer.from(data) }, "no-store", new URLSearchParams(query));
}

test("previews text as source even when uploads declare active document types", async () => {
  for (const [name, mime, data] of [
    ["note.md", "application/octet-stream", "# Heading"],
    ["script.html", "text/html", "<script>throw Error()</script>"],
    ["config", "application/octet-stream", "key=value"],
    ["data.txt", "text/plain", "Text"],
    ["data.json", "application/json", '{"a":1}'],
  ]) {
    const file = response(name, mime, data);
    assert.equal(file.headers.get("Content-Type"), "text/plain");
    assert.match(file.headers.get("Content-Security-Policy"), /sandbox/);
    assert.equal(await file.text(), data);
  }
});

test("selects native preview types and reports unsupported binary formats", () => {
  for (const [name, mime, data, type] of [
    ["paper.pdf", "application/octet-stream", "%PDF-1.7", "application/pdf"],
    ["fake.pdf", "application/pdf", "<html>", "text/plain"],
    ["photo.png", "application/octet-stream", [137, 80, 78, 71], "image/png"],
    ["clip.webm", "audio/webm", [26, 69, 223, 163], "audio/webm"],
    ["clip.mp4", "application/octet-stream", [0, 0, 0, 32], "video/mp4"],
  ]) {
    assert.equal(response(name, mime, data).headers.get("Content-Type"), type);
  }
  assert.equal(response("archive.zip", "application/zip", [80, 75, 3, 4]).status, 415);
});

test("explicit download preserves the original bytes and encodes the filename", async () => {
  const file = response("L'été (1).pdf", "application/pdf", "%PDF-1.7", "preview&download");
  assert.equal(file.headers.get("Content-Disposition"), "attachment; filename*=UTF-8''L%27%C3%A9t%C3%A9%20%281%29.pdf");
  assert.equal(file.headers.get("Content-Type"), "application/octet-stream");
  assert.equal(file.headers.get("Cache-Control"), "no-store");
  assert.equal(await file.text(), "%PDF-1.7");
});
