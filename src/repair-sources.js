// Keep the existing first-contract key so stored single-file orders still open.
export const contractKey = index => index ? "contract" + (index + 1) : "contract";
export const contractKeys = originals => Object.keys(originals ?? {})
  .filter(key => /^contract\d*$/.test(key) && originals[key])
  .sort((a,b) => (Number(a.slice(8)) || 1) - (Number(b.slice(8)) || 1));
export function contractName(key, multiple) {
  return multiple ? "合同" + (key.slice(8) || "1") : "合同";
}

export function contractOriginals(group) {
  if (!group?.original) return {};
  return Object.fromEntries([group.original,...(group.extra ?? [])].map((original,i)=>[contractKey(i),original]));
}
