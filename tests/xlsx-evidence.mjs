// Small synthetic workbooks. Real numeric date cells, blank rows, non-default
// worksheet paths and formula caches, including an intentionally stale cache.
import { strToU8, strFromU8, zipSync, unzipSync } from "fflate";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
const excelDay = (iso, epoch) => Date.parse(iso+"T00:00:00Z")/86400000 + (epoch ? 24107 : 25569);
const xml = text => strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+text);

export function workbook(rows, epoch = "0", sheet = "价目 12月") {
  const cells = rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map((value,col)=>{
    const ref='<c r="'+String.fromCharCode(65+col)+(i+1)+'"';
    if (typeof value === "number") return ref+'><v>'+value+'</v></c>';
    if (typeof value === "string") return ref+' t="inlineStr"><is><t>'+value+'</t></is></c>';
    if (value.date) return ref+' s="1"><v>'+excelDay(value.date,["true","1"].includes(epoch))+'</v></c>';
    if (value.formula) return ref+'><f>'+value.formula+'</f>'+(value.cache == null ? "" : '<v>'+value.cache+'</v>')+'</c>';
    return ref+'><v>'+value.numeric+'</v></c>';
  }).join("")+'</row>').join("");
  return Buffer.from(zipSync({
    "[Content_Types].xml":xml('<Types xmlns="'+pkg+'/content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
      '<Default Extension="xml" ContentType="application/xml"/>'+
      '<Override PartName="/xl/workbook.xml" ContentType="'+type+'sheet.main+xml"/>'+
      '<Override PartName="/xl/worksheets/sheet7.xml" ContentType="'+type+'worksheet+xml"/>'+
      '<Override PartName="/xl/styles.xml" ContentType="'+type+'styles+xml"/></Types>'),
    "_rels/.rels":xml('<Relationships xmlns="'+pkg+'/relationships"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml":xml('<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><workbookPr date1904="'+epoch+'"/><sheets><sheet name="'+sheet+'" sheetId="7" r:id="rId7"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels":xml('<Relationships xmlns="'+pkg+'/relationships"><Relationship Id="rId7" Type="'+rel+'/worksheet" Target="/xl/worksheets/sheet7.xml"/><Relationship Id="rId8" Type="'+rel+'/styles" Target="styles.xml"/></Relationships>'),
    "xl/styles.xml":xml('<styleSheet xmlns="'+ns+'"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>'),
    "xl/worksheets/sheet7.xml":xml('<worksheet xmlns="'+ns+'"><sheetData>'+cells+'</sheetData></worksheet>')
  }));
}

export function xlsxPair(epoch, corrected = false) {
  const date = {date:"2026-12-01"};
  const last = {date:"2026-12-31"};
  const rows = [
    ["配件名称","规格","单位","数量","维修单价","核价基准日","税口径","内部标注"],
    [],
    ["电瓶","C-7","块",2,520,date,"含税",{formula:"2+3",cache:5}],
    ["冷却管","E-8","米",1,corrected?48:{formula:"24*2",cache:480},date,"含税",""],
    ["马达","M-9","只",1,200,date,"含税",""],
    ["软轴","S-2","根",1,corrected?90:{numeric:"90.000000000000001"},date,"含税",""],
    ["支架","R-2","套",1,corrected?50:{formula:"25*2"},date,"含税",""]
  ];
  const rates = [
    ["配件名称","规格","单位","合同单价","合同编号","生效日期","有效期至","税口径"],
    ["电瓶","C-7","块",470,"旧版",{date:"2022-01-01"},{date:"2022-12-31"},"含税"],
    [],
    ["电瓶","C-7","块",480,"当期",date,last,"含税"],
    ["冷却管","E-8","米",48,"当期",date,last,"含税"],
    ["马达","M-9","只",corrected?200:{formula:"2*100",cache:100},"当期",date,last,"含税"],
    ["软轴","S-2","根",89,"当期",date,last,"含税"],
    ["支架","R-2","套",50,"当期",date,last,"含税"]
  ];
  return [workbook(rows,epoch,"送修清单"), workbook(rates,"0")];
}

export function appendSheet(base, name, rows, state="visible") {
  const parts=unzipSync(base);
  const n=Object.keys(parts).filter(p=>p.startsWith("xl/worksheets/")).length + 7;
  const change=(path,tag,value)=>{
    parts[path]=strToU8(strFromU8(parts[path]).replace("</"+tag+">",value+"</"+tag+">"));
  };
  const file="xl/worksheets/sheet"+n+".xml";
  parts[file]=unzipSync(workbook(rows))["xl/worksheets/sheet7.xml"];
  change("[Content_Types].xml","Types",'<Override PartName="/'+file+'" ContentType="'+type+'worksheet+xml"/>');
  change("xl/workbook.xml","sheets",'<sheet name="'+name+'" sheetId="'+n+'" state="'+state+'" r:id="rId'+(n+1)+'"/>');
  change("xl/_rels/workbook.xml.rels","Relationships",'<Relationship Id="rId'+(n+1)+'" Type="'+rel+'/worksheet" Target="/'+file+'"/>');
  return Buffer.from(zipSync(parts));
}

export const rateHeader=["配件名称","规格","单位","合同单价","合同编号","生效日期","有效期至","税口径"];
export const firstRate=["电瓶","C-7","块",480,"H1","2026-01-01","2026-12-31","含税"];
export const overlapRate=["电瓶","C-7","块",460,"H2","2026-10-01","2027-06-30","含税"];
export const quotedBattery="配件名称,规格,单位,数量,维修单价,核价基准日,税口径\n电瓶,C-7,块,2,520,2026-11-24,含税";
export const twoSheets = () => appendSheet(workbook([rateHeader,firstRate],"0","原合同"),"增补合同",
  [rateHeader,[],overlapRate],"veryHidden");


// Keep the data identical while changing only Excel's visibility flags.
export function maskSheet(base, {row, first, last=first, flag="true"}) {
  const parts=unzipSync(base);
  const path="xl/worksheets/sheet7.xml";
  let sheet=strFromU8(parts[path]);
  if (row) sheet=sheet.replace('<row r="'+row+'">','<row r="'+row+'" hidden="'+flag+'">');
  if (first) sheet=sheet.replace('<sheetData>','<cols><col min="'+first+'" max="'+last+'" hidden="'+flag+'"/></cols><sheetData>');
  parts[path]=strToU8(sheet);
  return Buffer.from(zipSync(parts));
}
