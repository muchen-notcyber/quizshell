'use strict';
// Called only from the fresh loopback cluster in account_parts_pg.js.
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
module.exports=async function matrix({query,one,read,connect,database,info,save}){
  assert.equal(info.addr,'127.0.0.1');assert.equal(database,'quizshell_sync_test_local');
  const big=JSON.parse(read('build_temp/account-sync-audit/fixture-payload.json'));
  delete big.vocab;
  const ops=JSON.parse(read('build_temp/account-sync-audit/fixture-ops.json'));
  function model(n){
    const p=structuredClone(big);
    for(const [id,b] of Object.entries(p.banks)){
      for(const o of [b,b.learning,b.syncMeta])for(const map of Object.values(o)){
        if(map && typeof map==='object' && !Array.isArray(map))
          for(const key of Object.keys(map))if(/^q\d+$/.test(key)&&Number(key.slice(1))>=n)delete map[key];
      }
      b.examHistory=b.examHistory.slice(0,Math.floor(n/300));
      p.vocabByBank[id]=p.vocabByBank[id].slice(0,Math.floor(n/3));
    }
    return p;
  }
  const counts=[3000,3000,3000,3000,...Array(8).fill(450),...Array(12).fill(45)];
  const models={3000:big,450:model(450),45:model(45)};
  const keys=counts.map((_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
  const initial='00000000-0000-4000-8001-000000000001';
  const report={info,counts,models:{},runs:[]};
  for(const [n,p] of Object.entries(models))report.models[n]={bytes:Buffer.byteLength(JSON.stringify(p)),sha256:createHash('sha256').update(JSON.stringify(p)).digest('hex')};
  const sql=read('tools/quizshell_parts.sql');
  const down=read('tools/quizshell_parts_rollback.sql');
  const scalar=async q=>Object.values(await one(q))[0];
  const workers=await Promise.all(Array.from({length:4},()=>connect(database)));
  const role=id=>"set local role authenticated;set local request.jwt.claim.sub='"+id+"'";
  const rpc='select * from quizshell_apply_delta_v1($1,$2,$3)';
  const digest=()=>query("select user_id,md5(payload::text) digest from study_records order by user_id");
  const summarise=list=>{
    const a=list.slice().sort((a,b)=>a-b);
    return {n:a.length,p50:a[Math.ceil(a.length*.5)-1],p95:a[Math.ceil(a.length*.95)-1],max:a.at(-1)};
  };
  let verified;
  try{
    const variants=process.argv.includes('--compact')
      ? ['row','16/2-compact','12/1-compact','8/1-compact']
      : ['row','32/8','16/4','8/2','8/2-packed'];
    for(const variant of variants){
      const split=variant!=='row';
      const [h,m]=variant.split('/').map(x=>parseInt(x,10));
      let up=sql.replace(/p\[4\]='history' then \d+/,"p[4]='history' then "+h)
        .replace(/cardinality\(p\)>=3 then \d+/,'cardinality(p)>=3 then '+m);
      if(variant.endsWith('packed'))up=up.replace('fillfactor=85','fillfactor=95,toast_tuple_target=512')
        .replace('else 256 end', "when p[1] in ('vocabByBank','bankRefs') then 256 else 4 end");
      if(variant.endsWith('compact')){
        up=read('tools/quizshell_parts_compact.sql')
          .replace("p[4]='history' then 8","p[4]='history' then "+h)
          .replace('cardinality(p)>=3 then 1','cardinality(p)>=3 then '+m);
      }
      if(split){
        assert(up.includes("p[4]='history' then "+h));
        assert(up.includes('cardinality(p)>=3 then '+m));
      }
      const tables=split?['qs_parts.heads','qs_parts.parts']:['public.study_records'];
      const space=async()=>{
        const rows=await query(`select relname,pg_total_relation_size(oid)::int total,
          pg_indexes_size(oid)::int idx,pg_total_relation_size(reltoastrelid)::int toast,
          pg_indexes_size(reltoastrelid)::int toastidx from pg_class where oid=any($1::regclass[]) order by relname`,[tables]);
        const result={rows};
        for(const k of ['total','idx','toast','toastidx'])result[k]=rows.reduce((a,b)=>a+b[k],0);
        result.main=result.total-result.idx-result.toast;
        const body=split?'qs_parts.parts':'study_records';
        Object.assign(result,await one('select count(*)::int records,coalesce(sum(pg_column_size('+(split?'body':'payload')+')),0)::int live from '+body));
        return result;
      };
      const compact=()=>query('vacuum (full,analyze) '+tables.join(','));
      const seed=async(i)=>{
        await query('begin');await query(role(keys[i]));
        await query('insert into study_records values($1,$2,$3)',[keys[i],initial,models[counts[i]]]);
        await query('commit');
      };
      console.log('Running',variant);
      if(split)await query(up);else await query(read('tools/quizshell_sync_delta.sql'));
      await compact();
      const r={variant,empty:await space()};
      await query('insert into auth.users(id) select unnest($1::uuid[])',[keys]);
      await seed(0);await compact();r.single=await space();
      // Cold device (no local snapshot), PG buffers may already be warm.
      const restore=async(i)=>{
        await query('begin');await query(role(keys[i]));
        const t=performance.now(),rows=await query('select payload from study_records where user_id=$1',[keys[i]]);
        const ms=performance.now()-t;await query('rollback');
        assert.equal(rows.length,1);assert.deepEqual(rows[0].payload,models[counts[i]]);
        return +ms.toFixed(2);
      };
      r.coldMs=[await restore(0),await restore(0),await restore(0)];
      await query('checkpoint');await query('begin');await query(role(keys[0]));
      const plan=await one('explain(analyze,buffers,wal,format json) '+rpc,[initial,randomUUID(),JSON.stringify(ops)]);
      r.plan=plan['QUERY PLAN'][0];
      await query('reset role');
      r.changed=await one('select count(*)::int rows,sum(pg_column_size('+(split?'body':'payload')+'))::int bytes from '+tables.at(-1)+' where xmin::text=pg_current_xact_id()::text');
      await query('rollback');
      for(let i=1;i<keys.length;i++)await seed(i);
      await compact();r.mixed=await space();
      r.perUser=r.mixed.total/keys.length;
      r.sharedAuthBytes=Number(await scalar("select pg_total_relation_size('auth.users')"));
      r.restoreBySize={};
      for(const i of [0,4,12])r.restoreBySize[counts[i]]=await restore(i);
      await query('checkpoint');
      const wal=await scalar('select pg_current_wal_insert_lsn()');
      const times=[],bySize={45:[],450:[],3000:[]};
      const start=performance.now();
      await Promise.all(workers.map(async(client,j)=>{
        for(let i=j;i<keys.length;i+=workers.length){
          let rev=initial;
          const history=structuredClone(models[counts[i]].banks.b0.learning.history.q0);
          for(let k=0;k<3;k++){
            const next=randomUUID(),stamp=1700000100000+k;
            const delta=structuredClone(ops).filter(op=>!op.d||!k);
            history.push({...ops.find(op=>op.p.includes('history')).v.at(-1),attemptId:'synthetic-'+i+'-'+k,answeredAt:stamp,updatedAt:stamp});
            for(const op of delta){
              const key=op.p.at(-1);
              if(op.p.includes('history'))op.v=history;
              if(['updatedAt','exportedAt'].includes(key))op.v=stamp;
              if(key==='selected')op.v=k%2?'C':'B';
              if(key==='a'||key==='reps'||op.p.includes('wrongCounts'))op.v+=k;
            }
            const t=performance.now();await client.query('begin;'+role(keys[i]));
            const result=await client.query(rpc,[rev,next,JSON.stringify(delta)]);
            assert.deepEqual(result.rows,[{revision:next}]);await client.query('commit');
            const ms=+(performance.now()-t).toFixed(2);times.push(ms);bySize[counts[i]].push(ms);rev=next;
          }
        }
      }));
      r.elapsed=+(performance.now()-start).toFixed(2);
      r.wal=Number((await one('select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),$1) as n',[wal])).n);
      r.latency=summarise(times);r.latencyBySize=Object.fromEntries(Object.entries(bySize).map(([n,v])=>[n,summarise(v)]));
      r.after=await space();
      const state=await digest();
      if(verified)assert.deepEqual(state,verified);else verified=state;
      await compact();r.repacked=await space();
      if(split){
        await query(down);assert.deepEqual(await digest(),verified);
      }else await query(read('tools/quizshell_sync_delta_rollback.sql'));
      report.runs.push(r);save(report);
      console.log(variant,r.single.total,r.mixed.total,r.after.total,r.wal,r.latency);
      // Only the ephemeral database created by this test, between variants.
      await query('truncate study_records,auth.users');
    }
  }finally{await Promise.all(workers.map(c=>c.end()))}
};

