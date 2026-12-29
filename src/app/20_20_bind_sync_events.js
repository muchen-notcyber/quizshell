// [分片→app.js] 事件绑定：备份导出导入、局域网/云端/WebDAV 同步界面｜只改分片；改完 npm run build:app
QuizFeatures.define(class BindSyncEvents {
  bindAccountSyncEvents() {
    const app = this;
    const box = document.getElementById('qs-account');
    if (!box?.querySelector?.('form') || box.dataset?.bound) return;
    const base = String(globalThis.__BRAND_CONFIG__?.supabaseUrl || '').trim().replace(/\/+$/, '');
    const apikey = String(globalThis.__BRAND_CONFIG__?.supabasePublishableKey || '').trim();
    if (!base || !apikey) {
      box.hidden = true;
      const hideAccountButtons = () => document.querySelectorAll?.('[data-open-account]')?.forEach?.(el => { el.hidden = true; });
      hideAccountButtons();
      if (typeof MutationObserver === 'function' && document.body) {
        new MutationObserver(hideAccountButtons).observe(document.body, { childList: true, subtree: true });
      }
      return;
    }
    let session, pending, foreground = false, inFlight, pausing, timer, dueAt = Infinity, presentationFocus;
    const deltaCapability = {};
    let lastLocal, remote, unmatchedBankKeys = [], appliedBankSet, failures = 0, editVersion = 0;
    const accountStorageKey = 'quizshell_startup_sync_account_v1';
    const ownerKey = 'quizshell_learning_owner_v1';
    const interval = 20000;
    const form = box.querySelector('[data-account-credentials]');
    const codeForm = box.querySelector('[data-account-code]');
    const logged = box.querySelector('[data-account-session]') || box.querySelector('div');
    if (!form?.elements || !codeForm?.elements || !logged) return;
    const recipient = codeForm.querySelector('[data-account-recipient]');
    const resend = codeForm.querySelector('[data-account-resend]');
    const back = codeForm.querySelector('[data-account-back]');
    if (!recipient || !resend || !back) return;
    const [sync, logout] = logged.querySelectorAll('button');
    if (!sync || !logout || !form.elements) return;
    box.dataset.bound = '1';
    const status = box.querySelector('[role=status]');
    const auto = box.querySelector('[data-account-auto]');
    const intro = box.querySelector('[data-account-intro]') || box.querySelector('summary')?.nextElementSibling;
    if (intro) intro.textContent = box.querySelector('[data-account-intro]')
      ? '答题、笔记与生词，跨设备自动接续。'
      : '登录后自动同步答题、笔记、生词等学习记录。请在各设备导入相同题库。退出后本机记录仍保留，共用电脑请使用独立浏览器配置文件。';
    const brand = box.querySelector('[data-account-brand]');
    if (brand) brand.textContent = globalThis.__BRAND_CONFIG__?.appFullTitle || '刷题壳';
    const title = box.querySelector('[data-account-title]');
    const description = box.querySelector('[data-account-description]');
    const modal = document.getElementById('lan-sync-modal');
    box.querySelector('summary')?.addEventListener('click', event => {
      if (modal?.classList.contains('account-focus')) event.preventDefault();
    });
    box.querySelector('[data-account-more]')?.addEventListener('click', () => {
      modal?.classList.remove('account-focus');
      modal?.setAttribute('aria-labelledby','qs-sync-title');
      box.querySelector('summary')?.removeAttribute('tabindex');
      box.open = false;
      const other = document.getElementById('sync-card-lan');
      other?.scrollIntoView({block:'start'});
      other?.focus({preventScroll:true});
    });
    box.addEventListener('invalid', event => {
      event.target.setAttribute('aria-invalid','true');
      const firstInvalid = event.target.form?.querySelector(':invalid');
      if (firstInvalid && firstInvalid !== event.target) return;
      box.dataset.state = 'error';
      status.textContent = event.target.validationMessage;
    }, true);
    box.addEventListener('input', event => {
      if (event.target.validity?.valid) event.target.removeAttribute('aria-invalid');
      if (box.dataset.state === 'error') { delete box.dataset.state; status.textContent = ''; }
    });
    sync.textContent = '立即同步';
    if (auto?.nextSibling) auto.nextSibling.textContent = ' 记住此账号，下次打开时继续同步';
    function rememberedAccount() {
      try {
        const data = JSON.parse(localStorage.getItem(accountStorageKey));
        return data?.id && data?.refreshToken ? data : null;
      } catch (_) { return null; }
    }
    function remember(auth) {
      try {
        if (auth) {
          if (!auth.refresh_token) return false;
          localStorage.setItem(accountStorageKey, JSON.stringify({id:auth.user.id,refreshToken:auth.refresh_token}));
        } else localStorage.removeItem(accountStorageKey);
        return true;
      } catch (_) { return false; }
    }
    document.addEventListener('click', event => {
      const entry = event.target.closest?.('[data-open-account]');
      if (!entry) return;
      this.openLanSyncModal();
      modal?.classList.add('account-focus');
      modal?.setAttribute('aria-labelledby','qs-account-heading');
      if (modal) modal._accountReturnFocus = entry;
      box.open = true;
      const scrollBody = modal?.querySelector('.lan-sync-full-body');
      if (scrollBody) scrollBody.scrollTop = 0;
      box.querySelector('summary')?.setAttribute('tabindex','-1');
      (session ? sync : pending ? codeForm.elements.token : form.elements.email).focus({preventScroll:true});
    });
    function renderCode(challenge) {
      pending = challenge;
      codeForm.reset();
      for (const field of codeForm.querySelectorAll?.('[aria-invalid]') || []) field.removeAttribute('aria-invalid');
      codeForm.hidden = !pending;
      if (title) title.textContent = session ? '已连接账号' : pending ? '查收邮箱验证码' : '欢迎回来';
      if (description) description.textContent = session ? '学习记录将在此账号下自动同步。' : pending ? (pending.action === 'signup' ? '验证邮箱，完成新账号注册。' : '免输密码，使用邮箱完成登录。') : '登录账号，继续你的学习。';
      form.hidden = !!pending || !!session;
      recipient.textContent = pending ? '验证码已发往 ' + pending.email + '，请检查收件箱和垃圾邮件。' : '';
      if (pending) codeForm.elements.token.focus();
    }
    function show(user) {
      const switched = logged.hidden === Boolean(user);
      session = user;
      if (auto) auto.checked = !!user && rememberedAccount()?.id === user.user.id;
      renderCode(null);
      logged.hidden = !user;
      logged.querySelector('p').textContent = user?.user.email || '';
      form.reset();
      for (const field of form.querySelectorAll?.('[aria-invalid]') || []) field.removeAttribute('aria-invalid');
      if (switched && modal?.classList.contains('account-focus') && modal.classList.contains('open')) {
        const target = user ? sync : form.elements.email;
        if (foreground) presentationFocus = target;
        else target.focus({preventScroll:true});
      }
    }
    async function request(path, method, body, allowRefresh = true) {
      const headers = {apikey, 'Content-Type':'application/json'};
      if (session && !path.startsWith('/auth/v1/token')) headers.Authorization = 'Bearer ' + session.access_token;
      if (path.startsWith('/rest') && method !== 'GET') headers.Prefer = 'return=representation';
      const json = JSON.stringify(body);
      const keepalive = path.startsWith('/rest') && json && json.length < 64000 &&
        new TextEncoder().encode(json).length < 64000;
      const result = await fetch(base + path, {method, headers, body:json,
        cache:'no-store', keepalive: !!keepalive, signal:globalThis.AbortSignal?.timeout?.(45000)});
      const data = await result.json().catch(() => null);
      if (!result.ok) {
        if (result.status === 401 && session && allowRefresh && !path.startsWith('/auth/v1/token')) {
          await restoreLogin();
          return request(path, method, body, false);
        }
        throw Error(({409:'云端记录已更新，请再次同步',429:'操作过于频繁，请稍后重试',
          413:'学习记录过大，请使用文件备份'})[result.status] ||
          ({invalid_credentials:'邮箱或密码错误',email_not_confirmed:'请先在邮箱确认注册',
            weak_password:'请使用更强的密码',user_already_exists:'该邮箱已注册，请选择验证码登录',otp_expired:'验证码无效或已过期，请重发',over_email_send_rate_limit:'发信太频繁，请稍后重试',signup_disabled:'此邮箱未注册，请先注册'})[data?.error_code] ||
          (data?.code==='23514'?'学习记录超过 16 MiB，请使用文件备份':'请求失败，请检查输入或稍后重试'),
          {cause:{status:result.status,code:data?.error_code || data?.code}});
      }
      return data;
    }
    async function restoreLogin() {
      const restore = async () => {
        const stored = rememberedAccount();
        const currentId = session?.user?.id;
        if (stored && currentId && stored.id !== currentId) {
          endSession();
          throw Error('账号已变化，请重新登录');
        }
        const refreshToken = stored?.refreshToken || session?.refresh_token;
        if (!refreshToken) { endSession(); throw Error('登录已过期，请重新登录'); }
        let auth;
        try {
          auth = await request('/auth/v1/token?grant_type=refresh_token','POST',{refresh_token:refreshToken},false);
        } catch (e) {
          if (['refresh_token_not_found','refresh_token_already_used','session_not_found','invalid_grant'].includes(e.cause?.code) ||
              [400,401,403].includes(e.cause?.status)) {
            endSession();
            if (stored?.refreshToken === rememberedAccount()?.refreshToken) remember(null);
            throw Error('登录已过期，请重新登录');
          }
          throw e;
        }
        if (!auth?.user?.id || auth.user.id !== (stored?.id || session?.user?.id)) {
          throw Error('账号已变化，请重新登录');
        }
        if (stored && rememberedAccount()?.id !== stored.id) {
          endSession();
          throw Error('登录状态已变化，请重新登录');
        }
        // Persist the rotated token before allowing another tab to refresh.
        if (stored && rememberedAccount()?.id === stored.id && !remember(auth)) {
          throw Error('无法保存登录状态，请检查本机存储');
        }
        show(auth);
      };
      return navigator.locks?.request ? navigator.locks.request(accountStorageKey,restore) : restore();
    }
    async function run(action) {
      const buttons = [...box.querySelectorAll('button'), ...(auto ? [auto] : [])];
      if (foreground) return;
      foreground = true;
      for (const field of box.querySelectorAll('[aria-invalid]')) {
        if (field.validity?.valid) field.removeAttribute('aria-invalid');
      }
      box.dataset.state = 'loading';
      box.setAttribute('aria-busy','true');
      buttons.forEach(b => b.disabled=true);
      status.textContent = '处理中…';
      try { status.textContent = await action(); box.dataset.state = 'success'; }
      catch(e) { box.dataset.state = 'error'; status.textContent = e instanceof TypeError ? '操作失败，请检查网络或刷新后重试' : e.message; }
      finally {
        foreground = false;
        box.setAttribute('aria-busy','false');
        buttons.forEach(b => b.disabled=false);
        if (presentationFocus) {
          const target = presentationFocus;
          presentationFocus = undefined;
          if (modal?.classList.contains('account-focus') && modal.classList.contains('open')) target.focus({preventScroll:true});
        }
        if ((session || rememberedAccount()) && !timer) schedule(failures ? retryDelay() : interval);
      }
    }
    function endSession() {
      clearTimeout(timer);
      timer = undefined;
      dueAt = Infinity;
      failures = 0;
      lastLocal = remote = appliedBankSet = undefined;
      delete deltaCapability.delta;
      unmatchedBankKeys = [];
      show(null);
    }
    function assertOwner(uid, allowUnclaimed = false) {
      const owner = localStorage.getItem(ownerKey);
      if (owner !== uid && (owner || !allowUnclaimed)) {
        throw Error('此浏览器的学习记录已绑定另一账号。请使用独立浏览器配置文件登录。');
      }
    }
    function hasLearning(payload) {
      const filled = value => value && Object.keys(value).length > 0;
      return payload.settings?.dailyGoalUpdatedAt > 0 || filled(payload.dailyStats) || filled(payload.lessonArchive) ||
        filled(payload.vocab) || Object.values(payload.vocabByBank || {}).some(filled) ||
        Object.values(payload.banks).some(bank =>
          ['answers','favorites','notes','wrongCounts','wrongCauses','wrongStreaks',
            'playlists','fsrs','examHistory'].some(key => filled(bank[key])) ||
          Object.values(bank.learning || {}).some(value => typeof value === 'object' && filled(value)) ||
          Object.values(bank.syncMeta || {}).some(value => typeof value === 'object' && filled(value)));
    }
    const readPayload = async () => this.compactAccountPayload(JSON.parse(await this.prepareLanSyncPayloadJson()));
    async function claimRecords(auth, previouslyApproved = false) {
      const uid = auth.user.id;
      assertOwner(uid, true);
      if (localStorage.getItem(ownerKey) === uid) return;
      if (!previouslyApproved && hasLearning(await readPayload()) && !await app.showConfirm({
        title:'确认本机学习记录归属',
        message:'此浏览器已有学习记录。继续后会将这些记录与 ' + auth.user.email +
          ' 自动同步，并将此浏览器的学习记录绑定到该账号。共享电脑请为其他人使用独立浏览器配置文件。',
        confirmText:'绑定并开启自动同步',confirmClass:''
      })) throw Error('已取消登录，学习记录未上传');
      assertOwner(uid, true);
      localStorage.setItem(ownerKey, uid);
      assertOwner(uid);
    }
    async function signedIn(auth) {
      if (!auth?.access_token || !auth.user?.id) throw Error('登录失败，请重试');
      await claimRecords(auth, rememberedAccount()?.id === auth.user.id);
      endSession();
      remember(auth);
      show(auth);
      schedule(0);
      return '已登录，正在自动同步…';
    }
    form.onsubmit = event => {
      event.preventDefault();
      const action = event.submitter?.value || 'password';
      if (!form.elements.email.reportValidity()) return;
      const email = form.elements.email.value.trim().toLowerCase();
      const password = form.elements.password.value;
      run(async () => {
        if (action === 'password') {
          return signedIn(await request('/auth/v1/token?grant_type=password','POST',{email,password}));
        }
        if (action === 'signup') {
          const result = await request('/auth/v1/signup','POST',{email,password});
          form.elements.password.value = '';
          if (result.access_token) return signedIn(result);
          if (Array.isArray(result.identities) && !result.identities.length) {
            throw Error('该邮箱已注册，请选择验证码登录');
          }
        } else {
          await request('/auth/v1/otp','POST',{email,create_user:false});
          form.elements.password.value = '';
        }
        renderCode({email, action});
        return '请输入邮件中的 6 位验证码';
      });
    };
    codeForm.onsubmit = event => {
      event.preventDefault();
      if (!pending) return;
      const token = codeForm.elements.token.value.trim();
      if (!/^[0-9]{6}$/.test(token)) return;
      run(async () => signedIn(await request('/auth/v1/verify','POST',{email:pending.email,token,type:'email'})));
    };
    resend.onclick = () => {
      if (!pending) return;
      run(async () => {
        const {email,action} = pending;
        if (action === 'signup') await request('/auth/v1/resend','POST',{email,type:'signup'});
        else await request('/auth/v1/otp','POST',{email,create_user:false});
        renderCode(pending);
        return '验证码已重发，请使用最新一封邮件里的验证码';
      });
    };
    back.onclick = () => {
      renderCode(null);
      form.elements.email.focus();
      status.textContent = '';
    };
    logout.onclick = () => run(async () => {
      let synced = true;
      try {
        await inFlight?.catch(() => {});
        if (session && this.banks.length) await syncNow(true);
      } catch (_) { synced = false; }
      let revoked = true;
      try {
        if (session && navigator.onLine !== false) await request('/auth/v1/logout?scope=local','POST',{},false);
      } catch (_) {
        revoked = false;
      } finally {
        remember(null);
        endSession();
      }
      if (!synced) return '已退出，记录仍保存在本机；下次登录同一账号会重试同步';
      return revoked ? '已退出账号' : '已退出本机账号，云端会话暂未注销';
    });
    const snapshot = payload => JSON.stringify({...payload, exportedAt:0});
    const comparable = payload => this._webdavStableStringify({...this.compactAccountPayload(payload), exportedAt:0, transfer:null});
    const bankSignature = () => JSON.stringify(app.banks.map(bank => [bank.id, bank.contentStamp]).sort());
    const mergeCloud = async (flushFirst) => {
      if (!session) throw Error('请先登录');
      const uid = session.user.id;
      const guard = () => {
        if (session?.user.id !== uid) throw Error('账号已变化，请重新登录');
        assertOwner(uid);
      };
      guard();
      if (!app.banks.length) return '等待同步 · 请先导入对应题库';
      if (navigator.onLine === false) throw Error('设备离线');
      const table = '/rest/v1/study_records';
      const filter = '?user_id=eq.' + uid;
      for (let attempt = 0; attempt < 3; attempt++) {
        const store = window.ShellUserStore;
        // When leaving, start the conditional write before the browser can freeze the page.
        const fast = flushFirst && attempt === 0 && lastLocal !== undefined &&
          appliedBankSet === bankSignature() && !store?.isBroken?.() &&
          (!store?.isAvailable?.() || store.isPreloaded?.());
        let old = remote;
        let changed = false;
        if (!fast) {
          const [head] = await request(table + filter + '&select=revision','GET');
          changed = head?.revision !== remote?.revision;
          [old] = changed && head
            ? await request(table + filter + '&select=payload,revision','GET')
            : [head ? remote : null];
        }
        guard();
        let payload = fast ? app.compactAccountPayload(JSON.parse(app.buildLanSyncPayloadJsonSync())) : await readPayload();
        const capturedEdit = editVersion;
        const before = snapshot(payload);
        const localChanged = lastLocal === undefined ? hasLearning(payload) : before !== lastLocal;
        const bankSet = bankSignature();
        const pull = old && (changed || bankSet !== appliedBankSet);
        let waiting = old ? unmatchedBankKeys : [];
        if (pull) {
          const result = await app.receiveTransfer(old.payload,{channel:'cloud',mode:'merge',silent:true,guard});
          if (result.storageFailed) throw Error('本地保存失败，未上传');
          waiting = result.unmatchedBankKeys || [];
          if (result.summary?.waiting?.length && !waiting.length) throw Error('部分题库待匹配，请先导入对应题库');
          payload = app.compactAccountPayload(JSON.parse(app.buildLanSyncPayloadJsonSync()));
        }
        const localSnapshot = snapshot(payload);
        let savedRow = old;
        if (localChanged) {
          for (const key of waiting) {
            for (const field of ['banks','vocabByBank','bankRefs']) {
              const remoteField = old.payload[field];
              if (remoteField && Object.prototype.hasOwnProperty.call(remoteField,key)) {
                if (!payload[field]) payload[field] = {};
                payload[field][key] = remoteField[key];
              } else if (payload[field]) {
                delete payload[field][key];
              }
            }
          }
          const needsWrite = !old || comparable(payload) !== comparable(old.payload);
          if (needsWrite) {
            app.inspectTransfer(payload);
            const revision = crypto.randomUUID?.() || 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
              const n = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
              return (c === 'x' ? n : (n & 3) | 8).toString(16);
            });
            guard();
            let saved;
            try {
              saved = await app.writeAccountSnapshot({request,table,filter,old,payload,revision,userId:uid,capability:deltaCapability,guard});
            } catch (error) {
              if (error.cause?.status === 409) continue;
              throw error;
            }
            if (saved?.[0]?.revision !== revision) continue;
            savedRow = {revision,payload};
          }
        }
        guard();
        lastLocal = capturedEdit === editVersion || !pull || localChanged ? localSnapshot : before;
        remote = savedRow;
        appliedBankSet = bankSet;
        unmatchedBankKeys = waiting;
        if (!pull && !localChanged && status.textContent.startsWith('同步完成')) return status.textContent;
        const note = waiting.length ? ' · ' + waiting.length + ' 个题库待匹配（云端已保留）' : '';
        return '同步完成 · ' + new Date().toLocaleTimeString() + note;
      }
      throw Error('云端记录正在更新');
    };
    function syncNow(flushFirst = false) {
      if (!inFlight) {
        inFlight = (async () => {
          if (!session) {
            const stored = rememberedAccount();
            if (!stored) throw Error('请先登录');
            assertOwner(stored.id,true);
            if (navigator.onLine === false) throw Error('设备离线');
            await restoreLogin();
            await claimRecords(session,true);
          }
          return mergeCloud(flushFirst);
        })().then(result => {
          failures = 0;
          return result;
        }, error => {
          failures++;
          throw error;
        }).finally(() => { inFlight = undefined; });
      }
      return inFlight;
    }
    sync.onclick = () => run(syncNow);
    const retryDelay = () => Math.min(120000, 4000 * 2 ** Math.min(failures,5));
    function schedule(delay) {
      if ((!session && !rememberedAccount()) || document.hidden) return;
      const at = Date.now() + delay;
      if (at >= dueAt) return;
      clearTimeout(timer);
      dueAt = at;
      timer = setTimeout(() => {
        timer = undefined;
        dueAt = Infinity;
        if (!foreground && !document.hidden) void autoSync();
      }, delay);
    }
    async function autoSync(allowHidden = false) {
      if (foreground || (!session && !rememberedAccount()) || (document.hidden && !allowHidden)) return;
      try {
        const result = await syncNow(allowHidden);
        if (!foreground) { box.dataset.state = 'success'; status.textContent = result; }
      } catch (error) {
        const reason = error instanceof TypeError ? '网络不可用' : error.message;
        if (!foreground) { box.dataset.state = 'error'; status.textContent = (session || rememberedAccount())
          ? '等待同步 · ' + reason : reason; }
      } finally {
        if (!foreground) schedule(failures ? retryDelay() : interval);
      }
    }
    if (auto) auto.onchange = () => run(async () => {
      await inFlight?.catch(() => {});
      if (!session) throw Error('请先登录');
      if (!auto.checked) {
        if (!remember(null)) { auto.checked = true; throw Error('无法更改本机设置'); }
        return '当前会话继续自动同步，下次打开需重新登录';
      }
      if (!remember(session)) { auto.checked = false; throw Error('无法保存登录状态，请检查本机存储'); }
      return '已记住账号，下次打开会继续自动同步';
    });
    const edited = event => {
      if (!session || box.contains(event.target)) return;
      editVersion++;
      if (!failures) schedule(1500);
    };
    for (const event of ['click','input','keyup']) document.addEventListener(event,edited,true);
    const onPause = () => {
      clearTimeout(timer);
      timer = undefined;
      dueAt = Infinity;
      if (session && !foreground && !pausing) {
        pausing = (async () => {
          if (inFlight) await inFlight.catch(() => {});
          await autoSync(true);
        })().finally(() => { pausing = undefined; });
      }
    };
    document.addEventListener('visibilitychange', () => document.hidden ? onPause() : schedule(0));
    window.addEventListener('pagehide', onPause);
    window.addEventListener('pageshow', () => schedule(0));
    window.addEventListener('online', () => schedule(0));
    window.addEventListener('quizshell:app-ready', () => schedule(0), {once:true});
    window.addEventListener('storage', event => {
      if (event.key === ownerKey && session && event.newValue !== session.user.id) endSession();
      if (event.key === accountStorageKey && event.oldValue && !event.newValue && session && auto?.checked) {
        endSession();
        status.textContent = '登录状态已在另一个页面结束';
      }
    });
  }

  bindBackupSyncEvents() {
    this.bindAccountSyncEvents();
    // 💾 学习记录备份与恢复
    const recoveryButton = document.getElementById('settings-act-recovery');
    if (recoveryButton) {
      recoveryButton.addEventListener('click', () => {
        this.closeSettingsDrawer();
        this.openRecoveryHub().catch(error => this.showToast('恢复中心暂不可用 · ' + error.message));
      });
    }
    if (this.dom.backupExportClose) {
      this.dom.backupExportClose.addEventListener('click', () => this.closeBackupExport());
    }
    if (this.dom.backupExportModal) {
      this.dom.backupExportModal.addEventListener('click', (e) => {
        if (e.target === this.dom.backupExportModal) this.closeBackupExport();
      });
    }
    if (this.dom.backupExportCopy) {
      this.dom.backupExportCopy.addEventListener('click', () => this.copyBackupJson());
    }
    if (this.dom.backupExportQsbak) {
      this.dom.backupExportQsbak.addEventListener('click', () => this.downloadBackupQsbak());
    }
    if (this.dom.backupExportDownload) {
      this.dom.backupExportDownload.addEventListener('click', () => this.downloadBackupJson());
    }
    if (this.dom.backupImportClose) {
      this.dom.backupImportClose.addEventListener('click', () => this.closeBackupImport());
    }
    if (this.dom.backupImportModal) {
      this.dom.backupImportModal.addEventListener('click', (e) => {
        if (e.target === this.dom.backupImportModal) this.closeBackupImport();
      });
    }
    if (this.dom.backupImportConfirm) {
      this.dom.backupImportConfirm.addEventListener('click', () => this.confirmImportBackup());
    }
    if (this.dom.backupImportText) {
      this.dom.backupImportText.addEventListener('input', () => this.updateBackupImportButton());
    }
    if (this.dom.backupSelectFileBtn && this.dom.backupFileInput) {
      this.dom.backupSelectFileBtn.addEventListener('click', () => this.dom.backupFileInput.click());
      this.dom.backupFileInput.addEventListener('change', () => this.handleBackupFileSelect());
    }
    if (this.dom.backupImportSelectAll) {
      this.dom.backupImportSelectAll.addEventListener('click', () => this.selectAllBackupImport());
    }
    if (this.dom.backupImportCopy) {
      this.dom.backupImportCopy.addEventListener('click', () => this.copyBackupImport());
    }
    if (this.dom.backupImportPaste) {
      this.dom.backupImportPaste.addEventListener('click', () => this.pasteBackupImport());
    }
    if (this.dom.backupImportClear) {
      this.dom.backupImportClear.addEventListener('click', () => this.clearBackupImport());
    }
    const backupModeMergeBtn = document.getElementById('backup-mode-merge');
    const backupModeOverwriteBtn = document.getElementById('backup-mode-overwrite');
    if (backupModeMergeBtn) {
      backupModeMergeBtn.addEventListener('click', () => this.setBackupImportMode('merge'));
    }
    if (backupModeOverwriteBtn) {
      backupModeOverwriteBtn.addEventListener('click', () => this.setBackupImportMode('overwrite'));
    }

    // 📶 热点 / 局域网双机同步弹窗绑定
    const settingsLanSyncBtn = document.getElementById('settings-act-lan-sync');
    if (settingsLanSyncBtn) {
      settingsLanSyncBtn.addEventListener('click', () => {
        this.closeSettingsDrawer();
        this.openLanSyncModal();
      });
    }
    const lanSyncModal = document.getElementById('lan-sync-modal');
    if (lanSyncModal) {
      lanSyncModal.addEventListener('click', (e) => {
        if (e.target === lanSyncModal) this.closeLanSyncModal();
      });
    }
    const lanSyncTopClose = document.getElementById('lan-sync-top-close');
    if (lanSyncTopClose) lanSyncTopClose.addEventListener('click', () => this.closeLanSyncModal());
    const lanSyncQuickBtn = document.getElementById('lan-sync-quick-btn');
    if (lanSyncQuickBtn) lanSyncQuickBtn.addEventListener('click', () => this.toggleLanQuickSync());
    const lanQuickConfirmAllow = document.getElementById('lan-quick-confirm-allow');
    const lanQuickConfirmDeny = document.getElementById('lan-quick-confirm-deny');
    if (lanQuickConfirmAllow) lanQuickConfirmAllow.addEventListener('click', () => this.respondLanQuickConfirm(true));
    if (lanQuickConfirmDeny) lanQuickConfirmDeny.addEventListener('click', () => this.respondLanQuickConfirm(false));

    const lanSyncTabHost = document.getElementById('lan-sync-tab-host');
    const lanSyncTabJoin = document.getElementById('lan-sync-tab-join');
    const lanSyncTabCloud = document.getElementById('lan-sync-tab-cloud');
    const lanSyncTabWebdav = document.getElementById('lan-sync-tab-webdav');
    const syncCardLan = document.getElementById('sync-card-lan');
    const syncCardWebdav = document.getElementById('sync-card-webdav');
    const syncCardFile = document.getElementById('sync-card-file');
    const setSyncCardActive = (activeEl) => {
      [syncCardLan, syncCardWebdav, syncCardFile].forEach((c) => c && c.classList.toggle('is-active', c === activeEl));
    };
    if (syncCardLan) {
      syncCardLan.addEventListener('click', () => {
        setSyncCardActive(syncCardLan);
        const hero = document.querySelector('#lan-sync-modal .lan-quick-hero');
        if (hero && typeof hero.scrollIntoView === 'function') hero.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
    if (syncCardWebdav) {
      syncCardWebdav.addEventListener('click', () => {
        setSyncCardActive(syncCardWebdav);
        const adv = document.getElementById('lan-sync-advanced-details');
        if (adv) adv.open = true;
        this.switchLanSyncTab('webdav');
        const pane = document.getElementById('lan-sync-webdav-pane');
        if (pane && typeof pane.scrollIntoView === 'function') pane.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
    if (syncCardFile) {
      syncCardFile.addEventListener('click', () => {
        this.closeLanSyncModal();
        if (typeof this.openBackupExportModal === 'function') this.openBackupExportModal();
      });
    }
    if (lanSyncTabHost) lanSyncTabHost.addEventListener('click', () => this.switchLanSyncTab('host'));
    if (lanSyncTabJoin) lanSyncTabJoin.addEventListener('click', () => this.switchLanSyncTab('join'));
    if (lanSyncTabCloud) lanSyncTabCloud.addEventListener('click', () => this.switchLanSyncTab('cloud'));
    if (lanSyncTabWebdav) lanSyncTabWebdav.addEventListener('click', () => {
      setSyncCardActive(syncCardWebdav);
      this.switchLanSyncTab('webdav');
    });
    const lanSyncHostClose = document.getElementById('lan-sync-host-close');
    const lanSyncJoinClose = document.getElementById('lan-sync-join-close');
    const cloudSyncCloseBtn = document.getElementById('cloud-sync-close-btn');
    const webdavCloseBtn = document.getElementById('webdav-close-btn');
    if (lanSyncHostClose) lanSyncHostClose.addEventListener('click', () => this.closeLanSyncModal());
    if (lanSyncJoinClose) lanSyncJoinClose.addEventListener('click', () => this.closeLanSyncModal());
    if (cloudSyncCloseBtn) cloudSyncCloseBtn.addEventListener('click', () => this.closeLanSyncModal());
    if (webdavCloseBtn) webdavCloseBtn.addEventListener('click', () => this.closeLanSyncModal());
    const webdavPresetSel = document.getElementById('webdav-preset-select');
    const webdavPassToggle = document.getElementById('webdav-pass-toggle');
    const webdavTestBtn = document.getElementById('webdav-test-btn');
    const webdavSaveBtn = document.getElementById('webdav-save-btn');
    const webdavSyncNowBtn = document.getElementById('webdav-sync-now-btn');
    const webdavAutoToggle = document.getElementById('webdav-autosync-toggle');
    if (webdavPresetSel) webdavPresetSel.addEventListener('change', () => this.applyWebdavPreset && this.applyWebdavPreset(webdavPresetSel.value));
    if (webdavPassToggle) {
      webdavPassToggle.addEventListener('click', () => {
        const inp = document.getElementById('webdav-password');
        if (!inp) return;
        const nextType = inp.type === 'password' ? 'text' : 'password';
        inp.type = nextType;
        webdavPassToggle.textContent = nextType === 'text' ? '隐藏' : '显示';
      });
    }
    document.querySelectorAll('[data-webdav-preset]').forEach(b=>b.addEventListener('click',()=>{
      const select=document.getElementById('webdav-preset-select');
      if(select)select.value=b.dataset.webdavPreset;
      this.applyWebdavPreset(b.dataset.webdavPreset);
    }));
    if (webdavTestBtn) webdavTestBtn.addEventListener('click', () => this.testWebdavConnection && this.testWebdavConnection());
    if (webdavSaveBtn) {
      webdavSaveBtn.addEventListener('click', () => {
        try {
          this.saveWebdavFormConfig({ enabled: true });
          this.setLanSyncStatus('webdav', '✅ WebDAV 配置已保存，数据变更将在后台静默增量同步', 'ok');
          if (typeof this.initWebdavAutoSync === 'function') this.initWebdavAutoSync();
          if (typeof this.renderIosBackupGuardBanner === 'function') this.renderIosBackupGuardBanner();
          if (typeof this.showToast === 'function') this.showToast('WebDAV 配置已保存');
        } catch (err) {
          this.setLanSyncStatus('webdav', err && err.message ? err.message : '配置无效', 'err');
        }
      });
    }
    if (webdavSyncNowBtn) webdavSyncNowBtn.addEventListener('click', () => this.handleWebdavManualSync && this.handleWebdavManualSync());
    if (webdavAutoToggle) {
      webdavAutoToggle.addEventListener('change', () => {
        if (typeof this.saveWebdavConfig === 'function') {
          this.saveWebdavConfig({ autoSync: Boolean(webdavAutoToggle.checked) });
        }
        if (typeof this.initWebdavAutoSync === 'function') this.initWebdavAutoSync();
      });
    }
    const iosGuardQsbakBtn = document.getElementById('ios-guard-qsbak-btn');
    const iosGuardWebdavBtn = document.getElementById('ios-guard-webdav-btn');
    const iosGuardDismissBtn = document.getElementById('ios-guard-dismiss-btn');
    if (iosGuardQsbakBtn) iosGuardQsbakBtn.addEventListener('click', () => this.downloadBackupQsbak());
    if (iosGuardWebdavBtn) {
      iosGuardWebdavBtn.addEventListener('click', () => {
        this.openLanSyncModal();
        const adv = document.getElementById('lan-sync-advanced-details');
        if (adv) adv.open = true;
        this.switchLanSyncTab('webdav');
      });
    }
    if (iosGuardDismissBtn) iosGuardDismissBtn.addEventListener('click', () => this.dismissIosBackupGuard && this.dismissIosBackupGuard(24));
    const lanSyncHostStart = document.getElementById('lan-sync-host-start');
    const lanSyncHostStop = document.getElementById('lan-sync-host-stop');
    const lanSyncJoinBtn = document.getElementById('lan-sync-join-btn');
    if (lanSyncHostStart) lanSyncHostStart.addEventListener('click', () => this.startLanSyncHost());
    if (lanSyncHostStop) lanSyncHostStop.addEventListener('click', () => this.stopLanSyncHost(true));
    if (lanSyncJoinBtn) lanSyncJoinBtn.addEventListener('click', () => this.joinLanSyncPeer());
    const cloudKeyGenBtn = document.getElementById('cloud-sync-key-gen-btn');
    const cloudPullBtn = document.getElementById('cloud-sync-pull-btn');
    const cloudPushBtn = document.getElementById('cloud-sync-push-btn');
    const cloudTwoWayBtn = document.getElementById('cloud-sync-two-way-btn');
    if (cloudKeyGenBtn) cloudKeyGenBtn.addEventListener('click', () => this.generateCloudSyncKey());
    if (cloudPullBtn) cloudPullBtn.addEventListener('click', () => this.handleCloudSyncAction('pull'));
    if (cloudPushBtn) cloudPushBtn.addEventListener('click', () => this.handleCloudSyncAction('push'));
    if (cloudTwoWayBtn) cloudTwoWayBtn.addEventListener('click', () => this.handleCloudSyncAction('twoway'));
    const lanAdvancedDetails = document.getElementById('lan-sync-advanced-details');
    if (lanAdvancedDetails) {
      lanAdvancedDetails.addEventListener('toggle', () => {
        if (!lanAdvancedDetails.open) return;
        const body = document.querySelector('#lan-sync-modal .lan-sync-full-body');
        if (!body) return;
        const scrollAction = () => {
          try {
            if (typeof lanAdvancedDetails.scrollIntoView === 'function') {
              lanAdvancedDetails.scrollIntoView({ behavior: 'smooth', block: 'end' });
            } else {
              body.scrollTop = body.scrollHeight;
            }
          } catch (_) {
            body.scrollTop = body.scrollHeight;
          }
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollAction);
        else scrollAction();
      });
    }
  }
}, {
  inputs: 'banks dom',
  elements: 'backupExportClose backupExportCopy backupExportDownload backupExportModal backupExportQsbak' + ' ' +
    'backupFileInput backupImportClear backupImportClose backupImportConfirm backupImportCopy' + ' ' +
    'backupImportModal backupImportPaste backupImportSelectAll backupImportText backupSelectFileBtn',
  services: 'compactAccountPayload writeAccountSnapshot showConfirm inspectTransfer prepareLanSyncPayloadJson buildLanSyncPayloadJsonSync receiveTransfer _webdavStableStringify ' +
    'applyWebdavPreset clearBackupImport closeBackupExport closeBackupImport closeLanSyncModal' + ' ' +
    'closeSettingsDrawer confirmImportBackup copyBackupImport copyBackupJson dismissIosBackupGuard' + ' ' +
    'downloadBackupJson downloadBackupQsbak generateCloudSyncKey handleBackupFileSelect' + ' ' +
    'handleCloudSyncAction handleWebdavManualSync initWebdavAutoSync joinLanSyncPeer' + ' ' +
    'openBackupExportModal openLanSyncModal openRecoveryHub pasteBackupImport renderIosBackupGuardBanner' + ' ' +
    'respondLanQuickConfirm saveWebdavConfig saveWebdavFormConfig selectAllBackupImport' + ' ' +
    'setBackupImportMode setLanSyncStatus showToast startLanSyncHost stopLanSyncHost switchLanSyncTab' + ' ' +
    'testWebdavConnection toggleLanQuickSync updateBackupImportButton'
});
