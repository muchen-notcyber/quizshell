// [分片→app.js] 账号云同步：无损去重、有限 JSON 差量和兼容旧服务回退｜只改分片；改完 npm run build:app
QuizFeatures.define(class AccountSyncDelta {
  compactAccountPayload(payload) {
    const out = {...payload};
    // The map is authoritative in every account-sync client. Keep an unmatched
    // legacy list (including plugin-added data); never guess which bank owns it.
    if (Array.isArray(out.vocab) && out.vocabByBank &&
        Object.values(out.vocabByBank).some(list => Array.isArray(list) &&
          JSON.stringify(list) === JSON.stringify(out.vocab))) delete out.vocab;
    return out;
  }

  accountSyncDelta(before, after, options = {}) {
    const ops = [], has = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
    const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    const unsafe = k => !k || ['__proto__','constructor','prototype'].includes(k);
    let exceeded = false;
    const visit = (a,b,path) => {
      if (exceeded || Object.is(a,b)) return;
      if (path.length > 24 || path.some(unsafe)) { exceeded = true; return; }
      if (object(a) && object(b)) {
        for (const key of Object.keys(a)) {
          if (!has(b,key)) ops.push({p:[...path,key],d:true});
          if (ops.length > 256) { exceeded = true; return; }
        }
        for (const key of Object.keys(b)) {
          if (unsafe(key)) { exceeded = true; return; }
          if (!has(a,key)) ops.push({p:[...path,key],v:b[key]});
          else visit(a[key],b[key],[...path,key]);
          if (ops.length > 256 || exceeded) { exceeded = true; return; }
        }
      } else if (JSON.stringify(a) !== JSON.stringify(b)) {
        // Arrays are atomic: ordering, duplicate attempts, papers and tombstones
        // retain their exact meaning. No schema-specific pruning or time cutoff.
        ops.push({p:path,v:b});
      }
    };
    if (!object(before) || !object(after)) return null;
    visit(before,after,[]);
    if (exceeded || ops.some(op => !op.p.length || op.p.some(unsafe) || op.p.length > 24)) return null;
    const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
    const size = bytes(ops);
    if (size > 60000 || (!options.force && size + 512 >= bytes(after) * 0.6)) return null;
    return ops;
  }

  async writeAccountSnapshot({request, table, filter, old, payload, revision, userId, capability, guard}) {
    const ops = old && capability.delta !== false ? this.accountSyncDelta(old.payload,payload) : null;
    if (ops?.length) {
      guard();
      try {
        const saved = await request('/rest/v1/rpc/quizshell_apply_delta_v1','POST',{
          p_revision:old.revision,p_next:revision,p_ops:ops
        });
        capability.delta = true;
        return saved;
      } catch (error) {
        // Only an absent optional function proves nothing was written. Timeouts,
        // auth errors, validation errors and 5xx must take the normal retry path.
        if (error.cause?.status !== 404 || error.cause?.code !== 'PGRST202') throw error;
        capability.delta = false;
      }
    }
    guard();
    return old
      ? request(table+filter+'&revision=eq.'+old.revision+'&select=revision','PATCH',{revision,payload})
      : request(table+'?select=revision','POST',{user_id:userId,revision,payload});
  }
});
