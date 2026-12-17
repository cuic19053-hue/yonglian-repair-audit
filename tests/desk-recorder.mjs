// Collect Chrome's actual repaint frames. These include the local app only.
// With no encoder, the original timestamped JPEG sequence remains inspectable.
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdir,writeFile} from "node:fs/promises";
import {basename,dirname} from "node:path";
import assert from "node:assert/strict";

export async function recordDesk(page,path) {
  const session=await page.context().newCDPSession(page);
  const frames=[];
  session.on("Page.screencastFrame",frame=>{
    frames.push({at:frame.metadata.timestamp, data:Buffer.from(frame.data,"base64")});
    session.send("Page.screencastFrameAck",{sessionId:frame.sessionId}).catch(()=>{});
  });
  const {width,height}=page.viewportSize();
  await session.send("Page.startScreencast",{format:"jpeg",quality:96,maxWidth:width,maxHeight:height,everyNthFrame:1});
  return async (markers={})=>{
    const end=await page.evaluate(()=>Date.now()/1000);
    await session.send("Page.stopScreencast");
    await session.detach();
    assert.ok(frames.length>=6);
    const start=frames[0].at;
    const times=frames.map(f=>Number((f.at-start).toFixed(4)));
    const seconds=Math.max(times.at(-1)+.15,end-start);
    const chapters=Object.fromEntries(Object.entries(markers).map(([key,t])=>[key,Math.max(0,+(t-start).toFixed(3))]));
    const folder=path+"-frames";
    await mkdir(folder,{recursive:true});
    await writeFile(folder+"/times.json",JSON.stringify({width,height,seconds,times,chapters}));
    for(const [i,frame] of frames.entries()) await writeFile(folder+"/"+String(i).padStart(4,"0")+".jpg",frame.data);
    console.log(basename(path),frames.length,"Chrome frames",seconds.toFixed(2),"s");
    const evidence={frames:frames.length,seconds:+seconds.toFixed(3),chapters};
    if(!process.env.DESK_FFMPEG)return evidence;
    // Use a constant presentation rate. Retain the last repaint during stills.
    const encoder=spawn(process.env.DESK_FFMPEG,["-hide_banner","-loglevel","error","-f","image2pipe","-c:v","mjpeg",
      "-framerate","25","-i","pipe:0","-an","-c:v","libvpx","-b:v","4000k","-deadline","good","-cpu-used","4",
      "-threads","4","-pix_fmt","yuv420p","-y",basename(path)+".webm"],
      {windowsHide:true,cwd:dirname(path),stdio:["pipe","ignore","inherit"]});
    const exit=once(encoder,"exit");
    let index=0;
    for(let k=0;k/25<seconds;k++){
      while(index+1<frames.length && times[index+1]<=k/25) index++;
      if(!encoder.stdin.write(frames[index].data)) await once(encoder.stdin,"drain");
    }
    encoder.stdin.end();
    const [code]=await exit;
    assert.equal(code,0);
    return {...evidence,video:basename(path)+".webm"};
  };
}
