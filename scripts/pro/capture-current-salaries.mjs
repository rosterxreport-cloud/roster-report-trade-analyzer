/** Retrieve and cross-check current official Classic salaries; never grants model/availability approval. */
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {validateOfficialCapture} from '../../server/draftkings-evidence.mjs';
const easternDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
function supportedGroups(lobby,sport,now){
 const gameType=sport==='NBA'?70:sport==='NFL'?1:null;
 if(!gameType)throw Error('Unsupported DFS sport.');
 const horizon=now+(sport==='NBA'?48:8*24)*3600000;
 let groups=(lobby.DraftGroups||[]).filter(g=>g.Sport===sport&&g.GameTypeId===gameType&&g.GameCount>=2&&/^\d+$/.test(String(g.DraftGroupId))&&Date.parse(g.StartDate)>now&&Date.parse(g.StartDate)<=horizon);
 if(sport==='NBA'&&groups.length){const first=groups.map(g=>easternDay.format(new Date(g.StartDate))).sort()[0];groups=groups.filter(g=>easternDay.format(new Date(g.StartDate))===first);}
 groups.sort((a,b)=>b.GameCount-a.GameCount||Date.parse(a.StartDate)-Date.parse(b.StartDate)||Number(a.DraftGroupId)-Number(b.DraftGroupId));
 if(!groups.length)throw Error('No upcoming supported Classic slate is listed.');
 return groups;
}
export function selectGroup(lobby,sport,now=Date.now()){
 return supportedGroups(lobby,sport,now)[0];
}
export async function captureCurrent(sport,out,{fetchImpl=fetch,now=()=>Date.now()}={}){
 const captures=[],bytes={};await fs.mkdir(out,{recursive:true,mode:0o700});
 async function capture(name,url){
  const capturedAt=new Date(now()).toISOString();
  const response=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw Object.assign(Error('Official salary retrieval failed: '+name+' HTTP '+response.status),{status:response.status});
  const buffer=Buffer.from(await response.arrayBuffer());
  captures.push({name,url,capturedAt,receivedAt:new Date(now()).toISOString(),status:response.status,sha256:crypto.createHash('sha256').update(buffer).digest('hex')});
  bytes[name]=buffer;await fs.writeFile(out+'/'+name+'.response',buffer,{mode:0o600});return buffer.toString('utf8');
 }
 const prefix=sport.toLowerCase(),lobbyJson=await capture(prefix+'-lobby','https://www.draftkings.com/lobby/getcontests?sport='+sport);
 const groups=supportedGroups(JSON.parse(lobbyJson),sport,now());
 const slateDay=easternDay.format(new Date(groups[0].StartDate));
 const sameDay=groups.filter(g=>easternDay.format(new Date(g.StartDate))===slateDay);
 const ids=[...new Set(sameDay.map(g=>String(g.DraftGroupId)))].slice(0,sport==='NFL'?4:1);
 let group,salaryCsv;
 for(const id of ids){
  try{
   salaryCsv=await capture(prefix+'-'+id+'-csv','https://www.draftkings.com/bulklineup/getdraftablecsv?draftGroupId='+id);
   group=id;
   break;
  }catch(error){
   if(error.status!==404||id===ids.at(-1))throw error;
  }
 }
 const draftablesJson=await capture(prefix+'-'+group,'https://api.draftkings.com/draftgroups/v1/draftgroups/'+group+'/draftables');
 const rulesJson=await capture(prefix+'-rules','https://api.draftkings.com/lineups/v1/gametypes/'+(sport==='NBA'?70:1)+'/rules');
 const pool=validateOfficialCapture({sport,draftGroupId:group,salaryCsv,draftablesJson,lobbyJson,rulesJson,captures,now:now()});
 await fs.writeFile(out+'/capture-report.json',JSON.stringify({publishApproved:false,captures},null,2)+'\n',{mode:0o600});
 await fs.writeFile(out+'/salary-pool.json',JSON.stringify(pool)+'\n',{mode:0o600});
 return pool;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(process.argv.length!==4)throw Error('Supply NBA or NFL and a private output directory.');
  const pool=await captureCurrent(process.argv[2],process.argv[3]);
  console.log(JSON.stringify({sport:pool.sport,draftGroupId:pool.draftGroupId,players:pool.players.length,locksAt:pool.locksAt,salaryDataApproved:true,modelApproved:false}));
 }catch(e){console.error(e.message);process.exitCode=1;}
}
