'use strict';
// Disposable local PG17 only. No connection options accepted from the caller.
const fs=require('node:fs'), path=require('node:path'), net=require('node:net');
const {execFileSync,spawn}=require('node:child_process');
const {randomUUID,randomBytes,createHmac}=require('node:crypto');
const assert=require('node:assert/strict'), {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'..'), tmp=path.join(root,'build_temp/qs-pg17');
const {Client}=require(path.join(tmp,'node_modules/pg'));
const bin=path.join(tmp,'node_modules/@embedded-postgres/windows-x64/native/bin');
const dir=fs.mkdtempSync(path.join(tmp,'run-')), data=path.join(dir,'data');
const secret=()=>randomBytes(30).toString('hex'), password=secret(), key=secret();
const host='127.0.0.1', user='qs_admin', database='quizshell_sync_test_local';
const uid='00000000-0000-4000-8000-000000000001', second=randomUUID();
const env={SystemRoot:process.env.SystemRoot,PATH:bin+';'+process.env.PATH,TEMP:dir,TMP:dir};
const run=(name,...args)=>execFileSync(path.join(bin,name+'.exe'),args,{cwd:dir,windowsHide:true,env,stdio:'inherit'});
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const port=()=>new Promise((resolve,reject)=>{
  const s=net.createServer().listen(0,host,()=>{const n=s.address().port;s.close(()=>resolve(n))});s.on('error',reject)
});
function token(sub){
  const encode=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const head=encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub,role:'authenticated',exp:Math.floor(Date.now()/1000)+900});
  return head+'.'+createHmac('sha256',key).update(head).digest('base64url');
}
async function main(){
  const pg=await port(), http=await port(), pw=path.join(dir,'pw');
  const connect=async db=>{const c=new Client({host,port:pg,database:db,user,password,ssl:false});await c.connect();return c};
  let started=false,c,rest;
  try{
    fs.writeFileSync(pw,password);
    run('initdb','-D',data,'-A','scram-sha-256','--pwfile='+pw,'-U',user,'-E','UTF8','--locale=C','--no-sync');
    fs.unlinkSync(pw);
    run('pg_ctl','-D',data,'-l',path.join(dir,'postgres.log'),'-o','-h '+host+' -p '+pg,'-w','start'); started=true;
    c=await connect('postgres'); await c.query('create database '+database); await c.end();
    c=await connect(database);
    const query=async(q,v)=>(await c.query(q,v)).rows, one=async(q,v)=>(await query(q,v))[0];
    const sql=f=>query(read(f));
    const info=await one('select version(), current_database() db, inet_server_addr() addr');
    assert.equal(info.db,database);assert.equal(info.addr,host);assert.match(info.version,/PostgreSQL 17/);
    const report={info};
    const webpass=secret();
    await query(`create role authenticated nologin;create role anon nologin;
      create role gateway login noinherit password '${webpass}'; grant authenticated,anon to gateway;
      create schema auth;grant usage on schema auth to authenticated,anon;
      create table auth.users(id uuid primary key,email text);
      create function auth.uid() returns uuid language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
          nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;`);
    await sql('tools/quizshell_web.sql');
    if(process.argv.includes('--matrix')){
      await require('./account_parts_matrix')({query,one,read,connect,database,info,
        save:result=>fs.writeFileSync(path.join(dir,'matrix.json'),JSON.stringify(result,null,2))});
      console.log('Matrix complete',dir);
      return;
    }
    await sql('tools/quizshell_sync_delta.sql');
    await sql('tests/fixtures/account_sync_delta_pg.sql');
    const payload=JSON.parse(read('build_temp/account-sync-audit/fixture-payload.json'));
    delete payload.vocab;
    const rev=randomUUID(), next=randomUUID();
    await query('insert into auth.users(id) values($1),($2)',[uid,second]);
    await query('insert into study_records values($1,$2,$3)',[uid,rev,payload]);
    const ops=JSON.parse(read('build_temp/account-sync-audit/fixture-ops.json'));
    const bench=async(parts)=>{
      const tables=parts?['qs_parts.heads','qs_parts.parts']:['public.study_records'];
      const space=await query(`select t,pg_total_relation_size(t) total,pg_indexes_size(t) indexes,pg_table_size(t) heap_with_toast from unnest($1::text[]) t`,[tables]);
      const size=await one('select octet_length(payload::text) logical from study_records');
      const stored=await one(parts?'select count(*) rows,sum(pg_column_size(body)) bytes from qs_parts.parts':'select count(*) rows,sum(pg_column_size(payload)) bytes from study_records');
      await query('checkpoint'); await query('begin');
      await query("set local role authenticated;set local request.jwt.claim.sub='"+uid+"'");
      const plan=await one('explain (analyze,buffers,wal,format json) select * from quizshell_apply_delta_v1($1,$2,$3)',[rev,next,JSON.stringify(ops)]);
      await query('reset role');
      const writes=await one(parts?'select count(*) rows,sum(pg_column_size(body)) bytes,sum(octet_length(body::text)) logical from qs_parts.parts where xmin::text=pg_current_xact_id()::text':'select count(*) rows,sum(pg_column_size(payload)) bytes,octet_length(max(payload::text)) logical from study_records where xmin::text=pg_current_xact_id()::text');
      const updated=await one('select * from study_records');assert.equal(updated.revision,next);
      if(parts)assert.deepEqual(updated.payload,expected);
      else expected=updated.payload;
      await query('rollback');
      return {space,size,stored,writes,plan:plan['QUERY PLAN'][0]};
    };
    let expected;
    await query("vacuum (full,analyze) study_records");
    report.full=await bench(false);
    await sql('tools/quizshell_sync_delta_rollback.sql');
    const compact=process.argv.includes('--compact');
    const up=compact?'tools/quizshell_parts_compact.sql':'tools/quizshell_parts.sql';
    await sql(up);
    // A second installation must abort before mutating the active layout.
    await assert.rejects(sql(up),e=>e.code==='42P06');
    await query('rollback');
    report.duplicateRejected=true;
    assert.deepEqual((await one('select payload from study_records')).payload,payload);
    await query(read('tests/fixtures/account_sync_delta_pg.sql').replace('insert into public.study_records', "set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';insert into public.study_records").replaceAll('00000000-0000-4000','10000000-0000-4000'));
    report.cutoverSpace=await query("select pg_total_relation_size('qs_parts.heads') heads, pg_total_relation_size('qs_parts.parts') parts");
    await query("vacuum (full,analyze) qs_parts.heads,qs_parts.parts");
    report.parts=await bench(true);
    fs.writeFileSync(path.join(dir,'metrics.json'),JSON.stringify(report,null,2));
    console.log('SQL passed');
    const url='http://'+host+':'+http;
    rest=spawn(path.join(tmp,'rest14/postgrest.exe'),[],{cwd:dir,windowsHide:true,stdio:'inherit',env:{...env,
      PGRST_DB_URI:'postgres://gateway:'+webpass+'@'+host+':'+pg+'/'+database+'?sslmode=disable',
      PGRST_DB_ANON_ROLE:'anon',PGRST_SERVER_HOST:host,PGRST_SERVER_PORT:String(http),PGRST_JWT_SECRET:key}});
    for(let i=0;i<100;i++){try{if((await fetch(url)).ok)break}catch{}await delay(100)}
    const req=async(route,method='GET',body,sub=uid,status=200)=>{
      const res=await fetch(url+route,{method,headers:{...(sub?{Authorization:'Bearer '+token(sub)}:{}),'Content-Type':'application/json',Prefer:'return=representation'},body:JSON.stringify(body)});
      const text=await res.text();assert.equal(res.status,status,text.slice(0,200));return JSON.parse(text);
    };
    const table='/study_records',rpc='/rpc/quizshell_apply_delta_v1';
    const patch=(r,n,o)=>({p_revision:r,p_next:n,p_ops:o});
    assert.deepEqual(await req(table,'GET',undefined,second),[]);
    await req(table,'GET',undefined,null,401);
    assert.deepEqual(await req(rpc,'POST',patch(rev,next,ops),second),[]);
    const race=await Promise.all([next,randomUUID()].map(n=>req(rpc,'POST',patch(rev,n,ops))));
    assert.equal(race.flat().length,1);
    const winner=race.flat()[0].revision;
    assert.deepEqual(await req(rpc,'POST',patch(rev,next,ops)),[]);
    const [row]=await req(table);assert.deepEqual(row.payload,expected);
    const old=randomUUID();row.payload.banks.b1.notes.q0.text='legacy edit';
    const legacy=(r)=>req(table+'?user_id=eq.'+uid+'&revision=eq.'+r+'&select=revision','PATCH',{revision:old,payload:row.payload});
    assert.deepEqual(await legacy(rev),[]);
    assert.deepEqual(await legacy(winner),[{revision:old}]);
    const changed=randomUUID(),pathQ=['banks','b0','answers','q0'];
    assert.deepEqual(await req(rpc,'POST',patch(old,changed,[{p:pathQ,d:true},{p:['banks','b0','learning','deleted','q0'],v:1900000000000}])),[{revision:changed}]);
    assert.deepEqual(await legacy(old),[]);
    const check=async()=>{
      const r=await one('select payload,revision,logical_bytes=octet_length(payload::text) ok from study_records join (select user_id,logical_bytes from qs_parts.heads) h using(user_id) where user_id=$1',[uid]);assert(r.ok);return r;
    };
    let final=await check();assert(!final.payload.banks.b0.answers.q0);assert.equal(final.payload.banks.b1.notes.q0.text,'legacy edit');
    await req(rpc,'POST',patch(changed,randomUUID(),[{p:pathQ,v:{updatedAt:1900000000001}}]));
    final=await check();assert.equal(final.payload.banks.b0.answers.q0.updatedAt,1900000000001);
    await req(table,'POST',{user_id:second,revision:randomUUID(),payload:{version:1,banks:{}}},second,201);
    assert.equal((await req(table,'GET',undefined,second)).length,1);
    assert.equal(final.payload.banks.b0.learning.deleted.q0,1900000000000);
    // Owner isolation applies even when the caller supplies another valid UUID.
    await req(table,'POST',{user_id:uid,revision:randomUUID(),payload:{banks:{}}},second,403);
    assert.deepEqual(await req(table+'?user_id=eq.'+uid+'&select=revision','PATCH',
      {revision:randomUUID(),payload:{banks:{}}},second),[]);
    assert.deepEqual(await check(),final);
    // Exact 16 MiB serialized JSONB boundary. Exceed it with a tiny delta.
    const cap=randomUUID(),capRev=randomUUID();
    await query('insert into auth.users(id) values($1)',[cap]);
    await query("begin;set local role authenticated;set local request.jwt.claim.sub='"+cap+"'");
    await query(`insert into study_records(user_id,revision,payload)
      select $1,$2,jsonb_build_object('banks','{}'::jsonb,'extra',repeat('x',
        16777216-octet_length(jsonb_build_object('banks','{}'::jsonb,'extra','')::text)))`,[cap,capRev]);
    assert.equal((await one('select logical_bytes from qs_parts.heads')).logical_bytes,16777216);
    assert.equal((await one('select count(distinct owner_id)::int n from qs_parts.parts')).n,1);
    await query('commit');
    await req(rpc,'POST',patch(capRev,randomUUID(),[{p:['more'],v:1}]),cap,400);
    await req(rpc,'POST',patch(capRev,randomUUID(),Array(257).fill({p:['more'],v:1})),cap,400);
    assert.deepEqual(await req(table+'?select=revision','GET',undefined,cap),[{revision:capRev}]);
    // Competing full and delta clients, both using the same base.
    const base=(await req(table+'?select=revision','GET',undefined,second))[0].revision;
    const both=await Promise.all([
      req(table+'?revision=eq.'+base+'&select=revision','PATCH',{revision:randomUUID(),payload:{version:1,banks:{},legacy:1}},second),
      req(rpc,'POST',patch(base,randomUUID(),[{p:['fresh'],v:1}]),second)
    ]);
    assert.equal(both.flat().length,1);
    const latest=(await req(table,'GET',undefined,second))[0];
    assert.equal(latest.revision,both.flat()[0].revision);
    assert.equal(latest.payload.legacy||latest.payload.fresh,1);
    report.limitsAndRace=true;
    // Deleting the last key must leave a routable empty object, including
    // after a structural replacement and multiple incremental mutations.
    let last=latest.revision;
    const edge=async(operations)=>{
      const next=randomUUID();
      assert.deepEqual(await req(rpc,'POST',patch(last,next,operations),second),[{revision:next}]);
      last=next;
      const row=await one('select s.payload,logical_bytes=octet_length(s.payload::text) ok from study_records s join qs_parts.heads using(user_id,revision) where user_id=$1',[second]);
      assert(row.ok);return row.payload;
    };
    const route=['banks','test','answers'];
    await edge([{p:['banks','test'],v:{answers:{q:1}}}]);
    for(let i=0;i<2;i++){
      assert.deepEqual((await edge([{p:[...route,'q'],d:true}])).banks.test.answers,{});
      assert.deepEqual((await edge([{p:[...route,'q'],v:1}])).banks.test.answers,{q:1});
    }
    const inline=await edge([{p:['settings'],v:{theme:'dark'}},{p:['settings','theme'],v:'light'}]);
    assert.equal(inline.settings.theme,'light');
    report.emptyMaps=true;
    if(!process.argv.includes('--sql-only')){
      const sub=randomUUID();
      await query('insert into auth.users(id) values($1)',[sub]);
      execFileSync(process.execPath,['tests/account_sync_large_browser.js'],{cwd:root,windowsHide:true,stdio:'inherit',timeout:150000,
        env:{...process.env,QS_PARTS_LOCAL:JSON.stringify({url,sub,token:token(sub)})}});
      const saved=await one('select payload from study_records where user_id=$1',[sub]);
      assert.equal(Object.values(saved.payload.banks).reduce((a,b)=>a+Object.keys(b.answers).length,0),6002);
      report.browser=JSON.parse(read('build_temp/account-sync-audit/large-browser-pg.json'));
    }
    await sql('tools/quizshell_parts_rollback.sql');
    assert.deepEqual(await one('select payload,revision,true ok from study_records where user_id=$1',[uid]),final);
    for(let i=0;i<50;i++){
      const r=await fetch(url+rpc,{method:'POST',headers:{Authorization:'Bearer '+token(uid),'Content-Type':'application/json'},body:JSON.stringify(patch(rev,next,ops))});
      if(r.status===404 && (await r.json()).code==='PGRST202'){report.fallback=true;break}
      await delay(100);
    }
    assert(report.fallback);
    assert.deepEqual(await req(table+'?select=revision'),[{revision:final.revision}]);
    // Apply to the restored current rows again, never stack layouts.
    await sql(up);
    assert.deepEqual(await check(),final);
    await sql('tools/quizshell_parts_rollback.sql');
    assert.deepEqual(await one('select payload,revision,true ok from study_records where user_id=$1',[uid]),final);
    report.repeatRoundTrip=true;
    report.rest='PASS';fs.writeFileSync(path.join(tmp,compact?'measured-compact.json':'measured.json'),JSON.stringify(report,null,2));
    console.log('PASS migration, PostgREST, race, legacy, rollback');
  } finally {
    if(rest)rest.kill();if(c)await c.end().catch(()=>{});
    if(started)run('pg_ctl','-D',data,'-m','fast','-w','stop');
    if(fs.existsSync(pw))fs.unlinkSync(pw);
  }
}
main().catch(e=>{console.error(e.message,e.where,e.stack?.split('\n').slice(-4));process.exitCode=1});
