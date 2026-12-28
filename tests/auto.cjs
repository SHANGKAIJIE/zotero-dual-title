const assert=require("assert"),fs=require("fs")
const code=fs.readFileSync(".local-build/dualtitle.js","utf8").replace("// src/index.ts","_globalThis.api={scheduleStartupBatch,shutdownBatch,run};return;")
const items=["titleTranslation: 翻译失败","dualRowTranslation: Translation failed: 429","titleTranslation: Normal translation","titleTranslation: 翻译失败的原因","titleTranslation: 翻译失败\ndualRowTranslation: preserved","titleTranslation: ","",""].map((extra,id)=>({id,extra,libraryID:1,title:"book"+id,isRegularItem:()=>true,getField(k){return this[k]},setField(k,v){this[k]=v},async saveTx(){if(id===6)throw Error("write")}}))
let enabled=false, calls=[],n=0,timers=new Map(),scans=0
const z={locale:"zh-CN",Prefs:{get:k=>enabled},Libraries:{userLibraryID:1,get(id){assert.equal(id,1);return {libraryID:1,editable:true,name:"Personal"}}},getMainWindow(){throw Error("unexpected group access")},Items:{
getAll:async()=>{scans++;return items.map(x=>x.id)},getAsync:async ids=>ids.map(i=>items[i]),get:i=>items[i]},debug:console.log,PDFTranslate:{api:{translate:async title=>{calls.push(title);return {status:"success",result:title==="book7"?"翻译失败":"译文"}}}}}
const scope={}
new Function("Zotero","_globalThis","setTimeout","clearTimeout","Date",code)(z,scope,(f,d)=>{if(d<500){queueMicrotask(f);return 0}timers.set(++n,{f,d});return n},i=>timers.delete(i),{now:()=>5000})
async function fire(){
 scope.api.scheduleStartupBatch(0)
 scope.api.scheduleStartupBatch(0)
 assert.equal(timers.size,1)
 const t=Array.from(timers.values())[0]
 assert.equal(t.d,55000)
 timers.clear();t.f()
 await new Promise(setImmediate)
 assert.equal(timers.size,0)
}
;(async()=>{
 await fire();assert.equal(scans,0)
 enabled=true;await fire();assert.equal(scans,1)
 assert.deepEqual(calls,['book0','book1','book5','book6','book7'])
 assert.equal(items[0].extra,'titleTranslation: 译文')
 assert.equal(items[1].extra,'dualRowTranslation: 译文')
 assert.equal(items[4].extra,'titleTranslation: 翻译失败\ndualRowTranslation: preserved')
 assert.equal(items[6].extra,'');assert.equal(items[7].extra,'')
 calls=[];await fire();assert.deepEqual(calls,['book6','book7'])
 scope.api.scheduleStartupBatch(0);scope.api.shutdownBatch();assert.equal(timers.size,0)
 console.log("startup, disabled, personal scope, retry, rollback and shutdown PASS")
})().catch(e=>{console.error(e);process.exitCode=1})
