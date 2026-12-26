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
