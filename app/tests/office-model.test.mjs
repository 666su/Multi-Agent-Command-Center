import test from "node:test";
import assert from "node:assert/strict";
import {buildOfficeModel, officeKey} from "../src/office-model.ts";
const a=(uuid,providerId="muse",authState="authenticated")=>({uuid,providerId,alias:uuid,authState});
const m=(sender,status,createdAtMs=1,content="reply",role="assistant")=>({sender,status,createdAtMs,content,role});
const g=(id,members,commander=null,messages=[])=>({id,name:id,members,commander,messages});
const all=s=>buildOfficeModel(s).flatMap(d=>d.employees);
test("only real Muse accounts, unique placement in manager department",()=>{
 const alice=a("alice"), bob=a("bob");
 const model=buildOfficeModel({accounts:[alice,bob,a("alice","cue")],groupChats:[g("other",[alice,bob]),g("TechCircuit",[alice],alice)]});
 const staff=model.flatMap(d=>d.employees);
 assert.equal(staff.length,2);
 assert.equal(staff.find(e=>e.alias==="alice").department,"TechCircuit");
 assert.deepEqual(staff.find(e=>e.alias==="alice").managerOf,["TechCircuit"]);
 assert.deepEqual(staff.find(e=>e.alias==="bob").managerOf,[]);
 assert.notEqual(officeKey(alice),officeKey(a("alice","cue")));
});
test("status and bubbles use only matching observed assistant messages",()=>{
 const alice=a("alice"), bob=a("bob"), offline=a("offline","muse","logged_out");
 const staff=all({accounts:[alice,bob,offline],groupChats:[g("work",[alice,bob],null,[m(alice,"streaming",1,"working"),m(bob,"done",2,"finished"),m(bob,"streaming",3,"boss","user")])]});
 assert.equal(staff[0].status,"working"); assert.equal(staff[0].latest.content,"working");
 assert.equal(staff[1].status,"unobserved"); assert.equal(staff[1].latest.content,"finished");
 assert.equal(staff[2].status,"offline");
});
test("direct record excludes matching uuid from different providers",()=>{
 const alice=a("same");
 const staff=all({accounts:[alice],groupChats:[],cueDirectChats:[
 {providerId:"cue",accountUuid:"same",messages:[m(null,"streaming",5,"wrong provider")]},
 {providerId:"muse",accountUuid:"same",messages:[m(null,"waiting_approval",1,"approval"),m(null,"done",2,"latest")]},
 {accountUuid:"same",messages:[m(null,"error",9,"legacy cue")]}
 ]});
 assert.equal(staff[0].status,"approval");assert.equal(staff[0].latest.content,"latest");assert.equal(staff[0].direct.length,2);
});
test("unknown auth and empty snapshots are not fabricated idle workers",()=>{
 assert.deepEqual(buildOfficeModel({accounts:[],groupChats:[]}),[]);
 const staff=all({accounts:[a("unknown","muse","unknown"),a("online")],groupChats:[]});
 assert.deepEqual(staff.map(e=>e.status),["unknown","unobserved"]);
});

test("task cards and group commander mode reflect real department data",()=>{
 const alice=a("alice"), bob=a("bob"), other=a("wrong","cue");
 const group={...g("TechCircuit",[alice,bob,other],alice),workflowMode:"commander",taskCards:[
 {id:"work",title:"Navigation",currentOwner:bob,currentOwnerName:"bob",status:"in_progress",updatedAtMs:10},
 {id:"bad",title:"Blocked",currentOwner:alice,currentOwnerName:"alice",status:"blocked",updatedAtMs:20}
 ]};
 const [dept]=buildOfficeModel({accounts:[alice,bob,other],groupChats:[group]});
 assert.equal(dept.managerName,"alice");assert.equal(dept.mode,"commander");assert.equal(dept.memberCount,2);
 assert.equal(dept.tasks.length,2);assert.equal(dept.tasks[0].id,"bad");
 assert.equal(dept.employees.find(e=>e.alias==="bob").status,"working");
 assert.equal(dept.employees.find(e=>e.alias==="alice").status,"blocked");
});

test("login expiry, conflicting UUID, disabled provider and page errors prevent private messages",()=>{
 const alice={...a("alice"),cookieExpiresAtMs:100};
 const bob=a("bob"), carol=a("carol"), dan=a("dan");
 const staff=all({accounts:[alice,bob,carol,dan],groupChats:[],conflicts:[{uuid:"bob",providers:["muse","cue"]}],accountErrors:[{...carol,message:"not for exposure"}]});
 assert.deepEqual(staff.map(e=>[e.status,e.canMessage]),[["offline",false],["blocked",false],["error",false],["unobserved",true]]);
 const disabled=all({accounts:[dan],groupChats:[],providers:[{id:"muse",enabled:false}]});
 assert.equal(disabled[0].canMessage,false);
 assert.equal(disabled[0].status,"blocked");
});

test("filter by alias, group, status and explicit manager role",async()=>{
 const {filterOfficeStaff}=await import("../src/office-model.ts");
 const alice=a("Muse7"), bob=a("Muse8");
 const staff=all({accounts:[alice,bob],groupChats:[g("TechCircuit",[alice,bob],alice,[m(bob,"streaming")])]});
 assert.equal(filterOfficeStaff(staff,"techcircuit","all",false).length,2);
 assert.deepEqual(filterOfficeStaff(staff,"MUSE","working",false).map(e=>e.alias),["Muse8"]);
 assert.deepEqual(filterOfficeStaff(staff,"","all",true).map(e=>e.alias),["Muse7"]);
 assert.equal(filterOfficeStaff(staff,"not found","all",false).length,0);
});

test("conflicting direct sender is excluded, latest source and quota are explicit",()=>{
 const alice={...a("alice"),quotaPercent:42};
 const bob=a("bob");
 const staff=all({accounts:[alice,bob],groupChats:[g("Dept",[alice],alice,[m(alice,"done",5,"group")])],cueDirectChats:[
 {providerId:"muse",accountUuid:"alice",messages:[m(bob,"streaming",9,"different sender"),m(null,"done",3,"direct")]}
 ]});
 assert.equal(staff[0].latest.content,"group");
 assert.equal(staff[0].latestSource,"Dept");
 assert.equal(staff[0].quota,42);
 assert.equal(staff[0].direct.length,1);
 assert.equal(staff[1].latest,undefined);
});

test("scale: every real Muse is included once with correct source and task owner",()=>{
 const accounts=Array.from({length:100},(_,i)=>a("Muse"+i));
 const messages=accounts.flatMap((account,i)=>[m(account,"done",i,"older"),m(account,"streaming",i+100,"latest "+i)]);
 const groups=[g("team",accounts,accounts[0],messages),g("other",accounts.slice(0,20),accounts[1])];
 const staff=all({accounts,groupChats:groups});
 assert.equal(staff.length,100);
 assert.equal(new Set(staff.map(e=>officeKey(e.key))).size,100);
 assert.equal(staff.filter(e=>e.status==="working").length,100);
 assert.equal(staff.find(e=>e.alias==="Muse99").latest.content,"latest 99");
});
