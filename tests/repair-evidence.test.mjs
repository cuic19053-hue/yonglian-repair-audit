import assert from "node:assert/strict";
import {test} from "node:test";
import {fieldDifferences, indexSheets, readPosition, transition} from "../src/repair-evidence.js";
import {auditRepair, demoRepairs, demoContract} from "../src/repair-audit.js";

test("Rapid retargeting cancels only the previous desk effect without forcing a style read", () => {
  const effects=[];
  const target={
    getAnimations(){assert.fail("Do not enumerate transitions during a row update");},
    animate(){
      const player={cancelled:false,cancel(){this.cancelled=true;}};
      effects.push(player);
      return player;
    }
  };
  transition(target,[]);
  transition(target,[]);
  effects[0].oncancel?.();
  assert.ok(effects[0].cancelled);
  assert.ok(!effects[1].cancelled);
  transition(target,[]);
  assert.ok(effects[1].cancelled,"late cancel event cannot clear the new effect");
  effects[2].onfinish();
  transition(target,[]);
  assert.ok(!effects[2].cancelled);
  effects[3].onfinish();
});

test("Screen paging keeps physical numbers, cells and separate sheet/file identities", () => {
  const row = (n, sheet="目录", contractKey="contract") => ({
    source:"价格 第7行.xlsx「"+sheet+"」 第"+n+"行 · 单价 D"+n,contractKey,
  });
  const rows = [row(2),row(3),row(5),row(9),row(11),row(2,"续签"),row(2,"续签","contract2")];
  const positions=indexSheets(rows);
  assert.deepEqual(rows.map(r=>positions.get(r).page),[0,0,0,0,1,0,0]);
  assert.equal(positions.get(rows[4]).position.location,"第11行");
  assert.equal(positions.get(rows[4]).position.cell,"D11");
  assert.notEqual(positions.get(rows[6]).group,positions.get(rows[5]).group);
  assert.equal(readPosition({...row(13),source:row(13).source+" · 隐藏行 13",hiddenEvidence:"隐藏行 13"}).cell,"D13");
  assert.equal(readPosition({source:"来源待补"}).location,"行号待核");
  assert.equal(readPosition({source:"照片.png · 手工录入 · 草稿第 5 行"}).location,"草稿第5行");
  assert.equal(readPosition({source:"照片.png · 原图OCR + 人工校订（修改单价） · 浏览器 OCR · 照片第 8 行"}).location,"照片第8行");
});

test("Comparing visible fields never invents a match, including a different unit or missing tax", () => {
  const [row]=demoRepairs, [rate]=demoContract;
  const audit=auditRepair(demoRepairs,demoContract);
  assert.equal(indexSheets(demoContract).get(audit[0].match).row,rate);
  assert.equal(indexSheets(demoContract).get(audit[3].match).position.number,"4");
  assert.deepEqual(fieldDifferences(demoRepairs[1],demoContract[1]),[["spec","规格"]]);
  assert.deepEqual(fieldDifferences(row,{...rate,unit:"盒",tax:""}),[["unit","单位"],["tax","税口径"]]);
  assert.deepEqual(fieldDifferences(row,null),[]);
  assert.deepEqual(fieldDifferences({...row,spec:"１２Ｖ   60Ah"},rate),[]);
  assert.deepEqual(fieldDifferences({...row,tax:"是"},rate),[]);
  assert.deepEqual(fieldDifferences({...row,tax:"否"},{...rate,tax:"未税"}),[]);
  assert.deepEqual(fieldDifferences({...row,tax:"未知"},{...rate,tax:"未知"}),[["tax","税口径"]]);
  assert.ok(!audit[1].match);
  assert.ok(!audit[2].match);
});
