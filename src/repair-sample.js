export function sampleReceipt(rows, vehicle) {
  const canvas = document.createElement("canvas");
  canvas.width = 1320;
  canvas.height = 820;
  const ctx = canvas.getContext("2d");
  const w = canvas.width,
    h = canvas.height;
  ctx.fillStyle = "#fffefa";
  ctx.fillRect(0, 0, w, h);
  const font = '"PingFang SC","Microsoft YaHei",sans-serif';
  function write(text, x, y, size, weight = 500, align = "left") {
    ctx.font = weight + " " + size + "px " + font;
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    ctx.fillText(String(text), x * w, y * h);
  }
  ctx.fillStyle = "#26353a";
  write("车辆维修报价单", 0.055, 0.078, 43, 680);
  ctx.fillStyle = "#506268";
  write(vehicle.code + "  /  " + vehicle.date + "  /  模拟单据", 0.944, 0.078, 23, 500, "right");
  ctx.fillStyle = "#2b3e42";
  ctx.fillRect(0.05 * w, 0.145 * h, 0.9 * w, 2);
  const anchors = [0.19, 0.445, 0.6, 0.72, 0.86];
  const headers = ["配件名称", "规格", "单位", "数量", "维修单价"];
  headers.forEach((s, i) => write(s, anchors[i], 0.217, 28, 600, "center"));
  rows.forEach((r, i) => {
    const y = r.bbox.y + r.bbox.h / 2;
    ctx.fillStyle = "#d4dcd9";
    ctx.fillRect(0.05 * w, r.bbox.y * h, 0.9 * w, 1.5);
    ctx.fillStyle = "#1e2f33";
    [r.name, r.spec, r.unit, r.qty, Number(r.price).toFixed(2)].forEach(
      (s, j) => write(s, anchors[j], y, 29, 500, "center"),
    );
  });
  ctx.fillStyle = "#3b5053";
  ctx.fillRect(0.05 * w, 0.765 * h, 0.9 * w, 2);
  write("备注  金额单位为人民币元，本单按同一含税口径核价。", 0.055, 0.852, 22);
  return canvas.toDataURL("image/png");
}
