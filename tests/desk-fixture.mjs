// Synthetic only. Different order, non-consecutive physical lines and long contents.
import Papa from "papaparse";
export function shuffledSheets(count=47) {
  const rows=Array.from({length:count},(_,index)=>{
    const name=["冷却水泵","转向拉杆","后视镜","节气门","进气软管","导向轮","刹车片","空调滤芯"][index%8];
    const part=index===0?"车辆启动蓄电池":index===count-1?"发电机皮带（前轮驱动加长版）":name;
    const spec=index===0?"12V 60Ah":index===count-1?"YL-B-26-".repeat(17):"YL-"+(100+index);
    return [part,spec,index===0?"块":"件"];
  });
  const repair=[["配件名称","规格","单位","数量","维修单价","核价基准日","税口径"]];
  const contract=[["配件名称","规格","单位","合同单价","合同编号","生效日期","有效期至","税口径"]];
  const repairLines=[],contractLines=[];
  for(const [i,part] of rows.entries()){
    if(i%7===4) repair.push([]);
    repairLines[i]=repair.length+1;
    repair.push([...part,i===0?2:3,i===0?520:102+i,"2026-11-24","含税"]);
  }
  for (let n=0;n<rows.length;n++){
    const i=rows.length-1-n;
    if(n%5===2) contract.push([]);
    contractLines[i]=contract.length+1;
    contract.push([...rows[i],i===0?480:100+i,"JL-26","2026-01-01","2026-12-31","含税"]);
  }
  const file=(name,contents)=>({name,mimeType:"text/csv",buffer:Buffer.from("\uFEFF"+Papa.unparse(contents))});
  return {repair:file("模拟维修报价.csv",repair), contract:file("模拟倒序价目.csv",contract),repairLines,contractLines,rows};
}
export async function loadDeskFiles(page,pair=shuffledSheets()) {
  await page.click("#repair-import");
  for (const slot of ["repair","contract"]) await page.locator("#"+slot+"-file").setInputFiles(pair[slot]);
  await page.click("#repair-import-apply");
  await page.waitForSelector("#repair-import-dialog",{state:"hidden"});
  await page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
  return pair;
}
