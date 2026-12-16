import assert from "node:assert/strict";
import test from "node:test";
import { htmlToText, releaseNotesToText } from "../src/core/release-notes";

test("turns GitHub release HTML into readable text", () => {
  const html = "<h2>What's Changed</h2>\n<ul>\n<li>Fix size &amp; rotation by <a href=\"x\">@dev</a></li>\n<li>Tag &lt;hvc1&gt;</li>\n</ul>\n<p><strong>Full Changelog</strong>: v1.3.3...v1.3.4</p>";
  assert.equal(htmlToText(html), "What's Changed\n• Fix size & rotation by @dev\n• Tag <hvc1>\n\nFull Changelog: v1.3.3...v1.3.4");
});

test("drops scripts and handles note arrays and empty input", () => {
  assert.equal(htmlToText("<p>ok</p><script>alert(1)</script>"), "ok");
  assert.equal(releaseNotesToText([{ note: "<p>a</p>" }, { note: null }, { note: "<p>b</p>" }]), "a\n\nb");
  assert.equal(releaseNotesToText(null), null);
  assert.equal(releaseNotesToText("<p> </p>"), null);
});
