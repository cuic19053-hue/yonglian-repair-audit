// Locally drawn technical illustrations. Never render filenames or row data as SVG.
const icons = {
  history: '<path d="M4 10a8.2 8.2 0 1 1 1.4 7M4 5v5h5M12 8v5l3 1.8"/>',
  export: '<path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4M12 3v12m-5-5 5 5 5-5"/>',
  upload: '<path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4M12 15V3L7 8m5-5 5 5"/>',
  refresh: '<path d="M4 10a8 8 0 0 1 14-3l2 3m0-5v5h-5M20 14a8 8 0 0 1-14 3l-2-3m0 5v-5h5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 5 5"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  jump: '<path d="M6 18 18 6M7 6h11v11"/>',
  minus: '<path d="M5 12h14"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  ok: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  issue: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3v.3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6l3 1"/>',
  rise: '<path d="M4 17l6-6 4 4 6-8M14 7h6v6"/>',
  pin: '<circle cx="12" cy="12" r="7.4"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5"/>',
  archive: '<path d="M4 8v12h16V8M2 4h20v4H2zm7 8h6"/>',
  view: '<path d="M4 3h11l4 4v6M4 3v18h7m-3-13h4m-4 4h3m7 6 3 3"/><circle cx="16" cy="15.5" r="3.5"/>',
  photo: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m4 17 5-5 3 3 4-5 5 6"/><circle cx="8" cy="9" r="1.3"/>',
  replies: '<path d="M3 8h17m-5-5 5 5-5 5M21 16H4m5-5-5 5 5 5"/>',
  link: '<path d="m9.5 15.5 5-7m-3.6-1.3L13 4.3a4.5 4.5 0 0 1 7.2 5.4l-2.3 3m-11.8-1.4-2.3 3a4.5 4.5 0 0 0 7.2 5.4l2.1-2.9"/>',
  car:'<path d="M3 17v-5l2-2 2-5h10l2 5 2 2v5H3zm2 0v2m14-2v2M5 10h14m-13 4h2m8 0h2"/>',
  quote:'<path d="M5 4h14v17l-3-2-2 2-2-2-2 2-2-2-3 2zM9 9h6m-6 4h5"/>',
  rate: '<path d="M5 3h10l4 4v14H5zm10 0v5h4M9 12h6m-6 4h4"/>',
  math: '<rect x="4" y="2.5" width="16" height="19" rx="2"/><path d="M8 7h8m-8 5h.1m4 0h.1m4 0h.1M8 17h.1m4 0h.1m4 0h.1"/>',
  note:'<path d="M6 4h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-5 3v-3a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM7 9h9m-9 4h6"/>',
};
export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  for (const [key,value] of Object.entries({viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",
    "stroke-width":"1.8","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true"}))
    svg.setAttribute(key, value);
  svg.innerHTML = icons[name] ?? "";
  return svg;
}

const terminal = (x,y,red) => `<g transform="translate(${x} ${y})">
  <path d="M-7 1v-5h14v5q-7 6-14 0" fill="${red?'#c1422b':'#637295'}"/>
  <ellipse cy="-4" rx="7" ry="3" fill="${red?'#ff7659':'#d6e0f5'}"/>
  <path d="M-4-5v-4h8v4q-4 3-8 0" fill="#8399b5"/>
  <ellipse cy="-9" rx="4" ry="1.9" fill="#f1f7ff"/></g>`;
const battery = `
  <path fill="#1d3260" d="m10 33 59 12 28-11v44L69 91 10 79z"/>
  <path fill="url(#enamel)" d="M10 32 69 45v45L10 78z"/>
  <path fill="#0f419a" d="M69 45 97 33v44L69 90z"/>
  <path d="M15 45v29m48-19v26m-44-6 40 8" stroke="#8dbaff" opacity=".5" stroke-width="1.6" fill="none"/>
  <path d="M74 54v27m6-30v27m6-30v27m6-30v27" fill="none" stroke="#102f68" stroke-width="2.4"/>
  <path d="M7 27 36 14l64 12v12L70 52 7 39z" fill="#0e2145"/>
  <path d="M7 27 70 39v12L7 39z" fill="#233f72"/>
  <path d="M7 27 36 14l64 12L70 40z" fill="#486796"/>
  <path d="M12 27 37 16l58 11-25 11z" fill="#253f6c"/>
  <path fill="#142a52" d="M33 27v-9l6-3 38 8v9l-5 2v-7l-34-6v7z"/>
  <path d="m33 18 5-3 39 8-5 3z" fill="#819bc7"/>
  ${terminal(22,27,true)}${terminal(85,29,false)}
  <path d="M13 34l7 1m-3.4-4v7m41 5 6 1.2" stroke="white" stroke-width="1.85"/>
  <path d="m42 49-13 15 9 2-4 12 15-17-9-2z" fill="#fff"/>
  <path fill="#56abff" d="M10 78 69 90v2L10 80z"/>
`;
const filter = `
  <path fill="#173566" d="M17 30h74v42c-3 25-71 25-74 0z"/>
  <path fill="#ffc14f" d="M19 31h70v36c-6 20-64 20-70 0z"/>
  ${[...Array(15)].map((_,i)=>`<path d="M${22+4.55*i} 33v${33+12*Math.sin(Math.PI*i/14)}" stroke="#c67522" stroke-width="2"/>`).join("")}
  <ellipse cx="54" cy="31" rx="38" ry="18" fill="#1d427b"/>
  <ellipse cx="54" cy="27" rx="38" ry="17" fill="url(#enamel)"/>
  <ellipse cx="54" cy="27" rx="25" ry="11" fill="#122c59"/>
  <path d="M30 30c6-10 41-11 48 0" stroke="#5d7ba3" stroke-width="3" fill="none"/>
`;
const brake = `
  <circle cx="56" cy="54" r="40" fill="#42618b"/><circle cx="52" cy="50" r="40" fill="#c3d4ec"/>
  <circle cx="52" cy="50" r="34" fill="none" stroke="#718cad" stroke-dasharray="3 7" stroke-width="3"/>
  <circle cx="52" cy="50" r="22" fill="#6f87a7"/><circle cx="49" cy="47" r="21" fill="#334d7c"/>
  <circle cx="49" cy="47" r="13" stroke="#fff" stroke-width="3" stroke-dasharray="3 13" fill="none"/>
  <circle cx="49" cy="47" r="6" fill="#142747"/>
  <path d="M73 14c20 8 29 37 16 55l-19-9q7-19-11-29z" fill="url(#enamel)"/>
  <path d="m75 25 10 22" stroke="#8bb9ff" stroke-width="4"/>
`;
const tool = `
  <path d="M88 51a24 24 0 0 0 8-28L79 40 67 28l17-17a24 24 0 0 0-32 28L16 74c-13 12 6 30 19 17l34-36q11 2 19-4" fill="#1e3460"/>
  <path d="M86 46a24 24 0 0 0 8-28L77 35 65 23 82 6a24 24 0 0 0-32 28L14 69c-13 12 6 30 19 17l34-36q11 2 19-4" fill="url(#enamel)"/>
  <circle cx="23" cy="78" r="5" fill="#edf5ff"/>
  <path d="m34 65 18-18" stroke="#99c5ff" stroke-width="4" stroke-linecap="round"/>
`;

export function drawPart(host, name) {
  const kind = /蓄电池|电瓶/.test(name) ? "battery" : /空气滤芯|机油滤芯|滤清器/.test(name) ? "filter"
    : /刹车片|制动衬片|制动盘/.test(name) ? "brake" : "tool";
  if (host.dataset.kind === kind) return;
  host.dataset.kind = kind;
  host.innerHTML = `<svg viewBox="0 0 108 100" aria-hidden="true">
    <defs><linearGradient id="enamel" x1="0" y1="0" x2=".4" y2="1">
      <stop stop-color="#5da2ff"/><stop offset="1" stop-color="#1a58e2"/></linearGradient></defs>
    <ellipse cx="54" cy="86" rx="43" ry="8" fill="#244573" opacity=".1"/>
    ${({battery,filter,brake,tool})[kind]}</svg>`;
}

