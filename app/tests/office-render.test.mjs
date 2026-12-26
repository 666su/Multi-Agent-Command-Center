import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";

// Node 24 test harness uses actual app modules but does not invoke Tauri or a
// provider. Resolve Vite's extensionless TypeScript imports and skip CSS.
registerHooks({
 resolve(specifier,context,next) {
   if(specifier.endsWith(".css")) return {url:"data:text/javascript,export{}",shortCircuit:true};
   if(specifier.startsWith(".")&&!/\.(?:ts|js|mjs)$/.test(specifier)) return next(specifier+".ts",context);
   return next(specifier,context);
 }
});
let root=null;
globalThis.document={documentElement:{},title:"",querySelector(selector){return selector===".mcc-office"?root:null;}};
const {renderOffice,bindOffice}=await import("../src/office.ts");
const muse=(uuid,alias,authState="authenticated")=>({providerId:"muse",uuid,alias,authState,quotaPercent:25});
const alice=muse("7","Muse7");
const bob=muse("8","Muse8","logged_out");
const snapshot={accounts:[alice,bob],groupChats:[{id:"team",name:"TechCircuit",members:[alice,bob],commander:alice,workflowMode:"commander",
 messages:[{id:"msg",role:"assistant",sender:alice,senderName:"Muse7",status:"streaming",createdAtMs:1,content:"<img src=x onerror=alert(1)>"}],
 taskCards:[{id:"t",title:"<script>unsafe</script>",status:"in_progress",currentOwner:alice,currentOwnerName:"Muse7",updatedAtMs:2}]}],
 cueDirectChats:[],conflicts:[],accountErrors:[],providers:[{id:"muse",enabled:true}]};
const node=(dataset={},value="")=>({dataset,value,handlers:{},addEventListener(name,fn){this.handlers[name]=fn;},disabled:false});
const fire=(n,type,event={})=>n.handlers[type]?.({preventDefault(){},target:n,...event});

test("office renderer escapes messages and task titles, shows real task and manager",()=>{
  const html=renderOffice(snapshot);
  assert.match(html,/TechCircuit/);
  assert.match(html,/经理：Muse7/);
  assert.match(html,/指挥官/);
  assert.match(html,/<button[^>]*data-office-group="team"/);
  assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html,/<img src=x|<script>unsafe/);
  assert.match(html,/&lt;script&gt;unsafe&lt;\/script&gt;/);
  assert.equal((html.match(/data-office-person=/g)||[]).length,2);
});

test("office group navigation and private send use exact targets, block logged-out accounts",async()=>{
  const sent=[],groups=[];
  const composer=node({},"Boss instruction");
  const sendForm=node();
  const group=node({officeGroup:"team"});
  const staff=[node({officePerson:JSON.stringify(["muse","7"])}),node({officePerson:JSON.stringify(["muse","8"])})];
  const rootFactory=()=>({
   dataset:{},
   querySelector(selector){return selector==="#mcc-office-draft"?composer:selector==="form[data-office-send]"?sendForm:null;},
   querySelectorAll(selector){return selector==="[data-office-person]"?staff:selector==="[data-office-group]"?[group]:[];}
  });
  const bind=()=>{root=rootFactory();bindOffice(snapshot,bind,async(key,content)=>{sent.push({key,content});return true},async id=>{groups.push(id)});};
  bind();
  await fire(group,"click");assert.deepEqual(groups,["team"]);
  fire(staff[0],"click");
  fire(composer,"input");
  await fire(sendForm,"submit");
  assert.deepEqual(sent,[{key:{providerId:"muse",uuid:"7"},content:"Boss instruction"}]);
  fire(staff[1],"click");
  composer.value="Must not send";
  fire(composer,"input");
  await fire(sendForm,"submit");
  assert.equal(sent.length,1);
  root=null;
});
