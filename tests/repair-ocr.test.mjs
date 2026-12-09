import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";

async function startServer(t) {
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("../", import.meta.url),
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    await closed;
  });
  const [banner] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  return banner.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
}

function photos() {
  // Draw at known positions in a 1:1 bitmap. Keep fixtures in pipes and memory.
  const swift = `
import AppKit
func bitmap(_ width: Int, _ height: Int) -> NSBitmapImageRep {
  let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSColor.white.setFill()
  NSBezierPath(rect: CGRect(x: 0, y: 0, width: width, height: height)).fill()
  return rep
}
func encode(_ rep: NSBitmapImageRep, _ type: NSBitmapImageRep.FileType) -> String {
  rep.representation(using: type, properties: [:])!.base64EncodedString()
}
let blank = encode(bitmap(300, 120), .png)
let image = bitmap(1000, 400)
let style: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 60), .foregroundColor: NSColor.black]
("设备维修" as NSString).draw(at: CGPoint(x: 70, y: 275), withAttributes: style)
("PUMP 42" as NSString).draw(at: CGPoint(x: 540, y: 60), withAttributes: style)
let fixtures = [
  "png": encode(image, .png), "jpeg": encode(image, .jpeg),
  "blank": blank, "wide": encode(bitmap(8200, 10), .png)
]
FileHandle.standardOutput.write(try! JSONEncoder().encode(fixtures))
`;
  const fixtures = JSON.parse(execFileSync("/usr/bin/swift", ["-"], {
    input: swift, timeout: 45_000,
  }));
  return Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, Buffer.from(v, "base64")]));
}

test("repair OCR on the local HTTP server", { timeout: 180_000 }, async (t) => {
  const origin = await startServer(t);
  const url = origin + "/api/repair-ocr";
  const post = (body, headers = {}) => fetch(url, {
    method: "POST", body, headers: { Origin: origin, "Content-Type": "image/png", ...headers },
  });
  async function checkError(response, status) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(typeof (await response.json()).error, "string");
  }

  await t.test("rejects other methods, origins, MIME types and oversized bodies", async () => {
    const method = await fetch(url);
    assert.equal(method.headers.get("allow"), "POST");
    await checkError(method, 405);
    for (const foreign of ["null", "not an origin", "http://example.org", origin.replace("http:", "https:")]) {
      await checkError(await post("x", { Origin: foreign }), 403);
    }
    await checkError(await post("x", { "Sec-Fetch-Site": "cross-site" }), 403);
    await checkError(await post("x", { "Content-Type": "application/json" }), 415);
    await checkError(await post("x", { "Content-Encoding": "gzip" }), 415);
    // Send only the headers so that the declared-size path needs no body allocation.
    const res = await new Promise((resolve, reject) => {
      const req = http.request(url, { method: "POST", headers: {
        "Content-Type": "image/png", "Content-Length": 8 * 1024 * 1024 + 1,
      } }, resolve);
      req.on("error", reject);
      req.end();
    });
    assert.equal(res.statusCode, 413);
    res.resume();
  });

  if (process.platform !== "darwin") {
    await t.test("returns 503 without a native worker and keeps serving", async () => {
      await checkError(await post(Buffer.from("89504e470d0a1a0a", "hex")), 503);
      assert.equal((await fetch(origin + "/api/status")).status, 200);
    });
    return;
  }

  await t.test("recognizes generated PNG and JPEG photos with top-left word boxes", async () => {
    const { png, jpeg, blank, wide } = photos();
    const responses = await Promise.all([post(png), post(jpeg, { "Content-Type": "image/jpeg" })]);
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const { words } = await response.json();
      for (const { text, x, y, w, h, confidence } of words) {
        assert.ok(text.trim());
        assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0);
        assert.ok(x + w <= 1.000001 && y + h <= 1.000001);
        assert.ok(confidence >= 0 && confidence <= 1);
      }
      const upper = words.filter(v => v.x < 0.35 && v.y < 0.35);
      assert.equal(upper.map(v => v.text).join(""), "设备维修");
      const lower = words.filter(v => v.x > 0.5 && v.y > 0.55);
      assert.deepEqual(lower.map(v => v.text), ["PUMP", "42"]);
      assert.ok(lower[0].x + lower[0].w <= lower[1].x + 0.01);
    }
    const empty = await post(blank);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { words: [] });
    await checkError(await post(wide), 413);
    await checkError(await post(png, { "Content-Type": "image/jpeg" }), 415);
    await checkError(await post(png.subarray(0, 32)), 422);
    await checkError(await post(Buffer.alloc(0)), 400);
  });
});
